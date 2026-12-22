import { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged } from 'firebase/auth';
import {
  deleteDoc,
  deleteField,
  doc,
  getDocFromServer,
  onSnapshotsInSync,
  serverTimestamp,
  setDoc,
  updateDoc,
  waitForPendingWrites,
} from 'firebase/firestore';
import { auth, db, ensureFreshAuthToken, isPermissionDeniedError } from './firebase';
import {
  openOfflineIDB,
  REPLAY_STORE,
  readLastSyncedTimestamp,
  readOfflineSnapshot,
  recordLastSyncedNow,
  serializeOfflineValue,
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
  retryCount?: number;
  failedPermanent?: boolean;
  lastError?: string;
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
const LEGACY_REPLAY_STORAGE_KEY = 'nkanga_offline_replay_v1';
const MAX_STORED_ITEMS = 30;
const MAX_REPLAY_ITEMS = 120;
const FAMILY_ID_CONST = 'ne-nkanga';

const OWNER_UID_FIELDS_ON_SET = [
  'createdBy',
  'createdByUid',
  'authorUid',
  'recordedBy',
  'reportedByUid',
  'uploadedByUid',
  'markedByUid',
  'actorUid',
  'ownerUid',
  'requesterUid',
  'senderUid',
  'lastSenderUid',
  'uploaderUid',
  'approvedBy',
] as const;

let queueItems: SyncQueueItem[] = loadStoredQueue();
let replayOps: OfflineReplayOperation[] = [];
let replayHydrated = false;
let replayHydrationPromise: Promise<void> | null = null;
let isOnlineState = typeof navigator !== 'undefined' ? navigator.onLine : true;
let syncStateValue: 'idle' | 'syncing' | 'synced' = 'idle';
let lastSyncedAtValue: number | null = readLastSyncedTimestamp();
let activeToast: SyncToastMessage | null = null;
let toastClearTimer: ReturnType<typeof setTimeout> | null = null;
let syncResetTimer: ReturnType<typeof setTimeout> | null = null;
let onlineDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let autoSyncTimer: ReturnType<typeof setTimeout> | null = null;
let autoSyncAttempt = 0;
let initializedListeners = false;
let replayingInFlight = false;
let replayQueuedAfterCurrent = false;

const AUTO_SYNC_RETRY_DELAYS_MS = [1800, 3500, 7000, 15000] as const;

const listeners = new Set<() => void>();

function loadStoredQueue(): SyncQueueItem[] {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return [];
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

function pruneQueueItems(items: SyncQueueItem[]): SyncQueueItem[] {
  if (items.length <= MAX_STORED_ITEMS) return items;
  const active = items.filter(
    (item) => item.status === 'pending' || item.status === 'syncing' || item.status === 'error'
  );
  const completed = items.filter((item) => item.status === 'synced');
  const allowedCompleted = Math.max(0, MAX_STORED_ITEMS - active.length);
  const keepSet = new Set([...active.slice(0, MAX_STORED_ITEMS), ...completed.slice(0, allowedCompleted)].map((i) => i.id));
  return items.filter((i) => keepSet.has(i.id));
}

function persistQueue() {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try {
    queueItems = pruneQueueItems(queueItems);
    const compact = queueItems.slice(0, MAX_STORED_ITEMS).map((item) => ({
      id: item.id,
      label: String(item.label || '').slice(0, 80),
      target: String(item.target || '').slice(0, 80),
      status: item.status,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      ...(item.error ? { error: String(item.error).slice(0, 120) } : {}),
    }));
    localStorage.setItem(STORAGE_KEY, JSON.stringify(compact));
  } catch {
    // Ignore quota errors
  }
}

async function persistReplayOpsToIDB(ops: OfflineReplayOperation[]): Promise<void> {
  const db = await openOfflineIDB();
  if (!db) return;
  try {
    await new Promise<void>((resolve) => {
      const tx = db.transaction(REPLAY_STORE, 'readwrite');
      const store = tx.objectStore(REPLAY_STORE);
      store.clear();
      for (const op of ops.slice(-MAX_REPLAY_ITEMS)) {
        const cleanOp = serializeOfflineValue(op);
        if (cleanOp && typeof cleanOp === 'object') {
          store.put(cleanOp);
        }
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore IDB errors
  }
}

function persistReplayOps() {
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(LEGACY_REPLAY_STORAGE_KEY);
    } catch {
      // Ignore
    }
  }
  void persistReplayOpsToIDB(replayOps);
}

export async function hydrateReplayQueueFromIDB(): Promise<void> {
  if (replayHydrated) return;
  if (replayHydrationPromise) return replayHydrationPromise;

  replayHydrationPromise = (async () => {
    let legacyOps: OfflineReplayOperation[] = [];
    if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
      try {
        const raw = localStorage.getItem(LEGACY_REPLAY_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            legacyOps = parsed.slice(-MAX_REPLAY_ITEMS);
          }
          localStorage.removeItem(LEGACY_REPLAY_STORAGE_KEY);
        }
      } catch {
        try {
          localStorage.removeItem(LEGACY_REPLAY_STORAGE_KEY);
        } catch {
          // Ignore
        }
      }
    }

    const idb = await openOfflineIDB();
    let storedOps: OfflineReplayOperation[] = [];
    if (idb) {
      try {
        storedOps = await new Promise<OfflineReplayOperation[]>((resolve) => {
          const tx = idb.transaction(REPLAY_STORE, 'readonly');
          const req = tx.objectStore(REPLAY_STORE).getAll();
          req.onsuccess = () =>
            resolve(Array.isArray(req.result) ? (req.result as OfflineReplayOperation[]) : []);
          req.onerror = () => resolve([]);
        });
      } catch {
        storedOps = [];
      }
    }

    const mergedById = new Map<string, OfflineReplayOperation>();
    for (const op of [...storedOps, ...legacyOps, ...replayOps]) {
      if (op && typeof op.id === 'string') {
        mergedById.set(op.id, op);
      }
    }
    replayOps = Array.from(mergedById.values())
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
      .slice(-MAX_REPLAY_ITEMS);
    replayHydrated = true;

    if (legacyOps.length > 0) {
      await persistReplayOpsToIDB(replayOps);
    }
    notify();
    if (
      typeof navigator !== 'undefined' &&
      navigator.onLine &&
      (replayOps.some((op) => !op.failedPermanent) ||
        queueItems.some((i) => i.status === 'pending' || i.status === 'syncing'))
    ) {
      scheduleAutoSync(250);
    }
  })();

  return replayHydrationPromise;
}

function notify() {
  for (const fn of listeners) {
    fn();
  }
}

/**
 * Pure helper applying queued offline set/update/delete operations onto a server snapshot list.
 * Guarantees local offline creations, edits, and deletions remain visible even after page reloads
 * or stale Firestore `fromCache` snapshots until the server confirms sync.
 */
export function applyReplayOpsToList<T extends { id: string }>(
  collectionName: string,
  baseList: readonly T[],
  ops: readonly OfflineReplayOperation[]
): T[] {
  const relevant = ops
    .filter((op) => op.collectionName === collectionName && !op.failedPermanent)
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  if (relevant.length === 0) return [...baseList];

  const byId = new Map<string, T>();
  const order: string[] = [];
  for (const item of baseList) {
    if (!item || typeof item.id !== 'string') continue;
    byId.set(item.id, { ...item });
    order.push(item.id);
  }

  for (const op of relevant) {
    const docId = op.docId;
    if (!docId) continue;

    if (op.opType === 'delete') {
      byId.delete(docId);
      continue;
    }

    const patch: Record<string, unknown> = {};
    const deletes: string[] = [];
    for (const [k, v] of Object.entries(op.payload || {})) {
      if (v === '__deleteField__') {
        deletes.push(k);
      } else {
        patch[k] = v;
      }
    }

    const existing = byId.get(docId);
    if (op.opType === 'set' && !op.merge) {
      const nextObj = { ...patch, id: docId } as unknown as T;
      byId.set(docId, nextObj);
      if (!order.includes(docId)) order.unshift(docId);
    } else if (existing) {
      const merged = { ...existing, ...patch } as Record<string, unknown>;
      for (const dKey of deletes) {
        delete merged[dKey];
      }
      merged.id = docId;
      byId.set(docId, merged as T);
    } else if (op.opType === 'set') {
      const nextObj = { ...patch, id: docId } as unknown as T;
      byId.set(docId, nextObj);
      if (!order.includes(docId)) order.unshift(docId);
    }
  }

  const out: T[] = [];
  for (const id of order) {
    const item = byId.get(id);
    if (item) out.push(item);
  }
  return out;
}

export function overlayPendingReplayOps<T extends { id: string }>(
  collectionName: string,
  baseList: readonly T[]
): T[] {
  return applyReplayOpsToList(collectionName, baseList, replayOps);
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
  queueItems = pruneQueueItems([syncItem, ...queueItems]);
  persistQueue();
  notify();

  if (!options?.silentToast) {
    emitSyncToast(
      'Guardado offline no dispositivo',
      `"${op.label}" será sincronizado automaticamente em segundo plano assim que houver internet.`,
      'queued'
    );
  }
  if (typeof navigator === 'undefined' || navigator.onLine) {
    scheduleAutoSync(250);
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

function buildNormalizedReplayData(
  op: OfflineReplayOperation,
  currentUid: string
): Record<string, unknown> {
  const data = materializePayloadForReplay(op);

  if (op.opType === 'set') {
    if (
      op.collectionName !== 'admins' &&
      op.collectionName !== 'systemBootstrap' &&
      !('familyId' in data)
    ) {
      data.familyId = FAMILY_ID_CONST;
    }

    if (op.collectionName === 'mediaAssets') {
      data.uploaderUid = currentUid;
    } else if (op.collectionName === 'memberDirectory' && op.docId === currentUid) {
      data.uid = currentUid;
    } else {
      const isElderApprovingPost =
        op.collectionName === 'posts' && typeof data.approvedBy === 'string';
      for (const ownerField of OWNER_UID_FIELDS_ON_SET) {
        if (
          ownerField === 'authorUid' &&
          isElderApprovingPost
        ) {
          continue;
        }
        if (
          ownerField in data &&
          typeof data[ownerField] === 'string' &&
          data[ownerField] !== currentUid
        ) {
          data[ownerField] = currentUid;
        }
      }
      if ('uid' in data && typeof data.uid === 'string' && data.uid !== currentUid) {
        if (
          op.collectionName === 'users' ||
          op.collectionName.endsWith('/reactions') ||
          op.collectionName === 'memberDirectory'
        ) {
          data.uid = currentUid;
        }
      }
    }
  } else if (op.opType === 'update') {
    for (const actorField of ['actorUid', 'lastSenderUid', 'approvedBy'] as const) {
      if (
        actorField in data &&
        typeof data[actorField] === 'string' &&
        data[actorField] !== currentUid
      ) {
        data[actorField] = currentUid;
      }
    }
  }

  return data;
}

async function executeReplayOp(op: OfflineReplayOperation, currentUid: string): Promise<void> {
  const targetRef = doc(db, `${op.collectionName}/${op.docId}`);
  if (op.opType === 'delete') {
    await deleteDoc(targetRef);
    return;
  }

  const data = buildNormalizedReplayData(op, currentUid);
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

export async function replayOfflineMutationsNow(): Promise<number> {
  await hydrateReplayQueueFromIDB();
  if (replayingInFlight) {
    replayQueuedAfterCurrent = true;
    return 0;
  }
  if (replayOps.length === 0) return 0;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 0;

  replayingInFlight = true;
  syncStateValue = 'syncing';
  notify();

  let syncedCount = 0;
  let errorCount = 0;
  let lastErrorMsg = '';
  const remaining: OfflineReplayOperation[] = [];

  try {
    // Ensure Firebase Auth IndexedDB persistence and ID token are ready before touching Firestore
    const initialToken = await ensureFreshAuthToken(false);
    const liveUser = auth.currentUser;
    if (!liveUser) {
      return 0;
    }

    const currentUid = liveUser.uid;
    let forcedTokenRefreshDone = false;
    if (!initialToken) {
      await ensureFreshAuthToken(true);
      forcedTokenRefreshDone = true;
    }

    for (const op of replayOps) {
      if (op.failedPermanent) {
        remaining.push(op);
        continue;
      }
      try {
        await executeReplayOp(op, currentUid);
        syncedCount += 1;
        updateItemStatus(op.id, 'synced');
      } catch (firstErr) {
        let finalErr: unknown = firstErr;
        let recovered = false;

        if (isPermissionDeniedError(firstErr)) {
          if (!forcedTokenRefreshDone) {
            forcedTokenRefreshDone = true;
            await ensureFreshAuthToken(true);
            await new Promise<void>((r) => setTimeout(r, 600));
          }
          try {
            await executeReplayOp(op, currentUid);
            recovered = true;
            syncedCount += 1;
            updateItemStatus(op.id, 'synced');
          } catch (retryErr) {
            finalErr = retryErr;
            // If non-merge setDoc already reached server previously (missing offline ACK),
            // verify existence on server so create-only rules don't trigger update permission errors.
            if (
              op.opType === 'set' &&
              !op.merge &&
              isPermissionDeniedError(retryErr)
            ) {
              const targetRef = doc(db, `${op.collectionName}/${op.docId}`);
              const existingOnServer = await getDocFromServer(targetRef).catch(() => null);
              if (existingOnServer?.exists()) {
                recovered = true;
                syncedCount += 1;
                updateItemStatus(op.id, 'synced');
              }
            }
          }
        }

        if (recovered) continue;

        const msg = finalErr instanceof Error ? finalErr.message : String(finalErr);
        const code =
          typeof finalErr === 'object' && finalErr !== null && 'code' in finalErr
            ? String((finalErr as { code?: unknown }).code || '').toLowerCase()
            : '';
        const lower = msg.toLowerCase();
        const isTransient =
          code === 'unavailable' ||
          code === 'deadline-exceeded' ||
          code === 'aborted' ||
          code === 'resource-exhausted' ||
          lower.includes('offline') ||
          lower.includes('unavailable') ||
          lower.includes('network') ||
          lower.includes('failed to fetch');

        const retries = op.retryCount ?? 0;
        if (isTransient || (isPermissionDeniedError(finalErr) && retries < 2)) {
          remaining.push({ ...op, retryCount: retries + 1, failedPermanent: false, lastError: msg.slice(0, 160) });
          updateItemStatus(op.id, 'pending');
        } else {
          errorCount += 1;
          lastErrorMsg = msg;
          // Keep failed operation in IndexedDB queue marked failedPermanent so user never loses offline work
          remaining.push({ ...op, retryCount: retries + 1, failedPermanent: true, lastError: msg.slice(0, 160) });
          updateItemStatus(op.id, 'error', msg.slice(0, 160));
        }
      }
    }

    replayOps = remaining;
    persistReplayOps();
  } finally {
    replayingInFlight = false;
  }

  if (errorCount > 0) {
    emitSyncToast(
      'Erro ao sincronizar com o Firebase',
      /permission|insufficient/i.test(lastErrorMsg)
        ? `${errorCount} registo(s) recusado(s) pelas regras do Firebase (PERMISSION_DENIED). Verifique o estado da sua conta e as regras do firestore.rules.`
        : `${errorCount} registo(s) falharam ao sincronizar: ${lastErrorMsg.slice(0, 120)}`,
      'error',
      7000
    );
  }

  if (syncedCount > 0) {
    lastSyncedAtValue = recordLastSyncedNow();
    emitSyncToast(
      'Alterações offline sincronizadas',
      `${syncedCount} registo(s) guardado(s) offline foram sincronizados com o Firebase.`,
      'synced'
    );
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('nkanga-sync-completed', { detail: { syncedCount } })
      );
    }
  }
  const activeRemaining = replayOps.filter((op) => !op.failedPermanent).length;
  syncStateValue = activeRemaining === 0 ? 'synced' : 'idle';
  notify();
  if (replayQueuedAfterCurrent) {
    replayQueuedAfterCurrent = false;
    if (hasPendingSyncWork() && (typeof navigator === 'undefined' || navigator.onLine)) {
      scheduleAutoSync(250);
    }
  }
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

function hasPendingSyncWork(): boolean {
  return (
    replayOps.some((op) => !op.failedPermanent) ||
    queueItems.some((i) => i.status === 'pending' || i.status === 'syncing')
  );
}

function scheduleAutoSync(delayMs = 300): void {
  if (typeof window === 'undefined') return;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  if (autoSyncTimer) {
    clearTimeout(autoSyncTimer);
  }
  autoSyncTimer = setTimeout(() => {
    autoSyncTimer = null;
    void runAutoSyncCycle();
  }, delayMs);
}

async function runAutoSyncCycle(): Promise<void> {
  if (typeof navigator !== 'undefined' && !navigator.onLine) return;
  await hydrateReplayQueueFromIDB();
  if (!hasPendingSyncWork()) {
    autoSyncAttempt = 0;
    return;
  }

  if (!auth.currentUser) {
    if (autoSyncAttempt < 8) {
      autoSyncAttempt += 1;
      scheduleAutoSync(1500);
    }
    return;
  }

  await syncPendingWritesNow();

  if (hasPendingSyncWork() && (typeof navigator === 'undefined' || navigator.onLine)) {
    const delay =
      AUTO_SYNC_RETRY_DELAYS_MS[
        Math.min(autoSyncAttempt, AUTO_SYNC_RETRY_DELAYS_MS.length - 1)
      ];
    autoSyncAttempt += 1;
    scheduleAutoSync(delay);
  } else {
    autoSyncAttempt = 0;
  }
}

function markAllPendingAsSyncedIfOnline() {
  if (replayOps.some((op) => !op.failedPermanent)) {
    syncStateValue = 'idle';
    notify();
    scheduleAutoSync(1800);
    return;
  }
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
      'Dados sincronizados automaticamente',
      'As alterações guardadas offline foram enviadas para o servidor sem precisar de ação.',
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
      'Os dados continuam guardados neste dispositivo e serão sincronizados automaticamente quando houver rede.',
      'offline'
    );
    notify();
    return false;
  }

  syncStateValue = 'syncing';
  notify();

  try {
    await hydrateReplayQueueFromIDB();
    await ensureFreshAuthToken(false);
    const hasActiveReplay = replayOps.some((op) => !op.failedPermanent);
    if (!auth.currentUser && hasActiveReplay) {
      syncStateValue = 'idle';
      notify();
      scheduleAutoSync(1200);
      return false;
    }
    if (auth.currentUser && hasActiveReplay) {
      await replayOfflineMutationsNow();
    }
    let pendingWritesFinished = false;
    await Promise.race([
      waitForPendingWrites(db).then(() => {
        pendingWritesFinished = true;
      }),
      new Promise<void>((resolve) => setTimeout(resolve, 6000)),
    ]);
    if (replayOps.some((op) => !op.failedPermanent) || !pendingWritesFinished) {
      syncStateValue = 'idle';
      notify();
      scheduleAutoSync(2500);
      return false;
    }
    markAllPendingAsSyncedIfOnline();
    return true;
  } catch {
    syncStateValue = 'idle';
    notify();
    scheduleAutoSync(3500);
    return false;
  }
}

function ensureGlobalSyncListeners() {
  if (initializedListeners || typeof window === 'undefined') return;
  initializedListeners = true;

  void hydrateReplayQueueFromIDB();

  onAuthStateChanged(auth, (user) => {
    if (user && (typeof navigator === 'undefined' || navigator.onLine)) {
      autoSyncAttempt = 0;
      scheduleAutoSync(200);
    }
  });

  onSnapshotsInSync(db, () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    lastSyncedAtValue = recordLastSyncedNow();
    const hadPending = queueItems.some((i) => i.status === 'pending');
    if (hadPending && !replayOps.some((op) => !op.failedPermanent)) {
      queueItems = queueItems.map((i) =>
        i.status === 'pending' ? { ...i, status: 'synced', updatedAt: Date.now() } : i
      );
      persistQueue();
      emitSyncToast(
        'Sincronização automática concluída',
        'A fila offline foi sincronizada com o Firebase.',
        'synced'
      );
    }
    notify();
  });

  window.addEventListener('online', () => {
    isOnlineState = true;
    autoSyncAttempt = 0;
    emitSyncToast(
      'Internet restabelecida',
      'Sincronização automática iniciada em segundo plano...',
      'queued',
      3500
    );
    if (onlineDebounceTimer) clearTimeout(onlineDebounceTimer);
    onlineDebounceTimer = setTimeout(() => {
      void (async () => {
        await ensureFreshAuthToken(true);
        await syncPendingWritesNow();
        if (hasPendingSyncWork()) {
          scheduleAutoSync(1500);
        }
      })();
    }, 500);
  });

  window.addEventListener('offline', () => {
    isOnlineState = false;
    syncStateValue = 'idle';
    if (autoSyncTimer) {
      clearTimeout(autoSyncTimer);
      autoSyncTimer = null;
    }
    emitSyncToast(
      'Modo offline ativo',
      'Pode continuar a trabalhar; tudo será guardado no dispositivo e sincronizado automaticamente.',
      'offline',
      5000
    );
    notify();
  });

  const tryAutoSync = () => {
    const online = typeof navigator === 'undefined' ? true : navigator.onLine;
    isOnlineState = online;
    if (online && auth.currentUser && hasPendingSyncWork()) {
      scheduleAutoSync(200);
    }
  };

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      tryAutoSync();
    }
  });
  window.addEventListener('focus', tryAutoSync);

  const navConnection = (
    navigator as Navigator & {
      connection?: {
        addEventListener?: (type: string, listener: () => void) => void;
      };
    }
  ).connection;
  if (navConnection?.addEventListener) {
    navConnection.addEventListener('change', tryAutoSync);
  }

  setInterval(() => {
    if (
      typeof navigator !== 'undefined' &&
      navigator.onLine &&
      auth.currentUser &&
      hasPendingSyncWork()
    ) {
      void runAutoSyncCycle();
    }
  }, 12000);
}

