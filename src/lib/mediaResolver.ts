import { doc, getDoc, updateDoc } from 'firebase/firestore';
import { db } from './firebase';

const FSMEDIA_PREFIX = 'fsmedia://';

const resolvedMediaCache = new Map<string, string>();
const inFlightResolutions = new Map<string, Promise<string>>();

export function isFsMediaUrl(url?: string | null): boolean {
  return Boolean(url && url.startsWith(FSMEDIA_PREFIX));
}

export function extractFsMediaId(url?: string | null): string | null {
  if (!url || !url.startsWith(FSMEDIA_PREFIX)) return null;
  const id = url.slice(FSMEDIA_PREFIX.length).trim();
  return id || null;
}

export function cacheResolvedMedia(url: string, dataUrl: string): void {
  if (url && dataUrl) {
    resolvedMediaCache.set(url, dataUrl);
  }
}

export function getCachedMediaUrl(url?: string | null): string | null {
  if (!url) return null;
  if (!isFsMediaUrl(url)) return url;
  return resolvedMediaCache.get(url) || null;
}

export async function resolveFamilyMediaUrl(url?: string | null): Promise<string> {
  if (!url) return '';
  if (!isFsMediaUrl(url)) return url;

  const cached = resolvedMediaCache.get(url);
  if (cached) return cached;

  const mediaId = extractFsMediaId(url);
  if (!mediaId) return '';

  const pending = inFlightResolutions.get(mediaId);
  if (pending) return pending;

  const promise = (async () => {
    try {
      const snap = await getDoc(doc(db, 'mediaAssets', mediaId));
      if (snap.exists()) {
        const data = snap.data() as { dataUrl?: string };
        if (data?.dataUrl) {
          resolvedMediaCache.set(url, data.dataUrl);
          return data.dataUrl;
        }
      }
      return '';
    } catch {
      return '';
    } finally {
      inFlightResolutions.delete(mediaId);
    }
  })();

  inFlightResolutions.set(mediaId, promise);
  return promise;
}

export async function markFsMediaPublic(
  urls: Array<string | undefined | null>,
  isPublic = true
): Promise<void> {
  const uniqueIds = Array.from(
    new Set(urls.map((u) => extractFsMediaId(u)).filter((id): id is string => Boolean(id)))
  );
  if (uniqueIds.length === 0) return;

  await Promise.allSettled(
    uniqueIds.map((mediaId) =>
      updateDoc(doc(db, 'mediaAssets', mediaId), { isPublic })
    )
  );
}

function dataUrlToBlob(dataUrl: string): Blob | null {
  try {
    const parts = dataUrl.split(',');
    if (parts.length !== 2) return null;
    const mimeMatch = parts[0].match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
    const binary = atob(parts[1]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Blob([bytes], { type: mime });
  } catch {
    return null;
  }
}

export async function openOrDownloadFamilyMedia(
  url: string,
  filename: string,
  mode: 'open' | 'download' = 'download'
): Promise<void> {
  const resolved = await resolveFamilyMediaUrl(url);
  if (!resolved) {
    throw new Error('Não foi possível localizar o ficheiro.');
  }

  let href = resolved;
  let objectUrlToRevoke: string | null = null;

  if (resolved.startsWith('data:')) {
    const blob = dataUrlToBlob(resolved);
    if (blob) {
      objectUrlToRevoke = URL.createObjectURL(blob);
      href = objectUrlToRevoke;
    }
  } else if (resolved.startsWith('/') && typeof window !== 'undefined') {
    href = `${window.location.origin}${resolved}`;
  }

  const link = document.createElement('a');
  link.href = href;
  if (mode === 'download') {
    link.download = filename;
  } else {
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
  }
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  if (objectUrlToRevoke) {
    setTimeout(() => URL.revokeObjectURL(objectUrlToRevoke!), 60000);
  }
}

