/**
 * A storyboard uses all uploaded media by default. An explicit @mention list is
 * an intentional subset. The primary media is processed first but does not
 * silently exclude the rest of the uploads.
 */
export function selectStoryboardReferences<T extends { id: string; alias: string }>(
  media: readonly T[], mentions: ReadonlySet<string>, mainMediaId: string | null,
): T[] {
  const selected = media.filter((asset) => mentions.has(asset.alias.toLowerCase()));
  if (selected.length) return selected;
  const primary = media.find((asset) => asset.id === mainMediaId);
  return primary ? [primary, ...media.filter((asset) => asset.id !== primary.id)] : [...media];
}
