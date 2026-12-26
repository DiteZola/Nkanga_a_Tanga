import { getApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  browserLocalPersistence,
  getAuth,
  GoogleAuthProvider,
  indexedDBLocalPersistence,
  setPersistence,
  type Auth,
} from 'firebase/auth';
import {
  CACHE_SIZE_UNLIMITED,
  doc,
  Firestore,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  persistentSingleTabManager,
  waitForPendingWrites,
} from 'firebase/firestore';

export const FIREBASE_WEB_CONFIG = {
  apiKey: 'AIzaSyAn1gIqLidDNK3GsVUU30KtCGdDoin_USI',
  authDomain: 'nkanga-a-tanga.firebaseapp.com',
  projectId: 'nkanga-a-tanga',
  storageBucket: 'nkanga-a-tanga.firebasestorage.app',
  messagingSenderId: '134267756245',
  appId: '1:134267756245:web:3c8e60b621cd2f3a0f4c5c',
} as const;

const ACTIVE_FIREBASE_PROJECT_KEY = 'nkanga_active_firebase_project_v1';
const META_SYNC_KEY = 'nkanga_offline_v1:last_synced_at';

function estimateLocalStorageChars(): number {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return 0;
  let total = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      const v = localStorage.getItem(k);
      total += k.length + (v ? v.length : 0);
    }
  } catch {
    return 0;
  }
  return total;
}

/**
 * Reclaim localStorage synchronously BEFORE initializeFirestore() runs.
 * Firestore's persistentMultipleTabManager stores active query targets in localStorage
 * and throws INTERNAL ASSERTION FAILED (ID: b815) if localStorage hits QuotaExceededError.
 */
function reclaimLocalStorageForFirestore(currentProjectId: string) {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined' || !currentProjectId) {
    return;
  }
  try {
    const previousProjectId = localStorage.getItem(ACTIVE_FIREBASE_PROJECT_KEY);
    const projectSwitched = Boolean(previousProjectId && previousProjectId !== currentProjectId);

    const keysToRemove: string[] = [];
    const firestoreClientKeys: string[] = [];

    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;

      // Always remove legacy snapshot blobs (now stored in IndexedDB)
      if (k.startsWith('nkanga_offline_v1:') && k !== META_SYNC_KEY) {
        keysToRemove.push(k);
        continue;
      }

      if (k.startsWith('firestore_clients_') || k.startsWith('firestore_online_state_')) {
        firestoreClientKeys.push(k);
      }

      if (projectSwitched) {
        if (
          k.startsWith('nkanga_cached_account_v1:') ||
          k.startsWith('nkanga_cached_account_email_v1:') ||
          k === 'nkanga_offline_session_v1' ||
          k === 'nkanga_offline_replay_v1' ||
          k === 'nkanga_sync_queue_v1' ||
          k === 'nkanga_username_email_cache_v1'
        ) {
          keysToRemove.push(k);
        }
      }
    }

    for (const k of keysToRemove) {
      localStorage.removeItem(k);
    }

    // If localStorage is still above ~800K chars (~1.6MB UTF-16), prune bloated caches safely
    if (estimateLocalStorageChars() > 800_000) {
      const pruneCandidates = [
        'nkanga_known_persons_v1',
        'nkanga_known_family_names_v1',
        'nkanga_known_villages_v1',
        'nkanga_sync_queue_v1',
      ];
      for (const k of pruneCandidates) {
        localStorage.removeItem(k);
      }
    }

    // If localStorage is STILL bloated (> 1.2M chars), prune stale Firestore multi-tab coordination entries
    if (estimateLocalStorageChars() > 1_200_000) {
      for (const fk of firestoreClientKeys) {
        localStorage.removeItem(fk);
      }
    }

    localStorage.setItem(ACTIVE_FIREBASE_PROJECT_KEY, currentProjectId);
  } catch {
    // Ignore storage access errors
  }
}

reclaimLocalStorageForFirestore(FIREBASE_WEB_CONFIG.projectId);

const globalScope = globalThis as typeof globalThis & {
  __nkangaFirebaseApp__?: FirebaseApp;
  __nkangaFirestoreDb__?: Firestore;
  __nkangaFirebaseAuth__?: Auth;
};

