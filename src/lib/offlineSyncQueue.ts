import { useCallback, useEffect, useState } from 'react';
import {
  deleteDoc,
  deleteField,
  doc,
  onSnapshotsInSync,
  serverTimestamp,
  setDoc,
  updateDoc,
  waitForPendingWrites,
} from 'firebase/firestore';
import { auth, db } from './firebase';
import {
  readLastSyncedTimestamp,
  readOfflineSnapshot,
  recordLastSyncedNow,
  writeOfflineSnapshot,
} from './offlineCache';

export type SyncItemStatus = 'pending' | 'syncing' | 'synced' | 'error';

export interface SyncQueueItem {
  id: string;
  label: string;
  target: string;
  status: SyncItemStatus;
  createdAt: number;
  updatedAt: number;
  error?: string;
}

export interface OfflineReplayOperation {
  id: string;
  label: string;
  collectionName: string;
  docId: string;
  opType: 'set' | 'update' | 'delete';
  payload?: Record<string, unknown>;
  timestampFields?: string[];
  merge?: boolean;
  createdAt: number;
}

export interface SyncToastMessage {
  id: string;
  title: string;
  detail: string;
  variant: 'queued' | 'synced' | 'offline' | 'error';
  createdAt: number;
}

export interface SyncSnapshot {
  items: SyncQueueItem[];
  isOnline: boolean;
  syncState: 'idle' | 'syncing' | 'synced';
  lastSyncedAt: number | null;
  toast: SyncToastMessage | null;
  replayCount: number;
}

const STORAGE_KEY = 'nkanga_sync_queue_v1';
const REPLAY_STORAGE_KEY = 'nkanga_offline_replay_v1';
const MAX_STORED_ITEMS = 30;
const MAX_REPLAY_ITEMS = 80;

let queueItems: SyncQueueItem[] = loadStoredQueue();
let replayOps: OfflineReplayOperation[] = loadStoredReplayOps();
let isOnlineState = typeof navigator !== 'undefined' ? navigator.onLine : true;
let syncStateValue: 'idle' | 'syncing' | 'synced' = 'idle';
let lastSyncedAtValue: number | null = readLastSyncedTimestamp();
let activeToast: SyncToastMessage | null = null;
let toastClearTimer: ReturnType<typeof setTimeout> | null = null;
let syncResetTimer: ReturnType<typeof setTimeout> | null = null;
let initializedListeners = false;
let replayingInFlight = false;

const listeners = new Set<() => void>();

function loadStoredQueue(): SyncQueueItem[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, MAX_STORED_ITEMS);
  } catch {
    return [];
  }
}

function persistQueue() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(queueItems.slice(0, MAX_STORED_ITEMS)));
  } catch {
    // Ignore quota errors
  }
}

function loadStoredReplayOps(): OfflineReplayOperation[] {
  try {
    const raw = localStorage.getItem(REPLAY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, MAX_REPLAY_ITEMS);
  } catch {
    return [];
  }
}

function persistReplayOps() {
  try {
    localStorage.setItem(REPLAY_STORAGE_KEY, JSON.stringify(replayOps.slice(0, MAX_REPLAY_ITEMS)));
  } catch {
    // Ignore quota errors
  }
}

function notify() {
  for (const fn of listeners) {
    fn();
  }
}

export function applyOptimisticCollectionCache<T>(
  cacheKey: string,
  updater: (prev: T[]) => T[]
): T[] {
  const current = readOfflineSnapshot<T[]>(cacheKey) ?? [];
  const next = updater(Array.isArray(current) ? current : []);
  writeOfflineSnapshot(cacheKey, next);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('nkanga-offline-cache-updated', {
        detail: { key: cacheKey },
      })
    );
  }
  return next;
}

