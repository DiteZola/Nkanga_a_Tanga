import { normalizeText } from './antiDuplication';
import {
  getMemberSpouses,
  inferLineageFromAncestry,
  isNkangaTangaOrigin,
} from './lineage';
import {
  FamilyEvent,
  FamilyMember,
  FamilySettings,
  KinshipAssertion,
  LineageType,
  MemberDirectoryEntry,
  MemberUploadedDocument,
  SocialPost,
} from '../types/family';

export interface MemberSuggestion {
  memberId?: string;
  uid?: string;
  memberCode?: string;
  fullName: string;
  username?: string;
  familyName: string;
  originVillage: string;
  gender: 'M' | 'F';
  birthDate: string;
  country: string;
  provinceOrCity: string;
  photoUrl?: string;
  fatherName?: string;
  motherName?: string;
  generation: number;
  lineageType: LineageType;
  vitalStatus: 'alive' | 'deceased';
}

export interface GenerationGroup {
  generation: number;
  label: string;
  members: FamilyMember[];
}

export interface GenerationStats {
  generation: number;
  label: string;
  total: number;
  alive: number;
  deceased: number;
  male: number;
  female: number;
  angola: number;
  diaspora: number;
  withPhotos: number;
  withBio: number;
}

export interface UnlinkedParentMatch {
  child: FamilyMember;
  role: 'Pai' | 'Mãe';
  typedName: string;
  matchedParent: FamilyMember;
}

export interface UnlinkedSpouseMatch {
  member: FamilyMember;
  matchedSpouse: FamilyMember;
  reason: 'name_match' | 'one_way_link';
}

export interface GenerationConflict {
  child: FamilyMember;
  parent: FamilyMember;
  relation: 'Pai' | 'Mãe';
  suggestedGeneration: number;
}

export interface LineageSuggestion {
  member: FamilyMember;
  currentLineage: LineageType;
  suggestedLineage: LineageType;
  reason: string;
}

export interface IncompleteProfileItem {
  member: FamilyMember;
  missing: string[];
}

export interface FamilyIntelligenceReport {
  generationStats: GenerationStats[];
  unlinkedParentMatches: UnlinkedParentMatch[];
  unlinkedSpouseMatches: UnlinkedSpouseMatch[];
  siblingGroups: { parentName: string; members: FamilyMember[] }[];
  generationConflicts: GenerationConflict[];
  lineageSuggestions: LineageSuggestion[];
  incompleteProfiles: IncompleteProfileItem[];
  summary: {
    totalMembers: number;
    generationsCount: number;
    linkedParentPairs: number;
    explicitKinshipsCount: number;
    detectedScenariosCount: number;
    docsCount: number;
    eventsCount: number;
    postsCount: number;
  };
}

export function getGenerationLabel(gen: number): string {
  if (gen === 1) return '1ª Geração — Fundadores / Mais Velhos';
  if (gen === 2) return '2ª Geração — Filhos da Família';
  if (gen === 3) return '3ª Geração — Netos';
  return `${gen}ª Geração — Descendentes`;
}

const KNOWN_FAMILY_NAMES_CACHE_KEY = 'nkanga_known_family_names_v1';
const KNOWN_VILLAGES_CACHE_KEY = 'nkanga_known_villages_v1';
const KNOWN_PERSONS_CACHE_KEY = 'nkanga_known_persons_v1';

export interface CachedPersonEntry {
  fullName: string;
  familyName: string;
  originVillage: string;
  gender: 'M' | 'F';
  country: string;
  provinceOrCity: string;
  fatherName?: string;
  motherName?: string;
  generation: number;
  lineageType: LineageType;
  vitalStatus: 'alive' | 'deceased';
}

export function cacheKnownFamilyNames(names: string[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const clean = Array.from(
      new Set(names.map((n) => n.trim()).filter((n) => n.length >= 2))
    ).slice(0, 200);
    if (clean.length > 0) {
      window.localStorage.setItem(KNOWN_FAMILY_NAMES_CACHE_KEY, JSON.stringify(clean));
    }
  } catch {
    // Ignore storage quota/private mode errors
  }
}

export function readCachedFamilyNames(): string[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(KNOWN_FAMILY_NAMES_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length >= 2);
  } catch {
    return [];
  }
}

