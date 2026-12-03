export interface PromptApiImage {
  mimeType: "image/jpeg";
  data: string;
}

interface PromptApiInput {
  key: string;
  model: string;
  instructions: string;
  input: string;
  schema: object;
  images?: PromptApiImage[];
}

export interface PromptApi {
  defaultModel: string;
  modelId: RegExp;
  request: (input: PromptApiInput) => { url: string; headers: Record<string, string>; body: object };
  error: (status: number, payload: unknown) => PromptError;
  outputText: (payload: unknown) => string;
}

export class PromptError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
