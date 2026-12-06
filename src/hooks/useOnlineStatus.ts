import { useEffect, useRef, useState } from 'react';
import { onSnapshotsInSync, waitForPendingWrites } from 'firebase/firestore';
import { db } from '../lib/firebase';

export interface OnlineStatusState {
  isOnline: boolean;
  syncState: 'idle' | 'syncing' | 'synced';
}

export function useOnlineStatus(): OnlineStatusState {
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [syncState, setSyncState] = useState<'idle' | 'syncing' | 'synced'>('idle');
  const wasOfflineRef = useRef<boolean>(
    typeof navigator !== 'undefined' ? !navigator.onLine : false
  );

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    let firstSyncDone = false;

    const markSyncedTemporarily = () => {
      setSyncState('synced');
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        setSyncState('idle');
      }, 4000);
    };

    const unsubSync = onSnapshotsInSync(db, () => {
      if (!navigator.onLine) return;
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
      setSyncState('syncing');
      void waitForPendingWrites(db)
        .catch(() => undefined)
        .finally(() => {
          wasOfflineRef.current = false;
          markSyncedTemporarily();
        });
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      unsubSync();
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      if (timer) clearTimeout(timer);
    };
  }, []);

  return { isOnline, syncState };
}

