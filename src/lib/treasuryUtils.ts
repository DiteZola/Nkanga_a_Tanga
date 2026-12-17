import {
  Contribution,
  Expense,
  FamilyLoan,
  FamilyMember,
  MemberDirectoryEntry,
  UserAccount,
} from '../types/family';
import { normalizeText } from './antiDuplication';

export interface PersonalTreasurySummary {
  myConfirmedAOA: number;
  myPendingAOA: number;
  myCount: number;
  isContributor: boolean;
  myOpenDebtAOA: number;
  myOpenLoanAOA: number;
}

export interface MemberContributionSummary {
  memberKey: string;
  memberId?: string;
  linkedUid?: string;
  displayName: string;
  confirmedAOA: number;
  pendingAOA: number;
  count: number;
  lastDate: string;
  regions: string[];
  categories: string[];
  treasuryAccessRevoked: boolean;
}

export interface ContributionFilterOptions {
  memberKey?: string;
  search?: string;
  category?: string;
  region?: 'all' | 'Angola' | 'Diaspora';
  status?: 'all' | 'confirmed' | 'pending';
  eventOnly?: boolean;
  eventId?: string;
  dateFrom?: string;
  dateTo?: string;
}

export interface ExpenseFilterOptions {
  search?: string;
  category?: string;
  status?: 'all' | 'paid' | 'approved' | 'pending';
  eventOnly?: boolean;
  eventId?: string;
  dateFrom?: string;
  dateTo?: string;
}

export interface ExpenseSummaryBreakdown {
  totalEffectiveAOA: number;
  totalPaidAOA: number;
  totalApprovedAOA: number;
  totalPendingAOA: number;
  byCategory: Array<{ category: string; totalAOA: number; count: number }>;
  byBeneficiary: Array<{ beneficiary: string; totalAOA: number; count: number }>;
}

export interface MonthlyTreasuryRow {
  monthKey: string;
  confirmedInAOA: number;
  effectiveOutAOA: number;
  netAOA: number;
  movementsCount: number;
}

export function canViewTreasuryOverview(
  account?: Pick<UserAccount, 'role' | 'status' | 'profileCategory' | 'treasuryAccessRevoked'> | null
): boolean {
  if (!account) return false;
  if (account.status !== 'active') return false;
  if (account.profileCategory === 'amigo' || account.profileCategory === 'convidado') {
    return false;
  }
  if (account.role === 'super_admin') return true;
  return account.treasuryAccessRevoked !== true;
}

export function resolveContributionMemberKey(
  contribution: Pick<Contribution, 'memberId' | 'memberName'>,
  members: readonly Pick<FamilyMember, 'id' | 'fullName'>[]
): string {
  if (contribution.memberId) {
    return `id:${contribution.memberId}`;
  }
  const normName = normalizeText(contribution.memberName);
  const matched = members.find((m) => normalizeText(m.fullName) === normName);
  if (matched) {
    return `id:${matched.id}`;
  }
  return `name:${normName || 'desconhecido'}`;
}

export function doesContributionBelongToUser(
  contribution: Pick<Contribution, 'memberId' | 'memberName' | 'recordedBy'>,
  account: Pick<UserAccount, 'uid' | 'displayName' | 'linkedMemberId'>,
  members: readonly Pick<FamilyMember, 'id' | 'fullName' | 'linkedUid'>[]
): boolean {
  const linkedMember = members.find(
    (m) =>
      (account.linkedMemberId && m.id === account.linkedMemberId) ||
      (account.uid && m.linkedUid === account.uid)
  );
  if (contribution.memberId && linkedMember && contribution.memberId === linkedMember.id) {
    return true;
  }
  if (contribution.memberId && account.linkedMemberId && contribution.memberId === account.linkedMemberId) {
    return true;
  }

  const normContribName = normalizeText(contribution.memberName);
  const normUser = normalizeText(account.displayName);
  if (normContribName && normUser && normContribName === normUser) {
    return true;
  }
  if (linkedMember && normContribName && normContribName === normalizeText(linkedMember.fullName)) {
    return true;
  }
  if (
    account.uid &&
    contribution.recordedBy === account.uid &&
    (!normContribName || !normUser || normContribName === normUser)
  ) {
    return true;
  }
  return false;
}

