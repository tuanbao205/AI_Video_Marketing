import type { StoryboardDraft, VisionDescription } from "./types";

/** Only successful phases are cached, and only for the exact same idea, assets and AI settings. */
export type StoryboardRecovery = {
  key: string;
  projectId: string;
  vision: Map<string, VisionDescription>;
  parts: Map<number, { model: string; scenes: StoryboardDraft[] }>;
  translations: Map<string, string>; // Segment index + scene index. Only successful translations enter cache.
  translationTimeouts: Set<string>; // Timed-out scenes use smaller line batches on retry.
  translatedLines: Map<string, string>; // Persist successful fallback lines for another retry.
};

export function createStoryboardRecovery(previous: StoryboardRecovery | null, key: string, projectId: string): StoryboardRecovery {
  return previous?.key === key && previous.projectId === projectId ? previous : {
    key, projectId, vision: new Map(), parts: new Map(), translations: new Map(), translationTimeouts: new Set(), translatedLines: new Map(),
  };
}

/** A unique translation checkpoint scoped by the recovery key (idea, media, model and segments). */
export function translationCheckpointKey(segmentIndex: number, sceneIndex: number) {
  if (!Number.isSafeInteger(segmentIndex) || segmentIndex < 1 ||
    !Number.isSafeInteger(sceneIndex) || sceneIndex < 0) throw new Error("Invalid scene checkpoint");
  return `${segmentIndex}:${sceneIndex}`;
}

/** A line-level checkpoint inside a single timed-out scene. */
export function translationLineKey(sceneKey: string, lineIndex: number) {
  if (!/^\d+:\d+$/.test(sceneKey) || !Number.isSafeInteger(lineIndex) || lineIndex < 0) {
    throw new Error("Invalid translation line checkpoint");
  }
  return `${sceneKey}:${lineIndex}`;
}
