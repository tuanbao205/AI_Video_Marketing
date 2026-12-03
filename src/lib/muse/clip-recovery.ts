import { rm, stat } from "node:fs/promises";
import path from "node:path";
import type { MuseClip, MusePlan } from "./types";

// A published clip is only reusable after a complete download and successful probe.
// clip-N.tmp.mp4 is never reused, even if a process was killed mid-download.
export async function recoverClips(
  directory: string, plan: MusePlan,
  probe: (file: string) => Promise<{ duration: number }>,
  signal?: AbortSignal,
): Promise<MuseClip[]> {
  const recovered: MuseClip[] = [];
  for (const [index, scene] of plan.scenes.entries()) {
    signal?.throwIfAborted();
    if (scene.sourceFile) continue;
    const file = path.join(directory, `clip-${index}.mp4`);
    try {
      const info = await stat(file);
      if (!info.isFile() || !info.size) throw new Error("Empty clip");
      const media = await probe(file);
      if (!Number.isFinite(media.duration) || media.duration <= 0) throw new Error("Invalid video duration");
      recovered.push({ index, sceneId: scene.id, revision: scene.revision,
        previousSource: scene.previousSource, size: info.size });
    } catch (error) {
      signal?.throwIfAborted(); // Cancellation must never delete previously completed clips.
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        await rm(file, { force: true }).catch(() => {});
      }
    }
  }
  return recovered;
}
