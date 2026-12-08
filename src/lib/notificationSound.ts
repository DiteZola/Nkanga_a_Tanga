const MUTE_KEY = 'nkanga_notifications_muted_v1';

let sharedAudioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  try {
    if (!sharedAudioCtx) {
      sharedAudioCtx = new Ctx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume().catch(() => undefined);
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

export function isNotificationSoundMuted(): boolean {
  try {
    return localStorage.getItem(MUTE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setNotificationSoundMuted(muted: boolean): void {
  try {
    localStorage.setItem(MUTE_KEY, muted ? '1' : '0');
  } catch {
    // Ignore storage errors
  }
}

function playToneSequence(notes: Array<{ freq: number; delay: number; duration: number; gain: number }>) {
  if (isNotificationSoundMuted()) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  const baseTime = ctx.currentTime;
  for (const n of notes) {
    try {
      const osc = ctx.createOscillator();
      const gainNode = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(n.freq, baseTime + n.delay);

      gainNode.gain.setValueAtTime(0.0001, baseTime + n.delay);
      gainNode.gain.exponentialRampToValueAtTime(n.gain, baseTime + n.delay + 0.02);
      gainNode.gain.exponentialRampToValueAtTime(0.0001, baseTime + n.delay + n.duration);

      osc.connect(gainNode);
      gainNode.connect(ctx.destination);
      osc.start(baseTime + n.delay);
      osc.stop(baseTime + n.delay + n.duration + 0.02);
    } catch {
      // Ignore audio scheduling errors before user gesture
    }
  }
}

/**
 * Distinct warm dual-tone chime when a chat message arrives (100% offline Web Audio API).
 */
export function playMessageNotificationSound(): void {
  playToneSequence([
    { freq: 659.25, delay: 0, duration: 0.14, gain: 0.12 },
    { freq: 880.0, delay: 0.11, duration: 0.22, gain: 0.14 },
  ]);
}

/**
 * Gentle chime when another family member logs in / comes online.
 */
export function playOnlineNotificationSound(): void {
  playToneSequence([
    { freq: 523.25, delay: 0, duration: 0.12, gain: 0.08 },
    { freq: 783.99, delay: 0.09, duration: 0.18, gain: 0.09 },
  ]);
}
