import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';
import { initPWAUpdater } from './hooks/usePWAUpdate';
import { hydrateOfflineCacheFromIDB } from './lib/offlineCache';
import { hydrateReplayQueueFromIDB } from './lib/offlineSyncQueue';

initPWAUpdater();
void hydrateOfflineCacheFromIDB();
void hydrateReplayQueueFromIDB();

createRoot(document.getElementById('root')!).render(<App />);
