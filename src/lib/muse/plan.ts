import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { isChromeProfileId, studioUsesOnlyChromium } from "./chrome-window";
import { validBoxPackaging } from "../../components/studio/box-packaging";
import type { MusePlan, MuseScenePlan } from "./types";

const MAX_UPLOAD = 300 * 1024 ** 2;
const fileTypes = {
  ".jpg": "image", ".jpeg": "image", ".png": "image", ".webp": "image",
  ".mp4": "video", ".mov": "video",
} as const;

export interface StagedFile {
  path: string;
  kind: "image" | "video";
  attachment: string;
}

export class InvalidPlan extends Error {}

function invalid(message: string): never {
  throw new InvalidPlan(message);
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid("Thông tin dựng video không hợp lệ.");
  return value as Record<string, unknown>;
}

function text(value: unknown, max: number) {
  if (typeof value !== "string" || value.length > max || value.includes("\0")) invalid("Một trường văn bản không hợp lệ.");
  return value;
}

function key(value: unknown) {
  const result = text(value, 128);
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(result)) invalid("Mã dự án, cảnh hoặc tệp không hợp lệ.");
  return result;
}

function time(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 60) invalid("Thời lượng cảnh không hợp lệ.");
  return Math.round(value * 100) / 100;
}

function scenePlan(value: unknown): MuseScenePlan {
  const raw = record(value);
  const start = time(raw.start);
  const end = time(raw.end);
  if (end - start < 0.49) invalid("Mỗi cảnh cần ít nhất 0,5 giây.");
  if (!Number.isSafeInteger(raw.revision) || Number(raw.revision) < 0) invalid("Phiên bản cảnh không hợp lệ.");
  if (!Array.isArray(raw.referenceFiles) || raw.referenceFiles.length > 100) invalid("Danh sách tham chiếu không hợp lệ.");
  const sourceFile = raw.sourceFile === null ? null : key(raw.sourceFile);
  const prompt = text(raw.prompt, 40000).trim();
  if (!sourceFile && !prompt) invalid("Nhập prompt cho các cảnh cần tạo.");
  return {
    id: key(raw.id), name: text(raw.name, 150), revision: Number(raw.revision),
    previousSource: raw.previousSource === null ? null : key(raw.previousSource), prompt,
    referenceFiles: [...new Set(raw.referenceFiles.map(key))], sourceFile, start, end,
    subtitle: text(raw.subtitle, 500), overlay: text(raw.overlay, 300),
  };
}

export function parsePlan(form: FormData): MusePlan {
  let input: unknown;
  try { input = JSON.parse(text(form.get("plan"), 380000)); }
  catch { invalid("Không đọc được thông tin dựng video."); }
  const raw = record(input);
  if (raw.mode !== "video" && raw.mode !== "scene") invalid("Loại lượt tạo không hợp lệ.");
  if (!Array.isArray(raw.scenes) || !raw.scenes.length) invalid("Chọn ít nhất một cảnh.");
  const scenes = raw.scenes.map(scenePlan);
  if (new Set(scenes.map((scene) => scene.id)).size !== scenes.length) invalid("Danh sách cảnh bị trùng.");
  if (raw.mode === "scene" && (scenes.length !== 1 || scenes[0].sourceFile)) invalid("Lượt tạo riêng cần một cảnh và prompt.");
  const operation = raw.operation;
  if (operation !== undefined && operation !== "generate" && operation !== "assemble") invalid("Thao tác video không hợp lệ.");
  const generatesClips = scenes.some(({ sourceFile }) => !sourceFile);
  if (operation === "generate" && !generatesClips) invalid("Lượt tạo video mới cần ít nhất một cảnh gửi prompt sang Muse.ai.");
  if (operation === "assemble" && (raw.mode !== "video" || generatesClips)) invalid("Lượt ghép MP4 cần tệp nguồn cho các cảnh đã chọn.");
  if (raw.resolution !== "720" && raw.resolution !== "1080") invalid("Độ phân giải không hợp lệ.");
  if (raw.music !== "none" && raw.music !== "original" && raw.music !== "calm" && raw.music !== "bright") {
    invalid("Lựa chọn âm thanh không hợp lệ.");
  }
  const boxPackaging = raw.boxPackaging;
  if (boxPackaging !== undefined &&
    (!validBoxPackaging({ ...(typeof boxPackaging === "object" && boxPackaging !== null ? boxPackaging : {}), enabled: true }))) {
    invalid("Kích thước hộp không hợp lệ. Chỉ nhận số từ 0,1 đến 300 cm.");
  }
  const chromeProfile = studioUsesOnlyChromium() ? null : raw.chromeProfile;
  if (chromeProfile !== undefined && chromeProfile !== null && !isChromeProfileId(chromeProfile)) invalid("Hồ sơ Chrome không hợp lệ.");
  return {
    projectId: key(raw.projectId), scenes, chromeProfile, resolution: raw.resolution,
    ...(boxPackaging ? { boxPackaging: { lengthCm: (boxPackaging as Record<string, number>).lengthCm,
      widthCm: (boxPackaging as Record<string, number>).widthCm,
      thicknessCm: (boxPackaging as Record<string, number>).thicknessCm } } : {}),
    music: raw.music === "none" ? "none" : "original", mode: raw.mode, operation,
    logoFile: raw.logoFile === null ? null : key(raw.logoFile), cta: text(raw.cta, 200),
  };
}

export function checkRequestSize(length: string | null) {
  if (length && Number(length) > MAX_UPLOAD + 2 * 1024 ** 2) invalid("Tổng dung lượng tệp cho một lượt vượt 300 MB.");
}

export async function stageFiles(form: FormData, plan: MusePlan, directory: string) {
  const ids = new Set(plan.scenes.flatMap((scene) => scene.sourceFile ? [scene.sourceFile] : scene.referenceFiles));
  if (plan.logoFile) ids.add(plan.logoFile);
  let total = 0;
  const files = new Map<string, StagedFile>();
  await mkdir(path.join(directory, "inputs"), { recursive: true });
  for (const id of ids) {
    const file = form.get("file-" + id);
    if (!(file instanceof File)) invalid("Một tệp nguồn hoặc tham chiếu không còn trong trình duyệt.");
    const extension = path.extname(file.name).toLowerCase() as keyof typeof fileTypes;
    const kind = Object.hasOwn(fileTypes, extension) ? fileTypes[extension] : undefined;
    if (!kind || (id === plan.logoFile && kind !== "image")) invalid("Định dạng nguồn hoặc logo không được hỗ trợ.");
    const limit = kind === "image" ? 20 : 100;
    if (!file.size || file.size > limit * 1024 ** 2) invalid("Tệp rỗng hoặc vượt giới hạn ảnh 20 MB và video 100 MB.");
    total += file.size;
    if (total > MAX_UPLOAD) invalid("Tổng dung lượng tệp cho một lượt vượt 300 MB.");
    const folder = path.join(directory, "inputs", id);
    await mkdir(folder);
    const original = path.basename(file.name, path.extname(file.name)).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim().slice(0, 110);
    const stem = original && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(original) ? original : "reference";
    const output = path.join(folder, stem + extension);
    const attachment = path.join(folder, stem + "-frame.png");
    await pipeline(Readable.fromWeb(file.stream() as NodeReadableStream), createWriteStream(output, { mode: 0o600 }));
    files.set(id, { path: output, kind, attachment: kind === "image" ? output : attachment });
  }
  return files;
}
