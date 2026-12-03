import type { MediaAsset, Project, StoryboardScene } from "./types";

/**
 * Automatically include the user's uploaded images and videos on every Muse
 * generation. Clips downloaded from earlier Muse jobs are outputs, not new
 * references; include those only when the scene explicitly references them.
 * Preserve project order and avoid duplicate media IDs.
 */
export function museReferencesForScene(
  project: Pick<Project, "media">,
  scene: Pick<StoryboardScene, "source" | "references">,
): MediaAsset[] {
  const selected = new Set(scene.references.map(({ mediaId }) => mediaId));
  const seen = new Set<string>();
  return project.media.filter(({ id }) => {
    if (seen.has(id)) return false;
    seen.add(id);
    return selected.has(id) || !id.startsWith("muse-");
  });
}
