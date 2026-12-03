import { handleStoryboardRequest } from "../../../../lib/ai/storyboard";

export const runtime = "nodejs";

export function POST(request: Request) {
  return handleStoryboardRequest(request, "gemini");
}
