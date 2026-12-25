import {
  Contribution,
  EventAttendance,
  Expense,
  FamilyEvent,
  FamilyLoan,
  FamilyMember,
  MemberDirectoryEntry,
  UserAccount,
} from '../types/family';
import { normalizeText } from './antiDuplication';
import { compareChronologicalDatesAsc, normalizeDateToSortKey } from './chronology';
import { escapeSafeCsvCell } from './securityGuard';

function extractRecordMillis(raw: unknown): number {
  if (!raw || typeof raw !== 'object') return 0;
  const obj = raw as { seconds?: number; toMillis?: () => number };
  if (typeof obj.toMillis === 'function') {
    try {
      return obj.toMillis();
    } catch {
      return 0;
    }
  }
  if (typeof obj.seconds === 'number') return obj.seconds * 1000;
  return 0;
}

export interface TreasurySortableRecord {
  date?: string;
  eventTitle?: string;
  eventId?: string;
  createdAt?: unknown;
  label?: string;
}

/**
 * In-app display sorting: newest dates on top, oldest dates at bottom.
 */
export function compareTreasuryRecordsDesc(
  a: TreasurySortableRecord,
  b: TreasurySortableRecord
): number {
  const ka = normalizeDateToSortKey(a.date);
  const kb = normalizeDateToSortKey(b.date);
  const aMissing = ka === '9999-99-99';
  const bMissing = kb === '9999-99-99';
  if (aMissing !== bMissing) return aMissing ? 1 : -1;
  if (ka !== kb) return kb.localeCompare(ka);
  const ta = extractRecordMillis(a.createdAt);
  const tb = extractRecordMillis(b.createdAt);
  if (ta !== tb) return tb - ta;
  const evCmp = (a.eventTitle || '').localeCompare(b.eventTitle || '', 'pt', {
    sensitivity: 'base',
  });
  if (evCmp !== 0) return evCmp;
  return (a.label || '').localeCompare(b.label || '', 'pt', { sensitivity: 'base' });
}

/**
 * Detailed document & CSV sorting: oldest dates first -> newest dates last,
 * grouped by event name when entries share the same date.
 */
export function compareTreasuryRecordsAscByEvent(
  a: TreasurySortableRecord,
  b: TreasurySortableRecord
): number {
  const byDate = compareChronologicalDatesAsc(a.date, b.date);
  const ka = normalizeDateToSortKey(a.date);
  const kb = normalizeDateToSortKey(b.date);
  if (ka !== kb) return byDate;

  const evA = (a.eventTitle || '').trim();
  const evB = (b.eventTitle || '').trim();
  if (evA && evB) {
    const byEvent = evA.localeCompare(evB, 'pt', { sensitivity: 'base' });
    if (byEvent !== 0) return byEvent;
  } else if (evA !== evB) {
    // Keep non-event general records before event-linked records on the same date
    return evA ? 1 : -1;
  }

  const ta = extractRecordMillis(a.createdAt);
  const tb = extractRecordMillis(b.createdAt);
  if (ta !== tb) return ta - tb;

  return (a.label || '').localeCompare(b.label || '', 'pt', { sensitivity: 'base' });
}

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

export interface MemberTreasuryReportRow {
  memberKey: string;
  memberId?: string;
  linkedUid?: string;
  displayName: string;
  confirmedAOA: number;
  pendingAOA: number;
  totalContributedAOA: number;
  contributionCount: number;
  meetingsAttended: number;
  totalMeetings: number;
  attendancePct: number;
  lastContributionDate: string;
  regions: string[];
  treasuryAccessRevoked: boolean;
}

export function isMeetingEvent(event: Pick<FamilyEvent, 'eventType' | 'title'>): boolean {
  if (event.eventType === 'Assembleia') return true;
  const normTitle = normalizeText(event.title || '');
  return normTitle.includes('reuni') || normTitle.includes('assembleia');
}

export function isLoanContributionCategory(category?: string): boolean {
  return category === 'Liquidacao Emprestimo' || category === 'Emprestimo Recebido';
}

export function isLoanExpenseCategory(category?: string): boolean {
  return category === 'Concessao Emprestimo' || category === 'Liquidacao Divida';
}

