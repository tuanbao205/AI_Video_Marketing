import type { MuseChromeProfile, MuseClip, MuseJob, MusePlan } from "../../lib/muse/types";
import { getFile, saveFile } from "./media";
import { approvedScenes, isMuseVideoSettings, mediaAlias, resolveBackgroundMusic, resolveSettings, sceneVideoText } from "./model";
import { buildMusePrompt } from "./muse-prompt";
import { boxPackagingFor } from "./box-packaging";
import { museReferencesForScene } from "./muse-reference-assets";
import { writeProject } from "./store";
import type { MediaAsset, Project, StoryboardScene, StudioData } from "./types";

export const museJobUrl = (id: string) => "/api/muse/" + id;

export async function getMuseChromeProfiles(signal: AbortSignal) {
  const response = await fetch(museJobUrl("chrome-profiles"), { cache: "no-store", signal });
  if (!response.ok) return apiError(response, "Không đọc được danh sách hồ sơ Chrome.");
  const options: { profiles: MuseChromeProfile[]; chromiumOnly?: boolean } = await response.json();
  return options;
}

type PlanResult = { plan: MusePlan; error?: never } | { error: string; plan?: never };

export function createMusePlan(project: Project, data: StudioData, options: { onlyExisting?: boolean; sceneId?: string } = {}): PlanResult {
  const { onlyExisting, sceneId } = options;
  const output = project.exportSettings;
  if (!project.scenes.length) return { error: "Tạo storyboard trước khi dựng video." };
  const selected = project.scenes.find((scene) => scene.id === sceneId);
  if (sceneId && !selected) return { error: "Không tìm thấy cảnh cần tạo." };
  const availableMedia = (scene: StoryboardScene) => scene.source?.kind === "media" && scene.review !== "needsRevision"
    ? project.media.find((asset) => asset.id === scene.source?.id) : undefined;
  const assemble = !selected || (project.scenes.length > 1
    && project.scenes.every((scene) => scene === selected || availableMedia(scene)));
  const scenes: MusePlan["scenes"] = [];
  const selection = selected && !assemble ? [selected] : onlyExisting && !selected ? approvedScenes(project) : project.scenes;
  if (!selection.length) return { error: "Duyệt các cảnh có tệp nguồn trước khi ghép lại." };
  for (const [index, scene] of selection.entries()) {
    const label = "Cảnh " + (index + 1) + " · " + scene.name;
    const settings = resolveSettings(data, project, "video", scene);
    const usesMuse = isMuseVideoSettings(settings);
    const reuse = scene !== selected && (onlyExisting || selected !== undefined || !usesMuse);
    const source = reuse ? availableMedia(scene) : undefined;
    if (onlyExisting && !source) return { error: "Duyệt tệp video hoặc ảnh của từng cảnh trước khi ghép lại." };
    if (!source && !usesMuse) return { error: label + " cần chọn Muse.ai hoặc chọn tệp nguồn." };
    if (!source && !scene.promptEn.trim()) return { error: label + " cần prompt tiếng Anh để gửi sang Muse.ai." };
    if (!source && !scene.name.trim()) return { error: "Điền tên cho cảnh " + (index + 1) + "." };
    const assets = source ? [] : museReferencesForScene(project, scene);
    if (assets.length > 100) return { error: label + " có " + assets.length + " tệp tham chiếu. Muse chỉ nhận tối đa 100 tệp/cảnh trong Studio. Hãy bớt ảnh/video rồi thử lại." };
    scenes.push({
      id: scene.id, name: scene.name, revision: scene.revision, previousSource: scene.source?.id ?? null,
      prompt: source ? "" : buildMusePrompt(scene, settings, assets, output, project),
      sourceFile: source?.id ?? null, referenceFiles: assets.map((asset) => asset.id),
      start: scene.edit.start, end: scene.edit.end, ...sceneVideoText(scene, output),
    });
  }
  const generatesClips = scenes.some(({ sourceFile }) => !sourceFile);
  if (!onlyExisting && !generatesClips) return { error: "Chọn Muse.ai cho ít nhất một cảnh để tạo video mới." };
  return {
    plan: {
      projectId: project.id, scenes,
      ...(generatesClips && boxPackagingFor(project) ? { boxPackaging: boxPackagingFor(project)! } : {}),
      resolution: output.resolution, mode: assemble ? "video" : "scene",
      operation: onlyExisting ? "assemble" : "generate",
      chromeProfile: generatesClips ? data.museChromeProfile ?? null : undefined,
      logoFile: assemble ? output.logo?.id ?? null : null, cta: output.cta, music: resolveBackgroundMusic(output),
    },
  };
}


