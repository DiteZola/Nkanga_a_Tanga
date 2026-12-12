import { initializeApp } from 'firebase/app';
import {
  browserLocalPersistence,
  getAuth,
  GoogleAuthProvider,
  indexedDBLocalPersistence,
  setPersistence,
} from 'firebase/auth';
import {
  doc,
  Firestore,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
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

function clearStaleCachesOnProjectSwitch(currentProjectId: string) {
  if (typeof window === 'undefined' || !currentProjectId) return;
  try {
    const previousProjectId = localStorage.getItem(ACTIVE_FIREBASE_PROJECT_KEY);
    if (previousProjectId === currentProjectId) return;

    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (!k) continue;
      if (
        k.startsWith('nkanga_offline_v1:') ||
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
    for (const k of keysToRemove) {
      localStorage.removeItem(k);
    }
    localStorage.setItem(ACTIVE_FIREBASE_PROJECT_KEY, currentProjectId);
  } catch {
    // Ignore storage access errors
  }
}

clearStaleCachesOnProjectSwitch(FIREBASE_WEB_CONFIG.projectId);

const app = initializeApp(FIREBASE_WEB_CONFIG);

function createFirestoreClient(): Firestore {
  try {
    return initializeFirestore(app, {
      localCache: persistentLocalCache({
        tabManager: persistentMultipleTabManager(),
      }),
    });
  } catch {
    return getFirestore(app);
  }
}

export const db = createFirestoreClient();
export const auth = getAuth(app);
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
    await getDocFromServer(doc(db, 'test', 'connection'));
    return true;
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes('the client is offline') ||
        error.message.includes('unavailable'))
    ) {
      console.warn('Cliente offline — a usar persistência local do Firestore.');
      return false;
    }
    return true;
  }
}

void testConnection();
