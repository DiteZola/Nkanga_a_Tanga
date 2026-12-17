import type { FamilyMember, LineageType, ProfileCategory } from '../types/family';

export interface LineageClassification {
  lineageType: LineageType;
  profileCategory: ProfileCategory;
  label: string;
  shortLabel: string;
  description: string;
}

function normalizeOriginWord(raw?: string): string {
  return (raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

export function isNkangaOrigin(familyName?: string): boolean {
  const norm = normalizeOriginWord(familyName);
  return norm.includes('nkanga');
}

export function isTangaVillage(village?: string): boolean {
  const norm = normalizeOriginWord(village);
  return norm.includes('tanga');
}

export function isNkangaTangaOrigin(familyName?: string, village?: string): boolean {
  return isNkangaOrigin(familyName) && isTangaVillage(village);
}

export const LINEAGE_DEFINITIONS: Record<LineageType, LineageClassification> = {
  familia_materna: {
    lineageType: 'familia_materna',
    profileCategory: 'familia',
    label: 'Família Ne Nkanga (Linhagem Materna)',
    shortLabel: 'Família Ne Nkanga',
    description:
      'A mãe é da Família Nkanga da Aldeia Tanga. Integra diretamente a Família.',
  },
  filho_paterno: {
    lineageType: 'filho_paterno',
    profileCategory: 'familia',
    label: 'Filho(a) da Família (Ramo Paterno)',
    shortLabel: 'Filho(a) da Família',
    description:
      'O pai é da Família Nkanga da Aldeia Tanga (e a mãe de outra família/aldeia).',
  },
  neto_geracao: {
    lineageType: 'neto_geracao',
    profileCategory: 'familia',
    label: 'Neto(a) / Gerações Seguintes',
    shortLabel: 'Neto(a) / Geração',
    description:
      'O pai ou a mãe é Filho(a) da Família Nkanga da Aldeia Tanga (inclui avós e bisavós Nkanga de Tanga).',
  },
  conjuge: {
    lineageType: 'conjuge',
    profileCategory: 'familia',
    label: 'Cônjuge / Agregado Familiar',
    shortLabel: 'Cônjuge',
    description: 'Esposo ou esposa unido(a) por matrimónio a um membro da Família Ne Nkanga.',
  },
  amigo: {
    lineageType: 'amigo',
    profileCategory: 'amigo',
    label: 'Amigo da Família',
    shortLabel: 'Amigo',
    description:
      'Sem linhagem Nkanga (Aldeia Tanga). Pode ver e reagir às publicações e enviar publicações para aprovação.',
  },
  convidado: {
    lineageType: 'convidado',
    profileCategory: 'convidado',
    label: 'Convidado',
    shortLabel: 'Convidado',
    description:
      'Sem linhagem Nkanga (Aldeia Tanga). Pode ver e reagir às publicações e enviar publicações para aprovação.',
  },
};

export type OriginLinkInput =
  | 'mother_nkanga'
  | 'father_nkanga'
  | 'father_son_nkanga'
  | 'spouse_nkanga'
  | 'friend'
  | 'guest';

export function classifyFromRegistrationLink(link: OriginLinkInput): LineageClassification {
  switch (link) {
    case 'mother_nkanga':
      return LINEAGE_DEFINITIONS.familia_materna;
    case 'father_nkanga':
      return LINEAGE_DEFINITIONS.filho_paterno;
    case 'father_son_nkanga':
      return LINEAGE_DEFINITIONS.neto_geracao;
    case 'spouse_nkanga':
      return LINEAGE_DEFINITIONS.conjuge;
    case 'friend':
      return LINEAGE_DEFINITIONS.amigo;
    case 'guest':
    default:
      return LINEAGE_DEFINITIONS.convidado;
  }
}

function memberHasNkangaTangaSelfOrigin(member: FamilyMember): boolean {
  if (member.lineageType === 'familia_materna') return true;
  if (isNkangaTangaOrigin(member.familyName, member.originVillage)) return true;
  if (isNkangaTangaOrigin(member.motherFamilyName, member.motherVillage)) return true;
  return false;
}

export function ancestorHasNkangaTangaLink(
  member: FamilyMember | undefined,
  membersById: Map<string, FamilyMember>,
  maxDepth = 4,
  visited = new Set<string>()
): boolean {
  if (!member || maxDepth <= 0 || visited.has(member.id)) return false;
  visited.add(member.id);

  if (
    member.lineageType === 'familia_materna' ||
    member.lineageType === 'filho_paterno' ||
    member.lineageType === 'neto_geracao' ||
    isNkangaTangaOrigin(member.familyName, member.originVillage) ||
    isNkangaTangaOrigin(member.fatherFamilyName, member.fatherVillage) ||
    isNkangaTangaOrigin(member.motherFamilyName, member.motherVillage)
  ) {
    return true;
  }

  const father = member.fatherId ? membersById.get(member.fatherId) : undefined;
  const mother = member.motherId ? membersById.get(member.motherId) : undefined;
  return (
    ancestorHasNkangaTangaLink(father, membersById, maxDepth - 1, visited) ||
    ancestorHasNkangaTangaLink(mother, membersById, maxDepth - 1, visited)
  );
}

export function inferLineageFromAncestry(params: {
  mother?: FamilyMember;
  father?: FamilyMember;
  motherLineage?: LineageType;
  fatherLineage?: LineageType;
  motherFamilyName?: string;
  motherVillage?: string;
  fatherFamilyName?: string;
  fatherVillage?: string;
  hasMotherInFamily?: boolean;
  hasFatherInFamily?: boolean;
  grandparentOrAncestorInNkangaTanga?: boolean;
  isSpouse?: boolean;
  allMembers?: FamilyMember[];
  fallback?: LineageType;
}): LineageClassification {
  const {
    mother,
    father,
    motherLineage,
    fatherLineage,
    motherFamilyName,
    motherVillage,
    fatherFamilyName,
    fatherVillage,
    hasMotherInFamily,
    hasFatherInFamily,
    grandparentOrAncestorInNkangaTanga,
    isSpouse,
    allMembers,
    fallback,
  } = params;

  const effMotherLineage = mother?.lineageType || motherLineage;
  const effFatherLineage = father?.lineageType || fatherLineage;
  const motherIsNkangaTanga =
    effMotherLineage === 'familia_materna' ||
    (mother ? memberHasNkangaTangaSelfOrigin(mother) : false) ||
    isNkangaTangaOrigin(motherFamilyName, motherVillage) ||
    Boolean(hasMotherInFamily && !effMotherLineage);

  if (motherIsNkangaTanga) {
    return LINEAGE_DEFINITIONS.familia_materna;
  }

  const fatherIsNkangaTanga =
    effFatherLineage === 'familia_materna' ||
    (father ? memberHasNkangaTangaSelfOrigin(father) : false) ||
    isNkangaTangaOrigin(fatherFamilyName, fatherVillage) ||
    Boolean(hasFatherInFamily && !effFatherLineage);

  if (fatherIsNkangaTanga) {
    return LINEAGE_DEFINITIONS.filho_paterno;
  }

  // Neto: pai OU mãe é filho(a) ou neto(a) da Família Nkanga da Aldeia Tanga,
  // ou há avós/bisavós Nkanga da Aldeia Tanga na árvore
  if (
    effFatherLineage === 'filho_paterno' ||
    effFatherLineage === 'neto_geracao' ||
    effMotherLineage === 'filho_paterno' ||
    effMotherLineage === 'neto_geracao' ||
    grandparentOrAncestorInNkangaTanga
  ) {
    return LINEAGE_DEFINITIONS.neto_geracao;
  }

  if (allMembers && allMembers.length > 0 && (mother || father)) {
    const byId = new Map(allMembers.map((m) => [m.id, m]));
    if (
      ancestorHasNkangaTangaLink(mother, byId, 4) ||
      ancestorHasNkangaTangaLink(father, byId, 4)
    ) {
      return LINEAGE_DEFINITIONS.neto_geracao;
    }
  }

  if (isSpouse || fallback === 'conjuge') {
    return LINEAGE_DEFINITIONS.conjuge;
  }

  return LINEAGE_DEFINITIONS[fallback || 'amigo'];
}

export function inferLineageFromParents(params: {
  motherLineage?: LineageType;
  fatherLineage?: LineageType;
  hasMotherInFamily?: boolean;
  hasFatherInFamily?: boolean;
  fallback?: LineageType;
}): LineageClassification {
  return inferLineageFromAncestry(params);
}

export function getLineageBadgeClasses(lineage?: LineageType): string {
  switch (lineage) {
    case 'familia_materna':
      return 'bg-[#0A2E6E] text-white';
    case 'filho_paterno':
      return 'bg-[#155EEF] text-white';
    case 'neto_geracao':
      return 'bg-[#F4B400] text-[#071D49]';
    case 'conjuge':
      return 'bg-sky-100 text-[#0A2E6E]';
    case 'amigo':
      return 'bg-emerald-50 text-emerald-800 border border-emerald-200';
    case 'convidado':
      return 'bg-slate-100 text-slate-700 border border-slate-200';
    default:
      return 'bg-slate-100 text-[#0A2E6E]';
  }
}

export function getLineageShortLabel(lineage?: LineageType, profileCategory?: ProfileCategory): string {
  if (lineage && LINEAGE_DEFINITIONS[lineage]) {
    return LINEAGE_DEFINITIONS[lineage].shortLabel;
  }
  if (profileCategory === 'amigo') return 'Amigo';
  if (profileCategory === 'convidado') return 'Convidado';
  return 'Família Ne Nkanga';
}

export function getMemberSpouseIds(member: FamilyMember): string[] {
  const set = new Set<string>();
  if (member.spouseId) set.add(member.spouseId);
  if (Array.isArray(member.spouseIds)) {
    for (const id of member.spouseIds) {
      if (id) set.add(id);
    }
  }
  return Array.from(set);
}

export function getMemberSpouses(
  member: FamilyMember,
  allMembers: FamilyMember[]
): { linkedSpouses: FamilyMember[]; externalSpouseNames: string[] } {
  const byId = new Map(allMembers.map((m) => [m.id, m]));
  const ids = getMemberSpouseIds(member);
  const linkedSpouses: FamilyMember[] = [];
  const linkedNamesLower = new Set<string>();
  for (const id of ids) {
    const sp = byId.get(id);
    if (sp) {
      linkedSpouses.push(sp);
      linkedNamesLower.add(sp.fullName.trim().toLowerCase());
    }
  }
  // Also include reverse spouses where someone else lists this member as spouseId/spouseIds
  for (const candidate of allMembers) {
    if (candidate.id === member.id) continue;
    const candidateSpouseIds = getMemberSpouseIds(candidate);
    if (candidateSpouseIds.includes(member.id) && !ids.includes(candidate.id)) {
      linkedSpouses.push(candidate);
      linkedNamesLower.add(candidate.fullName.trim().toLowerCase());
    }
  }

  const externalSpouseNames = (member.spouseNames || []).filter(
    (name) => name.trim() && !linkedNamesLower.has(name.trim().toLowerCase())
  );

  return { linkedSpouses, externalSpouseNames };
}

export const KINSHIP_DEGREE_PRESETS: Array<{ label: string; inverse: string }> = [
  { label: 'Pai', inverse: 'Filho(a)' },
  { label: 'Mãe', inverse: 'Filho(a)' },
  { label: 'Filho(a)', inverse: 'Pai / Mãe' },
  { label: 'Cônjuge (Esposo/Esposa)', inverse: 'Cônjuge (Esposo/Esposa)' },
  { label: 'Irmão / Irmã', inverse: 'Irmão / Irmã' },
  { label: 'Meio-Irmão / Meia-Irmã (mesmo Pai)', inverse: 'Meio-Irmão / Meia-Irmã (mesmo Pai)' },
  { label: 'Meio-Irmão / Meia-Irmã (mesma Mãe)', inverse: 'Meio-Irmão / Meia-Irmã (mesma Mãe)' },
  { label: 'Avô / Avó', inverse: 'Neto(a)' },
  { label: 'Neto(a)', inverse: 'Avô / Avó' },
  { label: 'Bisavô / Bisavó', inverse: 'Bisneto(a)' },
  { label: 'Tio / Tia Materna', inverse: 'Sobrinho(a)' },
  { label: 'Tio / Tia Paterna', inverse: 'Sobrinho(a)' },
  { label: 'Sobrinho(a)', inverse: 'Tio / Tia' },
  { label: 'Primo(a) 1º Grau', inverse: 'Primo(a) 1º Grau' },
  { label: 'Sogro / Sogra', inverse: 'Genro / Nora' },
  { label: 'Genro / Nora', inverse: 'Sogro / Sogra' },
  { label: 'Cunhado / Cunhada', inverse: 'Cunhado / Cunhada' },
  { label: 'Padrinho / Madrinha', inverse: 'Afilhado(a)' },
  { label: 'Mais Velho / Guardião da Linhagem', inverse: 'Descendente / Protegido(a)' },
];

export function getInverseKinshipLabel(label: string): string {
  const found = KINSHIP_DEGREE_PRESETS.find(
    (item) => item.label.toLowerCase() === label.trim().toLowerCase()
  );
  return found ? found.inverse : 'Familiar Identificado';
}

// ----------------------------------------------------------------------
// Kinship Relation & Degree of Kinship Engine (Graph BFS)
// ----------------------------------------------------------------------
export interface KinshipRelationResult {
  targetMember: FamilyMember;
  relationLabel: string;
  degreeLabel: string;
  degreeOrder: number;
  isAffinity: boolean;
}

type EdgeStep = 'F' | 'M' | 'C' | 'S';

function describeEdgePath(
  steps: EdgeStep[],
  sourceMember: FamilyMember,
  targetMember: FamilyMember
): {
  relationLabel: string;
  degreeLabel: string;
  degreeOrder: number;
  isAffinity: boolean;
} {
  const code = steps.join('');
  const isMale = targetMember.gender === 'M';

  // Direct Blood Line & Collaterals
  if (code === 'F') return { relationLabel: 'Pai', degreeLabel: '1º Grau (Linha Reta)', degreeOrder: 1, isAffinity: false };
  if (code === 'M') return { relationLabel: 'Mãe', degreeLabel: '1º Grau (Linha Reta)', degreeOrder: 1, isAffinity: false };
  if (code === 'C') return { relationLabel: isMale ? 'Filho' : 'Filha', degreeLabel: '1º Grau (Linha Reta)', degreeOrder: 1, isAffinity: false };

  if (code === 'FF' || code === 'MF') return { relationLabel: 'Avô', degreeLabel: '2º Grau (Linha Reta)', degreeOrder: 2, isAffinity: false };
  if (code === 'FM' || code === 'MM') return { relationLabel: 'Avó', degreeLabel: '2º Grau (Linha Reta)', degreeOrder: 2, isAffinity: false };
  if (code === 'CC') return { relationLabel: isMale ? 'Neto' : 'Neta', degreeLabel: '2º Grau (Linha Reta)', degreeOrder: 2, isAffinity: false };

  if (code === 'FC') {
    const srcMother = sourceMember.motherId || sourceMember.motherName?.trim().toLowerCase();
    const tgtMother = targetMember.motherId || targetMember.motherName?.trim().toLowerCase();
    if (srcMother && tgtMother && srcMother !== tgtMother) {
      return {
        relationLabel: isMale ? 'Meio-Irmão (mesmo Pai)' : 'Meia-Irmã (mesmo Pai)',
        degreeLabel: '2º Grau (Colateral · Mães diferentes)',
        degreeOrder: 2,
        isAffinity: false,
      };
    }
    return { relationLabel: isMale ? 'Irmão' : 'Irmã', degreeLabel: '2º Grau (Colateral)', degreeOrder: 2, isAffinity: false };
  }

  if (code === 'MC') {
    const srcFather = sourceMember.fatherId || sourceMember.fatherName?.trim().toLowerCase();
    const tgtFather = targetMember.fatherId || targetMember.fatherName?.trim().toLowerCase();
    if (srcFather && tgtFather && srcFather !== tgtFather) {
      return {
        relationLabel: isMale ? 'Meio-Irmão (mesma Mãe)' : 'Meia-Irmã (mesma Mãe)',
        degreeLabel: '2º Grau (Colateral · Pais diferentes)',
        degreeOrder: 2,
        isAffinity: false,
      };
    }
    return { relationLabel: isMale ? 'Irmão' : 'Irmã', degreeLabel: '2º Grau (Colateral)', degreeOrder: 2, isAffinity: false };
  }

  if (
    code === 'FFF' || code === 'FFM' || code === 'FMF' || code === 'FMM' ||
    code === 'MFF' || code === 'MFM' || code === 'MMF' || code === 'MMM'
  ) {
    return {
      relationLabel: isMale ? 'Bisavô' : 'Bisavó',
      degreeLabel: '3º Grau (Linha Reta)',
      degreeOrder: 3,
      isAffinity: false,
    };
  }
  if (code === 'CCC') {
    return {
      relationLabel: isMale ? 'Bisneto' : 'Bisneta',
      degreeLabel: '3º Grau (Linha Reta)',
      degreeOrder: 3,
      isAffinity: false,
    };
  }

  if (code === 'FFC' || code === 'FMC' || code === 'MFC' || code === 'MMC') {
    return {
      relationLabel: isMale ? 'Tio' : 'Tia',
      degreeLabel: '3º Grau (Colateral)',
      degreeOrder: 3,
      isAffinity: false,
    };
  }
  if (code === 'FCC' || code === 'MCC') {
    return {
      relationLabel: isMale ? 'Sobrinho' : 'Sobrinha',
      degreeLabel: '3º Grau (Colateral)',
      degreeOrder: 3,
      isAffinity: false,
    };
  }

  if (code === 'FFCC' || code === 'FMCC' || code === 'MFCC' || code === 'MMCC') {
    return {
      relationLabel: isMale ? 'Primo (1º Grau)' : 'Prima (1º Grau)',
      degreeLabel: '4º Grau (Colateral)',
      degreeOrder: 4,
      isAffinity: false,
    };
  }
  if (code === 'CCCC') {
    return {
      relationLabel: isMale ? 'Trineto' : 'Trineta',
      degreeLabel: '4º Grau (Linha Reta)',
      degreeOrder: 4,
      isAffinity: false,
    };
  }

  // Affinity (Marriage links)
  if (code === 'S') {
    return {
      relationLabel: isMale ? 'Esposo (Cônjuge)' : 'Esposa (Cônjuge)',
      degreeLabel: 'Afinidade (Matrimónio)',
      degreeOrder: 1,
      isAffinity: true,
    };
  }
  if (code === 'SF' || code === 'SM') {
    return {
      relationLabel: isMale ? 'Sogro' : 'Sogra',
      degreeLabel: 'Afinidade · 1º Grau',
      degreeOrder: 1,
      isAffinity: true,
    };
  }
  if (code === 'CS') {
    return {
      relationLabel: isMale ? 'Genro' : 'Nora',
      degreeLabel: 'Afinidade · 1º Grau',
      degreeOrder: 1,
      isAffinity: true,
    };
  }
  if (code === 'FCS' || code === 'MCS' || code === 'SFC' || code === 'SMC') {
    return {
      relationLabel: isMale ? 'Cunhado' : 'Cunhada',
      degreeLabel: 'Afinidade · 2º Grau',
      degreeOrder: 2,
      isAffinity: true,
    };
  }

  // Generic multi-hop fallback
  const hasSpouse = steps.includes('S');
  const bloodSteps = steps.filter((s) => s !== 'S').length;
  const order = Math.max(1, bloodSteps || steps.length);
  return {
    relationLabel: hasSpouse ? 'Familiar por Afinidade' : 'Parente na Linhagem',
    degreeLabel: hasSpouse ? `Afinidade · ${order}º Grau` : `${order}º Grau`,
    degreeOrder: order,
    isAffinity: hasSpouse,
  };
}

export function getKinshipRelationsForMember(
  sourceId: string,
  members: FamilyMember[],
  maxHops = 4
): KinshipRelationResult[] {
  const byId = new Map(members.map((m) => [m.id, m]));
  const sourceMember = byId.get(sourceId);
  if (!sourceMember) return [];

  // Precompute bidirectional adjacency safely (including multi-spouses)
  const adj = new Map<string, { targetId: string; step: EdgeStep }[]>();
  const edgeKeys = new Set<string>();
  const addEdge = (from: string, to: string, step: EdgeStep) => {
    if (!from || !to || from === to || !byId.has(to)) return;
    const key = `${from}:${to}:${step}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    const list = adj.get(from) || [];
    list.push({ targetId: to, step });
    adj.set(from, list);
  };

  for (const m of members) {
    if (m.fatherId) {
      addEdge(m.id, m.fatherId, 'F');
      addEdge(m.fatherId, m.id, 'C');
    }
    if (m.motherId) {
      addEdge(m.id, m.motherId, 'M');
      addEdge(m.motherId, m.id, 'C');
    }
    for (const spId of getMemberSpouseIds(m)) {
      addEdge(m.id, spId, 'S');
      addEdge(spId, m.id, 'S');
    }
  }

  const visited = new Set<string>([sourceId]);
  const queue: { id: string; path: EdgeStep[] }[] = [{ id: sourceId, path: [] }];
  const results: KinshipRelationResult[] = [];

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current.path.length >= maxHops) continue;

    const neighbors = adj.get(current.id) || [];
    for (const edge of neighbors) {
      if (visited.has(edge.targetId)) continue;
      const nextPath = [...current.path, edge.step];
      visited.add(edge.targetId);

      const targetMember = byId.get(edge.targetId);
      if (targetMember) {
        const desc = describeEdgePath(nextPath, sourceMember, targetMember);
        results.push({
          targetMember,
          ...desc,
        });
      }
      queue.push({ id: edge.targetId, path: nextPath });
    }
  }

  return results.sort(
    (a, b) =>
      Number(a.isAffinity) - Number(b.isAffinity) ||
      a.degreeOrder - b.degreeOrder ||
      a.targetMember.fullName.localeCompare(b.targetMember.fullName)
  );
}

export function computeKinshipRelation(
  sourceId: string,
  targetId: string,
  members: FamilyMember[]
): KinshipRelationResult | null {
  if (!sourceId || !targetId || sourceId === targetId) return null;
  const all = getKinshipRelationsForMember(sourceId, members, 5);
  return all.find((r) => r.targetMember.id === targetId) || null;
}

export function formatGenderLabel(gender?: 'M' | 'F' | string): string {
  return gender === 'F' ? 'Feminino' : 'Masculino';
}

export function formatVitalStatusLabel(
  vitalStatusOrMember?:
    | 'alive'
    | 'deceased'
    | string
    | { vitalStatus?: 'alive' | 'deceased' | string; gender?: 'M' | 'F' | string },
  gender?: 'M' | 'F' | string
): string {
  const vitalStatus =
    typeof vitalStatusOrMember === 'object' && vitalStatusOrMember !== null
      ? vitalStatusOrMember.vitalStatus
      : vitalStatusOrMember;
  const resolvedGender =
    typeof vitalStatusOrMember === 'object' && vitalStatusOrMember !== null
      ? vitalStatusOrMember.gender
      : gender;
  if (vitalStatus === 'deceased') {
    return resolvedGender === 'F' ? 'Falecida (Em Memória)' : 'Falecido (Em Memória)';
  }
  return resolvedGender === 'F' ? 'Viva' : 'Vivo';
}

export function formatVitalBadgeShort(
  vitalStatusOrMember?:
    | 'alive'
    | 'deceased'
    | string
    | { vitalStatus?: 'alive' | 'deceased' | string; gender?: 'M' | 'F' | string },
  gender?: 'M' | 'F' | string
): string {
  const vitalStatus =
    typeof vitalStatusOrMember === 'object' && vitalStatusOrMember !== null
      ? vitalStatusOrMember.vitalStatus
      : vitalStatusOrMember;
  const resolvedGender =
    typeof vitalStatusOrMember === 'object' && vitalStatusOrMember !== null
      ? vitalStatusOrMember.gender
      : gender;
  if (vitalStatus === 'deceased') {
    return 'Em Memória';
  }
  return resolvedGender === 'F' ? 'Viva' : 'Vivo';
}

export function canEditRegisteredMemberProfile(
  member: Pick<FamilyMember, 'createdBy'> | null | undefined,
  actor: { uid?: string; role?: string; isCoreFamily?: boolean } | null | undefined
): boolean {
  if (!member || !actor?.uid) return false;
  if (actor.role === 'super_admin' || actor.role === 'elder') return true;
  if (actor.isCoreFamily === false) return false;
  return Boolean(member.createdBy && member.createdBy === actor.uid);
}

export interface DirectRelativeEntry {
  member: FamilyMember;
  relationLabel: string;
}

export interface DirectFamilyRelations {
  father?: FamilyMember;
  mother?: FamilyMember;
  fatherDisplayName: string;
  motherDisplayName: string;
  linkedSpouses: FamilyMember[];
  externalSpouseNames: string[];
  siblings: DirectRelativeEntry[];
  children: DirectRelativeEntry[];
  grandchildren: DirectRelativeEntry[];
  parentsSummary: string;
  siblingsSummary: string;
  childrenSummary: string;
  grandchildrenSummary: string;
  spousesSummary: string;
  compactBlockText: string;
}

function normalizeRelationNameKey(name?: string): string {
  return (name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

export function getDirectFamilyRelations(
  member: FamilyMember,
  allMembers: FamilyMember[]
): DirectFamilyRelations {
  const byId = new Map(allMembers.map((m) => [m.id, m]));
  const byNorm = new Map(
    allMembers.map((m) => [m.normalizedName || normalizeRelationNameKey(m.fullName), m])
  );

  const findByIdOrName = (id?: string, name?: string): FamilyMember | undefined => {
    if (id && byId.has(id)) return byId.get(id);
    if (name && name.trim().length >= 3) {
      return byNorm.get(normalizeRelationNameKey(name));
    }
    return undefined;
  };

  const father = findByIdOrName(member.fatherId, member.fatherName);
  const mother = findByIdOrName(member.motherId, member.motherName);

  const fatherDisplayName = father?.fullName || member.fatherName?.trim() || '';
  const motherDisplayName = mother?.fullName || member.motherName?.trim() || '';

  const { linkedSpouses, externalSpouseNames } = getMemberSpouses(member, allMembers);

  const memberNorm = member.normalizedName || normalizeRelationNameKey(member.fullName);
  const fatherNorm = normalizeRelationNameKey(fatherDisplayName);
  const motherNorm = normalizeRelationNameKey(motherDisplayName);

  const seenSiblings = new Set<string>();
  const siblings: DirectRelativeEntry[] = [];
  for (const cand of allMembers) {
    if (cand.id === member.id) continue;
    const candFatherNorm = normalizeRelationNameKey(cand.fatherName);
    const candMotherNorm = normalizeRelationNameKey(cand.motherName);
    const sameFather = Boolean(
      (member.fatherId && cand.fatherId === member.fatherId) ||
        (father?.id && cand.fatherId === father.id) ||
        (fatherNorm.length >= 4 && candFatherNorm === fatherNorm)
    );
    const sameMother = Boolean(
      (member.motherId && cand.motherId === member.motherId) ||
        (mother?.id && cand.motherId === mother.id) ||
        (motherNorm.length >= 4 && candMotherNorm === motherNorm)
    );
    if (!sameFather && !sameMother) continue;
    if (seenSiblings.has(cand.id)) continue;
    seenSiblings.add(cand.id);
    const isFemale = cand.gender === 'F';
    const relationLabel =
      sameFather && sameMother
        ? isFemale
          ? 'Irmã'
          : 'Irmão'
        : sameFather
        ? isFemale
          ? 'Meia-Irmã (mesmo Pai)'
          : 'Meio-Irmão (mesmo Pai)'
        : isFemale
        ? 'Meia-Irmã (mesma Mãe)'
        : 'Meio-Irmão (mesma Mãe)';
    siblings.push({ member: cand, relationLabel });
  }

  const seenChildren = new Set<string>();
  const children: DirectRelativeEntry[] = [];
  for (const cand of allMembers) {
    if (cand.id === member.id) continue;
    const isFatherOfCand =
      cand.fatherId === member.id ||
      (member.gender === 'M' &&
        memberNorm.length >= 4 &&
        normalizeRelationNameKey(cand.fatherName) === memberNorm &&
        !cand.fatherId);
    const isMotherOfCand =
      cand.motherId === member.id ||
      (member.gender === 'F' &&
        memberNorm.length >= 4 &&
        normalizeRelationNameKey(cand.motherName) === memberNorm &&
        !cand.motherId);
    if (!isFatherOfCand && !isMotherOfCand) continue;
    if (seenChildren.has(cand.id)) continue;
    seenChildren.add(cand.id);
    children.push({
      member: cand,
      relationLabel: cand.gender === 'F' ? 'Filha' : 'Filho',
    });
  }

  const childIds = new Set(children.map((c) => c.member.id));
  const seenGrandchildren = new Set<string>();
  const grandchildren: DirectRelativeEntry[] = [];
  for (const cand of allMembers) {
    if (cand.id === member.id || childIds.has(cand.id)) continue;
    const hasChildParent =
      (cand.fatherId && childIds.has(cand.fatherId)) ||
      (cand.motherId && childIds.has(cand.motherId));
    if (!hasChildParent) continue;
    if (seenGrandchildren.has(cand.id)) continue;
    seenGrandchildren.add(cand.id);
    grandchildren.push({
      member: cand,
      relationLabel: cand.gender === 'F' ? 'Neta' : 'Neto',
    });
  }

  const byBirthAsc = (a: DirectRelativeEntry, b: DirectRelativeEntry) =>
    (a.member.birthDate || '').localeCompare(b.member.birthDate || '') ||
    a.member.fullName.localeCompare(b.member.fullName);

  siblings.sort(byBirthAsc);
  children.sort(byBirthAsc);
  grandchildren.sort(byBirthAsc);

  const parentParts = [
    fatherDisplayName ? `Pai: ${fatherDisplayName}` : null,
    motherDisplayName ? `Mãe: ${motherDisplayName}` : null,
  ].filter(Boolean);
  const parentsSummary = parentParts.length > 0 ? parentParts.join(' · ') : 'Não associados';

  const siblingsSummary =
    siblings.length > 0
      ? siblings.map((s) => `${s.member.fullName} (${s.relationLabel})`).join(', ')
      : 'Sem irmãos/irmãs registados';

  const childrenSummary =
    children.length > 0
      ? children.map((c) => `${c.member.fullName} (${c.relationLabel})`).join(', ')
      : 'Sem filhos/filhas registados';

  const grandchildrenSummary =
    grandchildren.length > 0
      ? grandchildren.map((g) => `${g.member.fullName} (${g.relationLabel})`).join(', ')
      : 'Sem netos/netas registados';

  const spouseParts = [
    ...linkedSpouses.map((s) => `${s.fullName} (${s.gender === 'F' ? 'Esposa' : 'Esposo'})`),
    ...externalSpouseNames,
  ];
  const spousesSummary =
    spouseParts.length > 0 ? spouseParts.join(', ') : 'Sem cônjuge associado';

  const blockParts = [
    parentParts.length > 0 ? `Pais: ${parentParts.join(' | ')}` : 'Pais: Não associados',
    spouseParts.length > 0 ? `Cônjuge(s): ${spouseParts.join(', ')}` : null,
    siblings.length > 0 ? `Irmãos/Irmãs (${siblings.length}): ${siblingsSummary}` : null,
    children.length > 0 ? `Filhos/Filhas (${children.length}): ${childrenSummary}` : null,
    grandchildren.length > 0 ? `Netos/Netas (${grandchildren.length}): ${grandchildrenSummary}` : null,
  ].filter(Boolean);

  return {
    father,
    mother,
    fatherDisplayName,
    motherDisplayName,
    linkedSpouses,
    externalSpouseNames,
    siblings,
    children,
    grandchildren,
    parentsSummary,
    siblingsSummary,
    childrenSummary,
    grandchildrenSummary,
    spousesSummary,
    compactBlockText: blockParts.join('\n'),
  };
}