/** Create a new, single-scene Muse job; do not modify the authored prompt or other clips. */
export function createBoxRetryPlan(
  project: Project, data: StudioData, job: MuseJob, index: number,
): PlanResult {
  const review = job.boxReviews?.find((item) => item.index === index);
  const clip = job.clips.find((item) => item.index === index);
  if (!review || review.status !== "warning" || !clip || !["done", "error"].includes(job.phase)) {
    return { error: "Chỉ có thể tạo lại cảnh đã hoàn thành và được cảnh báo sai tỷ lệ." };
  }
  const box = boxPackagingFor(project);
  if (!box) return { error: "Bật Chế độ quảng cáo hộp và nhập kích thước trước khi tạo lại." };
  const authored = project.scenes.find((scene) => scene.id === clip.sceneId);
  if (!authored) return { error: "Cảnh gốc không còn trong storyboard." };
  if (authored.revision !== clip.revision) return {
    error: "Prompt của cảnh đã thay đổi sau lượt tạo trước. Hãy tạo cảnh mới từ prompt đã chỉnh sửa.",
  };
  const candidate = createMusePlan(project, data, { sceneId: authored.id });
  if (!candidate.plan) return candidate;
  const scene = candidate.plan.scenes.find((scene) => scene.id === clip.sceneId && scene.sourceFile === null);
  if (!scene) return { error: "Không dựng được prompt riêng cho cảnh cần tạo lại." };
  const snapshot = job.boxScenePrompts?.find((item) => item.index === index && item.sceneId === authored.id
    && item.revision === authored.revision);
  const originalPrompt = snapshot?.prompt ?? scene.prompt;
  const measurements = `${box.lengthCm} cm length, ${box.widthCm} cm width, ${box.thicknessCm} cm CLOSED thickness`;
  const issueDirections: Record<string, string> = {
    too_square: "Avoid shortening the long side or widening the top face. The top face remains clearly elongated, not square, in an unoccluded elevated shot.",
    too_narrow: "Avoid narrowing the short side or making the product an excessively thin strip. Preserve the measured width relative to the length.",
    too_thick: "Avoid deepening the cardboard box or enlarging the sidewall. Keep the thin CLOSED side profile; the open lid is not part of that measurement.",
    wrong_structure: "Keep the original lid folds, hinges, panels and opening mechanism exactly as shown in the reference photos. Do not add compartments or reshape the carton.",
    other: "Correct the obvious physical shape mismatch against the original photographs. Do not change the product design or intended scene.",
  };
  const correction = [
    "BOX GEOMETRY RETAKE — additional constraints only; the ORIGINAL scene direction and dialogue above remain unchanged:",
    `The physical product is exactly ${measurements}. Top-face length:width is ${(box.lengthCm / box.widthCm).toFixed(2)}:1; length:closed-thickness is ${(box.lengthCm / box.thicknessCm).toFixed(2)}:1.`,
    issueDirections[review.issue ?? "other"] ?? issueDirections.other,
    "Keep the box on a stable surface wherever possible and use a clear, lightly elevated three-quarter angle. Prefer small, realistic hand movements and ONE smooth camera path.",
    "The real reference photographs are authoritative; preserve the same FACOLOS artwork, materials, colors, presenter identity, Vietnamese speech and scene timing. Do not introduce new text, subtitles, audio, music or props.",
    "Do not use a malformed frame from an earlier generated clip as a reference for this retake.",
  ].join("\n");
  return {
    plan: { ...candidate.plan,
      scenes: [{ ...scene, prompt: originalPrompt + "\n\n" + correction }],
      mode: "scene", operation: "generate", logoFile: null, cta: "",
      boxPackaging: box,
    },
  };
}

