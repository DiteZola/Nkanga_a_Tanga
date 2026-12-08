import { deleteDoc, doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { normalizeText } from './antiDuplication';
import { db } from './firebase';
import { cacheUsernameEmailMapping, lookupCachedEmailForUsername } from './offlineAuth';
import { FAMILY_ID } from '../types/family';

export const USERNAME_REGEX = /^[a-z0-9_.-]{3,40}$/;

export function normalizeUsernameInput(raw: string): string {
  return raw
    .trim()
    .replace(/^@+/, '')
    .toLowerCase()
    .replace(/\s+/g, '.')
    .replace(/[^a-z0-9_.-]/g, '')
    .slice(0, 40);
}

export function isValidUsername(clean: string): boolean {
  return USERNAME_REGEX.test(clean);
}

export function suggestUsernameFromName(fullName: string): string {
  const base = normalizeText(fullName)
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/\.+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 32);
  if (base.length >= 3) return base;
  return `membro.${Math.random().toString(36).slice(2, 6)}`;
}

export async function isUsernameAvailable(
  rawUsername: string,
  currentUid?: string
): Promise<boolean> {
  const clean = normalizeUsernameInput(rawUsername);
  if (!isValidUsername(clean)) return false;
  try {
    const snap = await getDoc(doc(db, 'usernameIndex', clean));
    if (!snap.exists()) return true;
    const data = snap.data() as { uid?: string };
    return Boolean(currentUid && data?.uid === currentUid);
  } catch {
    return true;
  }
}

export async function resolveEmailForLogin(
  identifierRaw: string
): Promise<{ email: string; fromUsername: boolean }> {
  const trimmed = identifierRaw.trim();
  if (!trimmed.startsWith('@') && trimmed.includes('@')) {
    return { email: trimmed, fromUsername: false };
  }

  const key = normalizeUsernameInput(trimmed);
  if (!isValidUsername(key)) {
    throw new Error(
      'Introduza um e-mail válido ou um nome de utilizador (mín. 3 letras/números).'
    );
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const cachedEmail = lookupCachedEmailForUsername(key);
    if (cachedEmail) {
      return { email: cachedEmail, fromUsername: true };
    }
    throw new Error(
      `Sem ligação à internet e o utilizador "@${key}" não tem sessão guardada neste dispositivo.`
    );
  }

  try {
    const snap = await getDoc(doc(db, 'usernameIndex', key));
    if (!snap.exists()) {
      throw new Error(
        `Nome de utilizador "@${key}" não encontrado. Verifique ou inicie sessão com o seu e-mail.`
      );
    }

    const data = snap.data() as { email?: string };
    if (!data?.email) {
      throw new Error(
        `Não foi possível localizar o e-mail associado a "@${key}". Utilize o seu e-mail.`
      );
    }

    cacheUsernameEmailMapping(key, data.email);
    return { email: data.email, fromUsername: true };
  } catch (err) {
    const cachedEmail = lookupCachedEmailForUsername(key);
    if (cachedEmail && (!navigator.onLine || (err instanceof Error && /offline|network|unavailable/i.test(err.message)))) {
      return { email: cachedEmail, fromUsername: true };
    }
    throw err;
  }
}

export async function claimOrUpdateUsernameIndex(params: {
  uid: string;
  email: string;
  username: string;
  previousUsername?: string;
}): Promise<string> {
  const clean = normalizeUsernameInput(params.username);
  if (!isValidUsername(clean)) {
    throw new Error(
      'O nome de utilizador deve ter 3 a 40 caracteres (letras minúsculas, números, ".", "_" ou "-").'
    );
  }

  cacheUsernameEmailMapping(clean, params.email);

  const ref = doc(db, 'usernameIndex', clean);
  const existing = await getDoc(ref);
  if (existing.exists()) {
    const existingData = existing.data() as { uid?: string };
    if (existingData?.uid && existingData.uid !== params.uid) {
      throw new Error(`O nome de utilizador "@${clean}" já está a ser utilizado por outro membro.`);
    }
  }

  await setDoc(ref, {
    familyId: FAMILY_ID,
    username: clean,
    uid: params.uid,
    email: params.email.trim().toLowerCase(),
    createdAt: existing.exists()
      ? (existing.data() as { createdAt?: unknown }).createdAt || serverTimestamp()
      : serverTimestamp(),
  });

  const prevClean = params.previousUsername
    ? normalizeUsernameInput(params.previousUsername)
    : '';
  if (prevClean && prevClean !== clean && isValidUsername(prevClean)) {
    await deleteDoc(doc(db, 'usernameIndex', prevClean)).catch(() => undefined);
  }

  return clean;
}
