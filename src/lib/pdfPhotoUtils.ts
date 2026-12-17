export interface PdfPhotoInput {
  url: string;
  caption?: string;
  sourceLabel?: string;
  date?: string;
}

/**
 * Normalizes a photo URL or fsmedia:// asset URI into a canonical deduplication key.
 * Preserves full uniqueness for data URLs and storage IDs while normalizing whitespace
 * and protocol/hostname case for HTTP(S) URLs.
 */
export function normalizePhotoUrlKey(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('fsmedia://')) {
    return trimmed;
  }
  if (trimmed.startsWith('data:')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    return `${parsed.protocol.toLowerCase()}//${parsed.host.toLowerCase()}${parsed.pathname}${parsed.search}`;
  } catch {
    return trimmed;
  }
}

/**
 * Claims only photos whose normalized URL has not yet been seen in `seenKeys`.
 * Mutates `seenKeys` in place so sequential sections across an entire PDF never repeat a photo.
 */
export function claimUniquePhotos<T extends { url: string }>(
  items: readonly T[],
  seenKeys: Set<string>
): T[] {
  const result: T[] = [];
  for (const item of items) {
    const key = normalizePhotoUrlKey(item?.url || '');
    if (!key || seenKeys.has(key)) continue;
    seenKeys.add(key);
    result.push(item);
  }
  return result;
}

/**
 * Returns a deduplicated list of photo objects preserving first occurrence order.
 */
export function deduplicatePhotos<T extends { url: string }>(items: readonly T[]): T[] {
  return claimUniquePhotos(items, new Set<string>());
}
