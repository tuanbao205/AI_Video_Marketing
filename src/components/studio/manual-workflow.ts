import type { Project, StoryboardScene } from "./types";

/** AI scenes retain translation-on-blur. Manual scenes must never send a
 * Gemini/OpenAI request unless the user explicitly clicks a translation action.
 */
export function shouldAutoTranslateScene(scene: { creationMode?: "manual" }, providerConfigured: boolean): boolean {
  return providerConfigured && scene.creationMode !== "manual";
}

export function nextManualSceneName(existingCount: number): string {
  return `Cảnh ${existingCount + 1}`;
}

/** Pure immutable update for adding a manual scene; no AI call or provider settings. */
export function appendManualScene(project: Project, scene: StoryboardScene): Project {
  return { ...project, scenes: [...project.scenes, scene], exportRun: null };
}