export function cacheKnownVillages(villages: string[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const clean = Array.from(
      new Set(villages.map((v) => v.trim()).filter((v) => v.length >= 2))
    ).slice(0, 200);
    if (clean.length > 0) {
      window.localStorage.setItem(KNOWN_VILLAGES_CACHE_KEY, JSON.stringify(clean));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function readCachedVillages(): string[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(KNOWN_VILLAGES_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === 'string' && item.trim().length >= 2);
  } catch {
    return [];
  }
}

export function cacheKnownPersonEntries(entries: CachedPersonEntry[]): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const dedup = new Map<string, CachedPersonEntry>();
    for (const e of entries) {
      const cleanName = (e.fullName || '').trim();
      if (cleanName.length < 3) continue;
      const key = normalizeText(cleanName);
      if (!dedup.has(key)) {
        dedup.set(key, {
          fullName: cleanName.slice(0, 120),
          familyName: (e.familyName || 'Ne Nkanga').trim().slice(0, 80),
          originVillage: (e.originVillage || 'Tanga').trim().slice(0, 80),
          gender: e.gender === 'F' ? 'F' : 'M',
          country: (e.country || 'Angola').trim().slice(0, 80),
          provinceOrCity: (e.provinceOrCity || 'Luanda').trim().slice(0, 100),
          ...(e.fatherName ? { fatherName: e.fatherName.trim().slice(0, 120) } : {}),
          ...(e.motherName ? { motherName: e.motherName.trim().slice(0, 120) } : {}),
          generation: e.generation || 2,
          lineageType: e.lineageType || 'familia_materna',
          vitalStatus: e.vitalStatus === 'deceased' ? 'deceased' : 'alive',
        });
      }
    }
    const serialized = Array.from(dedup.values()).slice(0, 80);
    if (serialized.length > 0) {
      const json = JSON.stringify(serialized);
      if (json.length <= 24_000) {
        window.localStorage.setItem(KNOWN_PERSONS_CACHE_KEY, json);
      }
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function readCachedPersonEntries(): CachedPersonEntry[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(KNOWN_PERSONS_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is CachedPersonEntry =>
        Boolean(item) &&
        typeof item.fullName === 'string' &&
        item.fullName.trim().length >= 3
    );
  } catch {
    return [];
  }
}

const KNOWN_GLOBAL_NAMES_CACHE_KEY = 'nkanga_known_global_names_v1';

export interface GlobalNameEntry {
  name: string;
  source:
    | 'member'
    | 'directory'
    | 'parent'
    | 'spouse'
    | 'contribution'
    | 'expense'
    | 'loan'
    | 'attendance'
    | 'story'
    | 'remedy'
    | 'other';
  subtitle: string;
  badge?: string;
  photoUrl?: string;
  memberId?: string;
  uid?: string;
  familyName?: string;
  village?: string;
  country?: string;
  residesInAngola?: boolean;
}

export function cacheKnownGlobalNames(entries: Array<{ name: string; source?: GlobalNameEntry['source']; subtitle?: string }>): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    const dedup = new Map<string, { name: string; source: GlobalNameEntry['source']; subtitle: string }>();
    for (const e of entries) {
      const clean = (e.name || '').trim();
      if (clean.length < 2) continue;
      const key = normalizeText(clean);
      if (!dedup.has(key)) {
        dedup.set(key, {
          name: clean.slice(0, 120),
          source: e.source || 'other',
          subtitle: (e.subtitle || 'Nome registado').slice(0, 80),
        });
      }
    }
    const serialized = Array.from(dedup.values())
      .sort((a, b) => a.name.localeCompare(b.name, 'pt', { sensitivity: 'base' }))
      .slice(0, 260);
    if (serialized.length > 0) {
      const json = JSON.stringify(serialized);
      if (json.length <= 32_000) {
        window.localStorage.setItem(KNOWN_GLOBAL_NAMES_CACHE_KEY, json);
      }
    }
  } catch {
    // Ignore storage quota / private mode errors
  }
}

export function readCachedGlobalNames(): GlobalNameEntry[] {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return [];
    const raw = window.localStorage.getItem(KNOWN_GLOBAL_NAMES_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is { name: string; source?: GlobalNameEntry['source']; subtitle?: string } =>
          Boolean(item) && typeof item.name === 'string' && item.name.trim().length >= 2
      )
      .map((item) => ({
        name: item.name.trim(),
        source: item.source || 'other',
        subtitle: item.subtitle || 'Nome registado',
      }));
  } catch {
    return [];
  }
}