export function computePersonalTreasurySummary(
  account: Pick<UserAccount, 'uid' | 'displayName' | 'linkedMemberId'> | null | undefined,
  members: readonly Pick<FamilyMember, 'id' | 'fullName' | 'linkedUid'>[],
  contributions: readonly Contribution[],
  loans: readonly FamilyLoan[]
): PersonalTreasurySummary {
  if (!account) {
    return {
      myConfirmedAOA: 0,
      myPendingAOA: 0,
      myCount: 0,
      isContributor: false,
      myOpenDebtAOA: 0,
      myOpenLoanAOA: 0,
    };
  }

  let myConfirmedAOA = 0;
  let myPendingAOA = 0;
  let myCount = 0;

  for (const c of contributions) {
    if (doesContributionBelongToUser(c, account, members)) {
      myCount += 1;
      if (c.status === 'confirmed') {
        myConfirmedAOA += c.amountAOA;
      } else {
        myPendingAOA += c.amountAOA;
      }
    }
  }

  const linkedMember = members.find(
    (m) =>
      (account.linkedMemberId && m.id === account.linkedMemberId) ||
      (account.uid && m.linkedUid === account.uid)
  );
  const normUser = normalizeText(account.displayName);

  let myOpenDebtAOA = 0;
  let myOpenLoanAOA = 0;

  for (const l of loans) {
    if (l.status === 'settled') continue;
    const isActorLoan =
      (account.uid && l.debtorUid === account.uid) ||
      (linkedMember && l.memberId === linkedMember.id) ||
      (account.linkedMemberId && l.memberId === account.linkedMemberId) ||
      (normUser && normalizeText(l.partyName) === normUser);
    if (!isActorLoan) continue;

    if (l.loanType === 'emprestimo_concedido') {
      myOpenLoanAOA += l.remainingAmountAOA;
    } else {
      myOpenDebtAOA += l.remainingAmountAOA;
    }
  }

  return {
    myConfirmedAOA,
    myPendingAOA,
    myCount,
    isContributor: myConfirmedAOA > 0 || myCount > 0,
    myOpenDebtAOA,
    myOpenLoanAOA,
  };
}

export function buildMemberContributionSummaries(
  contributions: readonly Contribution[],
  members: readonly Pick<FamilyMember, 'id' | 'fullName' | 'linkedUid'>[],
  directory: readonly Pick<
    MemberDirectoryEntry,
    'uid' | 'displayName' | 'treasuryAccessRevoked'
  >[] = []
): MemberContributionSummary[] {
  const memberById = new Map(members.map((m) => [m.id, m]));
  const dirByUid = new Map(directory.map((d) => [d.uid, d]));
  const dirByNormName = new Map(
    directory.map((d) => [normalizeText(d.displayName), d])
  );

  const grouped = new Map<string, MemberContributionSummary>();

  for (const c of contributions) {
    const key = resolveContributionMemberKey(c, members);
    const linkedMember =
      (c.memberId ? memberById.get(c.memberId) : undefined) ||
      members.find((m) => normalizeText(m.fullName) === normalizeText(c.memberName));
    const dirMatch =
      (linkedMember?.linkedUid ? dirByUid.get(linkedMember.linkedUid) : undefined) ||
      dirByNormName.get(normalizeText(c.memberName));

    const existing = grouped.get(key) || {
      memberKey: key,
      memberId: linkedMember?.id || c.memberId,
      linkedUid: linkedMember?.linkedUid || dirMatch?.uid,
      displayName: linkedMember?.fullName || c.memberName,
      confirmedAOA: 0,
      pendingAOA: 0,
      count: 0,
      lastDate: c.date || '',
      regions: [],
      categories: [],
      treasuryAccessRevoked: Boolean(dirMatch?.treasuryAccessRevoked),
    };

    existing.count += 1;
    if (c.status === 'confirmed') {
      existing.confirmedAOA += c.amountAOA;
    } else {
      existing.pendingAOA += c.amountAOA;
    }
    if (c.date && c.date > existing.lastDate) {
      existing.lastDate = c.date;
    }
    if (c.originRegion && !existing.regions.includes(c.originRegion)) {
      existing.regions.push(c.originRegion);
    }
    if (c.category && !existing.categories.includes(c.category)) {
      existing.categories.push(c.category);
    }
    grouped.set(key, existing);
  }

  return Array.from(grouped.values()).sort(
    (a, b) =>
      b.confirmedAOA - a.confirmedAOA ||
      b.pendingAOA - a.pendingAOA ||
      a.displayName.localeCompare(b.displayName, 'pt')
  );
}