export interface TreasuryLedgerSummary {
  /** Receitas confirmadas reais (exclui reembolso de capital e entrada de dívidas). */
  operatingInAOA: number;
  /** Contribuições pendentes reais (exclui transferências de empréstimos). */
  pendingOperatingInAOA: number;
  /** Receitas confirmadas vindas de Angola (operacionais). */
  angolaInAOA: number;
  /** Receitas confirmadas vindas da Diáspora (operacionais). */
  diasporaInAOA: number;
  /** Despesas efetivas (pagas/aprovadas) reais (exclui concessão de empréstimos e amortização de dívidas). */
  operatingOutAOA: number;
  /** Despesas pendentes reais. */
  pendingOperatingOutAOA: number;
  /** Capital que saiu da Caixa em empréstimos concedidos (limitado ao principal do empréstimo). */
  loanPrincipalOutAOA: number;
  /** Capital reembolsado à Caixa (SEMPRE <= loanPrincipalOutAOA — nunca duplica saldo!). */
  loanPrincipalRecoveredAOA: number;
  /** Juros efetivamente ganhos e recebidos em empréstimos concedidos. */
  loanInterestEarnedAOA: number;
  /** Reembolsos órfãos/sem saída registada nem discriminação de juros (não duplicados no saldo). */
  unmatchedLoanRepaymentAOA: number;
  /** Capital recebido na Caixa proveniente de dívidas contraídas. */
  debtPrincipalInAOA: number;
  /** Capital amortizado (pago) referente a dívidas contraídas. */
  debtPrincipalOutAOA: number;
  /** Juros efetivamente pagos em dívidas contraídas. */
  debtInterestPaidAOA: number;
  /** Impacto líquido do capital de empréstimos na Caixa (recuperado - concedido). */
  netLoanPrincipalInCaixaAOA: number;
  /** Impacto líquido do capital de dívidas na Caixa (recebido - amortizado). */
  netDebtPrincipalInCaixaAOA: number;
  /** Receitas totais incluindo juros ganhos em empréstimos. */
  totalRevenueWithInterestAOA: number;
  /** Despesas totais incluindo juros pagos em dívidas. */
  totalEffectiveExpensesWithInterestAOA: number;
  /**
   * Saldo real disponível em Caixa:
   * (Receitas Operacionais + Juros Ganhos) - (Despesas Operacionais + Juros Pagos)
   * + (Capital Emprestado Recuperado - Capital Emprestado Saído)
   * + (Capital Dívida Recebido - Capital Dívida Amortizado)
   */
  balanceAOA: number;
  /** Total bruto legado de contribuições confirmadas (apenas referência de auditoria). */
  rawConfirmedContributionsAOA: number;
  /** Total bruto legado de despesas efetivas (apenas referência de auditoria). */
  rawEffectiveExpensesAOA: number;
}

function roundMoney(value: number): number {
  return Math.round((Number(value) || 0) * 100) / 100;
}

/**
 * Canonical treasury accounting engine preventing loan principal duplication.
 * Ensures that when a loan is repaid, ONLY the previously disbursed principal
 * returns to cancel the outflow (never exceeding what left the box) and ONLY
 * earned interest increases the balance above what was in the box before lending.
 */
