import { preparePromptTranslations, reconstructPromptTranslations } from "../../lib/ai/prompt-translation";
import { translationLineKey } from "./storyboard-recovery";

/**
 * Used after a whole-scene translation has timed out. The caller owns the cache,
 * which is scoped to the exact project/idea/media/model and survives manual retries
 * in the current tab. Each successful line remains available on the next retry.
 */
export async function translateWithLineCheckpoints(
  promptEn: string,
  sceneKey: string,
  saved: Map<string, string>,
  translate: (lines: string[]) => Promise<string[]>,
  onBatch?: (firstLine: number, lastLine: number, totalLines: number) => void,
): Promise<string> {
  const { layouts, lines } = preparePromptTranslations([promptEn]);
  if (!lines.length) throw new Error("Không có nội dung prompt tiếng Anh để dịch.");
  const translated: string[] = [];
  for (let offset = 0; offset < lines.length; offset += 2) {
    const group = lines.slice(offset, offset + 2);
    const pending = group.map((line, i) => ({ line, row: offset + i, key: translationLineKey(sceneKey, offset + i) }))
      .filter(({ key }) => !saved.has(key));
    if (pending.length) {
      onBatch?.(offset + 1, offset + group.length, lines.length);
      const answer = await translate(pending.map(({ line }) => line));
      if (answer.length !== pending.length || answer.some((line) =>
        typeof line !== "string" || !line.trim() || /[\r\n\0]/u.test(line) || line.length > 5000)) {
        throw new Error("Bản dịch của một nhóm dòng thiếu nội dung hoặc sai định dạng.");
      }
      for (let i = 0; i < pending.length; i++) saved.set(pending[i].key, answer[i]);
    }
    translated.push(...group.map((_, i) => saved.get(translationLineKey(sceneKey, offset + i))!));
  }
  return reconstructPromptTranslations(layouts, translated)[0];
}
