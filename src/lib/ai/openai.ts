import { object, PromptError } from "./provider";
import type { PromptApi } from "./provider";

export const openai: PromptApi = {
  defaultModel: "gpt-5.4-mini",
  modelId: /^[a-z0-9][a-z0-9._:-]{0,119}$/i,
  request({ key, model, instructions, input, schema, images }) {
    return {
      url: "https://api.openai.com/v1/responses",
      headers: { Authorization: "Bearer " + key },
      body: {
        model, instructions,
        input: images?.length ? [{ role: "user", content: [
          { type: "input_text", text: input },
          ...images.map((image) => ({ type: "input_image", image_url: `data:${image.mimeType};base64,${image.data}` })),
        ] }] : input,
        store: false, max_output_tokens: 16384,
        text: { format: { type: "json_schema", name: "studio_shots", strict: true, schema } },
      },
    };
  },
  error(status, payload) {
    const code = object(object(payload)?.error)?.code;
    if (status === 401 || code === "invalid_api_key") {
      return new PromptError("OpenAI từ chối API key. Kiểm tra OPENAI_API_KEY trong frontend/.env.local.", 502);
    }
    if (status === 404 || code === "model_not_found") {
      return new PromptError("Tài khoản OpenAI chưa dùng được model này. Kiểm tra OPENAI_MODEL và quyền truy cập model.", 502);
    }
    if (status === 403) {
      return new PromptError("API key OpenAI chưa có quyền tạo phản hồi. Kiểm tra quyền của khóa trên OpenAI Platform.", 502);
    }
    if (status === 429) {
      return code === "insufficient_quota"
        ? new PromptError("API OpenAI đã hết hạn mức. Kiểm tra Billing trên OpenAI Platform.", 429)
        : new PromptError("Đã chạm giới hạn lượt gọi API OpenAI. Hãy thử lại sau.", 429);
    }
    if (status >= 500) return new PromptError("ChatGPT tạm thời không phản hồi. Hãy thử lại sau.", 503);
    return new PromptError("ChatGPT không xử lý được yêu cầu. Kiểm tra OPENAI_MODEL trong frontend/.env.local.", 502);
  },
  outputText(payload) {
    const response = object(payload);
    const reason = object(response?.incomplete_details)?.reason;
    const output = response?.output;
    const parts = Array.isArray(output) ? output.flatMap((value) => {
      const item = object(value);
      return item?.type === "message" && item.role === "assistant" && Array.isArray(item.content) ? item.content.map(object) : [];
    }) : [];
    if (parts.some((part) => part?.type === "refusal") || reason === "content_filter") {
      throw new PromptError("ChatGPT không thể tạo nội dung từ ý tưởng này. Hãy chỉnh lại nội dung và thử lại.", 422);
    }
    if (response?.status === "incomplete") {
      throw new PromptError("ChatGPT trả về nội dung chưa hoàn chỉnh. Hãy rút gọn ý tưởng rồi thử lại.", 502);
    }
    if (response?.status !== "completed") {
      throw new PromptError("ChatGPT chưa tạo được nội dung. Hãy thử lại.", 502);
    }
    return parts.map((part) => part?.type === "output_text" && typeof part.text === "string" ? part.text : "").join("");
  },
};