export function enqueueOfflineReplay(
  op: Omit<OfflineReplayOperation, 'id' | 'createdAt'>,
  options?: { silentToast?: boolean }
): string {
  ensureGlobalSyncListeners();
  const id = `rep_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const now = Date.now();
  const fullOp: OfflineReplayOperation = {
    ...op,
    id,
    createdAt: now,
  };
  replayOps = [...replayOps, fullOp].slice(-MAX_REPLAY_ITEMS);
  persistReplayOps();

  const syncItem: SyncQueueItem = {
    id,
    label: op.label,
    target: `${op.collectionName}/${op.docId}`,
    status: 'pending',
    createdAt: now,
    updatedAt: now,
  };
  queueItems = [syncItem, ...queueItems].slice(0, MAX_STORED_ITEMS);
  persistQueue();
  notify();

  if (!options?.silentToast) {
    emitSyncToast(
      'Guardado offline no dispositivo',
      `"${op.label}" será sincronizado automaticamente quando houver sessão online.`,
      'queued'
    );
  }
  return id;
}

function materializePayloadForReplay(op: OfflineReplayOperation): Record<string, unknown> {
  const base: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(op.payload || {})) {
    base[k] = v === '__deleteField__' ? deleteField() : v;
  }
  const tsFields = op.timestampFields || ['updatedAt'];
  for (const field of tsFields) {
    base[field] = serverTimestamp();
  }
  if (op.opType === 'set' && !('createdAt' in base) && op.collectionName !== 'memberContacts') {
    if (tsFields.includes('createdAt')) {
      base.createdAt = serverTimestamp();
    }
  }
  return base;
}

export async function replayOfflineMutationsNow(): Promise<number> {
  if (replayingInFlight || replayOps.length === 0) return 0;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 0;
  if (!auth.currentUser) return 0;

  replayingInFlight = true;
  syncStateValue = 'syncing';
  notify();

  let syncedCount = 0;
  let errorCount = 0;
  let lastErrorMsg = '';
  const remaining: OfflineReplayOperation[] = [];
  const currentUid = auth.currentUser.uid;

  for (const op of replayOps) {
    try {
      const targetRef = doc(db, `${op.collectionName}/${op.docId}`);
      if (op.opType === 'delete') {
        await deleteDoc(targetRef);
      } else {
        const data = materializePayloadForReplay(op);
        // Ensure actor/owner UID matches the live Firebase Auth UID on replay if an offline session was used
        if (op.collectionName === 'mediaAssets' && data.uploaderUid !== currentUid) {
          data.uploaderUid = currentUid;
        } else {
          for (const ownerField of [
            'createdBy',
            'authorUid',
            'recordedBy',
            'reportedByUid',
            'uploadedByUid',
            'markedByUid',
            'actorUid',
          ]) {
            if (ownerField in data && typeof data[ownerField] === 'string' && data[ownerField] !== currentUid) {
              data[ownerField] = currentUid;
            }
          }
        }
        if (op.opType === 'set') {
          if (op.merge) {
            await setDoc(targetRef, data, { merge: true });
          } else {
            await setDoc(targetRef, data);
          }
        } else {
          await updateDoc(targetRef, data);
        }
      }
      syncedCount += 1;
      updateItemStatus(op.id, 'synced');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code || '').toLowerCase()
          : '';
      const lower = msg.toLowerCase();
      if (
        code === 'unavailable' ||
        code === 'deadline-exceeded' ||
        code === 'aborted' ||
        code === 'resource-exhausted' ||
        lower.includes('offline') ||
        lower.includes('unavailable') ||
        lower.includes('network') ||
        lower.includes('failed to fetch')
      ) {
        remaining.push(op);
      } else {
        errorCount += 1;
        lastErrorMsg = msg;
        updateItemStatus(op.id, 'error', msg.slice(0, 160));
      }
    }
  }

  replayOps = remaining;
  persistReplayOps();
  replayingInFlight = false;

  if (errorCount > 0) {
    emitSyncToast(
      'Erro ao gravar no Firebase',
      /permission|insufficient/i.test(lastErrorMsg)
        ? `${errorCount} registo(s) recusado(s) pelas regras do Firebase (PERMISSION_DENIED). Verifique se o firestore.rules foi publicado no projeto.`
        : `${errorCount} registo(s) falharam ao sincronizar: ${lastErrorMsg.slice(0, 120)}`,
      'error',
      7000
    );
  }

  if (syncedCount > 0) {
    lastSyncedAtValue = recordLastSyncedNow();
    emitSyncToast(
      'Alterações offline sincronizadas',
      `${syncedCount} registo(s) guardado(s) offline foram enviados para o Firebase.`,
      'synced'
    );
  }
  syncStateValue = remaining.length === 0 ? 'synced' : 'idle';
  notify();
  return syncedCount;
}

export function emitSyncToast(
  title: string,
  detail: string,
  variant: SyncToastMessage['variant'],
  durationMs = 4500
): void {
  activeToast = {
    id: `toast_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    title,
    detail,
    variant,
    createdAt: Date.now(),
  };
  if (toastClearTimer) clearTimeout(toastClearTimer);
  toastClearTimer = setTimeout(() => {
    activeToast = null;
    notify();
  }, durationMs);
  notify();
}

export function dismissSyncToast(): void {
  if (toastClearTimer) clearTimeout(toastClearTimer);
  activeToast = null;
  notify();
}

