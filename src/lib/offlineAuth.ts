import type { UserAccount } from '../types/family';

const VAULT_STORAGE_KEY = 'nkanga_offline_auth_vault_v1';
const USERNAME_CACHE_KEY = 'nkanga_username_email_cache_v1';
const CACHED_ACCOUNT_UID_PREFIX = 'nkanga_cached_account_v1:';
const CACHED_ACCOUNT_EMAIL_PREFIX = 'nkanga_cached_account_email_v1:';
const OFFLINE_SESSION_KEY = 'nkanga_offline_session_v1';

interface StoredCredentialEntry {
  email: string;
  username?: string;
  uid?: string;
  saltHex: string;
  hashHex: string;
  alg: 'pbkdf2-sha256' | 'js-sha256';
  updatedAt: number;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.length % 2 === 0 ? hex : `0${hex}`;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) || 0;
  }
  return out;
}

function generateSaltBytes(length = 16): Uint8Array {
  const arr = new Uint8Array(length);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < length; i++) {
      arr[i] = Math.floor(Math.random() * 256);
    }
  }
  return arr;
}

// Pure-JS SHA-256 fallback only when crypto.subtle is unavailable (e.g. non-HTTPS local IP)
function fallbackSha256Hex(message: string): string {
  const bytes = new TextEncoder().encode(message);
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);

  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }

  return Array.from(H)
    .map((x) => x.toString(16).padStart(8, '0'))
    .join('');
}

async function deriveVerifierHash(
  password: string,
  saltBytes: Uint8Array,
  alg: 'pbkdf2-sha256' | 'js-sha256'
): Promise<{ hashHex: string; alg: 'pbkdf2-sha256' | 'js-sha256' }> {
  if (
    alg === 'pbkdf2-sha256' &&
    typeof crypto !== 'undefined' &&
    crypto.subtle &&
    typeof crypto.subtle.importKey === 'function'
  ) {
    try {
      const keyMaterial = await crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(password),
        'PBKDF2',
        false,
        ['deriveBits']
      );
      const saltBuffer = new Uint8Array(saltBytes).buffer;
      const derivedBits = await crypto.subtle.deriveBits(
        {
          name: 'PBKDF2',
          salt: saltBuffer,
          iterations: 60000,
          hash: 'SHA-256',
        },
        keyMaterial,
        256
      );
      return {
        hashHex: bytesToHex(new Uint8Array(derivedBits)),
        alg: 'pbkdf2-sha256',
      };
    } catch {
      // Fallback below
    }
  }

  const saltHex = bytesToHex(saltBytes);
  let digest = fallbackSha256Hex(`${saltHex}:${password}`);
  for (let i = 0; i < 64; i++) {
    digest = fallbackSha256Hex(`${saltHex}:${digest}:${password}`);
  }
  return { hashHex: digest, alg: 'js-sha256' };
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function readVaultMap(): Record<string, StoredCredentialEntry> {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(VAULT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, StoredCredentialEntry>) : {};
  } catch {
    return {};
  }
}

function writeVaultMap(map: Record<string, StoredCredentialEntry>): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(VAULT_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore quota limits
  }
}

export function cacheUsernameEmailMapping(usernameRaw: string, emailRaw: string): void {
  if (typeof window === 'undefined') return;
  const cleanUser = usernameRaw.trim().replace(/^@+/, '').toLowerCase();
  const cleanEmail = emailRaw.trim().toLowerCase();
  if (!cleanUser || !cleanEmail.includes('@')) return;
  try {
    const raw = localStorage.getItem(USERNAME_CACHE_KEY);
    const map: Record<string, string> = raw ? JSON.parse(raw) : {};
    map[cleanUser] = cleanEmail;
    localStorage.setItem(USERNAME_CACHE_KEY, JSON.stringify(map));
  } catch {
    // Ignore
  }
}

export function lookupCachedEmailForUsername(usernameRaw: string): string | null {
  if (typeof window === 'undefined') return null;
  const cleanUser = usernameRaw.trim().replace(/^@+/, '').toLowerCase();
  if (!cleanUser) return null;
  try {
    const raw = localStorage.getItem(USERNAME_CACHE_KEY);
    if (raw) {
      const map = JSON.parse(raw) as Record<string, string>;
      if (map[cleanUser]) return map[cleanUser];
    }
    const vault = readVaultMap();
    for (const entry of Object.values(vault)) {
      if (entry.username?.toLowerCase() === cleanUser) {
        return entry.email;
      }
    }
  } catch {
    return null;
  }
  return null;
}

