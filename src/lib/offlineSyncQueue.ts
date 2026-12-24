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
  flushOfflineSnapshotWrites,
  openOfflineIDB,
  REPLAY_STORE,
  readLastSyncedTimestamp,
  readOfflineSnapshot,
  recordLastSyncedNow,
  requestPersistentOfflineStorage,
  resetOfflineIDBHandle,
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
  batchTotal: number;
  batchDone: number;
  batchFailed: number;
  progressPercent: number;
  currentItemLabel: string | null;
  isWeakNetwork: boolean;
}

const STORAGE_KEY = 'nkanga_sync_queue_v1';
const LEGACY_REPLAY_STORAGE_KEY = 'nkanga_offline_replay_v1';
const REPLAY_BACKUP_STORAGE_KEY = 'nkanga_offline_replay_backup_v1';
const MAX_REPLAY_BACKUP_CHARS = 220_000;
const MAX_STORED_ITEMS = 80;
const MAX_REPLAY_ITEMS = 500;
const FAMILY_ID_CONST = 'ne-nkanga';
const OP_CONFIRM_TIMEOUT_MS = 14_000;
const SERVER_CHECK_TIMEOUT_MS = 5_500;
const MAX_CONSECUTIVE_TIMEOUTS = 2;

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

// Live sync progress telemetry (drives slim progress bar & queue countdown)
let batchTotalValue = 0;
let batchDoneValue = 0;
let batchFailedValue = 0;
let currentItemLabelValue: string | null = null;
let isWeakNetworkValue = false;
let progressResetTimer: ReturnType<typeof setTimeout> | null = null;

// Tracks active fastCommit item IDs whose writePromise has NOT settled yet
const inFlightFastCommitIds = new Set<string>();

const AUTO_SYNC_RETRY_DELAYS_MS = [1800, 3500, 6500, 12000] as const;

const listeners = new Set<() => void>();

/**
 * Pure helper computing bounded sync progress percentage (0..100) for slim progress bars.
 */
export function computeSyncProgress(
  batchTotal: number,
  batchDone: number,
  batchFailed: number,
  activePending: number
): number {
  const safeTotal = Math.max(0, Number.isFinite(batchTotal) ? Math.floor(batchTotal) : 0);
  const safeDone = Math.max(0, Number.isFinite(batchDone) ? Math.floor(batchDone) : 0);
  const safeFailed = Math.max(0, Number.isFinite(batchFailed) ? Math.floor(batchFailed) : 0);
  const safePending = Math.max(0, Number.isFinite(activePending) ? Math.floor(activePending) : 0);

  if (safeTotal > 0) {
    const completed = Math.min(safeTotal, safeDone + safeFailed);
    return Math.min(100, Math.max(0, Math.round((completed / safeTotal) * 100)));
  }
  if (safePending === 0) return 100;
  return 0;
}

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
  const keepSet = new Set(
    [...active.slice(0, MAX_STORED_ITEMS), ...completed.slice(0, allowedCompleted)].map((i) => i.id)
  );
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
    // Ignore quota errors (IndexedDB holds the full durable replay queue)
  }
}

/**
 * Ensures every persisted OfflineReplayOperation has a matching visible entry in `queueItems`,
 * even after reloads where localStorage was pruned or cleared.
 */
function syncQueueItemsFromReplayOps() {
  if (replayOps.length === 0) return;
  const existingById = new Map<string, SyncQueueItem>();
  for (const item of queueItems) {
    existingById.set(item.id, item);
  }
  const missing: SyncQueueItem[] = [];
  for (const op of replayOps) {
    const existing = existingById.get(op.id);
    const desiredStatus: SyncItemStatus = op.failedPermanent ? 'error' : 'pending';
    if (!existing) {
      missing.push({
        id: op.id,
        label: op.label,
        target: `${op.collectionName}/${op.docId}`,
        status: desiredStatus,
        createdAt: op.createdAt,
        updatedAt: Date.now(),
        ...(op.lastError ? { error: op.lastError.slice(0, 140) } : {}),
      });
    } else if (existing.status === 'synced' && !op.failedPermanent) {
      // Never allow an op still waiting in IndexedDB to display falsely as "synced"
      existing.status = 'pending';
      existing.updatedAt = Date.now();
    } else if (op.failedPermanent && existing.status !== 'error') {
      existing.status = 'error';
      existing.error = (op.lastError || existing.error || '').slice(0, 140) || undefined;
    }
  }
  if (missing.length > 0) {
    missing.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    queueItems = pruneQueueItems([...missing, ...queueItems]);
  }
  persistQueue();
}

