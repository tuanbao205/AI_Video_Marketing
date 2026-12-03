import { execFile } from "node:child_process";
import { copyFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { MusePlan, MuseScenePlan } from "./types";
import type { StagedFile } from "./plan";

function command(executable: string, args: string[], cwd: string, signal?: AbortSignal, timeout = 300_000) {
  const executablePath = process.env.STUDIO_FFMPEG_DIR
    ? path.join(process.env.STUDIO_FFMPEG_DIR, process.platform === "win32" ? executable + ".exe" : executable)
    : executable;
  return new Promise<string>((resolve, reject) => {
    execFile(executablePath, args, { cwd, signal, timeout, windowsHide: true, maxBuffer: 512 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        if (signal?.aborted) reject(signal.reason);
        else if (error.code === "ENOENT") reject(new Error("Cài FFmpeg và FFprobe, rồi mở lại Studio."));
        else {
          console.error(executable, stderr.slice(-1200) || error.message);
          reject(new Error("FFmpeg không đọc hoặc xử lý được tệp video. Kiểm tra định dạng và cài bản FFmpeg đầy đủ."));
        }
      } else resolve(stdout);
    });
  });
}

function ffmpeg(args: string[], directory: string, signal?: AbortSignal) {
  return command("ffmpeg", ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", ...args], directory, signal);
}

export async function checkRenderer(directory: string, signal: AbortSignal, mode: MusePlan["mode"]) {
  await Promise.all([command("ffmpeg", ["-version"], directory, signal, 10_000),
    command("ffprobe", ["-version"], directory, signal, 10_000)]);
  if (mode === "scene") return;
  const [filters, encoders] = await Promise.all([
    command("ffmpeg", ["-filters"], directory, signal, 10000),
    command("ffmpeg", ["-encoders"], directory, signal, 10000),
  ]);
  if (!/\bdrawtext\b/.test(filters) || !/\blibx264\b/.test(encoders)) {
    throw new Error("Bản FFmpeg hiện tại thiếu drawtext hoặc libx264. Cài bản FFmpeg đầy đủ để dựng MP4.");
  }
}

export async function probeVideo(file: string, directory: string, signal: AbortSignal) {
  const data: { streams?: { codec_type: string; codec_name?: string; duration?: string }[]; format?: { duration?: string } } = JSON.parse(
    await command("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type,codec_name,duration:format=duration", "-of", "json", file],
      directory, signal, 35_000),
  );
  const video = data.streams?.find(({ codec_type }) => codec_type === "video");
  if (!video) throw new Error("Tệp tải về thiếu hình ảnh video.");
  const candidates = [Number(video.duration), Number(data.format?.duration)];
  const duration = candidates.find((seconds) => Number.isFinite(seconds) && seconds > 0) ?? 0;
  const audioStream = data.streams?.find(({ codec_type }) => codec_type === "audio");
  return { duration, audio: Boolean(audioStream), audioCodec: audioStream?.codec_name };
}

export async function prepareReference(file: StagedFile, directory: string, signal: AbortSignal) {
  if (file.kind === "video") {
    await ffmpeg(["-i", file.path, "-map", "0:v:0", "-vf", "scale='min(1280,iw)':-2", "-frames:v", "1", "-threads", "1", file.attachment], directory, signal);
  }
}

function drawText(file: string, size: number, location: string) {
  return "drawtext=textfile=" + file + ":expansion=none:fontcolor=white:fontsize=" + size
    + (process.platform === "win32" ? ":fontfile=caption-font.ttf" : "")
    + ":box=1:boxcolor=black@0.68:boxborderw=10:x=(w-tw)/2:y=" + location;
}

function wrapText(value: string, columns: number) {
  return value.trim().split(/\r?\n/).flatMap((line) => {
    const lines: string[] = [];
    let row = "";
    for (const word of line.trim().split(/\s+/)) {
      for (const piece of word.match(new RegExp(".{1," + columns + "}", "gu")) ?? []) {
        if (row && row.length + piece.length + 1 > columns) {
          lines.push(row);
          row = "";
        }
        row = row ? row + " " + piece : piece;
      }
    }
    return [...lines, row];
  }).slice(0, 4).join("\n");
}

