import { FamilyMember } from '../types/family';

export function normalizeText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeDocumentNumber(docNum: string): string {
  return docNum
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .trim();
}

export async function sha256Hex(input: string): Promise<string> {
  const encoded = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function buildIdentitySignature(
  fullName: string,
  birthDate: string
): Promise<string> {
  const normName = normalizeText(fullName);
  const normDate = birthDate.trim();
  const hash = await sha256Hex(`nkanga-sig:${normName}|${normDate}`);
  return `sig_${hash.slice(0, 32)}`;
}

export async function buildDocumentHash(docNumber: string): Promise<string> {
  const normDoc = normalizeDocumentNumber(docNumber);
  if (!normDoc) return '';
  const hash = await sha256Hex(`nkanga-doc:${normDoc}`);
  return `doc_${hash.slice(0, 32)}`;
}

function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

export function nameSimilarity(a: string, b: string): number {
  const na = normalizeText(a);
  const nb = normalizeText(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const maxLen = Math.max(na.length, nb.length);
  const dist = levenshtein(na, nb);
  return 1 - dist / maxLen;
}

export interface DuplicateCandidate {
  member: FamilyMember;
  reason: 'document_exact' | 'signature_exact' | 'name_birth_similar';
  score: number;
  label: string;
}

export function findDuplicateCandidates(
  members: FamilyMember[],
  candidateName: string,
  candidateBirthDate: string,
  candidateDocHash?: string
): DuplicateCandidate[] {
  const normCandidate = normalizeText(candidateName);
  if (!normCandidate && !candidateDocHash) return [];

  const candidateYear = candidateBirthDate.slice(0, 4);
  const matches: DuplicateCandidate[] = [];

  for (const m of members) {
    if (candidateDocHash && m.documentHash && m.documentHash === candidateDocHash) {
      matches.push({
        member: m,
        reason: 'document_exact',
        score: 100,
        label: 'Documento de identificação (BI/Passaporte) idêntico já registado',
      });
      continue;
    }

    const sameBirth = candidateBirthDate && m.birthDate === candidateBirthDate;
    const sim = nameSimilarity(candidateName, m.fullName);

    if (sim === 1 && sameBirth) {
      matches.push({
        member: m,
        reason: 'signature_exact',
        score: 100,
        label: 'Nome completo e data de nascimento exatamente iguais',
      });
      continue;
    }

    const sameYear = candidateYear && m.birthDate.startsWith(candidateYear);
    if ((sim >= 0.82 && (sameYear || !candidateBirthDate)) || (sim >= 0.72 && sameBirth)) {
      matches.push({
        member: m,
        reason: 'name_birth_similar',
        score: Math.round(sim * 100),
        label: `Alta semelhança biográfica (${Math.round(sim * 100)}% de correspondência)`,
      });
    }
  }

  return matches.sort((a, b) => b.score - a.score);
}

export function sanitizeField(value: string, maxLength: number): string {
  return value.trim().slice(0, maxLength);
}