export async function saveOfflineAuthCredential(
  emailRaw: string,
  password: string,
  usernameRaw?: string,
  uid?: string
): Promise<void> {
  const email = emailRaw.trim().toLowerCase();
  if (!email.includes('@') || !password) return;

  const salt = generateSaltBytes(16);
  const preferredAlg =
    typeof crypto !== 'undefined' && Boolean(crypto.subtle) ? 'pbkdf2-sha256' : 'js-sha256';
  const { hashHex, alg } = await deriveVerifierHash(password, salt, preferredAlg);

  const map = readVaultMap();
  const existing = map[email];
  const cleanUsername = usernameRaw?.trim().replace(/^@+/, '').toLowerCase() || existing?.username;

  map[email] = {
    email,
    ...(cleanUsername ? { username: cleanUsername } : {}),
    ...(uid || existing?.uid ? { uid: uid || existing?.uid } : {}),
    saltHex: bytesToHex(salt),
    hashHex,
    alg,
    updatedAt: Date.now(),
  };
  writeVaultMap(map);

  if (cleanUsername) {
    cacheUsernameEmailMapping(cleanUsername, email);
  }
}

export async function verifyOfflineAuthCredential(
  identifierRaw: string,
  password: string
): Promise<{ email: string; uid?: string; username?: string } | null> {
  const trimmed = identifierRaw.trim();
  if (!trimmed || !password) return null;

  const targetEmail =
    !trimmed.startsWith('@') && trimmed.includes('@')
      ? trimmed.toLowerCase()
      : lookupCachedEmailForUsername(trimmed);

  if (!targetEmail) return null;

  const vault = readVaultMap();
  const entry = vault[targetEmail];
  if (!entry) return null;

  const saltBytes = hexToBytes(entry.saltHex);
  const derived = await deriveVerifierHash(password, saltBytes, entry.alg);
  if (!constantTimeEqual(derived.hashHex, entry.hashHex)) {
    return null;
  }

  return {
    email: entry.email,
    uid: entry.uid,
    username: entry.username,
  };
}

function compactUrlForLocalStorage(url?: string): string | undefined {
  if (!url) return undefined;
  if (url.startsWith('data:') && url.length > 1500) return undefined;
  return url;
}

function sanitizeAccountForStorage(account: UserAccount): UserAccount {
  const copy = { ...account };
  delete copy.createdAt;
  delete copy.updatedAt;
  copy.photoUrl = compactUrlForLocalStorage(copy.photoUrl);
  copy.fatherPhotoUrl = compactUrlForLocalStorage(copy.fatherPhotoUrl);
  copy.motherPhotoUrl = compactUrlForLocalStorage(copy.motherPhotoUrl);
  return copy;
}

export function cacheUserAccountLocally(account: UserAccount | null): void {
  if (!account?.uid || typeof window === 'undefined') return;
  try {
    const clean = sanitizeAccountForStorage(account);
    const json = JSON.stringify(clean);
    localStorage.setItem(`${CACHED_ACCOUNT_UID_PREFIX}${account.uid}`, json);
    if (account.email) {
      localStorage.setItem(
        `${CACHED_ACCOUNT_EMAIL_PREFIX}${account.email.trim().toLowerCase()}`,
        json
      );
    }
    if (account.username && account.email) {
      cacheUsernameEmailMapping(account.username, account.email);
    }
  } catch {
    // Ignore quota errors
  }
}

export function readCachedUserAccountByUid(uid: string): UserAccount | null {
  if (typeof window === 'undefined' || !uid) return null;
  try {
    const raw = localStorage.getItem(`${CACHED_ACCOUNT_UID_PREFIX}${uid}`);
    return raw ? (JSON.parse(raw) as UserAccount) : null;
  } catch {
    return null;
  }
}

export function readCachedUserAccountByEmail(emailRaw: string): UserAccount | null {
  if (typeof window === 'undefined' || !emailRaw) return null;
  try {
    const raw = localStorage.getItem(
      `${CACHED_ACCOUNT_EMAIL_PREFIX}${emailRaw.trim().toLowerCase()}`
    );
    return raw ? (JSON.parse(raw) as UserAccount) : null;
  } catch {
    return null;
  }
}

export function saveOfflineSession(account: UserAccount): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(
      OFFLINE_SESSION_KEY,
      JSON.stringify({
        account: sanitizeAccountForStorage(account),
        startedAt: Date.now(),
      })
    );
  } catch {
    // Ignore
  }
}

export function readOfflineSession(): UserAccount | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(OFFLINE_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { account?: UserAccount };
    return parsed?.account || null;
  } catch {
    return null;
  }
}

export function clearOfflineSession(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(OFFLINE_SESSION_KEY);
  } catch {
    // Ignore
  }
}
