// Client-side anti-bot, input sanitization, safe URL validation, and rate-limit helpers.

const SAFE_EXTERNAL_SCHEMES = new Set(['http:', 'https:', 'mailto:', 'tel:']);

/**
 * Validates that a URL is safe for navigation or media display (blocks javascript:, vbscript:, etc.).
 * Allows same-origin relative paths, blob:, http(s):, and image data URLs only when explicitly permitted.
 */
export function isSafeMediaOrLinkUrl(
  rawUrl?: string | null,
  options: { allowDataImage?: boolean; allowBlob?: boolean } = {}
): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;

  // Reject control characters and whitespace-obfuscated schemes
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return false;

  if (trimmed.startsWith('/') || trimmed.startsWith('./') || trimmed.startsWith('../')) {
    return true;
  }

  const lower = trimmed.toLowerCase();
  if (lower.startsWith('javascript:') || lower.startsWith('vbscript:')) {
    return false;
  }
  if (lower.startsWith('data:')) {
    if (!options.allowDataImage) return false;
    return /^data:image\/(?:jpeg|jpg|png|webp|gif);base64,[a-z0-9+/=]+$/i.test(trimmed);
  }
  if (lower.startsWith('blob:')) {
    return Boolean(options.allowBlob);
  }

  try {
    const parsed = new URL(trimmed);
    return SAFE_EXTERNAL_SCHEMES.has(parsed.protocol);
  } catch {
    return false;
  }
}

/**
 * Neutralizes CSV/Excel formula injection (DDE attacks) when exporting user-supplied text.
 * Leaves plain numbers and safe text intact while prefixing formula-leading characters with `'`.
 */
export function escapeSafeCsvCell(value: unknown): string {
  const raw = String(value ?? '').replace(/\r?\n/g, ' ');
  if (raw.length > 0 && /^[=+\-@\t\r]/.test(raw)) {
    return `'${raw}`;
  }
  return raw;
}

/**
 * Checks whether an auth submission shows bot-like signals:
 * - hidden honeypot input was filled
 * - form was submitted unrealistically fast (< minElapsedMs) after opening
 */
export function detectBotSubmissionSignals(params: {
  honeypotValue?: string;
  formOpenedAtMs?: number;
  minElapsedMs?: number;
}): boolean {
  if (typeof params.honeypotValue === 'string' && params.honeypotValue.trim().length > 0) {
    return true;
  }
  if (
    typeof params.formOpenedAtMs === 'number' &&
    params.formOpenedAtMs > 0 &&
    typeof params.minElapsedMs === 'number' &&
    Date.now() - params.formOpenedAtMs < params.minElapsedMs
  ) {
    return true;
  }
  return false;
}

const RATE_LIMIT_PREFIX = 'nkanga_rl_v1_';

interface RateLimitState {
  attempts: number[];
  blockedUntilMs: number;
}

function readRateLimitState(actionKey: string): RateLimitState {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) {
      return { attempts: [], blockedUntilMs: 0 };
    }
    const raw = window.sessionStorage.getItem(`${RATE_LIMIT_PREFIX}${actionKey}`);
    if (!raw) return { attempts: [], blockedUntilMs: 0 };
    const parsed = JSON.parse(raw) as Partial<RateLimitState>;
    return {
      attempts: Array.isArray(parsed.attempts)
        ? parsed.attempts.filter((n): n is number => typeof n === 'number')
        : [],
      blockedUntilMs: typeof parsed.blockedUntilMs === 'number' ? parsed.blockedUntilMs : 0,
    };
  } catch {
    return { attempts: [], blockedUntilMs: 0 };
  }
}

function writeRateLimitState(actionKey: string, state: RateLimitState): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    window.sessionStorage.setItem(`${RATE_LIMIT_PREFIX}${actionKey}`, JSON.stringify(state));
  } catch {
    // Ignore storage quota or restricted iframe errors
  }
}

export function getAuthCooldownSeconds(actionKey: string): number {
  const state = readRateLimitState(actionKey);
  const remainingMs = state.blockedUntilMs - Date.now();
  return remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0;
}

export function recordAuthAttemptFailure(
  actionKey: string,
  options: { maxAttempts?: number; windowMs?: number; cooldownMs?: number } = {}
): { blocked: boolean; cooldownSeconds: number } {
  const maxAttempts = options.maxAttempts ?? 6;
  const windowMs = options.windowMs ?? 2 * 60 * 1000;
  const cooldownMs = options.cooldownMs ?? 60 * 1000;
  const now = Date.now();

  const current = readRateLimitState(actionKey);
  const fresh = current.attempts.filter((t) => now - t < windowMs);
  fresh.push(now);

  let blockedUntilMs = current.blockedUntilMs;
  let blocked = false;
  if (fresh.length >= maxAttempts) {
    blockedUntilMs = now + cooldownMs;
    blocked = true;
  }

  writeRateLimitState(actionKey, { attempts: fresh, blockedUntilMs });
  return {
    blocked,
    cooldownSeconds: blocked ? Math.ceil(cooldownMs / 1000) : 0,
  };
}

export function clearAuthAttemptFailures(actionKey: string): void {
  writeRateLimitState(actionKey, { attempts: [], blockedUntilMs: 0 });
}

/**
 * Basic password strength check for new account registrations.
 * Keeps existing accounts able to sign in unaffected.
 */
export function validateStrongPassword(password: string): string | null {
  if (!password || password.length < 8) {
    return 'Por segurança, a palavra-passe deve ter pelo menos 8 caracteres.';
  }
  if (!/[a-zA-Z]/.test(password) || !/[0-9]/.test(password)) {
    return 'Por segurança, combine pelo menos uma letra e um número na palavra-passe.';
  }
  return null;
}

/**
 * Extracts a friendly semantic version label (e.g., "1.4.0") from a build version string.
 */
export function formatDisplayVersion(buildVersion?: string | null): string {
  if (!buildVersion) return '';
  const match = buildVersion.match(/^(\d+\.\d+\.\d+)/);
  return match ? `v${match[1]}` : buildVersion.slice(0, 18);
}

/**
 * Returns true only when remoteVersion represents a strictly newer build than localVersion.
 * Compares major.minor.patch numerically first, then the trailing ISO timestamp string.
 * Prevents stale overwritten version.json files (e.g. from an older branch) from triggering downgrade alerts.
 */
export function isRemoteVersionNewer(
  localVersion?: string | null,
  remoteVersion?: string | null
): boolean {
  const local = (localVersion || '').trim();
  const remote = (remoteVersion || '').trim();
  if (!remote || !local || remote === local) return false;

  const parse = (v: string) => {
    const match = v.match(/^(\d+)\.(\d+)\.(\d+)(?:-(.+))?$/);
    if (!match) return null;
    return {
      major: Number(match[1]),
      minor: Number(match[2]),
      patch: Number(match[3]),
      suffix: match[4] || '',
    };
  };

  const l = parse(local);
  const r = parse(remote);
  if (!l || !r) return true;

  if (r.major !== l.major) return r.major > l.major;
  if (r.minor !== l.minor) return r.minor > l.minor;
  if (r.patch !== l.patch) return r.patch > l.patch;

  if (r.suffix && l.suffix) {
    return r.suffix > l.suffix;
  }
  return Boolean(r.suffix && !l.suffix);
}

