import { useEffect, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';

type UpdateListener = (state: PWAUpdateSnapshot) => void;

export interface PWAUpdateSnapshot {
  needRefresh: boolean;
  offlineReady: boolean;
  updating: boolean;
}

let initialized = false;
let currentState: PWAUpdateSnapshot = {
  needRefresh: false,
  offlineReady: false,
  updating: false,
};
let updateSWFn: ((reloadPage?: boolean) => Promise<void>) | null = null;
let swRegistration: ServiceWorkerRegistration | null = null;
const listeners = new Set<UpdateListener>();

function emitState(partial: Partial<PWAUpdateSnapshot>) {
  currentState = { ...currentState, ...partial };
  for (const listener of listeners) {
    listener(currentState);
  }
}

export function initPWAUpdater(): void {
  if (initialized || typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }
  initialized = true;

  try {
    updateSWFn = registerSW({
      immediate: true,
      onNeedRefresh() {
        emitState({ needRefresh: true });
      },
      onOfflineReady() {
        emitState({ offlineReady: true });
        setTimeout(() => {
          emitState({ offlineReady: false });
        }, 4000);
      },
      onRegisteredSW(_swUrl, registration) {
        if (!registration) return;
        swRegistration = registration;

        const checkUpdate = () => {
          if (navigator.onLine) {
            void registration.update().catch(() => undefined);
          }
        };

        // Periodic version check (every 3 minutes) + on focus + on reconnect
        setInterval(checkUpdate, 3 * 60 * 1000);
        window.addEventListener('focus', checkUpdate);
        window.addEventListener('online', checkUpdate);
      },
    });
  } catch {
    // Keep app startup resilient in restricted iframe environments
  }
}

export async function triggerPWAUpdate(): Promise<void> {
  if (currentState.updating) return;
  emitState({ updating: true });
  try {
    if (updateSWFn) {
      await updateSWFn(true);
    } else if (swRegistration) {
      await swRegistration.update();
      window.location.reload();
    } else {
      window.location.reload();
    }
  } catch {
    window.location.reload();
  }
}

export function dismissPWAOfflineReady(): void {
  emitState({ offlineReady: false });
}

export function usePWAUpdate(): PWAUpdateSnapshot & {
  applyUpdate: () => Promise<void>;
  checkForUpdatesNow: () => Promise<void>;
} {
  const [snapshot, setSnapshot] = useState<PWAUpdateSnapshot>(currentState);

  useEffect(() => {
    initPWAUpdater();
    const listener: UpdateListener = (next) => setSnapshot(next);
    listeners.add(listener);
    setSnapshot(currentState);
    return () => {
      listeners.delete(listener);
    };
  }, []);

  const checkForUpdatesNow = async () => {
    if (swRegistration && navigator.onLine) {
      await swRegistration.update().catch(() => undefined);
    }
  };

  return {
    ...snapshot,
    applyUpdate: triggerPWAUpdate,
    checkForUpdatesNow,
  };
}