export function filterContributions(
  contributions: readonly Contribution[],
  members: readonly Pick<FamilyMember, 'id' | 'fullName'>[],
  filters: ContributionFilterOptions
): Contribution[] {
  const normSearch = normalizeText(filters.search || '');
  return contributions.filter((c) => {
    if (filters.eventOnly && !c.eventId) return false;
    if (filters.eventId && filters.eventId !== 'all' && c.eventId !== filters.eventId) {
      return false;
    }
    if (filters.memberKey && filters.memberKey !== 'all') {
      if (resolveContributionMemberKey(c, members) !== filters.memberKey) {
        return false;
      }
    }
    if (filters.category && filters.category !== 'all' && c.category !== filters.category) {
      return false;
    }
    if (filters.region && filters.region !== 'all' && c.originRegion !== filters.region) {
      return false;
    }
    if (filters.status && filters.status !== 'all' && c.status !== filters.status) {
      return false;
    }
    if (filters.dateFrom && (c.date || '') < filters.dateFrom) return false;
    if (filters.dateTo && (c.date || '') > filters.dateTo) return false;
    if (normSearch) {
      const hay = normalizeText(
        `${c.memberName} ${c.fundOrigin || ''} ${c.category} ${c.country} ${c.reference || ''} ${c.eventTitle || ''}`
      );
      if (!hay.includes(normSearch)) return false;
    }
    return true;
  });
}

export function filterExpenses(
  expenses: readonly Expense[],
  filters: ExpenseFilterOptions
): Expense[] {
  const normSearch = normalizeText(filters.search || '');
  return expenses.filter((ex) => {
    if (filters.eventOnly && !ex.eventId) return false;
    if (filters.eventId && filters.eventId !== 'all' && ex.eventId !== filters.eventId) {
      return false;
    }
    if (filters.category && filters.category !== 'all' && ex.category !== filters.category) {
      return false;
    }
    if (filters.status && filters.status !== 'all' && ex.status !== filters.status) {
      return false;
    }
    if (filters.dateFrom && (ex.date || '') < filters.dateFrom) return false;
    if (filters.dateTo && (ex.date || '') > filters.dateTo) return false;
    if (normSearch) {
      const hay = normalizeText(
        `${ex.title} ${ex.beneficiary} ${ex.category} ${ex.notes || ''} ${ex.eventTitle || ''}`
      );
      if (!hay.includes(normSearch)) return false;
    }
    return true;
  });
}

