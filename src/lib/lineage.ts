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

function describeEdgePath(steps: EdgeStep[], targetGender: 'M' | 'F'): {
  relationLabel: string;
  degreeLabel: string;
  degreeOrder: number;
  isAffinity: boolean;
} {
  const code = steps.join('');
  const isMale = targetGender === 'M';

  // Direct Blood Line & Collaterals
  if (code === 'F') return { relationLabel: 'Pai', degreeLabel: '1º Grau (Linha Reta)', degreeOrder: 1, isAffinity: false };
  if (code === 'M') return { relationLabel: 'Mãe', degreeLabel: '1º Grau (Linha Reta)', degreeOrder: 1, isAffinity: false };
  if (code === 'C') return { relationLabel: isMale ? 'Filho' : 'Filha', degreeLabel: '1º Grau (Linha Reta)', degreeOrder: 1, isAffinity: false };

  if (code === 'FF' || code === 'MF') return { relationLabel: 'Avô', degreeLabel: '2º Grau (Linha Reta)', degreeOrder: 2, isAffinity: false };
  if (code === 'FM' || code === 'MM') return { relationLabel: 'Avó', degreeLabel: '2º Grau (Linha Reta)', degreeOrder: 2, isAffinity: false };
  if (code === 'CC') return { relationLabel: isMale ? 'Neto' : 'Neta', degreeLabel: '2º Grau (Linha Reta)', degreeOrder: 2, isAffinity: false };

  if (code === 'FC' || code === 'MC') return { relationLabel: isMale ? 'Irmão' : 'Irmã', degreeLabel: '2º Grau (Colateral)', degreeOrder: 2, isAffinity: false };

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
  if (!byId.has(sourceId)) return [];

  // Precompute bidirectional adjacency safely
  const adj = new Map<string, { targetId: string; step: EdgeStep }[]>();
  const addEdge = (from: string, to: string, step: EdgeStep) => {
    if (!from || !to || from === to || !byId.has(to)) return;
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
    if (m.spouseId) {
      addEdge(m.id, m.spouseId, 'S');
      addEdge(m.spouseId, m.id, 'S');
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
        const desc = describeEdgePath(nextPath, targetMember.gender);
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