/**
 * Prunes replay operations ONLY when exceeding maxItems, dropping permanently-failed
 * oldest ops first so active unsynced user operations are never silently discarded.
 */
export function pruneReplayOpsSafe(
  ops: readonly OfflineReplayOperation[],
  maxItems = MAX_REPLAY_ITEMS
): OfflineReplayOperation[] {
  const deduped = new Map<string, OfflineReplayOperation>();
  for (const op of ops) {
    if (op && typeof op.id === 'string') {
      deduped.set(op.id, op);
    }
  }
  const sorted = Array.from(deduped.values()).sort(
    (a, b) => (a.createdAt || 0) - (b.createdAt || 0)
  );
  if (sorted.length <= maxItems) return sorted;

  const active = sorted.filter((op) => !op.failedPermanent);
  const failed = sorted.filter((op) => Boolean(op.failedPermanent));
  const allowedFailed = Math.max(0, maxItems - active.length);
  const keepFailed = failed.slice(failed.length - allowedFailed);
  return [...active, ...keepFailed].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}

/**
 * Pure merge helper used after an async replay pass finishes so operations
 * enqueued while replay was in-flight are never overwritten or lost.
 */
export function mergeReplayResultsWithConcurrentOps(
  processedIds: ReadonlySet<string>,
  remainingFromBatch: readonly OfflineReplayOperation[],
  currentLiveOps: readonly OfflineReplayOperation[]
): OfflineReplayOperation[] {
  const concurrentAdded = currentLiveOps.filter((op) => !processedIds.has(op.id));
  return pruneReplayOpsSafe([...remainingFromBatch, ...concurrentAdded]);
}

let replayPersistChain: Promise<void> = Promise.resolve();

function writeReplayBackupSync(ops: readonly OfflineReplayOperation[]) {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try {
    if (ops.length === 0) {
      localStorage.removeItem(REPLAY_BACKUP_STORAGE_KEY);
      return;
    }
    const serializedOps = ops
      .filter((op) => !op.failedPermanent || ops.length <= 40)
      .map((op) => serializeOfflineValue(op))
      .filter((op): op is OfflineReplayOperation => Boolean(op && typeof op === 'object'));

    // Guard localStorage quota strictly so Firestore multi-tab state is never pressured
    const raw = JSON.stringify(serializedOps);
    if (raw.length <= MAX_REPLAY_BACKUP_CHARS) {
      localStorage.setItem(REPLAY_BACKUP_STORAGE_KEY, raw);
      return;
    }
    // If oversized due to a single large payload, keep only compact non-huge ops in sync backup
    const compact = serializedOps.filter((op) => {
      try {
        return JSON.stringify(op).length <= 16_000;
      } catch {
        return false;
      }
    });
    const compactRaw = JSON.stringify(compact.slice(-120));
    if (compactRaw.length <= MAX_REPLAY_BACKUP_CHARS) {
      localStorage.setItem(REPLAY_BACKUP_STORAGE_KEY, compactRaw);
    }
  } catch {
    // Ignore quota errors (IndexedDB still holds the complete queue)
  }
}

function readReplayBackupSync(): OfflineReplayOperation[] {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(REPLAY_BACKUP_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (op): op is OfflineReplayOperation =>
        Boolean(
          op && typeof op === 'object' && typeof (op as OfflineReplayOperation).id === 'string'
        )
    );
  } catch {
    return [];
  }
}

async function commitReplayOpsToIDB(
  opsSnapshot: OfflineReplayOperation[],
  retry = true
): Promise<void> {
  const idb = await openOfflineIDB();
  if (!idb) return;
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = idb.transaction(REPLAY_STORE, 'readwrite');
      const store = tx.objectStore(REPLAY_STORE);
      const keepIds = new Set(opsSnapshot.map((op) => op.id));

      const keysReq = store.getAllKeys();
      keysReq.onsuccess = () => {
        const existingKeys = Array.isArray(keysReq.result) ? keysReq.result : [];
        for (const k of existingKeys) {
          if (typeof k === 'string' && !keepIds.has(k)) {
            store.delete(k);
          }
        }
        for (const op of opsSnapshot) {
          const cleanOp = serializeOfflineValue(op);
          if (cleanOp && typeof cleanOp === 'object') {
            store.put(cleanOp);
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('IDB replay write failed'));
      tx.onabort = () => reject(tx.error || new Error('IDB replay write aborted'));
    });
  } catch {
    resetOfflineIDBHandle();
    if (retry) {
      await commitReplayOpsToIDB(opsSnapshot, false);
    }
  }
}