export function computeTreasuryLedger(
  contributions: readonly Contribution[],
  expenses: readonly Expense[],
  loans: readonly FamilyLoan[] = []
): TreasuryLedgerSummary {
  const loanById = new Map(loans.map((l) => [l.id, l]));

  let operatingInAOA = 0;
  let pendingOperatingInAOA = 0;
  let angolaInAOA = 0;
  let diasporaInAOA = 0;
  let operatingOutAOA = 0;
  let pendingOperatingOutAOA = 0;
  let rawConfirmedContributionsAOA = 0;
  let rawEffectiveExpensesAOA = 0;

  // Group linked loan movements by loanId so duplicates or missing outflows never inflate balance
  const grantedOutByLoan = new Map<string, number>();
  const grantedInEntriesByLoan = new Map<string, Contribution[]>();
  const debtInByLoan = new Map<string, number>();
  const debtOutEntriesByLoan = new Map<string, Expense[]>();

  // Unlinked legacy movements (no loanId or loan deleted)
  let unlinkedLoanDisbursedAOA = 0;
  let unlinkedLoanRepaidRaw = 0;
  let unlinkedLoanExplicitInterest = 0;
  let unlinkedLoanExplicitPrincipal = 0;
  let unlinkedDebtInAOA = 0;
  let unlinkedDebtOutAOA = 0;
  let unlinkedDebtExplicitInterest = 0;
  let unlinkedDebtExplicitPrincipal = 0;

  for (const c of contributions) {
    const amount = Number(c.amountAOA) || 0;
    if (c.status === 'confirmed') {
      rawConfirmedContributionsAOA += amount;
    }

    if (c.category === 'Liquidacao Emprestimo') {
      if (c.status !== 'confirmed') continue;
      if (c.loanId && loanById.has(c.loanId)) {
        const list = grantedInEntriesByLoan.get(c.loanId) || [];
        list.push(c);
        grantedInEntriesByLoan.set(c.loanId, list);
      } else {
        unlinkedLoanRepaidRaw += amount;
        if (typeof c.interestPortionAOA === 'number' || typeof c.principalPortionAOA === 'number') {
          const iPart = Math.max(0, Math.min(amount, Number(c.interestPortionAOA) || 0));
          const pPart =
            typeof c.principalPortionAOA === 'number'
              ? Math.max(0, Number(c.principalPortionAOA) || 0)
              : Math.max(0, amount - iPart);
          unlinkedLoanExplicitInterest += iPart;
          unlinkedLoanExplicitPrincipal += pPart;
        }
      }
      continue;
    }

    if (c.category === 'Emprestimo Recebido') {
      if (c.status !== 'confirmed') continue;
      if (c.loanId && loanById.has(c.loanId)) {
        debtInByLoan.set(c.loanId, (debtInByLoan.get(c.loanId) || 0) + amount);
      } else {
        unlinkedDebtInAOA += amount;
      }
      continue;
    }

    if (c.status === 'confirmed') {
      operatingInAOA += amount;
      if (c.originRegion === 'Angola') angolaInAOA += amount;
      else if (c.originRegion === 'Diaspora') diasporaInAOA += amount;
    } else {
      pendingOperatingInAOA += amount;
    }
  }

  for (const ex of expenses) {
    const amount = Number(ex.amountAOA) || 0;
    const isActive = ex.status === 'paid' || ex.status === 'approved';
    if (isActive) {
      rawEffectiveExpensesAOA += amount;
    }

    if (ex.category === 'Concessao Emprestimo') {
      if (!isActive) continue;
      if (ex.loanId && loanById.has(ex.loanId)) {
        grantedOutByLoan.set(ex.loanId, (grantedOutByLoan.get(ex.loanId) || 0) + amount);
      } else {
        unlinkedLoanDisbursedAOA += amount;
      }
      continue;
    }

    if (ex.category === 'Liquidacao Divida') {
      if (!isActive) continue;
      if (ex.loanId && loanById.has(ex.loanId)) {
        const list = debtOutEntriesByLoan.get(ex.loanId) || [];
        list.push(ex);
        debtOutEntriesByLoan.set(ex.loanId, list);
      } else {
        unlinkedDebtOutAOA += amount;
        if (
          typeof ex.interestPortionAOA === 'number' ||
          typeof ex.principalPortionAOA === 'number'
        ) {
          const iPart = Math.max(0, Math.min(amount, Number(ex.interestPortionAOA) || 0));
          const pPart =
            typeof ex.principalPortionAOA === 'number'
              ? Math.max(0, Number(ex.principalPortionAOA) || 0)
              : Math.max(0, amount - iPart);
          unlinkedDebtExplicitInterest += iPart;
          unlinkedDebtExplicitPrincipal += pPart;
        }
      }
      continue;
    }

    if (isActive) {
      operatingOutAOA += amount;
    } else {
      pendingOperatingOutAOA += amount;
    }
  }

  let loanPrincipalOutAOA = 0;
  let loanPrincipalRecoveredAOA = 0;
  let loanInterestEarnedAOA = 0;
  let unmatchedLoanRepaymentAOA = 0;
  let debtPrincipalInAOA = 0;
  let debtPrincipalOutAOA = 0;
  let debtInterestPaidAOA = 0;

  for (const loan of loans) {
    const principal = Math.max(0, Number(loan.principalAOA) || 0);
    const loanPaid = Math.max(0, Number(loan.paidAmountAOA) || 0);

    if (loan.loanType === 'emprestimo_concedido') {
      const rawOut = grantedOutByLoan.get(loan.id) || 0;
      // Never count duplicate disbursement expenses above loan principal
      const disbursed = Math.min(rawOut, principal);
      loanPrincipalOutAOA += disbursed;

      const repays = grantedInEntriesByLoan.get(loan.id) || [];
      if (repays.length > 0) {
        const rawRepaid = repays.reduce((s, r) => s + (Number(r.amountAOA) || 0), 0);
        // Protect against duplicate repayment postings if loan.paidAmountAOA is lower
        const capScale =
          rawRepaid > 0 && rawRepaid > loanPaid + 0.01 ? loanPaid / rawRepaid : 1;
        const effectiveRepaid = rawRepaid * capScale;

        const hasExplicitSplit = repays.every(
          (r) =>
            typeof r.interestPortionAOA === 'number' ||
            typeof r.principalPortionAOA === 'number'
        );

        let rawPrincipalReturned = 0;
        let interestEarned = 0;
        if (hasExplicitSplit) {
          for (const r of repays) {
            const amt = (Number(r.amountAOA) || 0) * capScale;
            const iPart = Math.max(
              0,
              Math.min(amt, (Number(r.interestPortionAOA) || 0) * capScale)
            );
            const pPart =
              typeof r.principalPortionAOA === 'number'
                ? Math.max(0, Math.min(amt, Number(r.principalPortionAOA) * capScale))
                : Math.max(0, amt - iPart);
            interestEarned += iPart;
            rawPrincipalReturned += pPart;
          }
        } else {
          // Legacy entries without explicit split: principal up to loan.principalAOA, excess is interest earned
          rawPrincipalReturned = Math.min(effectiveRepaid, principal);
          interestEarned = Math.max(0, effectiveRepaid - principal);
        }

        // CRITICAL INVARIANT: principal recovered can NEVER exceed the principal that actually left the box
        const recovered = Math.min(rawPrincipalReturned, disbursed);
        const unmatchedPrincipal = Math.max(0, rawPrincipalReturned - recovered);
        loanPrincipalRecoveredAOA += recovered;
        loanInterestEarnedAOA += interestEarned;
        unmatchedLoanRepaymentAOA += unmatchedPrincipal;
      }
    } else {
      const rawDebtIn = debtInByLoan.get(loan.id) || 0;
      const received = Math.min(rawDebtIn, principal);
      debtPrincipalInAOA += received;

      const pays = debtOutEntriesByLoan.get(loan.id) || [];
      if (pays.length > 0) {
        const rawPaid = pays.reduce((s, p) => s + (Number(p.amountAOA) || 0), 0);
        const capScale =
          rawPaid > 0 && rawPaid > loanPaid + 0.01 ? loanPaid / rawPaid : 1;
        const effectivePaid = rawPaid * capScale;

        const hasExplicitSplit = pays.every(
          (p) =>
            typeof p.interestPortionAOA === 'number' ||
            typeof p.principalPortionAOA === 'number'
        );

        let rawPrincipalPaid = 0;
        let interestPaid = 0;
        if (hasExplicitSplit) {
          for (const p of pays) {
            const amt = (Number(p.amountAOA) || 0) * capScale;
            const iPart = Math.max(
              0,
              Math.min(amt, (Number(p.interestPortionAOA) || 0) * capScale)
            );
            const pPart =
              typeof p.principalPortionAOA === 'number'
                ? Math.max(0, Math.min(amt, Number(p.principalPortionAOA) * capScale))
                : Math.max(0, amt - iPart);
            interestPaid += iPart;
            rawPrincipalPaid += pPart;
          }
        } else {
          rawPrincipalPaid = Math.min(effectivePaid, principal);
          interestPaid = Math.max(0, effectivePaid - principal);
        }

        debtPrincipalOutAOA += rawPrincipalPaid;
        debtInterestPaidAOA += interestPaid;
      }
    }
  }

  // Reconcile unlinked legacy loan entries safely without duplicating balance
  loanPrincipalOutAOA += unlinkedLoanDisbursedAOA;
  const unlinkedCandidatePrincipal =
    unlinkedLoanExplicitPrincipal > 0 || unlinkedLoanExplicitInterest > 0
      ? unlinkedLoanExplicitPrincipal
      : unlinkedLoanRepaidRaw;
  const unlinkedRecovered = Math.min(unlinkedCandidatePrincipal, unlinkedLoanDisbursedAOA);
  loanPrincipalRecoveredAOA += unlinkedRecovered;
  loanInterestEarnedAOA += unlinkedLoanExplicitInterest;
  unmatchedLoanRepaymentAOA += Math.max(0, unlinkedCandidatePrincipal - unlinkedRecovered);

  debtPrincipalInAOA += unlinkedDebtInAOA;
  if (unlinkedDebtExplicitPrincipal > 0 || unlinkedDebtExplicitInterest > 0) {
    debtPrincipalOutAOA += unlinkedDebtExplicitPrincipal;
    debtInterestPaidAOA += unlinkedDebtExplicitInterest;
  } else {
    debtPrincipalOutAOA += unlinkedDebtOutAOA;
  }

  const netLoanPrincipalInCaixaAOA = loanPrincipalRecoveredAOA - loanPrincipalOutAOA;
  const netDebtPrincipalInCaixaAOA = debtPrincipalInAOA - debtPrincipalOutAOA;
  const totalRevenueWithInterestAOA = operatingInAOA + loanInterestEarnedAOA;
  const totalEffectiveExpensesWithInterestAOA = operatingOutAOA + debtInterestPaidAOA;
  const balanceAOA =
    totalRevenueWithInterestAOA -
    totalEffectiveExpensesWithInterestAOA +
    netLoanPrincipalInCaixaAOA +
    netDebtPrincipalInCaixaAOA;

  return {
    operatingInAOA: roundMoney(operatingInAOA),
    pendingOperatingInAOA: roundMoney(pendingOperatingInAOA),
    angolaInAOA: roundMoney(angolaInAOA),
    diasporaInAOA: roundMoney(diasporaInAOA),
    operatingOutAOA: roundMoney(operatingOutAOA),
    pendingOperatingOutAOA: roundMoney(pendingOperatingOutAOA),
    loanPrincipalOutAOA: roundMoney(loanPrincipalOutAOA),
    loanPrincipalRecoveredAOA: roundMoney(loanPrincipalRecoveredAOA),
    loanInterestEarnedAOA: roundMoney(loanInterestEarnedAOA),
    unmatchedLoanRepaymentAOA: roundMoney(unmatchedLoanRepaymentAOA),
    debtPrincipalInAOA: roundMoney(debtPrincipalInAOA),
    debtPrincipalOutAOA: roundMoney(debtPrincipalOutAOA),
    debtInterestPaidAOA: roundMoney(debtInterestPaidAOA),
    netLoanPrincipalInCaixaAOA: roundMoney(netLoanPrincipalInCaixaAOA),
    netDebtPrincipalInCaixaAOA: roundMoney(netDebtPrincipalInCaixaAOA),
    totalRevenueWithInterestAOA: roundMoney(totalRevenueWithInterestAOA),
    totalEffectiveExpensesWithInterestAOA: roundMoney(totalEffectiveExpensesWithInterestAOA),
    balanceAOA: roundMoney(balanceAOA),
    rawConfirmedContributionsAOA: roundMoney(rawConfirmedContributionsAOA),
    rawEffectiveExpensesAOA: roundMoney(rawEffectiveExpensesAOA),
  };
}