// Register global listeners eagerly so reconnect auto-sync works from any screen
if (typeof window !== 'undefined') {
  ensureGlobalSyncListeners();
}

function updateItemStatus(id: string, status: SyncItemStatus, error?: string) {
  const now = Date.now();
  queueItems = pruneQueueItems(
    queueItems.map((item) =>
      item.id === id
        ? {
            ...item,
            status,
            updatedAt: now,
            ...(error ? { error } : status === 'synced' || status === 'pending' ? { error: undefined } : {}),
          }
        : item
    )
  );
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

  queueItems = pruneQueueItems([newItem, ...queueItems]);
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
    // Always attach settlement handlers so offline Firestore writes never emit unhandled rejections
    void writePromise
      .then(() => {
        lastSyncedAtValue = recordLastSyncedNow();
        updateItemStatus(itemId, 'synced');
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        const lower = msg.toLowerCase();
        const isTransientOffline =
          (typeof navigator !== 'undefined' && !navigator.onLine) ||
          lower.includes('offline') ||
          lower.includes('unavailable') ||
          lower.includes('network');
        if (isTransientOffline) {
          updateItemStatus(itemId, 'pending');
        } else {
          updateItemStatus(itemId, 'error', msg.slice(0, 180));
        }
      });
    return;
  }

  let timedOut = false;
  const timeoutMs = options?.timeoutMs ?? 4500;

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
            scheduleAutoSync(1500);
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
  // Clear permanently failed replay entries explicitly when user clears history
  replayOps = replayOps.filter((op) => !op.failedPermanent);
  persistReplayOps();
  persistQueue();
  notify();
}