export function buildUnifiedNameSuggestions(params: {
  members?: readonly FamilyMember[];
  directory?: readonly MemberDirectoryEntry[];
  extraNames?: ReadonlyArray<{
    name?: string | null;
    source?: GlobalNameEntry['source'];
    subtitle?: string;
    badge?: string;
  }>;
  includeCached?: boolean;
}): GlobalNameEntry[] {
  const { members = [], directory = [], extraNames = [], includeCached = true } = params;
  const map = new Map<string, GlobalNameEntry>();

  const pushEntry = (entry: GlobalNameEntry) => {
    const clean = (entry.name || '').trim();
    if (clean.length < 2) return;
    const key = normalizeText(clean);
    if (!key) return;
    if (!map.has(key)) {
      map.set(key, { ...entry, name: clean });
    }
  };

  for (const m of members) {
    pushEntry({
      name: m.fullName,
      source: 'member',
      subtitle: `${m.memberCode || 'Membro'} · ${m.familyName || 'Ne Nkanga'} · ${m.originVillage || 'Tanga'}`,
      badge: 'Membro',
      photoUrl: m.photoUrl,
      memberId: m.id,
      uid: m.linkedUid,
      familyName: m.familyName,
      village: m.originVillage,
      country: m.country,
      residesInAngola: m.residesInAngola,
    });
  }

  for (const d of directory) {
    pushEntry({
      name: d.displayName,
      source: 'directory',
      subtitle: `${d.familyName || 'Ne Nkanga'} · ${d.village || 'Tanga'}`,
      badge: 'Conta',
      photoUrl: d.photoUrl,
      uid: d.uid,
      familyName: d.familyName,
      village: d.village,
      country: d.country,
    });
  }

  for (const m of members) {
    if (m.fatherName) {
      pushEntry({
        name: m.fatherName,
        source: 'parent',
        subtitle: `Pai de ${m.fullName}`,
        badge: 'Familiar',
        familyName: m.fatherFamilyName || m.familyName,
        village: m.fatherVillage,
      });
    }
    if (m.motherName) {
      pushEntry({
        name: m.motherName,
        source: 'parent',
        subtitle: `Mãe de ${m.fullName}`,
        badge: 'Familiar',
        familyName: m.motherFamilyName || m.familyName,
        village: m.motherVillage,
      });
    }
    for (const sp of m.spouseNames || []) {
      pushEntry({
        name: sp,
        source: 'spouse',
        subtitle: `Cônjuge de ${m.fullName}`,
        badge: 'Familiar',
      });
    }
  }

  for (const extra of extraNames) {
    if (!extra?.name) continue;
    pushEntry({
      name: extra.name,
      source: extra.source || 'other',
      subtitle: extra.subtitle || 'Nome já registado',
      badge: extra.badge || 'Registado',
    });
  }

  if (includeCached) {
    for (const cached of readCachedGlobalNames()) {
      pushEntry(cached);
    }
    for (const cp of readCachedPersonEntries()) {
      pushEntry({
        name: cp.fullName,
        source: 'member',
        subtitle: `${cp.familyName} · Aldeia ${cp.originVillage}`,
        badge: 'Registado',
        familyName: cp.familyName,
        village: cp.originVillage,
        country: cp.country,
      });
    }
  }

  return Array.from(map.values()).sort((a, b) =>
    a.name.localeCompare(b.name, 'pt', { sensitivity: 'base' })
  );
}

export function extractUniqueFamilyNames(
  members: FamilyMember[],
  directory: MemberDirectoryEntry[] = [],
  settings?: FamilySettings
): string[] {
  const seen = new Map<string, string>();
  const push = (raw?: string) => {
    const clean = (raw || '').trim();
    if (clean.length < 2) return;
    const key = normalizeText(clean);
    if (!seen.has(key)) seen.set(key, clean);
  };

  push(settings?.familyName || 'Ne Nkanga');
  push('Ne Nkanga');
  push('Nkanga');
  for (const m of members) {
    push(m.familyName);
    push(m.fatherFamilyName);
    push(m.motherFamilyName);
  }
  for (const d of directory) {
    push(d.familyName);
  }
  for (const cached of readCachedFamilyNames()) {
    push(cached);
  }
  return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
}

export function extractUniqueVillages(
  members: FamilyMember[],
  directory: MemberDirectoryEntry[] = [],
  settings?: FamilySettings
): string[] {
  const seen = new Map<string, string>();
  const push = (raw?: string) => {
    const clean = (raw || '').trim();
    if (clean.length < 2) return;
    const key = normalizeText(clean);
    if (!seen.has(key)) seen.set(key, clean);
  };

  push(settings?.village || 'Tanga');
  push('Tanga');
  for (const m of members) {
    push(m.originVillage);
    push(m.fatherVillage);
    push(m.motherVillage);
  }
  for (const d of directory) {
    push(d.village);
  }
  for (const cached of readCachedVillages()) {
    push(cached);
  }
  return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
}

