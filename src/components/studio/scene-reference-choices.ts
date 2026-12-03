/**
 * Preserve the user's @mention subset and let AI choose a small set per scene.
 * Older drafts (undefined) retain the prior all-assets behavior.
 */
export function sceneAssetsForDraft<T extends { alias: string }>(
  assets: readonly T[], referenceAliases: readonly string[] | undefined,
): T[] {
  if (referenceAliases === undefined) return [...assets];
  const selected = new Set(referenceAliases.map((alias) => alias.toLowerCase()));
  return assets.filter((asset) => selected.has(asset.alias.toLowerCase()));
}