function markAllPendingAsSyncedIfOnline() {
  const hasPending = queueItems.some((i) => i.status === 'pending' || i.status === 'syncing');
  const now = Date.now();
  lastSyncedAtValue = recordLastSyncedNow();
  if (hasPending && replayOps.length === 0) {
    queueItems = queueItems.map((item) =>
      item.status === 'pending' || item.status === 'syncing'
        ? { ...item, status: 'synced', updatedAt: now }
        : item
    );
    persistQueue();
    emitSyncToast(
      'Dados sincronizados',
      'As alterações guardadas offline foram enviadas para o servidor.',
      'synced'
    );
  }
  syncStateValue = 'synced';
  if (syncResetTimer) clearTimeout(syncResetTimer);
  syncResetTimer = setTimeout(() => {
    syncStateValue = 'idle';
    notify();
  }, 4000);
  notify();
}

export async function syncPendingWritesNow(): Promise<boolean> {
  const onlineNow = typeof navigator === 'undefined' ? true : navigator.onLine;
  isOnlineState = onlineNow;
  if (!onlineNow) {
    emitSyncToast(
      'Sem ligação à internet',
      'Os dados continuam guardados neste dispositivo e serão enviados assim que houver rede.',
      'offline'
    );
    notify();
    return false;
  }

  syncStateValue = 'syncing';
  notify();

  try {
    if (auth.currentUser && replayOps.length > 0) {
      await replayOfflineMutationsNow();
    }
    await Promise.race([
      waitForPendingWrites(db),
      new Promise<void>((resolve) => setTimeout(resolve, 6000)),
    ]);
    markAllPendingAsSyncedIfOnline();
    return true;
  } catch {
    syncStateValue = 'idle';
    notify();
    return false;
  }
}

function ensureGlobalSyncListeners() {
  if (initializedListeners || typeof window === 'undefined') return;
  initializedListeners = true;

  onSnapshotsInSync(db, () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    lastSyncedAtValue = recordLastSyncedNow();
    const hadPending = queueItems.some((i) => i.status === 'pending');
    if (hadPending && replayOps.length === 0) {
      queueItems = queueItems.map((i) =>
        i.status === 'pending' ? { ...i, status: 'synced', updatedAt: Date.now() } : i
      );
      persistQueue();
      emitSyncToast(
        'Sincronização concluída',
        'A fila offline foi sincronizada com o Firebase.',
        'synced'
      );
    }
    notify();
  });

  window.addEventListener('online', () => {
    isOnlineState = true;
    emitSyncToast(
      'Internet restabelecida',
      'A sincronizar os dados guardados no dispositivo...',
      'queued',
      3500
    );
    void syncPendingWritesNow();
  });

  window.addEventListener('offline', () => {
    isOnlineState = false;
    syncStateValue = 'idle';
    emitSyncToast(
      'Modo offline ativo',
      'Pode continuar a trabalhar; tudo será guardado no dispositivo e sincronizado depois.',
      'offline',
      5000
    );
    notify();
  });

  const tryAutoSync = () => {
    const online = typeof navigator === 'undefined' ? true : navigator.onLine;
    isOnlineState = online;
    if (online && auth.currentUser && (replayOps.length > 0 || queueItems.some((i) => i.status === 'pending'))) {
      void syncPendingWritesNow();
    }
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      tryAutoSync();
    }
  });
  window.addEventListener('focus', tryAutoSync);
  setInterval(() => {
    if (typeof navigator !== 'undefined' && navigator.onLine && replayOps.length > 0 && auth.currentUser) {
      void replayOfflineMutationsNow();
    }
  }, 30000);
}

function updateItemStatus(id: string, status: SyncItemStatus, error?: string) {
  const now = Date.now();
  queueItems = queueItems
    .map((item) =>
      item.id === id
        ? {
            ...item,
            status,
            updatedAt: now,
            ...(error ? { error } : {}),
          }
        : item
    )
    .slice(0, MAX_STORED_ITEMS);
  persistQueue();
  notify();
}

/**
 * Executes a Firestore write with offline-first speed:
 * - Writes go straight into Firestore local IndexedDB persistence.
 * - If offline or slow (> timeoutMs), queues the operation visibly in `offlineSyncQueue`
 *   and resolves immediately so the UI never freezes on loading spinners.
 */