export function suggestMatchingMembers(
  query: string,
  members: FamilyMember[],
  directory: MemberDirectoryEntry[] = [],
  excludeMemberIds: string[] = []
): MemberSuggestion[] {
  const q = normalizeText(query);
  const excluded = new Set(excludeMemberIds);
  const results = new Map<string, MemberSuggestion>();

  for (const m of members) {
    if (excluded.has(m.id)) continue;
    const matchText =
      !q ||
      m.normalizedName.includes(q) ||
      normalizeText(m.memberCode).includes(q) ||
      normalizeText(m.username || '').includes(q) ||
      normalizeText(m.familyName || '').includes(q) ||
      normalizeText(m.originVillage || '').includes(q);
    if (!matchText) continue;

    results.set(m.normalizedName, {
      memberId: m.id,
      ...(m.linkedUid ? { uid: m.linkedUid } : {}),
      memberCode: m.memberCode,
      fullName: m.fullName,
      ...(m.username ? { username: m.username } : {}),
      familyName: m.familyName || 'Ne Nkanga',
      originVillage: m.originVillage || 'Tanga',
      gender: m.gender,
      birthDate: m.birthDate,
      country: m.country,
      provinceOrCity: m.provinceOrCity,
      ...(m.photoUrl ? { photoUrl: m.photoUrl } : {}),
      ...(m.fatherName ? { fatherName: m.fatherName } : {}),
      ...(m.motherName ? { motherName: m.motherName } : {}),
      generation: m.generation || 2,
      lineageType: m.lineageType || 'familia_materna',
      vitalStatus: m.vitalStatus,
    });
  }

  for (const d of directory) {
    const norm = normalizeText(d.displayName);
    if (!norm || results.has(norm)) continue;
    const matchText =
      !q ||
      norm.includes(q) ||
      normalizeText(d.username || '').includes(q) ||
      normalizeText(d.familyName || '').includes(q) ||
      normalizeText(d.village || '').includes(q);
    if (!matchText) continue;

    results.set(norm, {
      uid: d.uid,
      fullName: d.displayName,
      ...(d.username ? { username: d.username } : {}),
      familyName: d.familyName || 'Ne Nkanga',
      originVillage: d.village || 'Tanga',
      gender: 'M',
      birthDate: '',
      country: d.country || 'Angola',
      provinceOrCity: d.provinceOrCity || d.village || 'Tanga',
      ...(d.photoUrl ? { photoUrl: d.photoUrl } : {}),
      generation: d.lineageType === 'neto_geracao' ? 3 : 2,
      lineageType: d.lineageType || 'familia_materna',
      vitalStatus: 'alive',
    });
  }

  // Fallback to non-PII cached registered people when pre-login or offline
  if (members.length === 0) {
    for (const c of readCachedPersonEntries()) {
      const norm = normalizeText(c.fullName);
      if (!norm || results.has(norm)) continue;
      const matchText =
        !q ||
        norm.includes(q) ||
        normalizeText(c.familyName).includes(q) ||
        normalizeText(c.originVillage).includes(q);
      if (!matchText) continue;

      results.set(norm, {
        fullName: c.fullName,
        familyName: c.familyName,
        originVillage: c.originVillage,
        gender: c.gender,
        birthDate: '',
        country: c.country,
        provinceOrCity: c.provinceOrCity,
        ...(c.fatherName ? { fatherName: c.fatherName } : {}),
        ...(c.motherName ? { motherName: c.motherName } : {}),
        generation: c.generation,
        lineageType: c.lineageType,
        vitalStatus: c.vitalStatus,
      });
    }
  }

  return Array.from(results.values())
    .sort((a, b) => {
      if (q) {
        const aStarts = normalizeText(a.fullName).startsWith(q) ? 0 : 1;
        const bStarts = normalizeText(b.fullName).startsWith(q) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
      }
      return a.fullName.localeCompare(b.fullName);
    })
    .slice(0, 12);
}

export function findExactMemberMatchByName(
  name: string,
  members: FamilyMember[],
  preferredGender?: 'M' | 'F',
  excludeId?: string
): FamilyMember | undefined {
  const norm = normalizeText(name);
  if (norm.length < 3) return undefined;
  const candidates = members.filter(
    (m) => m.id !== excludeId && m.normalizedName === norm
  );
  if (candidates.length === 0) return undefined;
  if (preferredGender) {
    const gendered = candidates.find((m) => m.gender === preferredGender);
    if (gendered) return gendered;
  }
  return candidates[0];
}

export function organizeMembersByGeneration(members: FamilyMember[]): GenerationGroup[] {
  const map = new Map<number, FamilyMember[]>();
  for (const m of members) {
    const gen = m.generation || 1;
    const arr = map.get(gen) || [];
    arr.push(m);
    map.set(gen, arr);
  }

  return Array.from(map.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([generation, list]) => ({
      generation,
      label: getGenerationLabel(generation),
      members: [...list].sort((a, b) => {
        const birthCmp = (a.birthDate || '9999').localeCompare(b.birthDate || '9999');
        if (birthCmp !== 0) return birthCmp;
        return a.fullName.localeCompare(b.fullName);
      }),
    }));
}

