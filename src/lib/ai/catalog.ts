export const promptProviders = {
  gemini: {
    label: "Gemini", keyEnv: "GEMINI_API_KEY", modelEnv: "GEMINI_MODEL",
    keyPage: "Google AI Studio", keyUrl: "https://aistudio.google.com/apikey",
  },
  openai: {
    label: "ChatGPT", keyEnv: "OPENAI_API_KEY", modelEnv: "OPENAI_MODEL",
    keyPage: "OpenAI Platform", keyUrl: "https://platform.openai.com/api-keys",
  },
} as const;

export type PromptProvider = keyof typeof promptProviders;
export type PromptProviderStatuses = Record<PromptProvider, { configured: boolean; model: string }>;

export const promptProviderIds = Object.keys(promptProviders) as PromptProvider[];

export function isPromptProvider(value: unknown): value is PromptProvider {
  return typeof value === "string" && Object.hasOwn(promptProviders, value);
}

export function getPromptProvider(value: unknown): PromptProvider {
  return isPromptProvider(value) ? value : "gemini";
}
