import { FamilyMember, VitalStatus } from '../types/family';

const MS_PER_DAY = 86_400_000;

/**
 * Checks whether a birth date string contains only a 4-digit year (e.g. "1948").
 */
export function isYearOnlyBirthDate(raw?: string | null): boolean {
  if (!raw) return false;
  return /^\d{4}$/.test(raw.trim());
}

function buildValidUtcMs(year: number, monthIndex: number, day: number): number | null {
  if (year < 1700 || year > 2100) return null;
  if (monthIndex < 0 || monthIndex > 11) return null;
  if (day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, monthIndex, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== monthIndex ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date.getTime();
}

/**
 * Parses common family-record date formats into a UTC epoch timestamp (ms).
 * Supports `YYYY-MM-DD`, ISO timestamps, `DD/MM/YYYY`, `DD-MM-YYYY`, and bare `YYYY`.
 */
export function parseBirthDateMs(raw?: string | null): number | null {
  if (!raw) return null;
  const clean = raw.trim();
  if (!clean) return null;

  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T\s].*)?$/.exec(clean);
  if (isoMatch) {
    return buildValidUtcMs(
      Number(isoMatch[1]),
      Number(isoMatch[2]) - 1,
      Number(isoMatch[3])
    );
  }

  const dmyMatch = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(clean);
  if (dmyMatch) {
    return buildValidUtcMs(
      Number(dmyMatch[3]),
      Number(dmyMatch[2]) - 1,
      Number(dmyMatch[1])
    );
  }

  if (/^\d{4}$/.test(clean)) {
    return buildValidUtcMs(Number(clean), 0, 1);
  }

  const parsed = Date.parse(clean);
  if (!Number.isFinite(parsed)) return null;
  const d = new Date(parsed);
  const year = d.getUTCFullYear();
  if (year < 1700 || year > 2100) return null;
  return Date.UTC(year, d.getUTCMonth(), d.getUTCDate());
}

/**
 * Extracts the 4-digit year from a birth/death date string if valid.
 */
export function extractBirthYear(raw?: string | null): number | null {
  const ms = parseBirthDateMs(raw);
  if (ms === null) return null;
  return new Date(ms).getUTCFullYear();
}

/**
 * Computes age in completed years.
 * - For living members: compares `birthDate` against `referenceDate` (defaults to today).
 * - For deceased members: returns age at death only if a valid `deathDate` is present; otherwise `null`.
 */
export function calculateMemberAge(
  birthDate?: string | null,
  vitalStatus?: VitalStatus,
  deathDate?: string | null,
  referenceDate: Date = new Date()
): number | null {
  const birthMs = parseBirthDateMs(birthDate);
  if (birthMs === null) return null;

  let endDate: Date;
  if (vitalStatus === 'deceased') {
    const deathMs = parseBirthDateMs(deathDate);
    if (deathMs === null) return null;
    endDate = new Date(deathMs);
  } else {
    endDate = new Date(
      Date.UTC(
        referenceDate.getUTCFullYear(),
        referenceDate.getUTCMonth(),
        referenceDate.getUTCDate()
      )
    );
  }

  const birth = new Date(birthMs);
  if (endDate.getTime() < birthMs - MS_PER_DAY) return null;

  let age = endDate.getUTCFullYear() - birth.getUTCFullYear();
  const monthDiff = endDate.getUTCMonth() - birth.getUTCMonth();
  const dayDiff = endDate.getUTCDate() - birth.getUTCDate();
  if (monthDiff < 0 || (monthDiff === 0 && dayDiff < 0)) {
    age -= 1;
  }

  if (age < 0 || age > 130) return null;
  return age;
}

/**
 * Returns a human-friendly Portuguese age / vital-status label for a member.
 */
export function formatMemberAgeLabel(
  member: Pick<FamilyMember, 'birthDate' | 'vitalStatus' | 'deathDate'>,
  referenceDate: Date = new Date()
): string {
  const approx = isYearOnlyBirthDate(member.birthDate);
  const age = calculateMemberAge(
    member.birthDate,
    member.vitalStatus,
    member.deathDate,
    referenceDate
  );

  if (member.vitalStatus === 'deceased') {
    if (age !== null) {
      return `Falecido (${approx ? '~' : ''}${age} ${age === 1 ? 'ano' : 'anos'})`;
    }
    const birthYear = extractBirthYear(member.birthDate);
    const deathYear = extractBirthYear(member.deathDate);
    if (birthYear && deathYear) return `Falecido (${birthYear}–${deathYear})`;
    if (birthYear) return `Falecido (n. ${birthYear})`;
    return 'Falecido';
  }

  if (age === null) return 'Sem data';
  if (age === 0) return '< 1 ano';
  return `${approx ? '~' : ''}${age} ${age === 1 ? 'ano' : 'anos'}`;
}

/**
 * Formats a birth date string nicely for Portuguese display (e.g. `14/05/1968` or `1948`).
 */
export function formatMemberBirthDateDisplay(raw?: string | null): string {
  if (!raw) return '';
  const clean = raw.trim();
  if (!clean) return '';
  if (/^\d{4}$/.test(clean)) return clean;
  const ms = parseBirthDateMs(clean);
  if (ms === null) return clean;
  const d = new Date(ms);
  const day = String(d.getUTCDate()).padStart(2, '0');
  const month = String(d.getUTCMonth() + 1).padStart(2, '0');
  const year = d.getUTCFullYear();
  return `${day}/${month}/${year}`;
}

/**
 * Sorts members strictly from oldest to youngest by `birthDate`.
 * Members missing a valid birth date appear at the end sorted alphabetically.
 */
export function sortMembersOldestFirst<
  T extends Pick<FamilyMember, 'fullName' | 'birthDate'>
>(members: readonly T[]): T[] {
  return [...members].sort((a, b) => {
    const aMs = parseBirthDateMs(a.birthDate);
    const bMs = parseBirthDateMs(b.birthDate);

    if (aMs !== null && bMs !== null) {
      if (aMs !== bMs) return aMs - bMs;
      return (a.fullName || '').localeCompare(b.fullName || '', 'pt', {
        sensitivity: 'base',
      });
    }
    if (aMs !== null) return -1;
    if (bMs !== null) return 1;
    return (a.fullName || '').localeCompare(b.fullName || '', 'pt', {
      sensitivity: 'base',
    });
  });
}

/**
 * Extracts up to 2 uppercase initials from a member's full name for avatar fallbacks.
 */
export function getMemberInitials(fullName?: string | null): string {
  const parts = (fullName || '')
    .trim()
    .split(/\s+/)
    .filter((p) => p.length > 0);
  if (parts.length === 0) return 'NN';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}
