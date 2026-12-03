import type { ScenePromptRequest, StoryboardDraft, StoryboardRequest } from "./types";

async function requestGemini(path: string, input: StoryboardRequest, signal: AbortSignal) {
  let response: Response;
  try {
    response = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Studio-Local": "1" },
      body: JSON.stringify(input),
      signal,
    });
  } catch {
    throw new Error("Không kết nối được Studio. Kiểm tra terminal đang chạy phần mềm.");
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(typeof payload?.message === "string" ? payload.message : "Studio không nhận được kết quả từ Gemini.");
  }
  return payload;
}

export async function requestGeminiStoryboard(input: StoryboardRequest, signal: AbortSignal) {
  const payload = await requestGemini("/api/gemini/storyboard", input, signal);
  if (!Array.isArray(payload?.scenes) || typeof payload.model !== "string") {
    throw new Error("Studio không đọc được kịch bản Gemini. Hãy thử lại.");
  }
  return payload as { model: string; scenes: StoryboardDraft[] };
}

export async function requestGeminiScenePrompt(input: ScenePromptRequest, signal: AbortSignal) {
  const payload = await requestGemini("/api/gemini/storyboard?mode=scene-prompt", input, signal);
  if (typeof payload?.promptEn !== "string" || !payload.promptEn.trim() || typeof payload?.promptVi !== "string" || !payload.promptVi.trim()) {
    throw new Error("Studio không đọc được prompt tiếng Anh từ Gemini. Hãy thử lại.");
  }
  return { promptEn: payload.promptEn as string, promptVi: payload.promptVi as string };
}