async function apiError(response: Response, fallback: string): Promise<never> {
  const body: { message?: string } = await response.json().catch(() => ({}));
  throw new Error(body.message || fallback);
}

export async function submitMuseJob(id: string, plan: MusePlan, project: Project) {
  const form = new FormData();
  form.set("plan", JSON.stringify(plan));
  const ids = new Set(plan.scenes.flatMap((scene) => scene.sourceFile ? [scene.sourceFile] : scene.referenceFiles));
  if (plan.logoFile) ids.add(plan.logoFile);
  let total = 0;
  for (const id of ids) {
    const asset = project.media.find((item) => item.id === id) ?? project.exportSettings.logo;
    const file = await getFile(id);
    if (!file || !asset) throw new Error("Thiếu tệp " + (asset?.name ?? "tham chiếu") + ". Hãy nạp lại tệp rồi thử lại.");
    total += file.size;
    if (total > 300 * 1024 ** 2) throw new Error("Tổng dung lượng tệp vượt 300 MB.");
    form.set("file-" + id, file, asset.name);
  }
  const response = await fetch(museJobUrl(id), {
    method: "POST", headers: { "X-Studio-Local": "1" }, body: form,
  });
  if (!response.ok) return apiError(response, "Không thể bắt đầu tạo video.");
  return await response.json() as MuseJob;
}

export async function fetchMuseJob(id: string, signal?: AbortSignal) {
  const response = await fetch(museJobUrl(id), { cache: "no-store", signal });
  if (response.status === 404) throw new Error("Không tìm thấy lượt tạo trên máy này.");
  if (!response.ok) return apiError(response, "Không lấy được tiến trình Muse.ai.");
  return await response.json() as MuseJob;
}

export async function resumeMuseJob(id: string) {
  const response = await fetch(museJobUrl(id) + "/resume", {
    method: "POST", headers: { "X-Studio-Local": "1" },
  });
  if (!response.ok) return apiError(response, "Không thể tiếp tục lượt tạo video.");
  return await response.json() as MuseJob;
}

export async function cancelMuseJob(id: string) {
  const response = await fetch(museJobUrl(id), { method: "DELETE", headers: { "X-Studio-Local": "1" } });
  if (!response.ok) return apiError(response, "Không thể hủy lượt tạo.");
}

export function clipAssetId(jobId: string, clip: MuseClip) {
  return "muse-" + jobId + "-" + clip.index;
}

export async function importMuseClip(projectId: string, jobId: string, clip: MuseClip, signal?: AbortSignal) {
  const id = clipAssetId(jobId, clip);
  if (!(await getFile(id))) {
    const response = await fetch(museJobUrl(jobId) + "/clips/" + clip.index, { signal });
    if (!response.ok) return apiError(response, "Không tải được clip cảnh " + (clip.index + 1) + ".");
    const file = await response.blob();
    signal?.throwIfAborted();
    await saveFile(id, file);
  }
  writeProject(projectId, (project) => {
    if (project.museJobId !== jobId || project.media.some((asset) => asset.id === id)) return project;
    const scene = project.scenes.find((item) => item.id === clip.sceneId);
    if (!scene) return project;
    const name = "Muse-" + jobId.slice(0, 8) + "-canh-" + (clip.index + 1) + ".mp4";
    const alias = mediaAlias(name, new Set(project.media.map((asset) => asset.alias)));
    const asset: MediaAsset = { id, name, alias, mimeType: "video/mp4", kind: "video", size: clip.size };
    const canAssign = scene.revision === clip.revision && (scene.source?.id ?? null) === clip.previousSource;
    return {
      ...project, media: [...project.media, asset], exportRun: null,
      scenes: canAssign ? project.scenes.map((item) => item.id === scene.id
        ? { ...item, source: { kind: "media", id }, review: "pending" } : item) : project.scenes,
    };
  });
}