export function canManageTreasuryRole(role?: UserAccount['role'] | null): boolean {
  return role === 'super_admin' || role === 'elder';
}

export function canViewTreasuryOverview(
  account?: Pick<UserAccount, 'role' | 'status' | 'profileCategory' | 'treasuryAccessRevoked'> | null,
  options?: { isContributor?: boolean }
): boolean {
  if (!account) return false;
  if (account.status !== 'active') return false;
  if (account.profileCategory === 'amigo' || account.profileCategory === 'convidado') {
    return false;
  }
  if (account.role === 'super_admin' || account.role === 'elder') return true;
  if (account.treasuryAccessRevoked === true) return false;
  if (options && typeof options.isContributor === 'boolean') {
    return options.isContributor;
  }
  return true;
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
    if (isLoanContributionCategory(c.category)) continue;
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
    if (isLoanContributionCategory(c.category)) continue;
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

  return Array.from(grouped.values()).sort((a, b) =>
    a.displayName.localeCompare(b.displayName, 'pt', { sensitivity: 'base' })
  );
}

export function buildMemberTreasuryReportRows(
  contributions: readonly Contribution[],
  members: readonly Pick<FamilyMember, 'id' | 'fullName' | 'linkedUid' | 'residesInAngola' | 'country'>[],
  directory: readonly Pick<MemberDirectoryEntry, 'uid' | 'displayName' | 'treasuryAccessRevoked'>[] = [],
  events: readonly Pick<FamilyEvent, 'id' | 'eventType' | 'title' | 'eventStatus'>[] = [],
  attendancesByEvent: Record<string, readonly Pick<EventAttendance, 'memberId' | 'uid' | 'fullName'>[]> = {},
  options?: { contributorsOnly?: boolean }
): MemberTreasuryReportRow[] {
  const contributorsOnly = options?.contributorsOnly ?? true;
  const memberById = new Map(members.map((m) => [m.id, m]));
  const memberByNormName = new Map(members.map((m) => [normalizeText(m.fullName), m]));
  const dirByUid = new Map(directory.map((d) => [d.uid, d]));
  const dirByNormName = new Map(directory.map((d) => [normalizeText(d.displayName), d]));

  const meetingEvents = events.filter(
    (ev) => ev.eventStatus !== 'cancelled' && isMeetingEvent(ev)
  );
  const totalMeetings = meetingEvents.length;

  const grouped = new Map<string, MemberTreasuryReportRow>();

  const ensureRow = (
    key: string,
    info: {
      memberId?: string;
      linkedUid?: string;
      displayName: string;
      region?: string;
    }
  ): MemberTreasuryReportRow => {
    const existing = grouped.get(key);
    if (existing) {
      if (!existing.memberId && info.memberId) existing.memberId = info.memberId;
      if (!existing.linkedUid && info.linkedUid) existing.linkedUid = info.linkedUid;
      if (info.region && !existing.regions.includes(info.region)) {
        existing.regions.push(info.region);
      }
      return existing;
    }
    const dirMatch =
      (info.linkedUid ? dirByUid.get(info.linkedUid) : undefined) ||
      dirByNormName.get(normalizeText(info.displayName));
    const row: MemberTreasuryReportRow = {
      memberKey: key,
      memberId: info.memberId,
      linkedUid: info.linkedUid || dirMatch?.uid,
      displayName: info.displayName.trim() || 'Membro',
      confirmedAOA: 0,
      pendingAOA: 0,
      totalContributedAOA: 0,
      contributionCount: 0,
      meetingsAttended: 0,
      totalMeetings,
      attendancePct: 0,
      lastContributionDate: '',
      regions: info.region ? [info.region] : [],
      treasuryAccessRevoked: Boolean(dirMatch?.treasuryAccessRevoked),
    };
    grouped.set(key, row);
    return row;
  };

  // Seed all registered family members so attendance % and 0-contribution members are tracked
  for (const m of members) {
    if (!m.fullName?.trim()) continue;
    ensureRow(`id:${m.id}`, {
      memberId: m.id,
      linkedUid: m.linkedUid,
      displayName: m.fullName.trim(),
      region: m.residesInAngola ? 'Angola' : m.country ? 'Diaspora' : undefined,
    });
  }

  // Merge contributions (excluding loan repayments / debt proceeds)
  for (const c of contributions) {
    if (isLoanContributionCategory(c.category)) continue;
    const key = resolveContributionMemberKey(c, members);
    const linkedMember =
      (c.memberId ? memberById.get(c.memberId) : undefined) ||
      memberByNormName.get(normalizeText(c.memberName));
    const row = ensureRow(key, {
      memberId: linkedMember?.id || c.memberId,
      linkedUid: linkedMember?.linkedUid,
      displayName: linkedMember?.fullName || c.memberName || 'Membro',
      region: c.originRegion,
    });
    row.contributionCount += 1;
    if (c.status === 'confirmed') {
      row.confirmedAOA += c.amountAOA;
    } else {
      row.pendingAOA += c.amountAOA;
    }
    row.totalContributedAOA = row.confirmedAOA + row.pendingAOA;
    if (c.date && c.date > row.lastContributionDate) {
      row.lastContributionDate = c.date;
    }
  }

  // Count unique meetings attended per member
  const attendedEventsByKey = new Map<string, Set<string>>();
  for (const ev of meetingEvents) {
    const list = attendancesByEvent[ev.id] || [];
    for (const att of list) {
      const matchedMember =
        (att.memberId ? memberById.get(att.memberId) : undefined) ||
        (att.uid ? members.find((m) => m.linkedUid === att.uid) : undefined) ||
        memberByNormName.get(normalizeText(att.fullName || ''));
      const key = matchedMember
        ? `id:${matchedMember.id}`
        : `name:${normalizeText(att.fullName || 'desconhecido')}`;
      ensureRow(key, {
        memberId: matchedMember?.id || att.memberId,
        linkedUid: matchedMember?.linkedUid || att.uid,
        displayName: matchedMember?.fullName || att.fullName || 'Membro',
      });
      let set = attendedEventsByKey.get(key);
      if (!set) {
        set = new Set<string>();
        attendedEventsByKey.set(key, set);
      }
      set.add(ev.id);
    }
  }

  for (const row of grouped.values()) {
    const attended = attendedEventsByKey.get(row.memberKey)?.size || 0;
    row.meetingsAttended = attended;
    row.totalMeetings = totalMeetings;
    row.attendancePct =
      totalMeetings > 0 ? Math.min(100, Math.round((attended / totalMeetings) * 100)) : 0;
  }

  const allRows = Array.from(grouped.values()).sort((a, b) =>
    a.displayName.localeCompare(b.displayName, 'pt', { sensitivity: 'base' })
  );
  return contributorsOnly ? allRows.filter((row) => row.contributionCount > 0) : allRows;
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
  }).sort((a, b) =>
    compareTreasuryRecordsDesc(
      { date: a.date, eventTitle: a.eventTitle, createdAt: a.createdAt, label: a.memberName },
      { date: b.date, eventTitle: b.eventTitle, createdAt: b.createdAt, label: b.memberName }
    )
  );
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
  }).sort((a, b) =>
    compareTreasuryRecordsDesc(
      { date: a.date, eventTitle: a.eventTitle, createdAt: a.createdAt, label: a.title },
      { date: b.date, eventTitle: b.eventTitle, createdAt: b.createdAt, label: b.title }
    )
  );
}

