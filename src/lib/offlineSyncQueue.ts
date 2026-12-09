import { useCallback, useEffect, useState } from 'react';
import { onSnapshotsInSync, waitForPendingWrites } from 'firebase/firestore';
import { db } from './firebase';
import { readLastSyncedTimestamp, recordLastSyncedNow } from './offlineCache';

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
}

const STORAGE_KEY = 'nkanga_sync_queue_v1';
const MAX_STORED_ITEMS = 25;

let queueItems: SyncQueueItem[] = loadStoredQueue();
let isOnlineState = typeof navigator !== 'undefined' ? navigator.onLine : true;
let syncStateValue: 'idle' | 'syncing' | 'synced' = 'idle';
let lastSyncedAtValue: number | null = readLastSyncedTimestamp();
let activeToast: SyncToastMessage | null = null;
let toastClearTimer: ReturnType<typeof setTimeout> | null = null;
let syncResetTimer: ReturnType<typeof setTimeout> | null = null;
let initializedListeners = false;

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

function notify() {
  for (const fn of listeners) {
    fn();
  }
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
  if (hasPending) {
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
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    isOnlineState = false;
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
    if (hadPending) {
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

    // If timed out waiting on slow network, still watch the background promise for failure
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

    updateItemStatus(itemId, 'error', msg.slice(0, 180));
    emitSyncToast('Erro ao gravar no servidor', `${label}: ${msg.slice(0, 140)}`, 'error', 7000);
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

  const pendingCount = snapshot.items.filter(
    (i) => i.status === 'pending' || i.status === 'syncing'
  ).length;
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