export async function retryFailedSyncItems(): Promise<boolean> {
  let resetCount = 0;
  replayOps = replayOps.map((op) => {
    if (op.failedPermanent) {
      resetCount += 1;
      return { ...op, failedPermanent: false, retryCount: 0, lastError: undefined };
    }
    return op;
  });
  if (resetCount > 0) {
    persistReplayOps();
  }
  const errorIds = new Set(queueItems.filter((i) => i.status === 'error').map((i) => i.id));
  if (errorIds.size > 0) {
    queueItems = queueItems.map((i) =>
      errorIds.has(i.id) ? { ...i, status: 'pending', error: undefined, updatedAt: Date.now() } : i
    );
    persistQueue();
  }
  autoSyncAttempt = 0;
  notify();
  return syncPendingWritesNow();
}

export function getSyncSnapshot(): SyncSnapshot {
  return {
    items: queueItems,
    isOnline: isOnlineState,
    syncState: syncStateValue,
    lastSyncedAt: lastSyncedAtValue,
    toast: activeToast,
    replayCount: replayOps.filter((op) => !op.failedPermanent).length,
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

  const retryFailed = useCallback(async () => {
    return retryFailedSyncItems();
  }, []);

  const pendingFromItems = snapshot.items.filter(
    (i) => i.status === 'pending' || i.status === 'syncing'
  ).length;
  const pendingCount = Math.max(pendingFromItems, snapshot.replayCount);
  const errorCount = snapshot.items.filter((i) => i.status === 'error').length;

  return {
    ...snapshot,
    pendingCount,
    errorCount,
    syncNow,
    retryFailed,
    clearCompleted: clearSyncedQueueItems,
    dismissToast: dismissSyncToast,
  };
}
