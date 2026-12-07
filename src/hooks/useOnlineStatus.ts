import { useCallback, useEffect, useRef, useState } from 'react';
import { onSnapshotsInSync, waitForPendingWrites } from 'firebase/firestore';
import { db } from '../lib/firebase';
import { readLastSyncedTimestamp, recordLastSyncedNow } from '../lib/offlineCache';

export interface OnlineStatusState {
  isOnline: boolean;
  syncState: 'idle' | 'syncing' | 'synced';
  lastSyncedAt: number | null;
  syncNow: () => Promise<void>;
}

export function useOnlineStatus(): OnlineStatusState {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [syncState, setSyncState] = useState<'idle' | 'syncing' | 'synced'>('idle');
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(() =>
    readLastSyncedTimestamp()
  );
  const wasOfflineRef = useRef<boolean>(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const markSyncedTemporarily = useCallback(() => {
    const ts = recordLastSyncedNow();
    setLastSyncedAt(ts);
    setSyncState('synced');
    if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    resetTimerRef.current = setTimeout(() => {
      setSyncState('idle');
    }, 4500);
  }, []);

  const syncNow = useCallback(async () => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      setIsOnline(false);
      return;
    }
    setSyncState('syncing');
    try {
      await waitForPendingWrites(db);
      wasOfflineRef.current = false;
      markSyncedTemporarily();
    } catch {
      setSyncState('idle');
    }
  }, [markSyncedTemporarily]);

  useEffect(() => {
    let firstSyncDone = false;

    const unsubSync = onSnapshotsInSync(db, () => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      const ts = recordLastSyncedNow();
      setLastSyncedAt(ts);
      if (wasOfflineRef.current) {
        wasOfflineRef.current = false;
        markSyncedTemporarily();
      } else if (!firstSyncDone) {
        firstSyncDone = true;
      }
    });

    const handleOffline = () => {
      wasOfflineRef.current = true;
      setIsOnline(false);
      setSyncState('idle');
    };

    const handleOnline = () => {
      setIsOnline(true);
      void syncNow();
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      unsubSync();
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
    };
  }, [markSyncedTemporarily, syncNow]);

  return { isOnline, syncState, lastSyncedAt, syncNow };
}
