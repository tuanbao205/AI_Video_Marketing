/** Translate only the English prompt content; keep original order, blank lines and section headings. */
export const SHOT_HEADINGS = [
  ["Subject", "Chủ thể"],
  ["Setting", "Bối cảnh"],
  ["Action", "Hành động"],
  ["Camera", "Máy quay"],
  ["Lighting and style", "Ánh sáng và phong cách"],
  ["Continuity", "Tính nhất quán"],
  ["Audio", "Âm thanh"],
] as const;

type PromptLayout = { parts: string[]; headingPrefixes?: string[] };

export function preparePromptTranslations(prompts: string[]) {
  const layouts: PromptLayout[] = prompts.map((prompt) => {
    const rows = prompt.split(/\r?\n/);
    const canonical = rows.length === SHOT_HEADINGS.length && rows.every((row, index) =>
      row.startsWith(SHOT_HEADINGS[index][0] + " — "));
    return canonical ? {
      parts: rows.map((row, index) => row.slice(SHOT_HEADINGS[index][0].length + 3)),
      headingPrefixes: SHOT_HEADINGS.map(([, vietnamese]) => vietnamese + " — "),
    } : { parts: rows };
  });
  const lines = layouts.flatMap(({ parts }) => parts.filter((part) => part.trim()));
  return { layouts, lines };
}

export function reconstructPromptTranslations(layouts: PromptLayout[], translated: string[]) {
  const count = layouts.reduce((sum, layout) => sum + layout.parts.filter((part) => part.trim()).length, 0);
  if (translated.length !== count) throw new Error("Bản dịch không đủ số dòng so với prompt tiếng Anh.");
  let index = 0;
  return layouts.map(({ parts, headingPrefixes }) => {
    const result = parts.map((part, rowIndex) => {
      if (!part.trim()) return "";
      const value = translated[index++];
      if (typeof value !== "string" || !value.trim() || /[\r\n\0]/u.test(value) || value.length > 5000) {
        throw new Error("Bản dịch có dòng thiếu nội dung hoặc sai định dạng.");
      }
      return (headingPrefixes?.[rowIndex] ?? "") + value.trim();
    }).join("\n");
    if (result.length > 10000) throw new Error("Bản dịch vượt quá giới hạn độ dài của cảnh.");
    return result;
  });
}
