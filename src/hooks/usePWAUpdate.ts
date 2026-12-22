import { useEffect, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';
import { isRemoteVersionNewer } from '../lib/securityGuard';

type UpdateListener = (state: PWAUpdateSnapshot) => void;

export interface PWAUpdateSnapshot {
  needRefresh: boolean;
  offlineReady: boolean;
  updating: boolean;
  remoteVersion: string | null;
  remoteBuiltAt: string | null;
}

const LOCAL_VERSION =
  typeof __APP_BUILD_VERSION__ !== 'undefined' ? __APP_BUILD_VERSION__ : '';

let initialized = false;
let currentState: PWAUpdateSnapshot = {
  needRefresh: false,
  offlineReady: false,
  updating: false,
  remoteVersion: null,
  remoteBuiltAt: null,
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

function getAppRootUrl(): string {
  if (typeof window === 'undefined') return './';
  try {
    if (import.meta.url && import.meta.url.includes('/assets/')) {
      return new URL('../', import.meta.url).toString();
    }
    return new URL('./', document.baseURI || window.location.href).toString();
  } catch {
    return './';
  }
}

function getVersionUrlCandidates(): string[] {
  if (typeof window === 'undefined') return ['./version.json'];
  const urls: string[] = [];
  try {
    if (import.meta.url && import.meta.url.includes('/assets/')) {
      urls.push(new URL('../version.json', import.meta.url).toString());
    }
  } catch {
    // Ignore
  }
  try {
    urls.push(new URL('version.json', document.baseURI || window.location.href).toString());
  } catch {
    // Ignore
  }
  urls.push('./version.json');
  return Array.from(new Set(urls));
}

async function fetchVersionFresh(url: string): Promise<Response | null> {
  try {
    return await fetch(url, {
      cache: 'no-store',
      headers: {
        'Cache-Control': 'no-cache, no-store, must-revalidate',
        Pragma: 'no-cache',
      },
    });
  } catch {
    try {
      return await fetch(url, { cache: 'reload' });
    } catch {
      return null;
    }
  }
}

async function checkRemoteVersionJson(): Promise<boolean> {
  if (typeof window === 'undefined' || !navigator.onLine || !LOCAL_VERSION) {
    return false;
  }
  const candidates = getVersionUrlCandidates();
  for (const basePath of candidates) {
    try {
      const separator = basePath.includes('?') ? '&' : '?';
      const res = await fetchVersionFresh(`${basePath}${separator}t=${Date.now()}`);
      if (!res || !res.ok) continue;
      const rawText = await res.text();
      if (!rawText || rawText.trim().startsWith('<')) continue;
      const data = JSON.parse(rawText) as { version?: string; builtAt?: string };
      if (data?.version && isRemoteVersionNewer(LOCAL_VERSION, data.version)) {
        emitState({
          needRefresh: true,
          remoteVersion: data.version,
          remoteBuiltAt: data.builtAt || null,
        });
        return true;
      }
      if (data?.version) {
        return false;
      }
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
  setInterval(runVersionCheck, 30 * 1000);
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

  const hadInitialController = Boolean(navigator.serviceWorker.controller);
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadInitialController) return;
    void checkRemoteVersionJson().then((found) => {
      if (found || currentState.needRefresh) {
        emitState({ needRefresh: true });
      }
    });
  });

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
        // Drop legacy runtime caches that could hold mixed Vite dev dep hashes
        if ('caches' in window) {
          void caches
            .keys()
            .then((names) =>
              Promise.allSettled(
                names
                  .filter(
                    (name) =>
                      name === 'nkanga-app-runtime-v1' || name === 'nkanga-pages-shell-v1'
                  )
                  .map((name) => caches.delete(name))
              )
            )
            .catch(() => undefined);
        }
        // Ensure root document and core manifest icons are warmed into SW runtime cache for offline cold-start
        if (navigator.onLine) {
          const root = getAppRootUrl();
          void Promise.allSettled([
            fetch(root, { cache: 'no-cache', credentials: 'same-origin' }),
            fetch(window.location.href, { cache: 'no-cache', credentials: 'same-origin' }),
            fetch(new URL('index.html', root).toString(), {
              cache: 'no-cache',
              credentials: 'same-origin',
            }),
            fetch(new URL('manifest.webmanifest', root).toString(), {
              cache: 'no-cache',
              credentials: 'same-origin',
            }),
            fetch(new URL('icon.svg', root).toString(), { credentials: 'same-origin' }),
            fetch(new URL('pwa-192x192.png', root).toString(), { credentials: 'same-origin' }),
            fetch(new URL('pwa-512x512.png', root).toString(), { credentials: 'same-origin' }),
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
    const root = getAppRootUrl();
    // Confirm network reachability before wiping runtime shell caches
    const reachCheck = await fetch(`${new URL('index.html', root).toString()}?t=${Date.now()}`, {
      cache: 'no-store',
    }).catch(() => null);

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
    if (reachCheck && reachCheck.ok && 'caches' in window) {
      const names = await caches.keys().catch(() => []);
      for (const name of names) {
        if (
          name.includes('nkanga-pages-shell') ||
          name.includes('nkanga-app-runtime') ||
          name.includes('workbox') ||
          name.includes('precache')
        ) {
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
