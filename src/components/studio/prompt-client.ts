import { promptProviders } from "../../lib/ai/catalog";
import type { PromptProvider } from "../../lib/ai/catalog";
import type { ScenePromptRequest, StoryboardDraft, StoryboardRequest, VisionImage, VisionDescription } from "./types";

async function requestPrompt(provider: PromptProvider, input: unknown, signal: AbortSignal, mode?: "scene-prompt" | "vision" | "translate-prompt" | "translate-lines" | "draft-only") {
  const params = new URLSearchParams({ provider });
  if (mode) params.set("mode", mode);
  let response: Response;
  try {
    response = await fetch("/api/ai/storyboard?" + params, {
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
    throw new Error(typeof payload?.message === "string" ? payload.message : `Studio không nhận được kết quả từ ${promptProviders[provider].label}.`);
  }
  return payload;
}

export async function requestStoryboard(provider: PromptProvider, input: StoryboardRequest, signal: AbortSignal) {
  const payload = await requestPrompt(provider, input, signal);
  if (!Array.isArray(payload?.scenes) || typeof payload.model !== "string") {
    throw new Error(`Studio không đọc được kịch bản từ ${promptProviders[provider].label}. Hãy thử lại.`);
  }
  return payload as { model: string; scenes: StoryboardDraft[] };
}


/** Generate only the English storyboard; translate separately and checkpoint every finished scene. */
export async function requestStoryboardDraft(provider: PromptProvider, input: StoryboardRequest, signal: AbortSignal) {
  const payload = await requestPrompt(provider, input, signal, "draft-only");
  if (!Array.isArray(payload?.scenes) || typeof payload.model !== "string" ||
    payload.scenes.some((scene: StoryboardDraft) => !scene || typeof scene.promptEn !== "string" || !scene.promptEn.trim() || scene.promptVi !== "")) {
    throw new Error(`Studio không đọc được bản nháp kịch bản từ ${promptProviders[provider].label}. Hãy thử lại.`);
  }
  return payload as { model: string; scenes: StoryboardDraft[] };
}

export async function requestScenePrompt(provider: PromptProvider, input: ScenePromptRequest, signal: AbortSignal) {
  const payload = await requestPrompt(provider, input, signal, "scene-prompt");
  if (typeof payload?.promptEn !== "string" || !payload.promptEn.trim() || typeof payload?.promptVi !== "string" || !payload.promptVi.trim()) {
    throw new Error(`Studio không đọc được prompt tiếng Anh từ ${promptProviders[provider].label}. Hãy thử lại.`);
  }
  return { promptEn: payload.promptEn as string, promptVi: payload.promptVi as string };
}

export async function requestVietnameseTranslation(provider: PromptProvider, promptEn: string, signal: AbortSignal) {
  const payload = await requestPrompt(provider, { promptEn }, signal, "translate-prompt");
  if (typeof payload?.promptVi !== "string" || !payload.promptVi.trim()) {
    throw new Error("Studio chưa nhận được bản dịch tiếng Việt đầy đủ. Hãy thử lại.");
  }
  return payload.promptVi as string;
}

/** Retry a timed-out scene using up to two English lines at a time. */
export async function requestVietnameseLines(provider: PromptProvider, lines: string[], signal: AbortSignal) {
  if (!lines.length || lines.length > 2) throw new Error("Chỉ dịch tối đa hai dòng mỗi lượt.");
  const payload = await requestPrompt(provider, { lines }, signal, "translate-lines");
  if (!Array.isArray(payload?.lines) || payload.lines.length !== lines.length ||
    payload.lines.some((line: unknown) => typeof line !== "string" || !line.trim())) {
    throw new Error("Studio chưa nhận được đủ bản dịch từng dòng. Hãy thử lại.");
  }
  return payload.lines as string[];
}

// Called once per small batch. Images are never persisted in localStorage.
export async function requestVision(provider: PromptProvider, images: VisionImage[], signal: AbortSignal) {
  const payload = await requestPrompt(provider, { images }, signal, "vision");
  if (!Array.isArray(payload?.images) || typeof payload?.model !== "string") {
    throw new Error(`Studio chưa phân tích được ảnh bằng ${promptProviders[provider].label}. Hãy thử lại.`);
  }
  return payload as { model: string; images: VisionDescription[] };
}
