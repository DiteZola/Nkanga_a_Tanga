import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { initPWAUpdater } from './hooks/usePWAUpdate';
import { hydrateOfflineCacheFromIDB } from './lib/offlineCache';
import { hydrateReplayQueueFromIDB } from './lib/offlineSyncQueue';

initPWAUpdater();

const rootEl = document.getElementById('root')!;

async function bootstrapApp() {
  await Promise.race([
    Promise.allSettled([hydrateOfflineCacheFromIDB(), hydrateReplayQueueFromIDB()]),
    new Promise<void>((resolve) => setTimeout(resolve, 1000)),
  ]);
  createRoot(rootEl).render(<App />);
}

void bootstrapApp();
