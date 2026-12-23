const CACHE_PREFIX = 'nkanga_offline_v1:';
const META_SYNC_KEY = `${CACHE_PREFIX}last_synced_at`;
const IDB_NAME = 'nkanga_offline_idb_v1';
const IDB_VERSION = 1;
export const SNAPSHOT_STORE = 'snapshots';
export const REPLAY_STORE = 'replayQueue';

const snapshotMemoryMap = new Map<string, unknown>();
let idbPromise: Promise<IDBDatabase | null> | null = null;
let hydratedOnce = false;
let hydrationPromise: Promise<void> | null = null;
let snapshotWriteChain: Promise<void> = Promise.resolve();

function isFirestoreTimestampLike(val: unknown): boolean {
  return Boolean(
    val &&
      typeof val === 'object' &&
      ('seconds' in (val as Record<string, unknown>) ||
        'toDate' in (val as Record<string, unknown>))
  );
}

export function serializeOfflineValue(val: unknown, depth = 0): unknown {
  if (depth > 6 || val === null || val === undefined) return val;
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return val;
  }
  if (Array.isArray(val)) {
    return val.map((item) => serializeOfflineValue(item, depth + 1));
  }
  if (typeof val === 'object') {
    if (isFirestoreTimestampLike(val)) {
      const obj = val as { seconds?: unknown; nanoseconds?: unknown };
      if (typeof obj.seconds === 'number') {
        return {
          seconds: obj.seconds,
          nanoseconds: typeof obj.nanoseconds === 'number' ? obj.nanoseconds : 0,
        };
      }
      return undefined;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      const serialized = serializeOfflineValue(v, depth + 1);
      if (serialized !== undefined) {
        out[k] = serialized;
      }
    }
    return out;
  }
  return undefined;
}

export function resetOfflineIDBHandle(): void {
  idbPromise = null;
}

export function openOfflineIDB(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (idbPromise) return idbPromise;

  idbPromise = new Promise((resolve) => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(SNAPSHOT_STORE)) {
          db.createObjectStore(SNAPSHOT_STORE, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(REPLAY_STORE)) {
          db.createObjectStore(REPLAY_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onclose = () => {
          idbPromise = null;
        };
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // Ignore
          }
          idbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        idbPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        resolve(null);
      };
    } catch {
      idbPromise = null;
      resolve(null);
    }
  });
  return idbPromise;
}

let storagePersistRequested = false;
export function requestPersistentOfflineStorage(): void {
  if (storagePersistRequested || typeof navigator === 'undefined') return;
  storagePersistRequested = true;
  try {
    if (navigator.storage && typeof navigator.storage.persist === 'function') {
      void navigator.storage.persist().catch(() => false);
    }
  } catch {
    // Ignore unsupported browsers
  }
}

export function purgeLegacySnapshotLocalStorage(): number {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return 0;
  let removed = 0;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (k.startsWith(CACHE_PREFIX) && k !== META_SYNC_KEY) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      localStorage.removeItem(k);
      removed += 1;
    }
  } catch {
    // Ignore storage errors
  }
  return removed;
}

export async function hydrateOfflineCacheFromIDB(): Promise<void> {
  if (hydratedOnce) return;
  if (hydrationPromise) return hydrationPromise;

  hydrationPromise = (async () => {
    requestPersistentOfflineStorage();
    purgeLegacySnapshotLocalStorage();
    const db = await openOfflineIDB();
    if (!db) {
      hydratedOnce = true;
      return;
    }
    try {
      const rows = await new Promise<Array<{ key: string; value: unknown }>>((resolve) => {
        const tx = db.transaction(SNAPSHOT_STORE, 'readonly');
        const store = tx.objectStore(SNAPSHOT_STORE);
        const req = store.getAll();
        req.onsuccess = () =>
          resolve(
            Array.isArray(req.result)
              ? (req.result as Array<{ key: string; value: unknown }>)
              : []
          );
        req.onerror = () => resolve([]);
      });

      for (const row of rows) {
        if (row && typeof row.key === 'string' && !snapshotMemoryMap.has(row.key)) {
          snapshotMemoryMap.set(row.key, row.value);
        }
      }
      hydratedOnce = true;
      if (typeof window !== 'undefined' && rows.length > 0) {
        window.dispatchEvent(
          new CustomEvent('nkanga-offline-cache-updated', {
            detail: { key: '__all__' },
          })
        );
      }
    } catch {
      resetOfflineIDBHandle();
      hydratedOnce = true;
    }
  })();

  return hydrationPromise;
}

export function readOfflineSnapshot<T>(key: string): T | null {
  if (snapshotMemoryMap.has(key)) {
    return snapshotMemoryMap.get(key) as T;
  }
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    try {
      const raw = localStorage.getItem(`${CACHE_PREFIX}${key}`);
      if (raw) {
        const parsed = JSON.parse(raw) as T;
        snapshotMemoryMap.set(key, parsed);
        localStorage.removeItem(`${CACHE_PREFIX}${key}`);
        return parsed;
      }
    } catch {
      // Ignore
    }
  }
  return null;
}

async function putSnapshotRecord(key: string, clean: unknown, retry = true): Promise<void> {
  const db = await openOfflineIDB();
  if (!db) return;
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(SNAPSHOT_STORE, 'readwrite');
      tx.objectStore(SNAPSHOT_STORE).put({
        key,
        value: clean,
        updatedAt: Date.now(),
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IDB snapshot write failed'));
      tx.onabort = () => reject(tx.error || new Error('IDB snapshot write aborted'));
    });
  } catch {
    resetOfflineIDBHandle();
    if (retry) {
      await putSnapshotRecord(key, clean, false);
    }
  }
}

export function writeOfflineSnapshot<T>(key: string, data: T): void {
  const clean = serializeOfflineValue(data);
  snapshotMemoryMap.set(key, clean);

  // Never store large collection snapshots in localStorage (reserve quota for Firestore & auth)
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(`${CACHE_PREFIX}${key}`);
    } catch {
      // Ignore
    }
  }

  snapshotWriteChain = snapshotWriteChain
    .catch(() => undefined)
    .then(() => putSnapshotRecord(key, clean, true));
}

export function flushOfflineSnapshotWrites(): Promise<void> {
  return snapshotWriteChain.catch(() => undefined);
}

export function clearInMemoryOfflineSnapshots(): void {
  snapshotMemoryMap.clear();
  hydratedOnce = false;
  hydrationPromise = null;
}

export function readLastSyncedTimestamp(): number | null {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(META_SYNC_KEY);
    if (!raw) return null;
    const num = Number(raw);
    return Number.isFinite(num) && num > 0 ? num : null;
  } catch {
    return null;
  }
}

export function recordLastSyncedNow(): number {
  const now = Date.now();
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(META_SYNC_KEY, String(now));
    } catch {
      // Ignore
    }
  }
  return now;
}
