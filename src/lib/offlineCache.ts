const CACHE_PREFIX = 'nkanga_offline_v1:';
const META_SYNC_KEY = `${CACHE_PREFIX}last_synced_at`;

function isFirestoreTimestampLike(val: unknown): boolean {
  return Boolean(
    val &&
      typeof val === 'object' &&
      ('seconds' in (val as Record<string, unknown>) ||
        'toDate' in (val as Record<string, unknown>))
  );
}

function serializeValue(val: unknown, depth = 0): unknown {
  if (depth > 6 || val === null || val === undefined) return val;
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return val;
  }
  if (Array.isArray(val)) {
    return val.map((item) => serializeValue(item, depth + 1));
  }
  if (typeof val === 'object') {
    if (isFirestoreTimestampLike(val)) {
      const obj = val as { seconds?: unknown; nanoseconds?: unknown };
      if (typeof obj.seconds === 'number') {
        return { seconds: obj.seconds, nanoseconds: typeof obj.nanoseconds === 'number' ? obj.nanoseconds : 0 };
      }
      return undefined;
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      const serialized = serializeValue(v, depth + 1);
      if (serialized !== undefined) {
        out[k] = serialized;
      }
    }
    return out;
  }
  return undefined;
}

export function readOfflineSnapshot<T>(key: string): T | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(`${CACHE_PREFIX}${key}`);
    if (!raw) return null;
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function writeOfflineSnapshot<T>(key: string, data: T): void {
  if (typeof window === 'undefined') return;
  try {
    const clean = serializeValue(data);
    localStorage.setItem(`${CACHE_PREFIX}${key}`, JSON.stringify(clean));
  } catch {
    // Ignore localStorage quota limits cleanly
  }
}

export function readLastSyncedTimestamp(): number | null {
  if (typeof window === 'undefined') return null;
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
  if (typeof window !== 'undefined') {
    try {
      localStorage.setItem(META_SYNC_KEY, String(now));
    } catch {
      // Ignore
    }
  }
  return now;
}
