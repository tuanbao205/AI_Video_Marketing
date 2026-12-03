import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { MuseBrowser } from "./browser";
import { hasCheckpoint, loadCheckpoint, saveCheckpoint } from "./checkpoint";
import { recoverClips } from "./clip-recovery";
import { reviewBoxClip } from "./box-geometry-review";
import { continuityInstruction, createContinuityFrame, decideContinuityFrame } from "./continuity";
import { checkRequestSize, InvalidPlan, parsePlan, stageFiles } from "./plan";
import { checkRenderer, prepareReference, probeVideo, renderVideo } from "./render";
import { terminalPhase } from "./types";
import type { MuseJob, MusePlan } from "./types";
import type { StagedFile } from "./plan";

interface RunningJob {
  job: MuseJob;
  controller: AbortController;
  completion?: Promise<void>;
}
const shared = globalThis as typeof globalThis & {
  studioMuseJobs?: { active?: RunningJob; previousBrowser?: MuseBrowser };
};
const jobs = shared.studioMuseJobs ??= {};

export class JobBusy extends Error {}

function dataRoot() {
  const override = process.env.STUDIO_MUSE_DATA_DIR;
  return override ? path.resolve(/* turbopackIgnore: true */ override) : path.join(process.cwd(), ".studio-muse");
}

export function jobDirectory(id: string) {
  return path.join(dataRoot(), "jobs", id);
}