export async function fastCommit<T>(
  label: string,
  target: string,
  writePromise: Promise<T>,
  options?: { timeoutMs?: number; silentToast?: boolean; toastOnSuccess?: boolean }
): Promise<void> {
  ensureGlobalSyncListeners();

  const itemId = `sync_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const now = Date.now();
  const online = typeof navigator === 'undefined' ? true : navigator.onLine;
  isOnlineState = online;

  const newItem: SyncQueueItem = {
    id: itemId,
    label,
    target,
    status: online ? 'syncing' : 'pending',
    createdAt: now,
    updatedAt: now,
  };

  queueItems = [newItem, ...queueItems].slice(0, MAX_STORED_ITEMS);
  persistQueue();
  notify();

  if (!online) {
    updateItemStatus(itemId, 'pending');
    if (!options?.silentToast) {
      emitSyncToast(
        'Guardado no dispositivo (Offline)',
        `"${label}" adicionado à fila de sincronização.`,
        'queued'
      );
    }
    return;
  }

  let timedOut = false;
  const timeoutMs = options?.timeoutMs ?? 12000;

  try {
    await Promise.race([
      writePromise.then(() => {
        lastSyncedAtValue = recordLastSyncedNow();
        updateItemStatus(itemId, 'synced');
        if ((timedOut || options?.toastOnSuccess) && !options?.silentToast) {
          emitSyncToast(
            'Sincronizado com o servidor',
            `"${label}" foi guardado no Firebase.`,
            'synced'
          );
        }
      }),
      new Promise<void>((resolve) => {
        setTimeout(() => {
          timedOut = true;
          updateItemStatus(itemId, 'pending');
          if (!options?.silentToast) {
            emitSyncToast(
              'A sincronizar em segundo plano',
              `"${label}" foi guardado localmente e continua a sincronizar.`,
              'queued',
              3600
            );
          }
          resolve();
        }, timeoutMs);
      }),
    ]);

    if (timedOut) {
      void writePromise
        .then(() => {
          lastSyncedAtValue = recordLastSyncedNow();
          updateItemStatus(itemId, 'synced');
        })
        .catch((err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          const isTransientOffline =
            !navigator.onLine ||
            msg.toLowerCase().includes('offline') ||
            msg.toLowerCase().includes('unavailable') ||
            msg.toLowerCase().includes('network');
          if (isTransientOffline) {
            updateItemStatus(itemId, 'pending');
          } else {
            updateItemStatus(itemId, 'error', msg.slice(0, 180));
            emitSyncToast('Erro ao sincronizar', `${label}: ${msg.slice(0, 140)}`, 'error', 7000);
          }
        });
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    const lower = msg.toLowerCase();
    const isTransientOffline =
      (typeof navigator !== 'undefined' && !navigator.onLine) ||
      lower.includes('offline') ||
      lower.includes('unavailable') ||
      lower.includes('network');

    if (isTransientOffline) {
      updateItemStatus(itemId, 'pending');
      if (!options?.silentToast) {
        emitSyncToast(
          'Guardado no dispositivo (Offline)',
          `"${label}" ficou na fila para sincronização automática.`,
          'queued'
        );
      }
      return;
    }

    const friendlyMsg =
      /permission|insufficient/i.test(msg) && !auth.currentUser
        ? 'Sessão offline precisa de autenticação online para gravar no servidor.'
        : msg.slice(0, 140);
    updateItemStatus(itemId, 'error', friendlyMsg.slice(0, 180));
    emitSyncToast('Erro ao gravar no servidor', `${label}: ${friendlyMsg}`, 'error', 7000);
    throw err;
  }
}

export function clearSyncedQueueItems(): void {
  queueItems = queueItems.filter((item) => item.status === 'pending' || item.status === 'syncing');
  persistQueue();
  notify();
}

export function getSyncSnapshot(): SyncSnapshot {
  return {
    items: queueItems,
    isOnline: isOnlineState,
    syncState: syncStateValue,
    lastSyncedAt: lastSyncedAtValue,
    toast: activeToast,
    replayCount: replayOps.length,
  };
}

export function useSyncQueue() {
  const [snapshot, setSnapshot] = useState<SyncSnapshot>(() => getSyncSnapshot());

  useEffect(() => {
    ensureGlobalSyncListeners();
    const onUpdate = () => setSnapshot(getSyncSnapshot());
    listeners.add(onUpdate);
    onUpdate();
    return () => {
      listeners.delete(onUpdate);
    };
  }, []);

  const syncNow = useCallback(async () => {
    return syncPendingWritesNow();
  }, []);

  const pendingCount =
    snapshot.items.filter((i) => i.status === 'pending' || i.status === 'syncing').length;
  const errorCount = snapshot.items.filter((i) => i.status === 'error').length;

  return {
    ...snapshot,
    pendingCount,
    errorCount,
    syncNow,
    clearCompleted: clearSyncedQueueItems,
    dismissToast: dismissSyncToast,
  };
}
