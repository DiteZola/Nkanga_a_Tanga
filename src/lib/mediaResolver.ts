import { doc, getDoc, updateDoc } from 'firebase/firestore';
import { auth, db, ensureFreshAuthToken, FIREBASE_WEB_CONFIG } from './firebase';

const FSMEDIA_PREFIX = 'fsmedia://';
const IDB_NAME = 'nkanga_offline_media_v1';
const IDB_STORE = 'assets';
const MEDIA_REST_TIMEOUT_MS = 12_000;
const MAX_BG_PREWARM_CONCURRENCY = 2;
const MAX_BG_PREWARM_PER_CALL = 12;

const resolvedMediaCache = new Map<string, string>();
const inFlightResolutions = new Map<string, Promise<string>>();

let activeBgFetches = 0;
const bgFetchWaiters: Array<() => void> = [];

async function withBgFetchSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activeBgFetches >= MAX_BG_PREWARM_CONCURRENCY) {
    await new Promise<void>((resolve) => {
      bgFetchWaiters.push(resolve);
    });
  }
  activeBgFetches += 1;
  try {
    return await task();
  } finally {
    activeBgFetches = Math.max(0, activeBgFetches - 1);
    const next = bgFetchWaiters.shift();
    if (next) next();
  }
}

function openMediaDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const database = req.result;
        if (!database.objectStoreNames.contains(IDB_STORE)) {
          database.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function readMediaFromIdb(key: string): Promise<string | null> {
  const database = await openMediaDb();
  if (!database) return null;
  return new Promise((resolve) => {
    try {
      const tx = database.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(key);
      req.onsuccess = () => {
        resolve(typeof req.result === 'string' ? req.result : null);
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function writeMediaToIdb(key: string, dataUrl: string): Promise<void> {
  const database = await openMediaDb();
  if (!database) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = database.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      store.put(dataUrl, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

/**
 * Fetches a mediaAsset document over the Firestore REST API (parallel HTTP/2)
 * so large base64 images never congest Firestore's single real-time Listen/channel stream
 * or trigger "Backend didn't respond within 10 seconds." during startup.
 */
async function fetchMediaDataUrlViaRest(
  mediaId: string
): Promise<{ dataUrl: string; terminal: boolean }> {
  if (typeof fetch !== 'function') {
    return { dataUrl: '', terminal: false };
  }

  const endpoint = `https://firestore.googleapis.com/v1/projects/${FIREBASE_WEB_CONFIG.projectId}/databases/(default)/documents/mediaAssets/${encodeURIComponent(mediaId)}`;
  const headers: Record<string, string> = {};

  if (auth.currentUser) {
    const token = await ensureFreshAuthToken(false);
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), MEDIA_REST_TIMEOUT_MS);
  try {
    const resp = await fetch(endpoint, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (resp.status === 404 || resp.status === 403 || resp.status === 401) {
      return { dataUrl: '', terminal: true };
    }
    if (!resp.ok) {
      return { dataUrl: '', terminal: false };
    }
    const json = (await resp.json()) as {
      fields?: { dataUrl?: { stringValue?: string } };
    };
    const dataUrl = json?.fields?.dataUrl?.stringValue || '';
    return { dataUrl, terminal: true };
  } catch {
    return { dataUrl: '', terminal: false };
  } finally {
    clearTimeout(timeoutId);
  }
}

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
    void writeMediaToIdb(url, dataUrl);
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
      // Check persistent IndexedDB cache first for instant offline-first rendering
      const idbHit = await readMediaFromIdb(url);
      if (idbHit) {
        resolvedMediaCache.set(url, idbHit);
        return idbHit;
      }

      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        return '';
      }

      // Primary: isolated Firestore REST request (does not stall real-time onSnapshot listeners)
      const restResult = await fetchMediaDataUrlViaRest(mediaId);
      if (restResult.dataUrl) {
        resolvedMediaCache.set(url, restResult.dataUrl);
        void writeMediaToIdb(url, restResult.dataUrl);
        return restResult.dataUrl;
      }
      if (restResult.terminal) {
        return '';
      }

      // Fallback: Firestore SDK getDoc only when REST transport was unavailable
      const snap = await getDoc(doc(db, 'mediaAssets', mediaId));
      if (snap.exists()) {
        const data = snap.data() as { dataUrl?: string };
        if (data?.dataUrl) {
          resolvedMediaCache.set(url, data.dataUrl);
          void writeMediaToIdb(url, data.dataUrl);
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

export async function prewarmFamilyMedia(
  urls: Array<string | undefined | null>
): Promise<void> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  const unique = Array.from(
    new Set(
      urls.filter(
        (u): u is string =>
          Boolean(u && isFsMediaUrl(u) && !resolvedMediaCache.has(u))
      )
    )
  ).slice(0, MAX_BG_PREWARM_PER_CALL);
  if (unique.length === 0) return;

  await Promise.allSettled(
    unique.map((u) => withBgFetchSlot(() => resolveFamilyMediaUrl(u)))
  );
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
    if (!/^data:(?:image\/(?:jpeg|jpg|png|webp|gif)|application\/pdf);base64,/i.test(resolved)) {
      throw new Error('Tipo de ficheiro não permitido por segurança.');
    }
    const blob = dataUrlToBlob(resolved);
    if (blob) {
      objectUrlToRevoke = URL.createObjectURL(blob);
      href = objectUrlToRevoke;
    }
  } else if (resolved.startsWith('/') && typeof window !== 'undefined') {
    href = `${window.location.origin}${resolved}`;
  } else if (!/^(https?:|blob:)/i.test(resolved) && !resolved.startsWith('./') && !resolved.startsWith('../')) {
    throw new Error('Endereço de ficheiro inválido ou inseguro.');
  }

  const safeFilename = (filename || 'ficheiro').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').slice(0, 120);
  const link = document.createElement('a');
  link.href = href;
  if (mode === 'download') {
    link.download = safeFilename;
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