export function analyzeFamilyIntelligence(
  members: FamilyMember[],
  kinships: KinshipAssertion[] = [],
  events: FamilyEvent[] = [],
  posts: SocialPost[] = [],
  memberDocuments: MemberUploadedDocument[] = [],
  settings?: FamilySettings
): FamilyIntelligenceReport {
  const groups = organizeMembersByGeneration(members);
  const memberById = new Map(members.map((m) => [m.id, m]));

  const generationStats: GenerationStats[] = groups.map((g) => ({
    generation: g.generation,
    label: g.label,
    total: g.members.length,
    alive: g.members.filter((m) => m.vitalStatus !== 'deceased').length,
    deceased: g.members.filter((m) => m.vitalStatus === 'deceased').length,
    male: g.members.filter((m) => m.gender === 'M').length,
    female: g.members.filter((m) => m.gender === 'F').length,
    angola: g.members.filter((m) => m.residesInAngola).length,
    diaspora: g.members.filter((m) => !m.residesInAngola).length,
    withPhotos: g.members.filter((m) => Boolean(m.photoUrl)).length,
    withBio: g.members.filter((m) => Boolean(m.biography || m.autobiography)).length,
  }));

  const unlinkedParentMatches: UnlinkedParentMatch[] = [];
  const unlinkedSpouseMatches: UnlinkedSpouseMatch[] = [];
  const seenSpousePairs = new Set<string>();
  const generationConflicts: GenerationConflict[] = [];
  const lineageSuggestions: LineageSuggestion[] = [];
  const incompleteProfiles: IncompleteProfileItem[] = [];
  let linkedParentPairs = 0;

  for (const m of members) {
    if (m.fatherId || m.motherId) linkedParentPairs += 1;

    // 1. Detect unlinked father/mother text match
    if (!m.fatherId && m.fatherName) {
      const matchedFather = findExactMemberMatchByName(m.fatherName, members, 'M', m.id);
      if (matchedFather) {
        unlinkedParentMatches.push({
          child: m,
          role: 'Pai',
          typedName: m.fatherName,
          matchedParent: matchedFather,
        });
      }
    }
    if (!m.motherId && m.motherName) {
      const matchedMother = findExactMemberMatchByName(m.motherName, members, 'F', m.id);
      if (matchedMother) {
        unlinkedParentMatches.push({
          child: m,
          role: 'Mãe',
          typedName: m.motherName,
          matchedParent: matchedMother,
        });
      }
    }

    // 2. Detect unlinked spouses by name or one-way spouseId
    const directSpouseIds = new Set(getMemberSpouses(m, members).linkedSpouses.map((s) => s.id));
    for (const sName of m.spouseNames || []) {
      const matchedSpouse = findExactMemberMatchByName(sName, members, undefined, m.id);
      if (matchedSpouse && !directSpouseIds.has(matchedSpouse.id)) {
        const pairKey = [m.id, matchedSpouse.id].sort().join('__');
        if (!seenSpousePairs.has(pairKey)) {
          seenSpousePairs.add(pairKey);
          unlinkedSpouseMatches.push({
            member: m,
            matchedSpouse,
            reason: 'name_match',
          });
        }
      }
    }

    for (const sid of m.spouseIds || (m.spouseId ? [m.spouseId] : [])) {
      const partner = memberById.get(sid);
      if (!partner) continue;
      const partnerIds = new Set(
        partner.spouseIds || (partner.spouseId ? [partner.spouseId] : [])
      );
      if (!partnerIds.has(m.id)) {
        const pairKey = [m.id, partner.id].sort().join('__');
        if (!seenSpousePairs.has(pairKey)) {
          seenSpousePairs.add(pairKey);
          unlinkedSpouseMatches.push({
            member: m,
            matchedSpouse: partner,
            reason: 'one_way_link',
          });
        }
      }
    }

    // 3. Generation order validation vs linked father/mother
    if (m.fatherId) {
      const father = memberById.get(m.fatherId);
      if (father && m.generation <= father.generation) {
        generationConflicts.push({
          child: m,
          parent: father,
          relation: 'Pai',
          suggestedGeneration: Math.min(12, father.generation + 1),
        });
      }
    }
    if (m.motherId) {
      const mother = memberById.get(m.motherId);
      if (mother && m.generation <= mother.generation) {
        generationConflicts.push({
          child: m,
          parent: mother,
          relation: 'Mãe',
          suggestedGeneration: Math.min(12, mother.generation + 1),
        });
      }
    }

    // 4. Lineage consistency check when parents or parent origins are filled
    const fatherObj = m.fatherId ? memberById.get(m.fatherId) : undefined;
    const motherObj = m.motherId ? memberById.get(m.motherId) : undefined;
    if (
      fatherObj ||
      motherObj ||
      m.motherFamilyName ||
      m.fatherFamilyName
    ) {
      const hasMotherNkangaTanga =
        motherObj?.lineageType === 'familia_materna' ||
        isNkangaTangaOrigin(
          m.motherFamilyName || motherObj?.familyName,
          m.motherVillage || motherObj?.originVillage
        );
      const hasFatherNkangaTanga =
        fatherObj?.lineageType === 'familia_materna' ||
        isNkangaTangaOrigin(
          m.fatherFamilyName || fatherObj?.familyName,
          m.fatherVillage || fatherObj?.originVillage
        );
      const expected = inferLineageFromAncestry({
        father: fatherObj,
        mother: motherObj,
        fatherLineage: fatherObj?.lineageType,
        motherLineage: motherObj?.lineageType,
        motherFamilyName: m.motherFamilyName,
        motherVillage: m.motherVillage,
        fatherFamilyName: m.fatherFamilyName,
        fatherVillage: m.fatherVillage,
        hasFatherInFamily: hasFatherNkangaTanga,
        hasMotherInFamily: hasMotherNkangaTanga,
        allMembers: members,
        isSpouse: m.lineageType === 'conjuge',
        fallback: m.lineageType || 'familia_materna',
      }).lineageType;
      const current = m.lineageType || 'familia_materna';
      if (expected !== current) {
        lineageSuggestions.push({
          member: m,
          currentLineage: current,
          suggestedLineage: expected,
          reason:
            expected === 'familia_materna'
              ? 'Mãe pertencente à Família Nkanga da Aldeia Tanga (Família)'
              : expected === 'filho_paterno'
              ? 'Pai pertencente à Família Nkanga da Aldeia Tanga (Filho da Família)'
              : expected === 'neto_geracao'
              ? 'Pai ou mãe é Filho(a)/descendente da Família Nkanga da Aldeia Tanga (Neto)'
              : 'Sem ligação parental directa à Família Nkanga – Aldeia Tanga',
        });
      }
    }

    // 5. Incomplete vital/historical records
    const missing: string[] = [];
    if (!m.photoUrl) missing.push('Foto de perfil');
    if (!m.biography && !m.autobiography) missing.push('Biografia / Autobiografia');
    if (m.vitalStatus === 'deceased' && !m.deathDate) missing.push('Data de falecimento');
    if (!m.fatherId && !m.fatherName) missing.push('Filiação paterna');
    if (!m.motherId && !m.motherName) missing.push('Filiação materna');
    if (missing.length > 0) {
      incompleteProfiles.push({ member: m, missing });
    }
  }

  // Sibling clusters detected by shared fatherId or motherId
  const siblingGroupMap = new Map<string, { parentName: string; memberIds: Set<string> }>();
  for (const m of members) {
    if (m.fatherId && memberById.has(m.fatherId)) {
      const p = memberById.get(m.fatherId)!;
      const key = `F_${p.id}`;
      const entry = siblingGroupMap.get(key) || {
        parentName: `Descendentes de ${p.fullName}`,
        memberIds: new Set<string>(),
      };
      entry.memberIds.add(m.id);
      siblingGroupMap.set(key, entry);
    }
    if (m.motherId && memberById.has(m.motherId)) {
      const p = memberById.get(m.motherId)!;
      const key = `M_${p.id}`;
      const entry = siblingGroupMap.get(key) || {
        parentName: `Descendentes de ${p.fullName}`,
        memberIds: new Set<string>(),
      };
      entry.memberIds.add(m.id);
      siblingGroupMap.set(key, entry);
    }
  }

  const siblingGroups = Array.from(siblingGroupMap.values())
    .filter((g) => g.memberIds.size >= 2)
    .map((g) => ({
      parentName: g.parentName,
      members: Array.from(g.memberIds)
        .map((id) => memberById.get(id)!)
        .sort((a, b) => a.birthDate.localeCompare(b.birthDate)),
    }));

  const detectedScenariosCount =
    unlinkedParentMatches.length +
    unlinkedSpouseMatches.length +
    generationConflicts.length +
    lineageSuggestions.length;

  return {
    generationStats,
    unlinkedParentMatches,
    unlinkedSpouseMatches,
    siblingGroups,
    generationConflicts,
    lineageSuggestions,
    incompleteProfiles,
    summary: {
      totalMembers: members.length,
      generationsCount: groups.length,
      linkedParentPairs,
      explicitKinshipsCount: kinships.length,
      detectedScenariosCount,
      docsCount: memberDocuments.length,
      eventsCount: events.length,
      postsCount: posts.length,
    },
  };
}