async function readStatus(id: string): Promise<MuseJob | null> {
  try {
    return JSON.parse(await readFile(path.join(jobDirectory(id), "status.json"), "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

async function persist(job: MuseJob, directory: string) {
  const temporary = path.join(directory, "status.tmp.json");
  await writeFile(temporary, JSON.stringify(job), "utf8");
  await rename(temporary, path.join(directory, "status.json"));
}

export async function getJob(id: string) {
  if (jobs.active?.job.id === id) return jobs.active.job;
  const saved = await readStatus(id);
  if (!saved) return null;
  if (saved.phase === "done" || saved.phase === "cancelled") return saved;
  const resumable = await hasCheckpoint(jobDirectory(id));
  if (saved.phase === "error") return { ...saved, resumable };
  return { ...saved, resumable, phase: "error" as const,
    message: "Studio đã dừng giữa lượt. Bấm Tiếp tục lượt tạo để dùng lại các clip đã hoàn thành." };
}

export async function cancelJob(id: string) {
  const active = jobs.active;
  if (active?.job.id === id && !terminalPhase(active.job.phase)) {
    active.controller.abort(new Error("Đã hủy lượt tạo video."));
    return active.job;
  }
  return getJob(id);
}

async function runJob(active: RunningJob, plan: MusePlan, files: Map<string, StagedFile>, directory: string, studioOrigin: string) {
  const { signal } = active.controller;
  const sources: StagedFile[] = [];
  const prepared = new Set<string>();
  let browser: MuseBrowser | undefined;
  let keepBrowser = false;
  let succeeded = false;
  async function report(phase: MuseJob["phase"], message: string) {
    active.job = { ...active.job, phase, message };
    await persist(active.job, directory);
  }

  try {
    await checkRenderer(directory, signal, plan.mode);
    // Read only complete, probed clip-N.mp4 files. A crashed/incomplete *.tmp.mp4 is ignored.
    const recovered = await recoverClips(directory, plan, (file) => probeVideo(file, directory, signal), signal);
    active.job = { ...active.job, clips: recovered };
    await persist(active.job, directory);
    const usable = new Map(recovered.map((clip) => [clip.index, clip]));
    const needsMuse = plan.scenes.some((scene, index) => !scene.sourceFile && !usable.has(index));
    if (needsMuse) {
      browser = new MuseBrowser(path.join(dataRoot(), "browser"), signal, plan.chromeProfile ? {
        profileId: plan.chromeProfile, launchUrl: studioOrigin + "/api/muse/" + active.job.id + "/chrome-window",
      } : undefined);
      if (jobs.previousBrowser) {
        browser.reuseStudioWindow(jobs.previousBrowser);
        await jobs.previousBrowser.close();
        jobs.previousBrowser = undefined;
      }
    }
    for (const [index, scene] of plan.scenes.entries()) {
      signal.throwIfAborted();
      active.job = { ...active.job, scene: index + 1 };
      if (scene.sourceFile) {
        sources.push(files.get(scene.sourceFile)!);
        continue;
      }
      const target = path.join(directory, "clip-" + index + ".mp4");
      if (usable.has(index)) {
        sources.push({ path: target, kind: "video", attachment: target });
        continue;
      }
      const references = scene.referenceFiles.map((key) => files.get(key)!);
      for (const file of references) {
        if (prepared.has(file.path)) continue;
        await prepareReference(file, directory, signal);
        prepared.add(file.path);
      }
      let clipPrompt = scene.prompt;
      // In box mode, do NOT reuse a generated frame that geometry review flagged or could not verify.
      const previousBoxReview = active.job.boxReviews?.find((result) => result.index === index - 1);
      const continuityAllowed = !plan.boxPackaging || previousBoxReview?.status === "ok";
      if (index > 0 && continuityAllowed && await decideContinuityFrame(plan.scenes[index - 1], scene, signal)) {
        // Completed clips are published atomically; resume can use the same stable file.
        const previousClip = path.join(directory, "clip-" + (index - 1) + ".mp4");
        const lastFrame = await createContinuityFrame(previousClip,
          path.join(directory, "continuity-" + index + ".png"), directory, signal);
        if (lastFrame) {
          references.push(lastFrame); // Keep original user-provided media references unchanged.
          clipPrompt += "\n\nAttachment #" + references.length + " (the LAST attached file): " + continuityInstruction;
          await report("preparing", "Đã lấy khung hình cuối phù hợp từ cảnh trước để giữ tính liên tục.");
        }
      }
      const temporary = path.join(directory, "clip-" + index + ".tmp.mp4");
      await rm(temporary, { force: true });
      await browser!.makeClip(clipPrompt, references, temporary, report);
      signal.throwIfAborted();
      await probeVideo(temporary, directory, signal);
      if (plan.boxPackaging) {
        await report("preparing", `Đang kiểm tra hình dáng hộp ở cảnh ${index + 1}/${plan.scenes.length}…`);
        const geometry = await reviewBoxClip(index, temporary,
          scene.referenceFiles.map((key) => files.get(key)!).filter((file) => file.kind === "image"),
          plan.boxPackaging, directory, signal);
        active.job = { ...active.job, boxReviews: [
          ...(active.job.boxReviews ?? []).filter((review) => review.index !== index), geometry,
        ] };
        await persist(active.job, directory);
      }
      // Publish clip atomically only after its download passed ffprobe.
      await rename(temporary, target);
      const size = (await stat(target)).size;
      active.job = {
        ...active.job,
        clips: [...active.job.clips, { index, sceneId: scene.id, revision: scene.revision,
          previousSource: scene.previousSource, size }],
      };
      await persist(active.job, directory);
      sources.push({ path: target, kind: "video", attachment: target });
    }
    signal.throwIfAborted();
    if (plan.mode === "video") {
      await report("assembling", "Đã có đủ clip. FFmpeg đang ghép theo thứ tự storyboard.");
      await renderVideo(plan, sources, files, directory, signal);
      const output = path.join(directory, "video.tmp.mp4");
      const rendered = await probeVideo(output, directory, signal);
      if (!rendered.duration) throw new Error("Studio chưa xuất được video hoàn chỉnh. Các clip đã tải vẫn còn trong storyboard.");
      signal.throwIfAborted();
      await rename(output, path.join(directory, "video.mp4"));
      await report("done", "Video MP4 đã sẵn sàng.");
    } else await report("done", "Đã tải clip về cảnh. Mở thẻ cảnh để xem và duyệt.");
    succeeded = true;
  } catch (error) {
    const message = signal.aborted ? "Đã hủy lượt tạo video."
      : error instanceof Error ? error.message : "Lượt tạo video gặp lỗi.";
    keepBrowser = Boolean(browser && !signal.aborted
      && ["opening", "login", "sending", "generating", "waiting_input", "downloading"].includes(active.job.phase));
    await report(signal.aborted ? "cancelled" : "error", message);
  } finally {
    if (browser) {
      if (browser.keepStudioWindowOpen()) jobs.previousBrowser = browser;
      else {
        if (keepBrowser) jobs.previousBrowser = browser;
        await browser.close(keepBrowser);
      }
    }
    // Failed/interrupted jobs retain original uploads and checkpoint to allow resume.
    // Explicit cancellation and completed jobs can release uploads.
    await Promise.allSettled([
      ...(succeeded || signal.aborted ? [rm(path.join(directory, "inputs"), { recursive: true, force: true })] : []),
      rm(path.join(directory, "timeline.txt"), { force: true }),
      rm(path.join(directory, "music.wav"), { force: true }),
      rm(path.join(directory, "caption-font.ttf"), { force: true }),
      rm(path.join(directory, "video.tmp.mp4"), { force: true }),
      ...plan.scenes.flatMap((_, index) => [
        "clip-" + index + ".tmp.mp4", "segment-" + index + ".mp4", "continuity-" + index + ".png",
        ...["overlay", "subtitle", "cta"].map((key) => "caption-" + index + "-" + key + ".txt"),
      ].map((name) => rm(path.join(directory, name), { force: true }))),
    ]);
    if (succeeded || signal.aborted) {
      await rm(path.join(directory, "checkpoint.json"), { force: true }).catch(() => {});
    }
  }
}

async function releaseFinishedJob(id: string) {
  const finishing = jobs.active;
  if (finishing?.completion && terminalPhase(finishing.job.phase)) await finishing.completion;
  const existing = jobs.active;
  if (!existing) return;
  if (existing.job.id === id && !terminalPhase(existing.job.phase)) return existing.job;
  throw new JobBusy("Studio đang xử lý một video. Hãy đợi lượt đó xong hoặc hủy để chạy lượt mới.");
}

function beginJob(active: RunningJob, plan: MusePlan, files: Map<string, StagedFile>, directory: string, studioOrigin: string) {
  active.completion = runJob(active, plan, files, directory, studioOrigin).catch((error) => {
    console.error("Muse Studio", error);
  }).finally(() => {
    if (jobs.active === active) jobs.active = undefined;
  });
}

export async function resumeJob(id: string, studioOrigin: string) {
  const running = await releaseFinishedJob(id);
  if (running) return running;
  if (jobs.active) {
    if (jobs.active.job.id === id) return jobs.active.job;
    throw new JobBusy("Studio đang xử lý video khác.");
  }
  const directory = jobDirectory(id);
  const active: RunningJob = {
    job: { id, phase: "preparing", scene: 0, count: 0, clips: [], video: false,
      message: "Đang chuẩn bị khôi phục lượt tạo." },
    controller: new AbortController(),
  };
  jobs.active = active;
  let started = false;
  try {
    const saved = await readStatus(id);
    if (!saved) throw new InvalidPlan("Không tìm thấy lượt tạo video cũ.");
    if (saved.phase === "done" || saved.phase === "cancelled") {
      throw new InvalidPlan("Lượt tạo đã kết thúc hoặc bị hủy, không thể tiếp tục.");
    }
    const checkpoint = await loadCheckpoint(directory);
    const form = new FormData();
    form.set("plan", JSON.stringify(checkpoint.plan));
    const plan = parsePlan(form); // Revalidate persisted plan before using it.
    active.job = { ...saved, phase: "preparing", message: "Đang kiểm tra clip đã lưu để tiếp tục.", resumable: true,
      count: plan.scenes.length, video: plan.mode === "video" };
    await persist(active.job, directory);
    started = true;
    beginJob(active, plan, checkpoint.files, directory, studioOrigin);
    return active.job;
  } finally {
    if (!started && jobs.active === active) jobs.active = undefined;
  }
}

export async function startJob(id: string, request: Request, studioOrigin: string) {
  const running = await releaseFinishedJob(id);
  if (running) return running;
  if (jobs.active) {
    if (jobs.active.job.id === id) return jobs.active.job;
    throw new JobBusy("Studio đang xử lý video khác.");
  }
  const active: RunningJob = {
    job: { id, phase: "preparing", scene: 0, count: 0, message: "Đang chuẩn bị tệp và storyboard.", clips: [], video: false },
    controller: new AbortController(),
  };
  jobs.active = active;
  const directory = jobDirectory(id);
  let staged = false;
  let started = false;
  try {
    const saved = await readStatus(id);
    if (saved) {
      // A retried POST with the same ID must never re-charge Muse or appear stuck after a restart.
      return terminalPhase(saved.phase) ? saved : {
        ...saved, phase: "error" as const, resumable: await hasCheckpoint(jobDirectory(id)),
        message: "Lượt tạo trước đã gián đoạn. Chọn Tiếp tục lượt tạo để dùng lại các clip đã lưu.",
      };
    }
    checkRequestSize(request.headers.get("content-length"));
    const form = await request.formData().catch(() => {
      throw new InvalidPlan("Không đọc được các tệp của lượt tạo video.");
    });
    const plan = parsePlan(form);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    staged = true;
    const files = await stageFiles(form, plan, directory);
    await saveCheckpoint(directory, plan, files);
    active.job = { ...active.job, count: plan.scenes.length, video: plan.mode === "video", resumable: true,
      ...(plan.boxPackaging ? { boxScenePrompts: plan.scenes.flatMap((scene, index) => scene.sourceFile ? [] : [{
        index, sceneId: scene.id, revision: scene.revision, prompt: scene.prompt,
      }]) } : {}),
    };
    await persist(active.job, directory);
    started = true;
    beginJob(active, plan, files, directory, studioOrigin);
    return active.job;
  } finally {
    if (!started) {
      if (staged) await rm(directory, { recursive: true, force: true }).catch(() => {});
      if (jobs.active === active) jobs.active = undefined;
    }
  }
}
