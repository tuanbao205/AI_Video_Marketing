import { object, PromptError } from "../ai/provider";
import type { PromptApi } from "../ai/provider";

export const gemini: PromptApi = {
  defaultModel: "gemini-3.5-flash-lite",
  modelId: /^gemini-[a-z0-9][a-z0-9.-]{0,89}$/i,
  request({ key, model, instructions, input, schema, images }) {
    return {
      url: "https://generativelanguage.googleapis.com/v1beta/models/" + model + ":generateContent",
      headers: { "x-goog-api-key": key },
      body: {
        systemInstruction: { parts: [{ text: instructions }] },
        contents: [{ role: "user", parts: [
          { text: input },
          ...(images ?? []).map((image) => ({ inlineData: { mimeType: image.mimeType, data: image.data } })),
        ] }],
        generationConfig: { responseMimeType: "application/json", responseJsonSchema: schema, maxOutputTokens: 16384 },
      },
    };
  },
  error(status, payload) {
    const error = object(object(payload)?.error);
    const details = error?.details;
    const keyInvalid = Array.isArray(details) && details.some((item) => object(item)?.reason === "API_KEY_INVALID");
    if (keyInvalid || status === 401 || status === 403) {
      return new PromptError("Gemini từ chối API key. Kiểm tra khóa và quyền truy cập trong Google AI Studio.", 502);
    }
    if (status === 404) {
      return new PromptError("Model Gemini chưa khả dụng cho khóa này. Kiểm tra GEMINI_MODEL trong frontend/.env.local.", 502);
    }
    if (status === 429) {
      return new PromptError("Đã chạm giới hạn sử dụng Gemini. Kiểm tra hạn mức của dự án hoặc thử lại sau.", 429);
    }
    if (status >= 500) return new PromptError("Gemini tạm thời không phản hồi. Hãy thử lại sau.", 503);
    if (error?.status === "FAILED_PRECONDITION") {
      return new PromptError("Gemini chưa khả dụng với cấu hình hiện tại. Kiểm tra dự án và gói sử dụng trong Google AI Studio.", 502);
    }
    return new PromptError("Gemini không xử lý được yêu cầu tạo kịch bản. Kiểm tra model trong frontend/.env.local.", 502);
  },
  outputText(payload) {
    const response = object(payload);
    const candidates = response?.candidates;
    const candidate = Array.isArray(candidates) ? object(candidates[0]) : undefined;
    if (object(response?.promptFeedback)?.blockReason || candidate?.finishReason === "SAFETY") {
      throw new PromptError("Gemini không thể tạo kịch bản từ ý tưởng này. Hãy chỉnh lại nội dung và thử lại.", 422);
    }
    if (candidate?.finishReason === "MAX_TOKENS") {
      throw new PromptError("Gemini trả về kịch bản chưa hoàn chỉnh. Hãy rút gọn ý tưởng rồi thử lại.", 502);
    }
    const parts = object(candidate?.content)?.parts;
    if (!Array.isArray(parts)) return "";
    return parts.map((value) => {
      const part = object(value);
      return !part?.thought && typeof part?.text === "string" ? part.text : "";
    }).join("");
  },
};