function getMemberRecordScore(m: FamilyMember): number {
  let score = 0;
  if (m.linkedUid) score += 25;
  if (m.photoUrl) score += 18;
  if (m.biography && m.biography.trim().length > 0) score += 15;
  if (m.autobiography && m.autobiography.trim().length > 0) score += 12;
  if (m.fatherId || m.motherId) score += 10;
  if (m.fatherName || m.motherName) score += 6;
  if (m.spouseIds && m.spouseIds.length > 0) score += 5;
  if (m.birthDate && m.birthDate !== '1980-01-01') score += 5;
  if (m.username) score += 4;
  if (m.approvedForOfficialDoc) score += 4;
  if (m.id.startsWith('mem_user_')) score += 3;
  return score;
}

function getMemberCodeSortNumber(code?: string): number {
  const match = (code || '').match(/(\d+)/);
  return match ? parseInt(match[1], 10) : 999999;
}

function mergeTwoMemberRecords(primary: FamilyMember, secondary: FamilyMember): FamilyMember {
  const mergedSpouseIds = Array.from(
    new Set([...(primary.spouseIds || []), ...(secondary.spouseIds || [])].filter(Boolean))
  );
  const mergedSpouseNames = Array.from(
    new Set([...(primary.spouseNames || []), ...(secondary.spouseNames || [])].filter(Boolean))
  );
  const mergedCustomFields =
    primary.customFields && primary.customFields.length > 0
      ? primary.customFields
      : secondary.customFields;

  return {
    ...secondary,
    ...primary,
    memberCode:
      getMemberCodeSortNumber(secondary.memberCode) < getMemberCodeSortNumber(primary.memberCode)
        ? secondary.memberCode
        : primary.memberCode,
    linkedUid: primary.linkedUid || secondary.linkedUid,
    photoUrl: primary.photoUrl || secondary.photoUrl,
    username: primary.username || secondary.username,
    birthDate:
      primary.birthDate && primary.birthDate !== '1980-01-01'
        ? primary.birthDate
        : secondary.birthDate || primary.birthDate,
    fatherId: primary.fatherId || secondary.fatherId,
    fatherName: primary.fatherName || secondary.fatherName,
    fatherFamilyName: primary.fatherFamilyName || secondary.fatherFamilyName,
    fatherVillage: primary.fatherVillage || secondary.fatherVillage,
    fatherCountry: primary.fatherCountry || secondary.fatherCountry,
    fatherProvince: primary.fatherProvince || secondary.fatherProvince,
    fatherMunicipality: primary.fatherMunicipality || secondary.fatherMunicipality,
    fatherPhotoUrl: primary.fatherPhotoUrl || secondary.fatherPhotoUrl,
    motherId: primary.motherId || secondary.motherId,
    motherName: primary.motherName || secondary.motherName,
    motherFamilyName: primary.motherFamilyName || secondary.motherFamilyName,
    motherVillage: primary.motherVillage || secondary.motherVillage,
    motherCountry: primary.motherCountry || secondary.motherCountry,
    motherProvince: primary.motherProvince || secondary.motherProvince,
    motherMunicipality: primary.motherMunicipality || secondary.motherMunicipality,
    motherPhotoUrl: primary.motherPhotoUrl || secondary.motherPhotoUrl,
    spouseIds: mergedSpouseIds.length > 0 ? mergedSpouseIds : primary.spouseIds,
    spouseNames: mergedSpouseNames.length > 0 ? mergedSpouseNames : primary.spouseNames,
    biography:
      (primary.biography?.length || 0) >= (secondary.biography?.length || 0)
        ? primary.biography
        : secondary.biography,
    autobiography:
      (primary.autobiography?.length || 0) >= (secondary.autobiography?.length || 0)
        ? primary.autobiography
        : secondary.autobiography,
    occupation: primary.occupation || secondary.occupation,
    approvedForOfficialDoc: Boolean(primary.approvedForOfficialDoc || secondary.approvedForOfficialDoc),
    ...(mergedCustomFields ? { customFields: mergedCustomFields } : {}),
  };
}