export function buildExpenseSummaryBreakdown(
  expenses: readonly Expense[],
  options?: { includeLoanTransfers?: boolean }
): ExpenseSummaryBreakdown {
  const includeLoanTransfers = options?.includeLoanTransfers ?? false;
  let totalPaidAOA = 0;
  let totalApprovedAOA = 0;
  let totalPendingAOA = 0;
  const catMap = new Map<string, { category: string; totalAOA: number; count: number }>();
  const benMap = new Map<string, { beneficiary: string; totalAOA: number; count: number }>();

  for (const ex of expenses) {
    if (!includeLoanTransfers && isLoanExpenseCategory(ex.category)) continue;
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
  expenses: readonly Expense[],
  loans: readonly FamilyLoan[] = []
): MonthlyTreasuryRow[] {
  const loanById = new Map(loans.map((l) => [l.id, l]));
  const map = new Map<string, MonthlyTreasuryRow>();

  const ensureRow = (monthKey: string): MonthlyTreasuryRow => {
    let row = map.get(monthKey);
    if (!row) {
      row = {
        monthKey,
        confirmedInAOA: 0,
        effectiveOutAOA: 0,
        netAOA: 0,
        movementsCount: 0,
      };
      map.set(monthKey, row);
    }
    return row;
  };

  for (const c of contributions) {
    if (c.status !== 'confirmed') continue;
    const monthKey = (c.date || '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(monthKey)) continue;
    if (isLoanContributionCategory(c.category)) {
      if (c.category === 'Liquidacao Emprestimo') {
        const interest =
          typeof c.interestPortionAOA === 'number'
            ? Math.max(0, Math.min(c.amountAOA, c.interestPortionAOA))
            : c.loanId && loanById.has(c.loanId)
            ? Math.max(0, c.amountAOA - (loanById.get(c.loanId)?.principalAOA || 0))
            : 0;
        if (interest > 0) {
          const row = ensureRow(monthKey);
          row.confirmedInAOA = roundMoney(row.confirmedInAOA + interest);
          row.movementsCount += 1;
          row.netAOA = roundMoney(row.confirmedInAOA - row.effectiveOutAOA);
        }
      }
      continue;
    }
    const row = ensureRow(monthKey);
    row.confirmedInAOA = roundMoney(row.confirmedInAOA + c.amountAOA);
    row.movementsCount += 1;
    row.netAOA = roundMoney(row.confirmedInAOA - row.effectiveOutAOA);
  }

  for (const ex of expenses) {
    if (ex.status !== 'paid' && ex.status !== 'approved') continue;
    const monthKey = (ex.date || '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(monthKey)) continue;
    if (isLoanExpenseCategory(ex.category)) {
      if (ex.category === 'Liquidacao Divida' && typeof ex.interestPortionAOA === 'number') {
        const interest = Math.max(0, Math.min(ex.amountAOA, ex.interestPortionAOA));
        if (interest > 0) {
          const row = ensureRow(monthKey);
          row.effectiveOutAOA = roundMoney(row.effectiveOutAOA + interest);
          row.movementsCount += 1;
          row.netAOA = roundMoney(row.confirmedInAOA - row.effectiveOutAOA);
        }
      }
      continue;
    }
    const row = ensureRow(monthKey);
    row.effectiveOutAOA = roundMoney(row.effectiveOutAOA + ex.amountAOA);
    row.movementsCount += 1;
    row.netAOA = roundMoney(row.confirmedInAOA - row.effectiveOutAOA);
  }

  return Array.from(map.values()).sort((a, b) => b.monthKey.localeCompare(a.monthKey));
}

function escapeCsvCell(val: unknown): string {
  const safe = escapeSafeCsvCell(val);
  if (/[",\n;]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildContributionsCsv(contributions: readonly Contribution[]): string {
  const header = ['Data', 'Evento', 'Membro', 'Regiao', 'Pais', 'Categoria', 'Origem', 'Valor Original', 'Moeda', 'Valor AOA', 'Estado'];
  const sorted = [...contributions].sort((a, b) =>
    compareTreasuryRecordsAscByEvent(
      { date: a.date, eventTitle: a.eventTitle, createdAt: a.createdAt, label: a.memberName },
      { date: b.date, eventTitle: b.eventTitle, createdAt: b.createdAt, label: b.memberName }
    )
  );
  const rows = sorted.map((c) =>
    [
      c.date,
      c.eventTitle || '',
      c.memberName,
      c.originRegion,
      c.country,
      c.category,
      c.fundOrigin || '',
      c.amount,
      c.currency,
      c.amountAOA,
      c.status === 'confirmed' ? 'Confirmado' : 'Pendente',
    ]
      .map(escapeCsvCell)
      .join(';')
  );
  return `\uFEFF${[header.join(';'), ...rows].join('\n')}`;
}

export function buildExpensesCsv(expenses: readonly Expense[]): string {
  const header = ['Data', 'Evento', 'Descricao', 'Categoria', 'Beneficiario', 'Valor AOA', 'Estado', 'Notas'];
  const sorted = [...expenses].sort((a, b) =>
    compareTreasuryRecordsAscByEvent(
      { date: a.date, eventTitle: a.eventTitle, createdAt: a.createdAt, label: a.title },
      { date: b.date, eventTitle: b.eventTitle, createdAt: b.createdAt, label: b.title }
    )
  );
  const rows = sorted.map((ex) =>
    [
      ex.date,
      ex.eventTitle || '',
      ex.title,
      ex.category,
      ex.beneficiary,
      ex.amountAOA,
      ex.status === 'paid' ? 'Pago' : ex.status === 'approved' ? 'Aprovado' : 'Pendente',
      ex.notes || '',
    ]
      .map(escapeCsvCell)
      .join(';')
  );
  return `\uFEFF${[header.join(';'), ...rows].join('\n')}`;
}

export interface TreasurySummaryCsvExtras {
  expenses?: readonly Expense[];
  loans?: readonly FamilyLoan[];
}

export function buildTreasurySummaryCsv(
  rows: readonly MemberTreasuryReportRow[],
  extras?: TreasurySummaryCsvExtras
): string {
  const header = [
    'Membro',
    'Total Contribuido AOA',
    'Confirmado AOA',
    'Pendente AOA',
    'N. Contribuicoes',
    'Reunioes Participadas',
    'Total Reunioes',
    'Assiduidade (%)',
    'Ultima Data',
    'Regiao',
  ];
  const sorted = [...rows]
    .filter((r) => r.contributionCount > 0)
    .sort((a, b) => a.displayName.localeCompare(b.displayName, 'pt', { sensitivity: 'base' }));
  const body = sorted.map((r) =>
    [
      r.displayName,
      r.totalContributedAOA,
      r.confirmedAOA,
      r.pendingAOA,
      r.contributionCount,
      r.meetingsAttended,
      r.totalMeetings,
      `${r.attendancePct}%`,
      r.lastContributionDate || '',
      r.regions.join(', '),
    ]
      .map(escapeCsvCell)
      .join(';')
  );

  const lines: string[] = [header.join(';'), ...body];

  if (extras?.expenses && extras.expenses.length > 0) {
    const expBreakdown = buildExpenseSummaryBreakdown(extras.expenses);
    lines.push('');
    lines.push('RESUMO DE DESPESAS POR CATEGORIA');
    lines.push(['Categoria', 'N. Registos', 'Total AOA'].map(escapeCsvCell).join(';'));
    for (const cat of expBreakdown.byCategory) {
      lines.push([cat.category, cat.count, cat.totalAOA].map(escapeCsvCell).join(';'));
    }
    lines.push(
      ['Total Despesas Pagas AOA', '', expBreakdown.totalPaidAOA].map(escapeCsvCell).join(';')
    );
    lines.push(
      ['Total Despesas Aprovadas AOA', '', expBreakdown.totalApprovedAOA]
        .map(escapeCsvCell)
        .join(';')
    );
    lines.push(
      ['Total Despesas Pendentes AOA', '', expBreakdown.totalPendingAOA]
        .map(escapeCsvCell)
        .join(';')
    );
  }

  if (extras?.loans && extras.loans.length > 0) {
    lines.push('');
    lines.push('RESUMO DE EMPRESTIMOS E DIVIDAS');
    lines.push(
      ['Tipo', 'Parte / Membro', 'Data', 'Principal AOA', 'Pago AOA', 'Saldo AOA', 'Estado']
        .map(escapeCsvCell)
        .join(';')
    );
    const sortedLoans = [...extras.loans].sort((a, b) =>
      compareTreasuryRecordsAscByEvent(
        { date: a.date, eventTitle: a.eventTitle, createdAt: a.createdAt, label: a.partyName },
        { date: b.date, eventTitle: b.eventTitle, createdAt: b.createdAt, label: b.partyName }
      )
    );
    for (const l of sortedLoans) {
      lines.push(
        [
          l.loanType === 'emprestimo_concedido' ? 'Empréstimo' : 'Dívida',
          l.partyName,
          l.date || '',
          l.principalAOA,
          l.paidAmountAOA,
          l.remainingAmountAOA,
          l.status === 'settled'
            ? 'Liquidado'
            : l.status === 'partially_paid'
            ? 'Parcial'
            : 'Em Aberto',
        ]
          .map(escapeCsvCell)
          .join(';')
      );
    }
  }

  return `\uFEFF${lines.join('\n')}`;
}