async function normalize(
  scene: MuseScenePlan, input: StagedFile, plan: MusePlan, files: Map<string, StagedFile>,
  index: number, directory: string, signal: AbortSignal,
) {
  const size = plan.resolution === "1080" ? [1080, 1920] : [720, 1280];
  const [width, height] = size;
  const requested = Number((scene.end - scene.start).toFixed(2));
  const info = input.kind === "video" ? await probeVideo(input.path, directory, signal) : { duration: 0, audio: false, audioCodec: undefined };
  const start = info.duration ? Math.min(scene.start, Math.max(0, info.duration - 0.1)) : scene.start;
  const args = input.kind === "image"
    ? ["-i", input.path]
    : ["-ss", String(start), "-i", input.path];
  const logo = plan.logoFile ? files.get(plan.logoFile) : undefined;
  if (logo) args.push("-i", logo.path);
  const videoFilters = [
    "scale=" + width + ":" + height + ":force_original_aspect_ratio=decrease:force_divisible_by=2",
    "pad=" + width + ":" + height + ":(ow-iw)/2:(oh-ih)/2:black", "setsar=1", "fps=24",
    "tpad=stop_mode=clone:stop_duration=" + requested,
  ];
  if (input.kind === "image") videoFilters.unshift("loop=loop=-1:size=1:start=0", "setpts=N/(24*TB)");
  const lines = [
    { key: "overlay", text: scene.overlay, size: 0.046, y: "h*0.70-th" },
    { key: "subtitle", text: scene.subtitle, size: 0.042, y: "h*0.81-th" },
    { key: "cta", text: index === plan.scenes.length - 1 ? plan.cta : "", size: 0.049, y: "h*0.91-th" },
  ];
  for (const line of lines) {
    if (!line.text.trim()) continue;
    const name = "caption-" + index + "-" + line.key + ".txt";
    await writeFile(path.join(directory, name), wrapText(line.text, 29), "utf8");
    videoFilters.push(drawText(name, Math.round(width * line.size), line.y));
  }
  const filters = ["[0:v]" + videoFilters.join(",") + "[picture]"];
  if (logo) {
    filters.push("[1:v]scale=" + Math.round(width * 0.18) + ":-2[logo]",
      "[picture][logo]overlay=W-w-24:24:repeatlast=1[out]");
  }
  const keepAudio = plan.music !== "none";
  const audioIndex = logo ? 2 : 1;
  // Add only *silence* for sources that have no soundtrack, so the concatenated
  // timeline remains aligned. Never synthesize or mix music into Muse audio.
  if (keepAudio && !info.audio) args.push("-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=48000");
  const audioArgs = !keepAudio ? ["-an"] : [
    "-map", info.audio ? "0:a:0" : audioIndex + ":a:0",
    // AAC from Muse is bitstream-copied without gain, filters or re-encoding.
    // Non-AAC tracks need a format conversion solely for MP4 compatibility.
    "-c:a", info.audio && info.audioCodec === "aac" ? "copy" : "aac",
  ];
  await ffmpeg([
    "-filter_threads", "2", "-filter_complex_threads", "2", ...args,
    "-filter_complex", filters.join(";"), "-map", logo ? "[out]" : "[picture]", ...audioArgs,
    "-t", String(requested), "-c:v", "libx264", "-threads", "2",
    "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "segment-" + index + ".mp4",
  ], directory, signal);
}

export async function renderVideo(
  plan: MusePlan, sources: StagedFile[], files: Map<string, StagedFile>, directory: string, signal: AbortSignal,
) {
  const hasCaptions = plan.cta.trim() || plan.scenes.some((scene) => scene.subtitle.trim() || scene.overlay.trim());
  if (hasCaptions && process.platform === "win32") {
    const font = path.join(process.env.SystemRoot ?? "C:\\Windows", "Fonts", "arial.ttf");
    try { await copyFile(font, path.join(directory, "caption-font.ttf")); }
    catch { throw new Error("Không tìm thấy phông Arial của Windows để ghi phụ đề và chữ vào video."); }
  }
  for (let index = 0; index < plan.scenes.length; index += 1) {
    signal.throwIfAborted();
    await normalize(plan.scenes[index], sources[index], plan, files, index, directory, signal);
  }
  const list = plan.scenes.map((_, index) => "file 'segment-" + index + ".mp4'").join("\n");
  await writeFile(path.join(directory, "timeline.txt"), list + "\n", "utf8");
  const args = ["-f", "concat", "-safe", "1", "-i", "timeline.txt", "-map", "0:v:0"];
  if (plan.music === "none") args.push("-an");
  else args.push("-map", "0:a:0?");
  // Keep audio streams as supplied by Muse; no background track, mixing,
  // volume changes, fade, noise reduction or audio filters.
  args.push("-c", "copy", "-movflags", "+faststart");
  await ffmpeg([...args, "video.tmp.mp4"], directory, signal);
}
