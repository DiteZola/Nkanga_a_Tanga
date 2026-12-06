import type { FamilyMember, LineageType, ProfileCategory } from '../types/family';

export interface LineageClassification {
  lineageType: LineageType;
  profileCategory: ProfileCategory;
  label: string;
  shortLabel: string;
  description: string;
}

export const LINEAGE_DEFINITIONS: Record<LineageType, LineageClassification> = {
  familia_materna: {
    lineageType: 'familia_materna',
    profileCategory: 'familia',
    label: 'Família Ne Nkanga (Linhagem Materna)',
    shortLabel: 'Família Ne Nkanga',
    description:
      'Mãe pertencente à Família Ne Nkanga – Aldeia Tanga. Integra o tronco principal da família.',
  },
  filho_paterno: {
    lineageType: 'filho_paterno',
    profileCategory: 'familia',
    label: 'Filho(a) da Família (Ramo Paterno)',
    shortLabel: 'Filho(a) da Família',
    description:
      'Pai pertencente à Família Ne Nkanga (mãe de outra linhagem). Reconhecido como Filho(a) da casa.',
  },
  neto_geracao: {
    lineageType: 'neto_geracao',
    profileCategory: 'familia',
    label: 'Neto(a) / Gerações Seguintes',
    shortLabel: 'Neto(a) / Geração',
    description:
      'Descendente cujo pai é Filho da Família Ne Nkanga. Reconhecido como Neto(a) até às próximas gerações.',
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
      'Amigo próximo com acesso à rede social e chat, sem acesso aos ficheiros e finanças internas.',
  },
  convidado: {
    lineageType: 'convidado',
    profileCategory: 'convidado',
    label: 'Convidado',
    shortLabel: 'Convidado',
    description:
      'Visitante convidado para comunicações e eventos comunitários, com acesso restrito aos dados da família.',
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

export function inferLineageFromParents(params: {
  motherLineage?: LineageType;
  fatherLineage?: LineageType;
  hasMotherInFamily?: boolean;
  hasFatherInFamily?: boolean;
  fallback?: LineageType;
}): LineageClassification {
  const { motherLineage, fatherLineage, hasMotherInFamily, hasFatherInFamily, fallback } = params;

  if (motherLineage === 'familia_materna' || (hasMotherInFamily && !motherLineage)) {
    return LINEAGE_DEFINITIONS.familia_materna;
  }
  if (fatherLineage === 'familia_materna' || (hasFatherInFamily && !fatherLineage)) {
    return LINEAGE_DEFINITIONS.filho_paterno;
  }
  if (fatherLineage === 'filho_paterno' || fatherLineage === 'neto_geracao') {
    return LINEAGE_DEFINITIONS.neto_geracao;
  }
  if (motherLineage === 'filho_paterno') {
    return LINEAGE_DEFINITIONS.neto_geracao;
  }
  if (motherLineage === 'neto_geracao') {
    return LINEAGE_DEFINITIONS.neto_geracao;
  }

  return LINEAGE_DEFINITIONS[fallback || 'familia_materna'];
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
      relationLabel: 'Cônjuge',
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