function persistReplayOps() {
  replayOps = pruneReplayOpsSafe(replayOps);
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
    try {
      localStorage.removeItem(LEGACY_REPLAY_STORAGE_KEY);
    } catch {
      // Ignore
    }
  }
  const snapshot = replayOps.map((op) => ({ ...op }));
  // Synchronous backup ensures closing/refreshing immediately after an offline edit never drops it
  writeReplayBackupSync(snapshot);
  // Serialized IDB persistence prevents overlapping transactions from racing or aborting
  replayPersistChain = replayPersistChain
    .catch(() => undefined)
    .then(() => commitReplayOpsToIDB(snapshot, true));
}

export function flushOfflineReplayPersistence(): Promise<void> {
  return Promise.all([
    replayPersistChain.catch(() => undefined),
    flushOfflineSnapshotWrites(),
  ]).then(() => undefined);
}

export async function hydrateReplayQueueFromIDB(): Promise<void> {
  if (replayHydrated) return;
  if (replayHydrationPromise) return replayHydrationPromise;

  replayHydrationPromise = (async () => {
    requestPersistentOfflineStorage();
    let legacyOps: OfflineReplayOperation[] = [];
    if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
      try {
        const raw = localStorage.getItem(LEGACY_REPLAY_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) {
            legacyOps = parsed;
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

    // Synchronous backup mirror catches edits saved right before an abrupt refresh/close
    const backupOps = readReplayBackupSync();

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
        resetOfflineIDBHandle();
        storedOps = [];
      }
    }

    // Merge stored IDB ops, synchronous backup mirror, legacy ops, and any in-memory ops
    const mergedById = new Map<string, OfflineReplayOperation>();
    for (const op of [...storedOps, ...backupOps, ...legacyOps, ...replayOps]) {
      if (op && typeof op.id === 'string') {
        const existing = mergedById.get(op.id);
        if (!existing || (op.retryCount ?? 0) >= (existing.retryCount ?? 0)) {
          mergedById.set(op.id, op);
        }
      }
    }
    replayOps = pruneReplayOpsSafe(Array.from(mergedById.values()));
    replayHydrated = true;
    syncQueueItemsFromReplayOps();

    if (legacyOps.length > 0 || backupOps.length > storedOps.length) {
      persistReplayOps();
      await replayPersistChain.catch(() => undefined);
    }
    notify();
    if (
      typeof navigator !== 'undefined' &&
      navigator.onLine &&
      replayOps.some((op) => !op.failedPermanent)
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

function scheduleProgressReset(delayMs = 2800) {
  if (progressResetTimer) clearTimeout(progressResetTimer);
  progressResetTimer = setTimeout(() => {
    progressResetTimer = null;
    if (!replayingInFlight && !hasPendingSyncWork()) {
      batchTotalValue = 0;
      batchDoneValue = 0;
      batchFailedValue = 0;
      currentItemLabelValue = null;
      notify();
    }
  }, delayMs);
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
  options?: { silentToast?: boolean; existingItemId?: string; skipAutoSync?: boolean }
): string {
  ensureGlobalSyncListeners();
  const id =
    options?.existingItemId || `rep_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const now = Date.now();
  const alreadyHas = replayOps.some((r) => r.id === id);
  if (!alreadyHas) {
    const fullOp: OfflineReplayOperation = {
      ...op,
      id,
      createdAt: now,
    };
    replayOps = pruneReplayOpsSafe([...replayOps, fullOp]);
    persistReplayOps();
  }

  const existingQueueItem = queueItems.find((item) => item.id === id);
  if (!existingQueueItem) {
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
  }

  // If a replay pass is currently in-flight, expand batchTotal so progress stays accurate
  if (replayingInFlight && !alreadyHas) {
    batchTotalValue += 1;
  }
  notify();

  if (!options?.silentToast) {
    emitSyncToast(
      'Guardado offline no dispositivo',
      `"${op.label}" só sairá da fila após confirmação no Firebase.`,
      'queued'
    );
  }
  if (!options?.skipAutoSync && (typeof navigator === 'undefined' || navigator.onLine)) {
    scheduleAutoSync(250);
  }
  return id;
}

function removeReplayOpConfirmed(opId: string) {
  const before = replayOps.length;
  replayOps = replayOps.filter((op) => op.id !== opId);
  if (replayOps.length !== before) {
    persistReplayOps();
  }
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
        if (ownerField === 'authorUid' && isElderApprovingPost) {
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

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error(`Tempo esgotado (${Math.round(ms / 1000)}s) ao ligar ao Firebase: ${label}`);
      (err as Error & { code?: string }).code = 'deadline-exceeded';
      reject(err);
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function executeReplayOp(op: OfflineReplayOperation, currentUid: string): Promise<void> {
  const targetRef = doc(db, `${op.collectionName}/${op.docId}`);
  if (op.opType === 'delete') {
    await withTimeout(deleteDoc(targetRef), OP_CONFIRM_TIMEOUT_MS, op.label);
    return;
  }

  const data = buildNormalizedReplayData(op, currentUid);
  if (op.opType === 'set') {
    if (op.merge) {
      await withTimeout(setDoc(targetRef, data, { merge: true }), OP_CONFIRM_TIMEOUT_MS, op.label);
    } else {
      await withTimeout(setDoc(targetRef, data), OP_CONFIRM_TIMEOUT_MS, op.label);
    }
  } else {
    await withTimeout(updateDoc(targetRef, data), OP_CONFIRM_TIMEOUT_MS, op.label);
  }
}

/**
 * Verifies directly against the Firestore server (never cache) whether an ambiguous write
 * was already committed before a weak-network timeout or dropped ACK.
 * Returns true ONLY when the server confirms the document state with certainty.
 */
async function confirmOpOnServer(op: OfflineReplayOperation): Promise<boolean> {
  try {
    const targetRef = doc(db, `${op.collectionName}/${op.docId}`);
    const snap = await withTimeout(getDocFromServer(targetRef), SERVER_CHECK_TIMEOUT_MS, op.label);
    if (snap.metadata.fromCache || snap.metadata.hasPendingWrites) {
      return false;
    }
    if (op.opType === 'delete') {
      return !snap.exists();
    }
    if (!snap.exists()) return false;
    if (op.opType === 'set' && !op.merge) {
      return true;
    }
    // For update or merge:true set ops, verify scalar payload fields match server state before confirming
    const remoteData = snap.data() || {};
    const entries = Object.entries(op.payload || {});
    if (entries.length === 0) return false;
    for (const [k, v] of entries) {
      if (v === '__deleteField__') {
        if (k in remoteData && remoteData[k] !== undefined && remoteData[k] !== null) {
          return false;
        }
      } else if (
        typeof v === 'string' ||
        typeof v === 'number' ||
        typeof v === 'boolean'
      ) {
        if (remoteData[k] !== v) return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

function isTransientNetworkError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '').toLowerCase()
      : '';
  const lower = msg.toLowerCase();
  return (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    code === 'aborted' ||
    code === 'internal' ||
    code === 'unknown' ||
    code === 'resource-exhausted' ||
    code === 'failed-precondition' ||
    lower.includes('offline') ||
    lower.includes('unavailable') ||
    lower.includes('network') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('tempo esgotado') ||
    lower.includes('failed to fetch')
  );
}

function updateReplayOpMetadata(opId: string, patch: Partial<OfflineReplayOperation>) {
  let changed = false;
  replayOps = replayOps.map((op) => {
    if (op.id !== opId) return op;
    changed = true;
    return { ...op, ...patch };
  });
  if (changed) {
    persistReplayOps();
  }
}

export async function replayOfflineMutationsNow(): Promise<number> {
  await hydrateReplayQueueFromIDB();
  if (replayingInFlight) {
    replayQueuedAfterCurrent = true;
    return 0;
  }
  const activeBatch = replayOps
    .filter((op) => !op.failedPermanent)
    .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))
    .map((op) => ({ ...op }));

  if (activeBatch.length === 0) return 0;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return 0;

  if (progressResetTimer) {
    clearTimeout(progressResetTimer);
    progressResetTimer = null;
  }

  replayingInFlight = true;
  syncStateValue = 'syncing';
  batchTotalValue = activeBatch.length;
  batchDoneValue = 0;
  batchFailedValue = 0;
  currentItemLabelValue = activeBatch[0]?.label || null;
  notify();

  let syncedCount = 0;
  let errorCount = 0;
  let lastErrorMsg = '';
  let consecutiveTimeouts = 0;
  const blockedDocKeys = new Set<string>();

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

    for (const op of activeBatch) {
      // If user went offline mid-batch, pause safely leaving every unconfirmed op in IDB
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        isOnlineState = false;
        isWeakNetworkValue = true;
        break;
      }

      const docKey = `${op.collectionName}/${op.docId}`;
      if (blockedDocKeys.has(docKey)) {
        // Keep chronological order for this document: defer later ops until earlier op succeeds
        continue;
      }

      // If this op is already being confirmed by an active live fastCommit writePromise,
      // wait briefly instead of firing a duplicate request
      if (inFlightFastCommitIds.has(op.id)) {
        continue;
      }

      // Stop hammering a dead/very slow link after consecutive timeouts; auto-retry will resume
      if (consecutiveTimeouts >= MAX_CONSECUTIVE_TIMEOUTS) {
        isWeakNetworkValue = true;
        break;
      }

      currentItemLabelValue = op.label;
      updateItemStatus(op.id, 'syncing');

      try {
        await executeReplayOp(op, currentUid);
        // Server acknowledged commit — safe to remove from durable queue immediately!
        consecutiveTimeouts = 0;
        isWeakNetworkValue = false;
        syncedCount += 1;
        batchDoneValue += 1;
        lastSyncedAtValue = recordLastSyncedNow();
        removeReplayOpConfirmed(op.id);
        updateItemStatus(op.id, 'synced');
      } catch (firstErr) {
        let finalErr: unknown = firstErr;
        let recovered = false;

        // Before marking failed on timeout/ambiguous network error, verify directly with server
        if (isTransientNetworkError(firstErr)) {
          const confirmedOnServer = await confirmOpOnServer(op);
          if (confirmedOnServer) {
            recovered = true;
            consecutiveTimeouts = 0;
            isWeakNetworkValue = false;
            syncedCount += 1;
            batchDoneValue += 1;
            lastSyncedAtValue = recordLastSyncedNow();
            removeReplayOpConfirmed(op.id);
            updateItemStatus(op.id, 'synced');
          }
        } else if (isPermissionDeniedError(firstErr)) {
          if (!forcedTokenRefreshDone) {
            forcedTokenRefreshDone = true;
            await ensureFreshAuthToken(true);
            await new Promise<void>((r) => setTimeout(r, 600));
          }
          try {
            await executeReplayOp(op, currentUid);
            recovered = true;
            consecutiveTimeouts = 0;
            isWeakNetworkValue = false;
            syncedCount += 1;
            batchDoneValue += 1;
            lastSyncedAtValue = recordLastSyncedNow();
            removeReplayOpConfirmed(op.id);
            updateItemStatus(op.id, 'synced');
          } catch (retryErr) {
            finalErr = retryErr;
            // For non-merge setDoc, check if the server already saved it on a previous dropped ACK
            if (
              op.opType === 'set' &&
              !op.merge &&
              isPermissionDeniedError(retryErr) &&
              (await confirmOpOnServer(op))
            ) {
              recovered = true;
              consecutiveTimeouts = 0;
              syncedCount += 1;
              batchDoneValue += 1;
              lastSyncedAtValue = recordLastSyncedNow();
              removeReplayOpConfirmed(op.id);
              updateItemStatus(op.id, 'synced');
            }
          }
        }

        if (recovered) continue;

        const msg = finalErr instanceof Error ? finalErr.message : String(finalErr);
        const code =
          typeof finalErr === 'object' && finalErr !== null && 'code' in finalErr
            ? String((finalErr as { code?: unknown }).code || '').toLowerCase()
            : '';
        const isTransient = isTransientNetworkError(finalErr);
        const retries = op.retryCount ?? 0;

        if (
          isTransient ||
          (isPermissionDeniedError(finalErr) && retries < 3) ||
          (code === 'not-found' && op.opType === 'update' && retries < 2)
        ) {
          if (isTransient) {
            consecutiveTimeouts += 1;
            isWeakNetworkValue = true;
          }
          blockedDocKeys.add(docKey);
          // NEVER remove from queue on weak network or transient error — persist updated retryCount
          updateReplayOpMetadata(op.id, {
            retryCount: retries + 1,
            failedPermanent: false,
            lastError: msg.slice(0, 160),
          });
          updateItemStatus(op.id, 'pending');
        } else {
          errorCount += 1;
          batchFailedValue += 1;
          lastErrorMsg = msg;
          blockedDocKeys.add(docKey);
          // Keep failed operation in IndexedDB marked failedPermanent so user NEVER loses offline work
          updateReplayOpMetadata(op.id, {
            retryCount: retries + 1,
            failedPermanent: true,
            lastError: msg.slice(0, 160),
          });
          updateItemStatus(op.id, 'error', msg.slice(0, 160));
        }
      }
    }
  } finally {
    replayingInFlight = false;
    currentItemLabelValue = null;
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

  const activeRemaining = replayOps.filter((op) => !op.failedPermanent).length;

  if (typeof window !== 'undefined' && (syncedCount > 0 || errorCount > 0)) {
    window.dispatchEvent(
      new CustomEvent('nkanga-sync-completed', {
        detail: {
          syncedCount,
          errorCount,
          remaining: activeRemaining,
          lastError: lastErrorMsg ? lastErrorMsg.slice(0, 160) : undefined,
        },
      })
    );
  }

  if (syncedCount > 0) {
    lastSyncedAtValue = recordLastSyncedNow();
    emitSyncToast(
      activeRemaining === 0 ? 'Sincronização concluída no Firebase' : 'Sincronização parcial concluída',
      activeRemaining === 0
        ? `${syncedCount} registo(s) confirmado(s) e guardado(s) no Firebase.`
        : `${syncedCount} registo(s) guardado(s) no Firebase. ${activeRemaining} ainda protegido(s) na fila.`,
      activeRemaining === 0 ? 'synced' : 'queued'
    );
  } else if (isWeakNetworkValue && activeRemaining > 0) {
    emitSyncToast(
      'Rede fraca — dados protegidos na fila',
      `${activeRemaining} registo(s) continuam guardados offline e serão reenviados automaticamente.`,
      'offline',
      4500
    );
  }

  syncStateValue = activeRemaining === 0 ? 'synced' : 'idle';
  notify();

  if (activeRemaining === 0 && batchTotalValue > 0) {
    scheduleProgressReset(2600);
  }

  if (replayQueuedAfterCurrent) {
    replayQueuedAfterCurrent = false;
    if (hasPendingSyncWork() && (typeof navigator === 'undefined' || navigator.onLine)) {
      scheduleAutoSync(400);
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
    isWeakNetworkValue = false;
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
    isWeakNetworkValue = false;
  }
}

function markConfirmedIdleIfClean() {
  const hasReplayPending = replayOps.some((op) => !op.failedPermanent);
  const hasInFlightFast = inFlightFastCommitIds.size > 0;
  if (hasReplayPending || hasInFlightFast) {
    syncStateValue = 'idle';
    notify();
    if (hasReplayPending) {
      scheduleAutoSync(2000);
    }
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
      'Todos os registos da fila foram confirmados no Firebase.',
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
      new Promise<void>((resolve) => setTimeout(resolve, 6500)),
    ]);
    const stillHasReplay = replayOps.some((op) => !op.failedPermanent);
    const stillInFlight = inFlightFastCommitIds.size > 0;
    if (stillHasReplay || stillInFlight || !pendingWritesFinished) {
      if (!pendingWritesFinished) isWeakNetworkValue = true;
      syncStateValue = 'idle';
      notify();
      scheduleAutoSync(3000);
      return false;
    }
    markConfirmedIdleIfClean();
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

  requestPersistentOfflineStorage();
  void hydrateReplayQueueFromIDB();

  onAuthStateChanged(auth, (user) => {
    if (user && (typeof navigator === 'undefined' || navigator.onLine)) {
      autoSyncAttempt = 0;
      scheduleAutoSync(200);
    }
  });

  // Update lastSyncedAt ONLY — never blindly mark unconfirmed queue items as "synced" here!
  onSnapshotsInSync(db, () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    if (replayOps.some((op) => !op.failedPermanent) || inFlightFastCommitIds.size > 0) return;
    lastSyncedAtValue = recordLastSyncedNow();
    notify();
  });

  window.addEventListener('online', () => {
    isOnlineState = true;
    isWeakNetworkValue = false;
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
    currentItemLabelValue = null;
    if (autoSyncTimer) {
      clearTimeout(autoSyncTimer);
      autoSyncTimer = null;
    }
    emitSyncToast(
      'Modo offline ativo',
      'Pode continuar a trabalhar; tudo fica guardado no dispositivo até confirmação no Firebase.',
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
    } else {
      // Flush compact backup mirror synchronously & kick off IDB + snapshot flushes before backgrounding
      writeReplayBackupSync(replayOps);
      void flushOfflineReplayPersistence();
      void flushOfflineSnapshotWrites();
    }
  });
  window.addEventListener('pagehide', () => {
    writeReplayBackupSync(replayOps);
    void flushOfflineReplayPersistence();
    void flushOfflineSnapshotWrites();
  });
  window.addEventListener('beforeunload', () => {
    writeReplayBackupSync(replayOps);
    void flushOfflineSnapshotWrites();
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
  }, 10000);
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
            ...(error
              ? { error }
              : status === 'synced' || status === 'pending'
              ? { error: undefined }
              : {}),
          }
        : item
    )
  );
  persistQueue();
  notify();
}

/**
 * Executes a Firestore write with offline-first zero-loss guarantees:
 * - When `fallbackReplay` is provided, immediately writes the durable replay op to IndexedDB
 *   + sync backup mirror using the SAME ID (so no duplicate queue counts!).
 * - Removes the op from the durable queue and marks it `'synced'` ONLY when the Firebase
 *   backend confirms the write succeeded.
 * - If offline or slow (> timeoutMs), resolves smoothly so the UI stays fast while keeping
 *   the operation safely persisted for automatic retry until confirmed.
 */
export async function fastCommit<T>(
  label: string,
  target: string,
  writePromise: Promise<T>,
  options?: {
    timeoutMs?: number;
    silentToast?: boolean;
    toastOnSuccess?: boolean;
    fallbackReplay?: Omit<OfflineReplayOperation, 'id' | 'createdAt'>;
    fallbackReplays?: Array<Omit<OfflineReplayOperation, 'id' | 'createdAt'>>;
  }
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

  // Immediately enroll ALL fallback replay ops (single or batch) BEFORE touching the network
  // so closing the tab or losing signal 50ms after Save NEVER loses any record.
  const allFallbackOps: Array<Omit<OfflineReplayOperation, 'id' | 'createdAt'>> = [];
  if (options?.fallbackReplays && options.fallbackReplays.length > 0) {
    allFallbackOps.push(...options.fallbackReplays);
  } else if (options?.fallbackReplay) {
    allFallbackOps.push(options.fallbackReplay);
  }

  const enrolledReplayIds: string[] = [];
  allFallbackOps.forEach((op, idx) => {
    const enrolledId = enqueueOfflineReplay(op, {
      silentToast: true,
      ...(idx === 0 ? { existingItemId: itemId } : {}),
      skipAutoSync: online,
    });
    enrolledReplayIds.push(enrolledId);
    if (idx > 0) {
      inFlightFastCommitIds.add(enrolledId);
    }
  });

  inFlightFastCommitIds.add(itemId);
  notify();

  const clearEnrolledInFlight = () => {
    inFlightFastCommitIds.delete(itemId);
    for (const rId of enrolledReplayIds) {
      inFlightFastCommitIds.delete(rId);
    }
  };

  const confirmSettledSuccess = () => {
    clearEnrolledInFlight();
    for (const rId of enrolledReplayIds) {
      removeReplayOpConfirmed(rId);
      if (rId !== itemId) {
        updateItemStatus(rId, 'synced');
      }
    }
    enrolledReplayIds.length = 0;
    lastSyncedAtValue = recordLastSyncedNow();
    updateItemStatus(itemId, 'synced');
  };

  const handleSettledError = (err: unknown, wasOfflineOrTimedOut: boolean) => {
    clearEnrolledInFlight();
    const msg = err instanceof Error ? err.message : String(err);
    const isTransient = isTransientNetworkError(err) || (typeof navigator !== 'undefined' && !navigator.onLine);
    if (isTransient) {
      isWeakNetworkValue = true;
      updateItemStatus(itemId, 'pending');
      for (const rId of enrolledReplayIds) {
        updateReplayOpMetadata(rId, {
          failedPermanent: false,
          lastError: msg.slice(0, 160),
        });
        if (rId !== itemId) {
          updateItemStatus(rId, 'pending');
        }
      }
      scheduleAutoSync(2000);
      return { treatedAsPending: true, msg };
    }
    const friendlyMsg =
      /permission|insufficient/i.test(msg) && !auth.currentUser
        ? 'Sessão offline precisa de autenticação online para gravar no servidor.'
        : msg.slice(0, 140);
    for (const rId of enrolledReplayIds) {
      updateReplayOpMetadata(rId, {
        failedPermanent: true,
        lastError: friendlyMsg.slice(0, 160),
      });
      if (rId !== itemId) {
        updateItemStatus(rId, 'error', friendlyMsg.slice(0, 180));
      }
    }
    updateItemStatus(itemId, 'error', friendlyMsg.slice(0, 180));
    if (wasOfflineOrTimedOut) {
      emitSyncToast('Erro ao sincronizar', `${label}: ${friendlyMsg}`, 'error', 7000);
    }
    return { treatedAsPending: false, msg: friendlyMsg };
  };

  if (!online) {
    updateItemStatus(itemId, 'pending');
    if (!options?.silentToast) {
      emitSyncToast(
        'Guardado no dispositivo (Offline)',
        `"${label}" só sairá da fila após confirmação no Firebase.`,
        'queued'
      );
    }
    // Always attach settlement handlers so offline Firestore writes never emit unhandled rejections
    void writePromise
      .then(() => {
        confirmSettledSuccess();
      })
      .catch((err: unknown) => {
        handleSettledError(err, true);
      });
    return;
  }

  let settled = false;
  let timedOut = false;
  let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
  const timeoutMs = options?.timeoutMs ?? 4500;

  try {
    await Promise.race([
      writePromise.then(() => {
        settled = true;
        if (timeoutHandle) {
          clearTimeout(timeoutHandle);
          timeoutHandle = null;
        }
        confirmSettledSuccess();
        if ((timedOut || options?.toastOnSuccess) && !options?.silentToast) {
          emitSyncToast(
            'Guardado no Firebase',
            `"${label}" foi confirmado no servidor.`,
            'synced'
          );
        }
      }),
      new Promise<void>((resolve) => {
        timeoutHandle = setTimeout(() => {
          timeoutHandle = null;
          if (settled) {
            resolve();
            return;
          }
          timedOut = true;
          isWeakNetworkValue = true;
          updateItemStatus(itemId, 'pending');
          if (!options?.silentToast) {
            emitSyncToast(
              'Rede fraca — guardado na fila',
              `"${label}" ficou protegido offline e sairá da fila após confirmação.`,
              'queued',
              3800
            );
          }
          scheduleAutoSync(2500);
          resolve();
        }, timeoutMs);
      }),
    ]);

    if (timedOut && !settled) {
      void writePromise
        .then(() => {
          settled = true;
          confirmSettledSuccess();
          emitSyncToast(
            'Confirmado no Firebase',
            `"${label}" foi sincronizado com sucesso.`,
            'synced'
          );
        })
        .catch((err: unknown) => {
          settled = true;
          handleSettledError(err, true);
        });
    }
  } catch (err: unknown) {
    settled = true;
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
      timeoutHandle = null;
    }
    const result = handleSettledError(err, false);
    if (result.treatedAsPending) {
      if (!options?.silentToast) {
        emitSyncToast(
          'Guardado no dispositivo (Offline)',
          `"${label}" ficou na fila para sincronização automática.`,
          'queued'
        );
      }
      return;
    }
    emitSyncToast('Erro ao gravar no servidor', `${label}: ${result.msg}`, 'error', 7000);
    throw err;
  }
}

export function clearSyncedQueueItems(): void {
  // Never discard pending, syncing, or errored items — only clear completed synced history entries
  queueItems = queueItems.filter(
    (item) => item.status === 'pending' || item.status === 'syncing' || item.status === 'error'
  );
  persistQueue();
  notify();
}

export function discardFailedReplayItem(id: string): void {
  const target = queueItems.find((item) => item.id === id);
  // Only allow discarding permanently failed items, never active pending ones
  if (target && target.status !== 'error') {
    const replay = replayOps.find((op) => op.id === id);
    if (replay && !replay.failedPermanent) return;
  }
  replayOps = replayOps.filter((op) => op.id !== id);
  queueItems = queueItems.filter((item) => item.id !== id);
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
  isWeakNetworkValue = false;
  autoSyncAttempt = 0;
  notify();
  return syncPendingWritesNow();
}

export function getSyncSnapshot(): SyncSnapshot {
  const activeReplayCount = replayOps.filter((op) => !op.failedPermanent).length;
  const activeQueueCount = queueItems.filter(
    (i) => i.status === 'pending' || i.status === 'syncing'
  ).length;
  const activePending = Math.max(activeQueueCount, activeReplayCount);
  const progressPercent = computeSyncProgress(
    batchTotalValue,
    batchDoneValue,
    batchFailedValue,
    activePending
  );
  return {
    items: queueItems,
    isOnline: isOnlineState,
    syncState: syncStateValue,
    lastSyncedAt: lastSyncedAtValue,
    toast: activeToast,
    replayCount: activeReplayCount,
    batchTotal: batchTotalValue,
    batchDone: batchDoneValue,
    batchFailed: batchFailedValue,
    progressPercent,
    currentItemLabel: currentItemLabelValue,
    isWeakNetwork: isWeakNetworkValue,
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
    discardFailed: discardFailedReplayItem,
    dismissToast: dismissSyncToast,
  };
}
