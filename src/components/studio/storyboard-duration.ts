/** Total video length is independent of the duration of any individual Muse clip. */
export const DEFAULT_VIDEO_SECONDS = 24;
export const TARGET_SCENE_SECONDS = 8;
export const DEFAULT_SCENE_COUNT = 6;
export const SHORT_SCENE_SECONDS = 4;
// Small requests are more reliable for detailed bilingual Muse prompts.
export const MAX_AI_SCENES_PER_REQUEST = 4;

export interface StoryboardSegment {
  index: number;
  count: number;
  sceneCount: number;
  startSeconds: number;
  endSeconds: number;
}

/** Optional explicit count: "8 cảnh", "12 phân cảnh", "8 scenes" or "10 shots". */
export function requestedSceneCount(brief: string): number | null {
  const match = /(?:^|[^\p{L}\p{N}_])(\d+)\s*(?:phân\s+cảnh|cảnh(?:\s+quay)?|scenes?|shots?)(?=$|[^\p{L}])/iu.exec(brief);
  if (!match) return null;
  const count = Number(match[1]);
  if (!Number.isSafeInteger(count) || count < 1) {
    throw new Error("Số cảnh phải là một số nguyên dương hợp lệ.");
  }
  return count;
}

/** Read the first explicitly requested duration, e.g. "2 phút 30 giây", "90s" or "1h 5m". */
export function requestedVideoSeconds(brief: string): number {
  const units = /(?:^|[^\p{L}\p{N}_])(\d+)\s*(giây|seconds?|secs?|sec|s|phút|minutes?|mins?|min|m|giờ|hours?|hrs?|hr|h)(?=$|[^\p{L}])/giu;
  const matches = [...brief.matchAll(units)];
  if (!matches.length) {
    // When the user requests many scenes but no duration, reserve enough time for them.
    const scenes = requestedSceneCount(brief) ?? 0;
    const seconds = Math.max(DEFAULT_VIDEO_SECONDS, scenes * SHORT_SCENE_SECONDS);
    if (!Number.isSafeInteger(seconds)) throw new Error("Thời lượng video không hợp lệ.");
    return seconds;
  }
  let seconds = 0;
  let previousEnd = -1;
  const used = new Set<string>();
  for (const match of matches) {
    const start = match.index ?? 0;
    // Adjacent units form one duration; independent mentions belong to other sentences.
    if (previousEnd !== -1 && !/^[\s,:]*$/u.test(brief.slice(previousEnd, start))) break;
    const number = Number(match[1]);
    const unit = match[2].toLocaleLowerCase();
    const factor = /^(giờ|h(?:ours?|rs?|r)?)$/u.test(unit) ? 3600
      : /^(phút|m(?:in(?:utes?)?)?)$/u.test(unit) ? 60 : 1;
    const canonical = String(factor);
    if (!Number.isSafeInteger(number) || used.has(canonical)) break;
    used.add(canonical);
    seconds += number * factor;
    previousEnd = start + match[0].length;
  }
  if (!Number.isSafeInteger(seconds) || seconds < 1) {
    throw new Error("Thời lượng video cần là số giây nguyên dương hợp lệ.");
  }
  return seconds;
}

/** Partition an arbitrarily long storyboard into provider-sized AI requests. */
export function storyboardSegments(seconds: number, preferredCount?: number | null): StoryboardSegment[] {
  if (!Number.isSafeInteger(seconds) || seconds < 1) throw new Error("Thời lượng video không hợp lệ.");
  if (preferredCount != null && (!Number.isSafeInteger(preferredCount) || preferredCount < 1)) {
    throw new Error("Số cảnh phải là một số nguyên dương hợp lệ.");
  }
  // Every scene needs at least 1 second; never silently ignore an explicit scene count.
  if (preferredCount != null && preferredCount > seconds) {
    throw new Error(`Không thể chia ${seconds} giây thành ${preferredCount} cảnh: mỗi cảnh cần tối thiểu 1 giây.`);
  }
  if (preferredCount != null && preferredCount < Math.ceil(seconds / 60)) {
    throw new Error(`Video ${seconds} giây cần tối thiểu ${Math.ceil(seconds / 60)} cảnh để mỗi clip Muse không quá 60 giây.`);
  }
  const recommended = Math.max(3, Math.ceil(seconds / TARGET_SCENE_SECONDS),
    Math.min(DEFAULT_SCENE_COUNT, Math.ceil(seconds / SHORT_SCENE_SECONDS)));
  const sceneCount = preferredCount ?? Math.min(seconds, recommended);
  const batchCount = Math.ceil(sceneCount / MAX_AI_SCENES_PER_REQUEST);
  const baseBatch = Math.floor(sceneCount / batchCount);
  const batchRemainder = sceneCount % batchCount;
  const baseScene = Math.floor(seconds / sceneCount);
  const sceneRemainder = seconds % sceneCount;
  const batches: StoryboardSegment[] = [];
  let offset = 0;
  let startSeconds = 0;
  for (let index = 0; index < batchCount; index += 1) {
    const count = baseBatch + Number(index < batchRemainder);
    // Exactly match the balanced scene durations used by storyboardScenes().
    const extra = Math.max(0, Math.min(offset + count, sceneRemainder) - offset);
    const endSeconds = startSeconds + count * baseScene + extra;
    batches.push({ index: index + 1, count: batchCount, sceneCount: count, startSeconds, endSeconds });
    startSeconds = endSeconds;
    offset += count;
  }
  return batches;
}
