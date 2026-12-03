import type { AspectRatio, MediaAsset } from "../../components/studio/types";

export function composeMusePrompt(
  direction: string, aspectRatio: AspectRatio, seconds: number, referenceKinds: MediaAsset["kind"][], clipInstructions = "",
) {
  if (!direction.trim()) return "";
  return [
    "Generate one downloadable video clip in " + aspectRatio + " aspect ratio now. Aim for " + seconds + " seconds and use the closest supported duration if needed.",
    direction.trim(),
    clipInstructions,
    referenceKinds.length ? "Use the attached files as references for this shot." : "",
    referenceKinds.includes("video") ? "If a reference video appears as a -frame image, treat it as a still from that video." : "",
    "Proceed with video generation without asking for creative preferences.",
  ].filter(Boolean).join("\n\n");
}

export function confirmMusePrompt(prompt: string) {
  return [
    "Yes, proceed with video generation now for this shot. Keep any references already attached to it. Use the supported duration you offered, or the closest supported option if there are several. Treat the original target below as a guide for editing. If you offered creative options, choose the one that best matches the scene direction.",
    prompt,
  ].join("\n\n");
}