export function buildExpenseSummaryBreakdown(
  expenses: readonly Expense[]
): ExpenseSummaryBreakdown {
  let totalPaidAOA = 0;
  let totalApprovedAOA = 0;
  let totalPendingAOA = 0;
  const catMap = new Map<string, { category: string; totalAOA: number; count: number }>();
  const benMap = new Map<string, { beneficiary: string; totalAOA: number; count: number }>();

  for (const ex of expenses) {
    if (ex.status === 'paid') totalPaidAOA += ex.amountAOA;
    else if (ex.status === 'approved') totalApprovedAOA += ex.amountAOA;
    else totalPendingAOA += ex.amountAOA;

    const cItem = catMap.get(ex.category) || {
      category: ex.category,
      totalAOA: 0,
      count: 0,
    };
    cItem.totalAOA += ex.amountAOA;
    cItem.count += 1;
    catMap.set(ex.category, cItem);

    const cleanBen = (ex.beneficiary || 'Não indicado').trim();
    const benKey = normalizeText(cleanBen) || 'nao_indicado';
    const bItem = benMap.get(benKey) || {
      beneficiary: cleanBen,
      totalAOA: 0,
      count: 0,
    };
    bItem.totalAOA += ex.amountAOA;
    bItem.count += 1;
    benMap.set(benKey, bItem);
  }

  return {
    totalEffectiveAOA: totalPaidAOA + totalApprovedAOA,
    totalPaidAOA,
    totalApprovedAOA,
    totalPendingAOA,
    byCategory: Array.from(catMap.values()).sort((a, b) => b.totalAOA - a.totalAOA),
    byBeneficiary: Array.from(benMap.values()).sort((a, b) => b.totalAOA - a.totalAOA),
  };
}

export function buildMonthlyTreasurySummary(
  contributions: readonly Contribution[],
  expenses: readonly Expense[]
): MonthlyTreasuryRow[] {
  const map = new Map<string, MonthlyTreasuryRow>();

  for (const c of contributions) {
    if (c.status !== 'confirmed') continue;
    const monthKey = (c.date || '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(monthKey)) continue;
    const row = map.get(monthKey) || {
      monthKey,
      confirmedInAOA: 0,
      effectiveOutAOA: 0,
      netAOA: 0,
      movementsCount: 0,
    };
    row.confirmedInAOA += c.amountAOA;
    row.movementsCount += 1;
    row.netAOA = row.confirmedInAOA - row.effectiveOutAOA;
    map.set(monthKey, row);
  }

  for (const ex of expenses) {
    if (ex.status !== 'paid' && ex.status !== 'approved') continue;
    const monthKey = (ex.date || '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(monthKey)) continue;
    const row = map.get(monthKey) || {
      monthKey,
      confirmedInAOA: 0,
      effectiveOutAOA: 0,
      netAOA: 0,
      movementsCount: 0,
    };
    row.effectiveOutAOA += ex.amountAOA;
    row.movementsCount += 1;
    row.netAOA = row.confirmedInAOA - row.effectiveOutAOA;
    map.set(monthKey, row);
  }

  return Array.from(map.values()).sort((a, b) => b.monthKey.localeCompare(a.monthKey));
}

function escapeCsvCell(val: unknown): string {
  const raw = String(val ?? '');
  if (/[",\n;]/.test(raw)) {
    return `"${raw.replace(/"/g, '""')}"`;
  }
  return raw;
}

export function buildContributionsCsv(contributions: readonly Contribution[]): string {
  const header = ['Data', 'Membro', 'Regiao', 'Pais', 'Categoria', 'Origem', 'Valor Original', 'Moeda', 'Valor AOA', 'Estado', 'Evento'];
  const rows = contributions.map((c) =>
    [
      c.date,
      c.memberName,
      c.originRegion,
      c.country,
      c.category,
      c.fundOrigin || '',
      c.amount,
      c.currency,
      c.amountAOA,
      c.status === 'confirmed' ? 'Confirmado' : 'Pendente',
      c.eventTitle || '',
    ]
      .map(escapeCsvCell)
      .join(';')
  );
  return `\uFEFF${[header.join(';'), ...rows].join('\n')}`;
}

export function buildExpensesCsv(expenses: readonly Expense[]): string {
  const header = ['Data', 'Descricao', 'Categoria', 'Beneficiario', 'Valor AOA', 'Estado', 'Evento', 'Notas'];
  const rows = expenses.map((ex) =>
    [
      ex.date,
      ex.title,
      ex.category,
      ex.beneficiary,
      ex.amountAOA,
      ex.status === 'paid' ? 'Pago' : ex.status === 'approved' ? 'Aprovado' : 'Pendente',
      ex.eventTitle || '',
      ex.notes || '',
    ]
      .map(escapeCsvCell)
      .join(';')
  );
  return `\uFEFF${[header.join(';'), ...rows].join('\n')}`;
}
