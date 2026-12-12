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

async function checkRemoteVersionJson(): Promise<boolean> {
  if (typeof window === 'undefined' || !navigator.onLine || !LOCAL_VERSION) {
    return false;
  }
  const candidates = ['./version.json', `${window.location.pathname.replace(/\/[^/]*$/, '/') }version.json`];
  for (const basePath of Array.from(new Set(candidates))) {
    try {
      const separator = basePath.includes('?') ? '&' : '?';
      const res = await fetch(`${basePath}${separator}t=${Date.now()}`, {
        cache: 'no-store',
        headers: { 'Cache-Control': 'no-cache, no-store, must-revalidate' },
      });
      if (!res.ok) continue;
      const rawText = await res.text();
      if (!rawText || rawText.trim().startsWith('<')) continue;
      const data = JSON.parse(rawText) as { version?: string };
      if (data?.version && data.version !== LOCAL_VERSION) {
        emitState({
          needRefresh: true,
          remoteVersion: data.version,
        });
        return true;
      }
      return false;
    } catch {
      // Try next candidate path
    }
  }
  return false;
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
  setInterval(runVersionCheck, 60 * 1000);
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
        // Ensure root document and core manifest icons are warmed into SW runtime cache for offline cold-start
        if (navigator.onLine) {
          void Promise.allSettled([
            fetch('./', { credentials: 'same-origin' }),
            fetch('./icon.svg', { credentials: 'same-origin' }),
            fetch('./pwa-192x192.png', { credentials: 'same-origin' }),
          ]);
        }
      },
    });
  } catch {
    // Keep app startup resilient in restricted iframe environments
  }
}

export async function triggerPWAUpdate(): Promise<void> {
  if (currentState.updating || !navigator.onLine) return;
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
    if ('caches' in window) {
      const names = await caches.keys().catch(() => []);
      for (const name of names) {
        if (name.includes('workbox') || name.includes('precache') || currentState.remoteVersion) {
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
  checkForUpdatesNow: () => Promise<boolean>;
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

  const checkForUpdatesNow = async (): Promise<boolean> => {
    if (!navigator.onLine) return false;
    const foundJsonUpdate = await checkRemoteVersionJson();
    if (swRegistration) {
      await swRegistration.update().catch(() => undefined);
    }
    return foundJsonUpdate || currentState.needRefresh;
  };

  return {
    ...snapshot,
    localVersion: LOCAL_VERSION,
    applyUpdate: triggerPWAUpdate,
    checkForUpdatesNow,
  };
}
