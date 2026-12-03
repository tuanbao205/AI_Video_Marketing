import { readFile, rename, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { StagedFile } from "./plan";
import type { MusePlan } from "./types";

interface FileEntry {
  id: string;
  file: string;
  attachment: string;
  kind: "image" | "video";
  size: number;
}
interface Checkpoint {
  version: 1;
  plan: MusePlan;
  files: FileEntry[];
}
const checkpointName = "checkpoint.json";

export class UnrecoverableJob extends Error {}

function absoluteInput(directory: string, id: string, relative: string) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id) || typeof relative !== "string") {
    throw new UnrecoverableJob("Dữ liệu tệp khôi phục không hợp lệ.");
  }
  const folder = path.resolve(directory, "inputs", id);
  const full = path.resolve(directory, relative);
  // Only regular files immediately inside this input's directory are allowed.
  if (path.dirname(full) !== folder || path.basename(full) === "." || path.basename(full) === "..") {
    throw new UnrecoverableJob("Đường dẫn tệp khôi phục không hợp lệ.");
  }
  return full;
}

export async function saveCheckpoint(directory: string, plan: MusePlan, files: Map<string, StagedFile>) {
  const entries: FileEntry[] = [];
  for (const [id, file] of files) {
    const relativeFile = path.relative(directory, file.path);
    const relativeAttachment = path.relative(directory, file.attachment);
    absoluteInput(directory, id, relativeFile);
    absoluteInput(directory, id, relativeAttachment);
    const size = (await stat(file.path)).size;
    entries.push({ id, file: relativeFile, attachment: relativeAttachment, kind: file.kind, size });
  }
  const checkpoint: Checkpoint = { version: 1, plan, files: entries };
  const temp = path.join(directory, "checkpoint.tmp.json");
  await writeFile(temp, JSON.stringify(checkpoint), { encoding: "utf8", mode: 0o600 });
  await rename(temp, path.join(directory, checkpointName));
}

export async function hasCheckpoint(directory: string) {
  try { return (await stat(path.join(directory, checkpointName))).isFile(); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

export async function loadCheckpoint(directory: string): Promise<{ plan: MusePlan; files: Map<string, StagedFile> }> {
  let data: Checkpoint;
  try {
    data = JSON.parse(await readFile(path.join(directory, checkpointName), "utf8")) as Checkpoint;
  } catch {
    throw new UnrecoverableJob("Không tìm thấy checkpoint. Lượt tạo cũ không hỗ trợ tiếp tục.");
  }
  if (data?.version !== 1 || !data.plan || !Array.isArray(data.plan.scenes) || !Array.isArray(data.files)) {
    throw new UnrecoverableJob("Checkpoint không hợp lệ.");
  }
  const required = new Set(data.plan.scenes.flatMap((scene) => scene.sourceFile ? [scene.sourceFile] : scene.referenceFiles));
  if (data.plan.logoFile) required.add(data.plan.logoFile);
  const files = new Map<string, StagedFile>();
  for (const entry of data.files) {
    if (typeof entry?.id !== "string" || !required.has(entry.id) || files.has(entry.id)
      || (entry.kind !== "video" && entry.kind !== "image")
      || !Number.isSafeInteger(entry.size) || entry.size <= 0) {
      throw new UnrecoverableJob("Danh sách tệp khôi phục không hợp lệ.");
    }
    const full = absoluteInput(directory, entry.id, entry.file);
    const attachment = absoluteInput(directory, entry.id, entry.attachment);
    try {
      const status = await stat(full);
      if (!status.isFile() || status.size !== entry.size) throw new Error("File changed");
    } catch {
      throw new UnrecoverableJob("Tệp nguồn đã bị xóa hoặc thay đổi: " + entry.id + ". Hãy tạo lượt mới.");
    }
    files.set(entry.id, { path: full, attachment, kind: entry.kind });
  }
  if (required.size !== files.size) throw new UnrecoverableJob("Checkpoint thiếu tệp đầu vào. Hãy tạo lượt mới.");
  return { plan: data.plan, files };
}
