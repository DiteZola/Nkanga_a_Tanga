import { useEffect, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';

type UpdateListener = (state: PWAUpdateSnapshot) => void;

export interface PWAUpdateSnapshot {
  needRefresh: boolean;
  offlineReady: boolean;
  updating: boolean;
  remoteVersion: string | null;
}

const LOCAL_VERSION =
  typeof __APP_BUILD_VERSION__ !== 'undefined' ? __APP_BUILD_VERSION__ : '';

let initialized = false;
let currentState: PWAUpdateSnapshot = {
  needRefresh: false,
  offlineReady: false,
  updating: false,
  remoteVersion: null,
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

async function checkRemoteVersionJson(): Promise<void> {
  if (typeof window === 'undefined' || !navigator.onLine || !LOCAL_VERSION) {
    return;
  }
  try {
    const res = await fetch(`./version.json?t=${Date.now()}`, {
      cache: 'no-store',
      headers: { 'Cache-Control': 'no-cache, no-store, must-revalidate' },
    });
    if (!res.ok) return;
    const contentType = res.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) return;
    const data = (await res.json()) as { version?: string };
    if (data?.version && data.version !== LOCAL_VERSION) {
      emitState({
        needRefresh: true,
        remoteVersion: data.version,
      });
    }
  } catch {
    // Ignore transient offline/dev fetch errors
  }
}

export function initPWAUpdater(): void {
  if (initialized || typeof window === 'undefined') {
    return;
  }
  initialized = true;

  const runVersionCheck = () => {
    if (!navigator.onLine) return;
    void checkRemoteVersionJson();
    if (swRegistration) {
      void swRegistration.update().catch(() => undefined);
    }
  };

  // Run regardless of Service Worker availability (important for GitHub Pages and iframes)
  void checkRemoteVersionJson();
  setInterval(runVersionCheck, 3 * 60 * 1000);
  window.addEventListener('focus', runVersionCheck);
  window.addEventListener('online', runVersionCheck);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      runVersionCheck();
    }
  });

  if (!('serviceWorker' in navigator)) {
    return;
  }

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
        runVersionCheck();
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
    }
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations().catch(() => []);
      for (const reg of regs) {
        if (reg.waiting) {
          reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        }
        await reg.update().catch(() => undefined);
      }
    }
    if ('caches' in window && currentState.remoteVersion) {
      const names = await caches.keys().catch(() => []);
      for (const name of names) {
        if (name.includes('workbox') || name.includes('precache')) {
          await caches.delete(name).catch(() => undefined);
        }
      }
    }
  } catch {
    // Proceed to hard reload below
  }
  const url = new URL(window.location.href);
  url.searchParams.set('_v', String(Date.now()));
  window.location.replace(url.toString());
}

export function dismissPWAOfflineReady(): void {
  emitState({ offlineReady: false });
}

export function usePWAUpdate(): PWAUpdateSnapshot & {
  localVersion: string;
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
    if (!navigator.onLine) return;
    await checkRemoteVersionJson();
    if (swRegistration) {
      await swRegistration.update().catch(() => undefined);
    }
  };

  return {
    ...snapshot,
    localVersion: LOCAL_VERSION,
    applyUpdate: triggerPWAUpdate,
    checkForUpdatesNow,
  };
}