const app =
  globalScope.__nkangaFirebaseApp__ ||
  (getApps().length > 0 ? getApp() : initializeApp(FIREBASE_WEB_CONFIG));
globalScope.__nkangaFirebaseApp__ = app;

function createFirestoreClient(): Firestore {
  if (globalScope.__nkangaFirestoreDb__) {
    return globalScope.__nkangaFirestoreDb__;
  }
  const browserTransportOptions =
    typeof window !== 'undefined'
      ? {
          // Use streaming WebChannel when supported and automatically fall back to long polling behind buffering proxies
          experimentalAutoDetectLongPolling: true,
          experimentalLongPollingOptions: { timeoutSeconds: 15 },
        }
      : {};
  try {
    return initializeFirestore(app, {
      ignoreUndefinedProperties: true,
      ...browserTransportOptions,
      localCache: persistentLocalCache({
        cacheSizeBytes: CACHE_SIZE_UNLIMITED,
        tabManager: persistentMultipleTabManager(),
      }),
    });
  } catch (multiTabError) {
    console.warn('Firestore multi-tab cache indisponível — a usar modo de separador único:', multiTabError);
    try {
      return initializeFirestore(app, {
        ignoreUndefinedProperties: true,
        ...browserTransportOptions,
        localCache: persistentLocalCache({
          cacheSizeBytes: CACHE_SIZE_UNLIMITED,
          tabManager: persistentSingleTabManager({ forceOwnership: false }),
        }),
      });
    } catch (singleTabError) {
      console.warn('Firestore cache persistente indisponível — a usar instância padrão:', singleTabError);
      return getFirestore(app);
    }
  }
}

export const db = createFirestoreClient();
globalScope.__nkangaFirestoreDb__ = db;

export const auth = globalScope.__nkangaFirebaseAuth__ || getAuth(app);
globalScope.__nkangaFirebaseAuth__ = auth;
export const authPersistenceReady: Promise<void> =
  typeof window === 'undefined'
    ? Promise.resolve()
    : setPersistence(auth, indexedDBLocalPersistence)
        .catch(() => setPersistence(auth, browserLocalPersistence))
        .catch(() => undefined);

export async function ensureFreshAuthToken(forceRefresh = false): Promise<string | null> {
  try {
    await authPersistenceReady;
    if (typeof auth.authStateReady === 'function') {
      await auth.authStateReady();
    }
    const user = auth.currentUser;
    if (!user) return null;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return await user.getIdToken(false).catch(() => null);
    }
    return await user.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

export const googleProvider = new GoogleAuthProvider();
googleProvider.setCustomParameters({ prompt: 'select_account' });
export { waitForPendingWrites };

export const BOOTSTRAPPED_ADMIN_EMAIL = 'ngongamanuel@gmail.com';

export function isPermissionDeniedError(err: unknown): boolean {
  if (!err) return false;
  const code = (err as { code?: string })?.code || '';
  if (code === 'permission-denied' || code === 'PERMISSION_DENIED') return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /permission[-_\s]?denied|missing or insufficient permissions/i.test(msg);
}

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

export async function testConnection(): Promise<boolean> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return false;
  }
  try {
    await authPersistenceReady;
    if (typeof auth.authStateReady === 'function') {
      await auth.authStateReady();
    }
    // firestore.rules requires an authenticated session for /test/connection
    if (!auth.currentUser) {
      return true;
    }
    let timerId: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        getDocFromServer(doc(db, 'test', 'connection')),
        new Promise<never>((_, reject) => {
          timerId = setTimeout(() => reject(new Error('deadline-exceeded')), 6000);
        }),
      ]);
      return true;
    } finally {
      if (timerId) clearTimeout(timerId);
    }
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    const code = (error as { code?: string })?.code || '';
    if (
      code === 'unavailable' ||
      code === 'deadline-exceeded' ||
      /the client is offline|unavailable|deadline-exceeded|could not reach cloud firestore/i.test(msg)
    ) {
      console.warn('Cliente offline — a usar persistência local do Firestore.');
      return false;
    }
    return true;
  }
}

if (typeof window !== 'undefined') {
  void testConnection();
}