/**
 * Collapses duplicate FamilyMember records (such as duplicated initial super_admin
 * records created by concurrent linking or legacy migration) while preserving the
 * richest record and remapping any fatherId/motherId/spouseIds pointers.
 */
export function deduplicateFamilyMembers(members: FamilyMember[]): FamilyMember[] {
  if (!Array.isArray(members) || members.length <= 1) return members || [];

  const pickBetter = (a: FamilyMember, b: FamilyMember): [FamilyMember, FamilyMember] => {
    const scoreA = getMemberRecordScore(a);
    const scoreB = getMemberRecordScore(b);
    if (scoreA !== scoreB) {
      return scoreA > scoreB ? [a, b] : [b, a];
    }
    const codeA = getMemberCodeSortNumber(a.memberCode);
    const codeB = getMemberCodeSortNumber(b.memberCode);
    if (codeA !== codeB) {
      return codeA < codeB ? [a, b] : [b, a];
    }
    return a.id <= b.id ? [a, b] : [b, a];
  };

  const idRemap = new Map<string, string>();

  // Pass 1: Collapse records sharing the exact same linkedUid
  const byLinkedUid = new Map<string, FamilyMember>();
  const afterUidPass: FamilyMember[] = [];
  for (const m of members) {
    if (!m.linkedUid) {
      afterUidPass.push(m);
      continue;
    }
    const existing = byLinkedUid.get(m.linkedUid);
    if (!existing) {
      byLinkedUid.set(m.linkedUid, m);
    } else {
      const [winner, loser] = pickBetter(existing, m);
      const merged = mergeTwoMemberRecords(winner, loser);
      byLinkedUid.set(m.linkedUid, merged);
      idRemap.set(loser.id, winner.id);
    }
  }

  const combinedAfterUid = [...byLinkedUid.values(), ...afterUidPass];

  // Pass 2: Collapse exact normalizedName duplicates belonging to the same person
  // (e.g., same linkedUid/unlinked stub or matching birthDate/empty placeholder)
  const byNormName = new Map<string, FamilyMember[]>();
  const deduped: FamilyMember[] = [];

  const isSamePersonDuplicate = (a: FamilyMember, b: FamilyMember): boolean => {
    if (a.linkedUid && b.linkedUid) {
      return a.linkedUid === b.linkedUid;
    }
    if (a.gender !== b.gender && a.gender && b.gender) {
      return false;
    }
    if (a.linkedUid || b.linkedUid) {
      const bBirth = (b.birthDate || '').trim();
      const aBirth = (a.birthDate || '').trim();
      if (
        !aBirth ||
        !bBirth ||
        aBirth === bBirth ||
        aBirth === '1980-01-01' ||
        bBirth === '1980-01-01'
      ) {
        return true;
      }
      return false;
    }
    // Neither has linkedUid: collapse only if exact same birthDate (including same placeholder) & parents don't conflict
    const aBirth = (a.birthDate || '').trim();
    const bBirth = (b.birthDate || '').trim();
    if (aBirth && bBirth && aBirth === bBirth) {
      if (a.fatherId && b.fatherId && a.fatherId !== b.fatherId) return false;
      if (a.motherId && b.motherId && a.motherId !== b.motherId) return false;
      return true;
    }
    return false;
  };

  for (const m of combinedAfterUid) {
    const norm = m.normalizedName || normalizeText(m.fullName || '');
    if (norm.length < 3) {
      deduped.push(m);
      continue;
    }
    const bucket = byNormName.get(norm) || [];
    const matchIdx = bucket.findIndex((existing) => isSamePersonDuplicate(existing, m));
    if (matchIdx === -1) {
      bucket.push(m);
      byNormName.set(norm, bucket);
    } else {
      const existing = bucket[matchIdx];
      const [winner, loser] = pickBetter(existing, m);
      const merged = mergeTwoMemberRecords(winner, loser);
      bucket[matchIdx] = merged;
      idRemap.set(loser.id, winner.id);
    }
  }

  for (const bucket of byNormName.values()) {
    deduped.push(...bucket);
  }

  if (idRemap.size === 0) return deduped;

  const resolveId = (id?: string): string | undefined => {
    if (!id) return undefined;
    let cur = id;
    const seen = new Set<string>();
    while (idRemap.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      cur = idRemap.get(cur)!;
    }
    return cur;
  };

  return deduped.map((m) => {
    const nextFatherId = resolveId(m.fatherId);
    const nextMotherId = resolveId(m.motherId);
    const nextSpouseIds = m.spouseIds
      ? Array.from(
          new Set(
            m.spouseIds
              .map((sid) => resolveId(sid) || sid)
              .filter((sid) => sid && sid !== m.id)
          )
        )
      : undefined;
    return {
      ...m,
      ...(nextFatherId ? { fatherId: nextFatherId } : {}),
      ...(nextMotherId ? { motherId: nextMotherId } : {}),
      ...(nextSpouseIds ? { spouseIds: nextSpouseIds } : {}),
    };
  });
}

