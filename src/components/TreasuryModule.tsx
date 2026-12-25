import React, { useEffect, useMemo, useState } from 'react';
import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  AlertCircle,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Edit3,
  Eye,
  FileSpreadsheet,
  Filter,
  HandCoins,
  History,
  Landmark,
  Lock,
  Percent,
  Plus,
  RotateCcw,
  Search,
  ShieldAlert,
  Trash2,
  TrendingDown,
  TrendingUp,
  UserCheck,
  UserX,
  Wallet,
  X,
} from 'lucide-react';
import { sanitizeField, normalizeText } from '../lib/antiDuplication';
import { recordAuditLog } from '../lib/auditLogger';
import { readCachedGlobalNames } from '../lib/familyIntelligence';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  CalculatedLoanMetrics,
  calculateLoanMetrics,
  formatInterestRateLabel,
} from '../lib/loanInterest';
import { readOfflineSnapshot, writeOfflineSnapshot } from '../lib/offlineCache';
import {
  applyOptimisticCollectionCache,
  enqueueOfflineReplay,
  fastCommit,
  overlayPendingReplayOps,
} from '../lib/offlineSyncQueue';
import { formatAOA } from '../lib/pdfGenerator';
import { PdfPreviewSourcePayload } from '../lib/pdfPreviewTypes';
import {
  buildContributionsCsv,
  buildExpenseSummaryBreakdown,
  buildExpensesCsv,
  buildMemberContributionSummaries,
  buildMemberTreasuryReportRows,
  buildMonthlyTreasurySummary,
  buildTreasurySummaryCsv,
  canManageTreasuryRole,
  compareTreasuryRecordsDesc,
  computePersonalTreasurySummary,
  computeTreasuryLedger,
  filterContributions,
  filterExpenses,
  isLoanContributionCategory,
  isLoanExpenseCategory,
  isMeetingEvent,
  resolveContributionMemberKey,
} from '../lib/treasuryUtils';
import { DocumentPreviewModal } from './DocumentPreviewModal';
import { SmartSuggestInput, SmartSuggestOption } from './SmartSuggestInput';
import {
  buildMemberTreasuryWaveTimeline,
  buildTreasuryKpiSparklines,
} from '../lib/treasuryChartUtils';
import {
  ComparativeWaveSparkline,
  MemberTreasuryWaveCard,
  TreasuryComparisonWaveCard,
} from './TreasuryWaveCharts';
import {
  Contribution,
  ContributionCategory,
  CurrencyCode,
  EventAttendance,
  Expense,
  ExpenseCategory,
  FAMILY_ID,
  FamilyEnterprise,
  FamilyEvent,
  FamilyLoan,
  FamilyMember,
  FamilySettings,
  FIELD_LIMITS,
  LoanInterestPeriod,
  LoanPaymentMethod,
  LoanSettlement,
  LoanStatus,
  LoanType,
  MemberDirectoryEntry,
  UserAccount,
  UserRole,
} from '../types/family';

interface TreasuryModuleProps {
  members: FamilyMember[];
  directory?: MemberDirectoryEntry[];
  contributions: Contribution[];
  expenses: Expense[];
  loans?: FamilyLoan[];
  events?: FamilyEvent[];
  enterprises: FamilyEnterprise[];
  settings: FamilySettings;
  currentUser?: UserAccount;
  currentUid: string;
  currentUserName?: string;
  userRole: UserRole;
  canDownloadProtectedFiles: boolean;
  isCoreFamilyMember?: boolean;
  onRequestFileAccess: () => void;
}

const RATES_TO_AOA: Record<CurrencyCode, number> = {
  AOA: 1,
  EUR: 1000,
  USD: 920,
};

function makeSafeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

const LOAN_STATUS_META: Record<
  LoanStatus,
  { label: string; badgeClass: string }
> = {
  active: {
    label: 'Em Aberto',
    badgeClass: 'bg-amber-50 text-amber-800 border-amber-200',
  },
  partially_paid: {
    label: 'Parcialmente Liquidado',
    badgeClass: 'bg-blue-50 text-[#155EEF] border-blue-200',
  },
  settled: {
    label: 'Liquidado',
    badgeClass: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
};

export const TreasuryModule: React.FC<TreasuryModuleProps> = ({
  members,
  directory = [],
  contributions,
  expenses,
  loans = [],
  events = [],
  enterprises,
  settings,
  currentUser,
  currentUid,
  currentUserName = 'Tesouraria',
  userRole,
  canDownloadProtectedFiles,
  isCoreFamilyMember = true,
  onRequestFileAccess,
}) => {
  const [tab, setTab] = useState<
    'contributions' | 'expenses' | 'loans' | 'enterprises' | 'stats' | 'access'
  >('contributions');
  const isSuperAdmin = userRole === 'super_admin';
  const canManageTreasury = canManageTreasuryRole(userRole);
  const isAccessRevoked = Boolean(currentUser?.treasuryAccessRevoked && !canManageTreasury);
  const defaultInterestRate = settings.defaultLoanInterestRate ?? 0;
  const defaultInterestPeriod: LoanInterestPeriod =
    settings.defaultLoanInterestPeriod || 'monthly';

  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [pdfPreviewPayload, setPdfPreviewPayload] =
    useState<PdfPreviewSourcePayload | null>(null);

  // Filters
  const [contribFilter, setContribFilter] = useState<'all' | 'events'>('all');
  const [cMemberFilterKey, setCMemberFilterKey] = useState<string>('all');
  const [cSearch, setCSearch] = useState('');
  const [cCategoryFilter, setCCategoryFilter] = useState<string>('all');
  const [cRegionFilter, setCRegionFilter] = useState<'all' | 'Angola' | 'Diaspora'>('all');
  const [cStatusFilter, setCStatusFilter] = useState<'all' | 'confirmed' | 'pending'>('all');
  const [cDateFrom, setCDateFrom] = useState('');
  const [cDateTo, setCDateTo] = useState('');
  const [showMemberSummaryPanel, setShowMemberSummaryPanel] = useState(true);
  const [reportMode, setReportMode] = useState<'summary' | 'detailed'>('summary');
  const [meetingAttendancesByEvent, setMeetingAttendancesByEvent] = useState<
    Record<string, EventAttendance[]>
  >(() => readOfflineSnapshot<Record<string, EventAttendance[]>>('meetingAttendancesByEvent') || {});

  const [expenseFilter, setExpenseFilter] = useState<'all' | 'events'>('all');
  const [eSearch, setESearch] = useState('');
  const [eCategoryFilter, setECategoryFilter] = useState<string>('all');
  const [eStatusFilter, setEStatusFilter] = useState<'all' | 'paid' | 'approved' | 'pending'>('all');
  const [eDateFrom, setEDateFrom] = useState('');
  const [eDateTo, setEDateTo] = useState('');
  const [showExpenseBreakdownPanel, setShowExpenseBreakdownPanel] = useState(true);

  const [loanFilter, setLoanFilter] = useState<'all' | LoanType>('all');
  const [accessSearch, setAccessSearch] = useState('');
  const [accessFilter, setAccessFilter] = useState<'all' | 'active' | 'revoked' | 'non_contributors'>('all');
  const [togglingAccessUid, setTogglingAccessUid] = useState<string | null>(null);

  // Contribution Form
  const [showContribForm, setShowContribForm] = useState(false);
  const [cMemberId, setCMemberId] = useState('');
  const [cMemberName, setCMemberName] = useState('');
  const [cRegion, setCRegion] = useState<'Angola' | 'Diaspora'>('Angola');
  const [cCountry, setCCountry] = useState('Angola');
  const [cCategory, setCCategory] = useState<ContributionCategory>('Quota Mensal');
  const [cEventId, setCEventId] = useState('');
  const [cAmount, setCAmount] = useState('');
  const [cCurrency, setCCurrency] = useState<CurrencyCode>('AOA');
  const [cDate, setCDate] = useState(new Date().toISOString().slice(0, 10));
  const [cFundOrigin, setCFundOrigin] = useState('Quota Pessoal / Rendimento Próprio');
  const [cRef, setCRef] = useState('');
  const [saving, setSaving] = useState(false);

  // Expense Form
  const [showExpenseForm, setShowExpenseForm] = useState(false);
  const [eTitle, setETitle] = useState('');
  const [eCategory, setECategory] = useState<ExpenseCategory>('Apoio Social');
  const [eEventId, setEEventId] = useState('');
  const [eAmount, setEAmount] = useState('');
  const [eBeneficiary, setEBeneficiary] = useState('');
  const [eDate, setEDate] = useState(new Date().toISOString().slice(0, 10));
  const [eNotes, setENotes] = useState('');

  // Enterprise Form
  const [showEntForm, setShowEntForm] = useState(false);
  const [entName, setEntName] = useState('');
  const [entSector, setEntSector] = useState('');
  const [entLocation, setEntLocation] = useState('Aldeia Tanga, Zaire');
  const [entInAngola, setEntInAngola] = useState(true);
  const [entManager, setEntManager] = useState('');
  const [entAnnual, setEntAnnual] = useState('');
  const [entDesc, setEntDesc] = useState('');

  // Loan / Debt Form
  const [showLoanForm, setShowLoanForm] = useState(false);
  const [lType, setLType] = useState<LoanType>('emprestimo_concedido');
  const [lMemberId, setLMemberId] = useState('');
  const [lDebtorUid, setLDebtorUid] = useState('');
  const [lPartyName, setLPartyName] = useState('');
  const [lEventId, setLEventId] = useState('');
  const [lPrincipal, setLPrincipal] = useState('');
  const [lInterestRate, setLInterestRate] = useState(String(defaultInterestRate));
  const [lInterestPeriod, setLInterestPeriod] =
    useState<LoanInterestPeriod>(defaultInterestPeriod);
  const [lFundOrigin, setLFundOrigin] = useState('Caixa Geral da Família');
  const [lDate, setLDate] = useState(new Date().toISOString().slice(0, 10));
  const [lDueDate, setLDueDate] = useState('');
  const [lPurpose, setLPurpose] = useState('');
  const [lNotes, setLNotes] = useState('');
  const [lPostToTreasury, setLPostToTreasury] = useState(true);

  // Loan Settlement Modal & History Drawer
  const [settlingLoan, setSettlingLoan] = useState<FamilyLoan | null>(null);
  const [sAmount, setSAmount] = useState('');
  const [sDate, setSDate] = useState(new Date().toISOString().slice(0, 10));
  const [sMethod, setSMethod] = useState<LoanPaymentMethod>('Dinheiro');
  const [sFundOrigin, setSFundOrigin] = useState('Rendimento Próprio / Reembolso');
  const [sNotes, setSNotes] = useState('');
  const [sPostToTreasury, setSPostToTreasury] = useState(true);
  const [settlementError, setSettlementError] = useState<string | null>(null);

  const [expandedLoanId, setExpandedLoanId] = useState<string | null>(null);
  const [settlementsByLoan, setSettlementsByLoan] = useState<Record<string, LoanSettlement[]>>({});
  const [loadingSettlementsFor, setLoadingSettlementsFor] = useState<string | null>(null);

  // Super Admin Edit & Delete Modals
  const [editingContrib, setEditingContrib] = useState<Contribution | null>(null);
  const [ecMemberName, setEcMemberName] = useState('');
  const [ecRegion, setEcRegion] = useState<'Angola' | 'Diaspora'>('Angola');
  const [ecCountry, setEcCountry] = useState('Angola');
  const [ecCategory, setEcCategory] = useState<ContributionCategory>('Quota Mensal');
  const [ecAmount, setEcAmount] = useState('');
  const [ecCurrency, setEcCurrency] = useState<CurrencyCode>('AOA');
  const [ecDate, setEcDate] = useState('');
  const [ecFundOrigin, setEcFundOrigin] = useState('');
  const [ecRef, setEcRef] = useState('');
  const [ecNotes, setEcNotes] = useState('');
  const [ecEventId, setEcEventId] = useState('');
  const [ecStatus, setEcStatus] = useState<'confirmed' | 'pending'>('confirmed');

  const [editingExpense, setEditingExpense] = useState<Expense | null>(null);
  const [eeTitle, setEeTitle] = useState('');
  const [eeCategory, setEeCategory] = useState<ExpenseCategory>('Apoio Social');
  const [eeAmount, setEeAmount] = useState('');
  const [eeBeneficiary, setEeBeneficiary] = useState('');
  const [eeDate, setEeDate] = useState('');
  const [eeNotes, setEeNotes] = useState('');
  const [eeEventId, setEeEventId] = useState('');
  const [eeStatus, setEeStatus] = useState<'approved' | 'paid' | 'pending'>('approved');

  const [editingLoan, setEditingLoan] = useState<FamilyLoan | null>(null);
  const [elType, setElType] = useState<LoanType>('emprestimo_concedido');
  const [elPartyName, setElPartyName] = useState('');
  const [elPrincipal, setElPrincipal] = useState('');
  const [elPaidAmount, setElPaidAmount] = useState('');
  const [elRate, setElRate] = useState('0');
  const [elPeriod, setElPeriod] = useState<LoanInterestPeriod>('monthly');
  const [elDate, setElDate] = useState('');
  const [elDueDate, setElDueDate] = useState('');
  const [elFundOrigin, setElFundOrigin] = useState('');
  const [elPurpose, setElPurpose] = useState('');
  const [elNotes, setElNotes] = useState('');
  const [elStatus, setElStatus] = useState<LoanStatus>('active');

  const [editingSettlement, setEditingSettlement] = useState<{
    loan: FamilyLoan;
    settlement: LoanSettlement;
  } | null>(null);
  const [esAmount, setEsAmount] = useState('');
  const [esDate, setEsDate] = useState('');
  const [esMethod, setEsMethod] = useState<LoanPaymentMethod>('Dinheiro');
  const [esFundOrigin, setEsFundOrigin] = useState('');
  const [esNotes, setEsNotes] = useState('');

  const [editingEnterprise, setEditingEnterprise] = useState<FamilyEnterprise | null>(null);
  const [eentName, setEentName] = useState('');
  const [eentSector, setEentSector] = useState('');
  const [eentLocation, setEentLocation] = useState('');
  const [eentInAngola, setEentInAngola] = useState(true);
  const [eentManager, setEentManager] = useState('');
  const [eentAnnual, setEentAnnual] = useState('');
  const [eentStatus, setEentStatus] = useState<'active' | 'planning' | 'paused'>('active');
  const [eentDesc, setEentDesc] = useState('');

  const [pendingDelete, setPendingDelete] = useState<{
    kind: 'contribution' | 'expense' | 'loan' | 'settlement' | 'enterprise';
    id: string;
    label: string;
    parentLoan?: FamilyLoan;
  } | null>(null);

  const loanMetricsById = useMemo(() => {
    const map = new Map<string, CalculatedLoanMetrics>();
    for (const loan of loans) {
      map.set(
        loan.id,
        calculateLoanMetrics(loan, defaultInterestRate, defaultInterestPeriod)
      );
    }
    return map;
  }, [loans, defaultInterestRate, defaultInterestPeriod]);

  const stats = useMemo(() => {
    const ledger = computeTreasuryLedger(contributions, expenses, loans);
    const operatingConfirmedContributions = contributions.filter(
      (c) => c.status === 'confirmed' && !isLoanContributionCategory(c.category)
    );
    const operatingActiveExpenses = expenses.filter(
      (e) => (e.status === 'paid' || e.status === 'approved') && !isLoanExpenseCategory(e.category)
    );
    const totalIn = ledger.totalRevenueWithInterestAOA;
    const pendingIn = ledger.pendingOperatingInAOA;
    const totalOut = ledger.totalEffectiveExpensesWithInterestAOA;
    const angolaIn = ledger.angolaInAOA;
    const diasporaIn = ledger.diasporaInAOA;
    const enterpriseAnnual = enterprises
      .filter((ent) => ent.status === 'active')
      .reduce((s, ent) => s + ent.annualContributionAOA, 0);

    const byExpenseCategory = expenses
      .filter((ex) => !isLoanExpenseCategory(ex.category))
      .reduce<Record<string, number>>((acc, ex) => {
        acc[ex.category] = (acc[ex.category] || 0) + ex.amountAOA;
        return acc;
      }, {});

    // Loans & Debts totals (including accumulated interest)
    const grantedLoans = loans.filter((l) => l.loanType === 'emprestimo_concedido');
    const openLoans = grantedLoans.filter((l) => l.status !== 'settled');
    const openLoansReceivable = openLoans.reduce((s, l) => s + l.remainingAmountAOA, 0);
    const openLoansReceivableWithInterest = openLoans.reduce((s, l) => {
      const m = loanMetricsById.get(l.id);
      return s + (m ? m.remainingWithInterestAOA : l.remainingAmountAOA);
    }, 0);
    const openLoansAccruedInterestAOA = openLoans.reduce((s, l) => {
      const m = loanMetricsById.get(l.id);
      return s + (m ? m.accumulatedInterestAOA : 0);
    }, 0);
    const totalLoansGrantedAOA = grantedLoans.reduce((s, l) => s + l.principalAOA, 0);
    const totalLoansSettledAOA = grantedLoans.reduce((s, l) => s + l.paidAmountAOA, 0);

    const openDebts = loans.filter(
      (l) => l.loanType === 'divida_contraida' && l.status !== 'settled'
    );
    const openDebtsPayable = openDebts.reduce((s, l) => s + l.remainingAmountAOA, 0);
    const openDebtsPayableWithInterest = openDebts.reduce((s, l) => {
      const m = loanMetricsById.get(l.id);
      return s + (m ? m.remainingWithInterestAOA : l.remainingAmountAOA);
    }, 0);

    // Debtors Breakdown Table
    const debtorsMap = new Map<
      string,
      {
        partyName: string;
        loansCount: number;
        openCount: number;
        principalAOA: number;
        accruedInterestAOA: number;
        paidAOA: number;
        remainingWithInterestAOA: number;
        latestLoanDate: string;
        latestSettledDate?: string;
        origins: string[];
        maxRateLabel: string;
      }
    >();
    for (const l of grantedLoans) {
      const m = loanMetricsById.get(l.id);
      const key = l.partyName.trim().toLowerCase();
      const existing = debtorsMap.get(key) || {
        partyName: l.partyName,
        loansCount: 0,
        openCount: 0,
        principalAOA: 0,
        accruedInterestAOA: 0,
        paidAOA: 0,
        remainingWithInterestAOA: 0,
        latestLoanDate: l.date,
        latestSettledDate: l.settledDate,
        origins: [],
        maxRateLabel: m ? formatInterestRateLabel(m.ratePercent, m.period) : '0%/mês',
      };
      existing.loansCount += 1;
      if (l.status !== 'settled') existing.openCount += 1;
      existing.principalAOA += l.principalAOA;
      existing.accruedInterestAOA += m ? m.accumulatedInterestAOA : 0;
      existing.paidAOA += l.paidAmountAOA;
      existing.remainingWithInterestAOA += m ? m.remainingWithInterestAOA : l.remainingAmountAOA;
      if (l.date > existing.latestLoanDate) existing.latestLoanDate = l.date;
      if (l.settledDate && (!existing.latestSettledDate || l.settledDate > existing.latestSettledDate)) {
        existing.latestSettledDate = l.settledDate;
      }
      if (l.fundOrigin && !existing.origins.includes(l.fundOrigin)) {
        existing.origins.push(l.fundOrigin);
      }
      debtorsMap.set(key, existing);
    }

    // Fund Origin Breakdown (Operating Contributions only)
    const originMap = new Map<string, { origin: string; totalAOA: number; count: number }>();
    for (const c of operatingConfirmedContributions) {
      const originName = (c.fundOrigin || c.category || 'Não especificada').trim();
      const entry = originMap.get(originName) || {
        origin: originName,
        totalAOA: 0,
        count: 0,
      };
      entry.totalAOA += c.amountAOA;
      entry.count += 1;
      originMap.set(originName, entry);
    }

    // Event Finances summary (excluding loan principal transfers)
    const eventInTotal = operatingConfirmedContributions
      .filter((c) => Boolean(c.eventId))
      .reduce((s, c) => s + c.amountAOA, 0);
    const eventOutTotal = operatingActiveExpenses
      .filter((e) => Boolean(e.eventId))
      .reduce((s, e) => s + e.amountAOA, 0);

    const eventMap = new Map<
      string,
      { eventId: string; title: string; revenueAOA: number; expenseAOA: number; count: number }
    >();
    const eventLookup = new Map(events.map((ev) => [ev.id, ev.title]));

    operatingConfirmedContributions.forEach((c) => {
      if (!c.eventId) return;
      const cur = eventMap.get(c.eventId) || {
        eventId: c.eventId,
        title: c.eventTitle || eventLookup.get(c.eventId) || 'Evento Familiar',
        revenueAOA: 0,
        expenseAOA: 0,
        count: 0,
      };
      cur.revenueAOA += c.amountAOA;
      cur.count += 1;
      eventMap.set(c.eventId, cur);
    });

    operatingActiveExpenses.forEach((ex) => {
      if (!ex.eventId) return;
      const cur = eventMap.get(ex.eventId) || {
        eventId: ex.eventId,
        title: ex.eventTitle || eventLookup.get(ex.eventId) || 'Evento Familiar',
        revenueAOA: 0,
        expenseAOA: 0,
        count: 0,
      };
      cur.expenseAOA += ex.amountAOA;
      cur.count += 1;
      eventMap.set(ex.eventId, cur);
    });

    return {
      totalIn,
      operatingInAOA: ledger.operatingInAOA,
      loanInterestEarnedAOA: ledger.loanInterestEarnedAOA,
      debtInterestPaidAOA: ledger.debtInterestPaidAOA,
      loanPrincipalOutAOA: ledger.loanPrincipalOutAOA,
      loanPrincipalRecoveredAOA: ledger.loanPrincipalRecoveredAOA,
      operatingOutAOA: ledger.operatingOutAOA,
      pendingIn,
      totalOut,
      balance: ledger.balanceAOA,
      angolaIn,
      diasporaIn,
      enterpriseAnnual,
      byExpenseCategory,
      openLoansReceivable,
      openLoansReceivableWithInterest,
      openLoansAccruedInterestAOA,
      totalLoansGrantedAOA,
      totalLoansSettledAOA,
      openLoansCount: openLoans.length,
      openDebtsPayable,
      openDebtsPayableWithInterest,
      openDebtsCount: openDebts.length,
      debtorsBreakdown: Array.from(debtorsMap.values()).sort(
        (a, b) => b.remainingWithInterestAOA - a.remainingWithInterestAOA
      ),
      byFundOrigin: Array.from(originMap.values()).sort((a, b) => b.totalAOA - a.totalAOA),
      eventInTotal,
      eventOutTotal,
      eventBreakdown: Array.from(eventMap.values()).sort(
        (a, b) => b.revenueAOA + b.expenseAOA - (a.revenueAOA + a.expenseAOA)
      ),
    };
  }, [contributions, expenses, enterprises, loans, loanMetricsById, events]);

  const kpiSparklines = useMemo(
    () => buildTreasuryKpiSparklines(contributions, expenses, loans, enterprises),
    [contributions, expenses, loans, enterprises]
  );

  const personalSummary = useMemo(
    () =>
      computePersonalTreasurySummary(
        currentUser || { uid: currentUid, displayName: currentUserName },
        members,
        contributions,
        loans
      ),
    [currentUser, currentUid, currentUserName, members, contributions, loans]
  );

  const personalWaveTimeline = useMemo(
    () =>
      buildMemberTreasuryWaveTimeline(
        {
          memberId: currentUser?.linkedMemberId,
          linkedUid: currentUser?.uid || currentUid,
          displayName: currentUser?.displayName || currentUserName,
        },
        contributions,
        loans,
        events,
        {},
        members
      ),
    [currentUser, currentUid, currentUserName, contributions, loans, events, members]
  );

  const memberSummaries = useMemo(
    () => buildMemberContributionSummaries(contributions, members, directory),
    [contributions, members, directory]
  );

  // Hydrate and refresh meeting attendances for the alphabetical Treasury summary report
  const meetingEventIdsKey = useMemo(
    () =>
      events
        .filter((ev) => ev.eventStatus !== 'cancelled' && isMeetingEvent(ev))
        .map((ev) => ev.id)
        .sort()
        .join('|'),
    [events]
  );

  useEffect(() => {
    let cancelled = false;
    const meetingEvents = events.filter(
      (ev) => ev.eventStatus !== 'cancelled' && isMeetingEvent(ev)
    );

    const loadFromCache = () => {
      const cached =
        readOfflineSnapshot<Record<string, EventAttendance[]>>('meetingAttendancesByEvent') || {};
      if (!cancelled) {
        setMeetingAttendancesByEvent(cached);
      }
      return cached;
    };

    const syncFromRemote = async () => {
      if (
        meetingEvents.length === 0 ||
        typeof navigator === 'undefined' ||
        !navigator.onLine ||
        !auth.currentUser
      ) {
        return;
      }
      const cached =
        readOfflineSnapshot<Record<string, EventAttendance[]>>('meetingAttendancesByEvent') || {};
      const nextMap: Record<string, EventAttendance[]> = { ...cached };
      let changed = false;
      await Promise.all(
        meetingEvents.map(async (ev) => {
          try {
            const snap = await getDocs(
              query(
                collection(db, 'events', ev.id, 'attendances'),
                where('familyId', '==', FAMILY_ID),
                limit(250)
              )
            );
            nextMap[ev.id] = snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<EventAttendance, 'id'>),
            }));
            changed = true;
          } catch (err) {
            console.warn(`Treasury attendance fetch skipped for ${ev.id}:`, err);
          }
        })
      );
      if (changed && !cancelled) {
        setMeetingAttendancesByEvent(nextMap);
        writeOfflineSnapshot('meetingAttendancesByEvent', nextMap);
      }
    };

    loadFromCache();
    void syncFromRemote();

    const handleCacheUpdate = (ev: Event) => {
      const detail = (ev as CustomEvent<{ key?: string }>).detail;
      if (!detail?.key || detail.key === 'meetingAttendancesByEvent') {
        loadFromCache();
      }
    };
    const handleSyncDone = () => {
      void syncFromRemote();
    };
    window.addEventListener('nkanga-offline-cache-updated', handleCacheUpdate);
    window.addEventListener('nkanga-sync-completed', handleSyncDone);
    window.addEventListener('online', handleSyncDone);
    return () => {
      cancelled = true;
      window.removeEventListener('nkanga-offline-cache-updated', handleCacheUpdate);
      window.removeEventListener('nkanga-sync-completed', handleSyncDone);
      window.removeEventListener('online', handleSyncDone);
    };
  }, [meetingEventIdsKey, events]);

  const memberReportRows = useMemo(
    () =>
      buildMemberTreasuryReportRows(
        contributions,
        members,
        directory,
        events,
        meetingAttendancesByEvent
      ),
    [contributions, members, directory, events, meetingAttendancesByEvent]
  );

  // Unified autocomplete option catalogs sourced from registered members & historical treasury entries
  const memberNameOptions = useMemo<SmartSuggestOption<FamilyMember | undefined>[]>(() => {
    const out: SmartSuggestOption<FamilyMember | undefined>[] = [];
    const seen = new Set<string>();
    const addOpt = (opt: SmartSuggestOption<FamilyMember | undefined>) => {
      const k = normalizeText(opt.value);
      if (!k || seen.has(k)) return;
      seen.add(k);
      out.push(opt);
    };
    for (const m of [...members].sort((a, b) =>
      a.fullName.localeCompare(b.fullName, 'pt', { sensitivity: 'base' })
    )) {
      addOpt({
        value: m.fullName,
        subtitle: `${m.memberCode || 'Membro'} · ${m.country || 'Angola'}`,
        badge: m.residesInAngola ? 'Angola' : 'Diáspora',
        photoUrl: m.photoUrl,
        data: m,
      });
    }
    for (const d of directory) {
      if (d.status !== 'active' || d.profileCategory === 'amigo' || d.profileCategory === 'convidado') continue;
      addOpt({
        value: d.displayName,
        subtitle: d.village ? `Conta · ${d.village}` : 'Conta registada',
        badge: 'Conta',
        photoUrl: d.photoUrl,
      });
    }
    for (const c of contributions) {
      addOpt({
        value: c.memberName,
        subtitle: `Registo anterior · ${c.country || c.originRegion}`,
        badge: 'Histórico',
      });
    }
    for (const gn of readCachedGlobalNames()) {
      addOpt({
        value: gn.name,
        subtitle: gn.subtitle,
        badge: 'Registado',
      });
    }
    return out.sort((a, b) => a.value.localeCompare(b.value, 'pt', { sensitivity: 'base' }));
  }, [members, directory, contributions]);

  const beneficiaryOptions = useMemo<SmartSuggestOption[]>(() => {
    const out: SmartSuggestOption[] = [];
    const seen = new Set<string>();
    const addOpt = (opt: SmartSuggestOption) => {
      const k = normalizeText(opt.value);
      if (!k || seen.has(k)) return;
      seen.add(k);
      out.push(opt);
    };
    for (const ex of expenses) {
      addOpt({
        value: ex.beneficiary,
        subtitle: `Beneficiário anterior · ${ex.category}`,
        badge: 'Histórico',
      });
    }
    for (const opt of memberNameOptions) {
      addOpt({
        value: opt.value,
        subtitle: opt.subtitle,
        badge: opt.badge,
        photoUrl: opt.photoUrl,
      });
    }
    for (const gn of readCachedGlobalNames()) {
      addOpt({
        value: gn.name,
        subtitle: gn.subtitle,
        badge: 'Registado',
      });
    }
    return out.sort((a, b) => a.value.localeCompare(b.value, 'pt', { sensitivity: 'base' }));
  }, [expenses, memberNameOptions]);

  const loanPartyOptions = useMemo<
    SmartSuggestOption<{ memberId?: string; linkedUid?: string } | undefined>[]
  >(() => {
    const out: SmartSuggestOption<{ memberId?: string; linkedUid?: string } | undefined>[] = [];
    const seen = new Set<string>();
    const addOpt = (
      opt: SmartSuggestOption<{ memberId?: string; linkedUid?: string } | undefined>
    ) => {
      const k = normalizeText(opt.value);
      if (!k || seen.has(k)) return;
      seen.add(k);
      out.push(opt);
    };
    for (const m of members) {
      addOpt({
        value: m.fullName,
        subtitle: `${m.memberCode || 'Membro'} · ${m.country || 'Angola'}`,
        badge: 'Membro',
        photoUrl: m.photoUrl,
        data: { memberId: m.id, linkedUid: m.linkedUid },
      });
    }
    for (const d of directory) {
      if (d.status !== 'active') continue;
      addOpt({
        value: d.displayName,
        subtitle: d.village ? `Conta · ${d.village}` : 'Conta registada',
        badge: 'Conta',
        photoUrl: d.photoUrl,
        data: { linkedUid: d.uid },
      });
    }
    for (const l of loans) {
      addOpt({
        value: l.partyName,
        subtitle:
          l.loanType === 'emprestimo_concedido'
            ? 'Mutuário anterior'
            : 'Credor anterior',
        badge: 'Histórico',
        data: { memberId: l.memberId, linkedUid: l.debtorUid },
      });
    }
    for (const gn of readCachedGlobalNames()) {
      addOpt({
        value: gn.name,
        subtitle: gn.subtitle,
        badge: 'Registado',
      });
    }
    return out.sort((a, b) => a.value.localeCompare(b.value, 'pt', { sensitivity: 'base' }));
  }, [members, directory, loans]);

  const enterpriseManagerOptions = useMemo<SmartSuggestOption[]>(() => {
    const out: SmartSuggestOption[] = [];
    const seen = new Set<string>();
    const addOpt = (opt: SmartSuggestOption) => {
      const k = normalizeText(opt.value);
      if (!k || seen.has(k)) return;
      seen.add(k);
      out.push(opt);
    };
    for (const ent of enterprises) {
      addOpt({
        value: ent.managerName,
        subtitle: `Gestor · ${ent.name}`,
        badge: 'Histórico',
      });
    }
    for (const opt of memberNameOptions) {
      addOpt({
        value: opt.value,
        subtitle: opt.subtitle,
        badge: opt.badge,
        photoUrl: opt.photoUrl,
      });
    }
    return out.sort((a, b) => a.value.localeCompare(b.value, 'pt', { sensitivity: 'base' }));
  }, [enterprises, memberNameOptions]);

  const contribSearchOptions = useMemo<SmartSuggestOption[]>(
    () =>
      memberReportRows.map((mr) => ({
        value: mr.displayName,
        subtitle: `${mr.contributionCount} contrib. · ${formatAOA(mr.totalContributedAOA)}`,
        badge: mr.totalMeetings > 0 ? `${mr.attendancePct}% pres.` : undefined,
      })),
    [memberReportRows]
  );

  const canViewTreasuryContent =
    canManageTreasury || (personalSummary.isContributor && !isAccessRevoked);

  const filteredContributions = useMemo(
    () =>
      filterContributions(contributions, members, {
        eventOnly: contribFilter === 'events',
        memberKey: cMemberFilterKey,
        search: cSearch,
        category: cCategoryFilter,
        region: cRegionFilter,
        status: cStatusFilter,
        dateFrom: cDateFrom,
        dateTo: cDateTo,
      }),
    [
      contributions,
      members,
      contribFilter,
      cMemberFilterKey,
      cSearch,
      cCategoryFilter,
      cRegionFilter,
      cStatusFilter,
      cDateFrom,
      cDateTo,
    ]
  );

  const filteredContribTotals = useMemo(() => {
    let confirmed = 0;
    let pending = 0;
    for (const c of filteredContributions) {
      if (c.status === 'confirmed') confirmed += c.amountAOA;
      else pending += c.amountAOA;
    }
    return { confirmed, pending, total: confirmed + pending };
  }, [filteredContributions]);

  const filteredExpenses = useMemo(
    () =>
      filterExpenses(expenses, {
        eventOnly: expenseFilter === 'events',
        search: eSearch,
        category: eCategoryFilter,
        status: eStatusFilter,
        dateFrom: eDateFrom,
        dateTo: eDateTo,
      }),
    [expenses, expenseFilter, eSearch, eCategoryFilter, eStatusFilter, eDateFrom, eDateTo]
  );

  const filteredExpenseSummary = useMemo(
    () => buildExpenseSummaryBreakdown(filteredExpenses),
    [filteredExpenses]
  );

  const monthlyCashflow = useMemo(
    () => buildMonthlyTreasurySummary(contributions, expenses, loans),
    [contributions, expenses, loans]
  );

  const accessControlRows = useMemo(() => {
    const coreAccounts = directory.filter(
      (d) =>
        d.status === 'active' &&
        d.profileCategory !== 'amigo' &&
        d.profileCategory !== 'convidado'
    );
    const byUid = new Map<string, (typeof memberSummaries)[number]>();
    const byNormName = new Map<string, (typeof memberSummaries)[number]>();
    for (const ms of memberSummaries) {
      if (ms.linkedUid) byUid.set(ms.linkedUid, ms);
      byNormName.set(normalizeText(ms.displayName), ms);
    }

    const normSearch = normalizeText(accessSearch);
    return coreAccounts
      .map((entry) => {
        const contrib = byUid.get(entry.uid) || byNormName.get(normalizeText(entry.displayName));
        return {
          entry,
          confirmedAOA: contrib?.confirmedAOA ?? 0,
          pendingAOA: contrib?.pendingAOA ?? 0,
          count: contrib?.count ?? 0,
          lastDate: contrib?.lastDate || '',
          revoked: Boolean(entry.treasuryAccessRevoked),
        };
      })
      .filter((row) => {
        if (accessFilter === 'revoked' && !row.revoked) return false;
        if (accessFilter === 'active' && row.revoked) return false;
        if (accessFilter === 'non_contributors' && row.confirmedAOA > 0) return false;
        if (normSearch) {
          const hay = normalizeText(
            `${row.entry.displayName} ${row.entry.username || ''} ${row.entry.village || ''}`
          );
          if (!hay.includes(normSearch)) return false;
        }
        return true;
      })
      .sort((a, b) => Number(b.revoked) - Number(a.revoked) || a.entry.displayName.localeCompare(b.entry.displayName, 'pt'));
  }, [directory, memberSummaries, accessFilter, accessSearch]);

  const revokedCount = useMemo(
    () =>
      directory.filter(
        (d) =>
          d.status === 'active' &&
          d.profileCategory !== 'amigo' &&
          d.profileCategory !== 'convidado' &&
          Boolean(d.treasuryAccessRevoked)
      ).length,
    [directory]
  );

  const downloadCsvFile = (filename: string, csvText: string) => {
    const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleToggleTreasuryAccess = async (entry: MemberDirectoryEntry, revoke: boolean) => {
    if (!isSuperAdmin || entry.role === 'super_admin' || entry.uid === currentUid) return;
    setActionError(null);
    setActionSuccess(null);
    setTogglingAccessUid(entry.uid);
    try {
      applyOptimisticCollectionCache<MemberDirectoryEntry>('memberDirectory', (prev) =>
        prev.map((d) =>
          d.uid === entry.uid
            ? {
                ...d,
                treasuryAccessRevoked: revoke,
                treasuryAccessRevokedBy: currentUid,
              }
            : d
        )
      );
      const userAccessReplay = {
        label: `${revoke ? 'Revogar' : 'Restaurar'} Caixa: ${entry.displayName}`,
        collectionName: 'users' as const,
        docId: entry.uid,
        opType: 'update' as const,
        payload: {
          treasuryAccessRevoked: revoke,
          treasuryAccessRevokedBy: currentUid,
        },
        timestampFields: ['treasuryAccessRevokedAt', 'updatedAt'],
      };
      const dirAccessReplay = {
        label: `${revoke ? 'Revogar' : 'Restaurar'} Diretório Caixa: ${entry.displayName}`,
        collectionName: 'memberDirectory' as const,
        docId: entry.uid,
        opType: 'update' as const,
        payload: {
          treasuryAccessRevoked: revoke,
          treasuryAccessRevokedBy: currentUid,
        },
        timestampFields: ['treasuryAccessRevokedAt', 'updatedAt'],
      };
      const isLiveOnline =
        typeof navigator !== 'undefined' && navigator.onLine && Boolean(auth.currentUser);
      if (!isLiveOnline) {
        enqueueOfflineReplay(userAccessReplay);
        enqueueOfflineReplay(dirAccessReplay, { silentToast: true });
      } else {
        const batch = writeBatch(db);
        const now = serverTimestamp();
        batch.update(doc(db, 'users', entry.uid), {
          treasuryAccessRevoked: revoke,
          treasuryAccessRevokedBy: currentUid,
          treasuryAccessRevokedAt: now,
          updatedAt: now,
        });
        batch.update(doc(db, 'memberDirectory', entry.uid), {
          treasuryAccessRevoked: revoke,
          treasuryAccessRevokedBy: currentUid,
          treasuryAccessRevokedAt: now,
          updatedAt: now,
        });
        await fastCommit(
          userAccessReplay.label,
          `users/${entry.uid}`,
          batch.commit(),
          { fallbackReplays: [userAccessReplay, dirAccessReplay] }
        );
      }
      void recordAuditLog(
        { uid: currentUid, displayName: currentUserName, role: userRole },
        revoke ? 'REVOGAR_ACESSO_CAIXA' : 'RESTAURAR_ACESSO_CAIXA',
        `${revoke ? 'Revogada' : 'Restaurada'} a visualização das informações da Caixa para ${entry.displayName}.`,
        entry.uid,
        {
          category: 'financas',
          severity: revoke ? 'warning' : 'info',
          targetType: 'memberDirectory',
          targetName: entry.displayName,
        }
      );
      setActionSuccess(
        revoke
          ? `Visualização da Caixa revogada para ${entry.displayName}.`
          : `Visualização da Caixa restaurada para ${entry.displayName}.`
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setActionError(
        /permission|insufficient/i.test(msg)
          ? 'Sem permissão no Firebase (PERMISSION_DENIED) para alterar esta permissão.'
          : 'Não foi possível atualizar a permissão de visualização da Caixa.'
      );
      console.error('Erro ao atualizar permissão da Caixa:', error);
    } finally {
      setTogglingAccessUid(null);
    }
  };

  const filteredLoans = useMemo(() => {
    const base =
      loanFilter === 'all' ? loans : loans.filter((l) => l.loanType === loanFilter);
    return [...base].sort((a, b) =>
      compareTreasuryRecordsDesc(
        { date: a.date, eventTitle: a.eventTitle, createdAt: a.createdAt, label: a.partyName },
        { date: b.date, eventTitle: b.eventTitle, createdAt: b.createdAt, label: b.partyName }
      )
    );
  }, [loans, loanFilter]);

  const handleSelectMemberForContrib = (memberId: string) => {
    setCMemberId(memberId);
    const found = members.find((m) => m.id === memberId);
    if (found) {
      setCMemberName(found.fullName);
      setCRegion(found.residesInAngola ? 'Angola' : 'Diaspora');
      setCCountry(found.country);
    }
  };

  const handleSelectMemberForLoan = (memberId: string) => {
    setLMemberId(memberId);
    const found = members.find((m) => m.id === memberId);
    if (found) {
      setLPartyName(found.fullName);
      setLDebtorUid(found.linkedUid || '');
    }
  };

  const handleAddContribution = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageTreasury) {
      setActionError('Apenas Administradores e Mais Velhos podem registar contribuições na caixa.');
      return;
    }
    setActionError(null);
    setActionSuccess(null);
    const numeric = Number(cAmount);
    const cleanName = sanitizeField(cMemberName, FIELD_LIMITS.fullName);
    const cleanOrigin = sanitizeField(cFundOrigin, FIELD_LIMITS.fundOrigin);
    if (cleanName.length < 2 || Number.isNaN(numeric) || numeric <= 0) {
      setActionError('Preencha o nome do contribuinte (mín. 2 caracteres) e um valor válido.');
      return;
    }
    if (cleanOrigin.length < 2) {
      setActionError('Indique a origem do valor arrecadado.');
      return;
    }
    setSaving(true);
    try {
      const amountAOA = Math.round(numeric * RATES_TO_AOA[cCurrency]);
      const linkedEvent = cEventId ? events.find((ev) => ev.id === cEventId) : undefined;
      const contribId = makeSafeId('cnt');
      const statusVal = 'confirmed';
      const plainPayload: Record<string, unknown> = {
        familyId: FAMILY_ID,
        ...(cMemberId ? { memberId: cMemberId } : {}),
        memberName: cleanName,
        originRegion: cRegion,
        country: sanitizeField(cCountry, FIELD_LIMITS.country) || 'Angola',
        category: cCategory,
        amount: numeric,
        currency: cCurrency,
        amountAOA,
        date: cDate,
        fundOrigin: cleanOrigin,
        ...(cRef.trim() ? { reference: sanitizeField(cRef, 80) } : {}),
        ...(linkedEvent
          ? {
              eventId: linkedEvent.id,
              eventTitle: sanitizeField(linkedEvent.title, 160),
            }
          : {}),
        status: statusVal,
        recordedBy: currentUid,
      };
      const nowSec = Math.floor(Date.now() / 1000);
      applyOptimisticCollectionCache<Contribution>('contributions', (prev) => [
        {
          id: contribId,
          ...(plainPayload as Omit<Contribution, 'id'>),
          createdAt: { seconds: nowSec },
          updatedAt: { seconds: nowSec },
        },
        ...prev.filter((item) => item.id !== contribId),
      ]);
      const isLiveOnline =
        typeof navigator !== 'undefined' && navigator.onLine && Boolean(auth.currentUser);
      if (!isLiveOnline) {
        enqueueOfflineReplay({
          label: `Contribuição de ${cleanName}`,
          collectionName: 'contributions',
          docId: contribId,
          opType: 'set',
          payload: plainPayload,
          timestampFields: ['createdAt', 'updatedAt'],
        });
      } else {
        const now = serverTimestamp();
        await fastCommit(
          `Contribuição de ${cleanName}`,
          `contributions/${contribId}`,
          setDoc(doc(db, 'contributions', contribId), {
            ...plainPayload,
            createdAt: now,
            updatedAt: now,
          }),
          {
            fallbackReplay: {
              label: `Contribuição de ${cleanName}`,
              collectionName: 'contributions',
              docId: contribId,
              opType: 'set',
              payload: plainPayload,
              timestampFields: ['createdAt', 'updatedAt'],
            },
          }
        );
      }
      void recordAuditLog(
        { uid: currentUid, displayName: currentUserName, role: userRole },
        'REGISTAR_CONTRIBUICAO',
        `Contribuição de ${cleanName}: ${formatAOA(amountAOA)} (${cCategory})`,
        contribId
      );
      setShowContribForm(false);
      setCMemberId('');
      setCMemberName('');
      setCEventId('');
      setCAmount('');
      setCFundOrigin('Quota Pessoal / Rendimento Próprio');
      setCRef('');
      setActionSuccess(
        isLiveOnline
          ? 'Contribuição registada com sucesso na Caixa da Família.'
          : 'Contribuição guardada no dispositivo. Será enviada ao Firebase quando voltar a ligar.'
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setActionError(
        /permission|insufficient/i.test(msg)
          ? 'Sem permissão para gravar no Firebase (PERMISSION_DENIED). A alteração ficou registada no dispositivo para revisão.'
          : 'Não foi possível confirmar no Firebase. A contribuição ficou guardada no dispositivo.'
      );
      console.error('Erro ao registar contribuição:', error);
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmContribution = async (contrib: Contribution) => {
    if (!canManageTreasury) return;
    setActionError(null);
    try {
      applyOptimisticCollectionCache<Contribution>('contributions', (prev) =>
        prev.map((c) => (c.id === contrib.id ? { ...c, status: 'confirmed' } : c))
      );
      const isLiveOnline =
        typeof navigator !== 'undefined' && navigator.onLine && Boolean(auth.currentUser);
      if (!isLiveOnline) {
        enqueueOfflineReplay({
          label: `Confirmar contribuição de ${contrib.memberName}`,
          collectionName: 'contributions',
          docId: contrib.id,
          opType: 'update',
          payload: { status: 'confirmed' },
          timestampFields: ['updatedAt'],
        });
      } else {
        await fastCommit(
          `Confirmar contribuição de ${contrib.memberName}`,
          `contributions/${contrib.id}`,
          updateDoc(doc(db, 'contributions', contrib.id), {
            status: 'confirmed',
            updatedAt: serverTimestamp(),
          }),
          {
            fallbackReplay: {
              label: `Confirmar contribuição de ${contrib.memberName}`,
              collectionName: 'contributions',
              docId: contrib.id,
              opType: 'update',
              payload: { status: 'confirmed' },
              timestampFields: ['updatedAt'],
            },
          }
        );
      }
      void recordAuditLog(
        { uid: currentUid, displayName: currentUserName, role: userRole },
        'CONFIRMAR_CONTRIBUICAO',
        `Contribuição confirmada: ${contrib.memberName} (${formatAOA(contrib.amountAOA)})`,
        contrib.id
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setActionError(
        /permission|insufficient/i.test(msg)
          ? 'Sem permissão para confirmar no Firebase (PERMISSION_DENIED). A alteração ficou registada no dispositivo.'
          : 'Não foi possível confirmar a contribuição no Firebase. Ficou guardada no dispositivo.'
      );
      console.error('Erro ao confirmar contribuição:', error);
    }
  };

  const handleAddExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageTreasury) return;
    setActionError(null);
    setActionSuccess(null);
    const numeric = Number(eAmount);
    const cleanTitle = sanitizeField(eTitle, 140);
    const cleanBen = sanitizeField(eBeneficiary, 140);
    if (cleanTitle.length < 3 || cleanBen.length < 2 || Number.isNaN(numeric) || numeric <= 0) {
      setActionError('Indique a descrição (mín. 3 caracteres), beneficiário e valor positivo.');
      return;
    }
    setSaving(true);
    try {
      const linkedEvent = eEventId ? events.find((ev) => ev.id === eEventId) : undefined;
      const expId = makeSafeId('exp');
      const plainPayload: Record<string, unknown> = {
        familyId: FAMILY_ID,
        title: cleanTitle,
        category: eCategory,
        amountAOA: numeric,
        date: eDate,
        beneficiary: cleanBen,
        status: 'approved',
        ...(eNotes.trim() ? { notes: sanitizeField(eNotes, FIELD_LIMITS.notes) } : {}),
        ...(linkedEvent
          ? {
              eventId: linkedEvent.id,
              eventTitle: sanitizeField(linkedEvent.title, 160),
            }
          : {}),
        recordedBy: currentUid,
      };
      const nowSec = Math.floor(Date.now() / 1000);
      applyOptimisticCollectionCache<Expense>('expenses', (prev) => [
        {
          id: expId,
          ...(plainPayload as Omit<Expense, 'id'>),
          createdAt: { seconds: nowSec },
          updatedAt: { seconds: nowSec },
        },
        ...prev.filter((item) => item.id !== expId),
      ]);
      const isLiveOnline =
        typeof navigator !== 'undefined' && navigator.onLine && Boolean(auth.currentUser);
      if (!isLiveOnline) {
        enqueueOfflineReplay({
          label: `Despesa "${cleanTitle}"`,
          collectionName: 'expenses',
          docId: expId,
          opType: 'set',
          payload: plainPayload,
          timestampFields: ['createdAt', 'updatedAt'],
        });
      } else {
        const now = serverTimestamp();
        await fastCommit(
          `Despesa "${cleanTitle}"`,
          `expenses/${expId}`,
          setDoc(doc(db, 'expenses', expId), {
            ...plainPayload,
            createdAt: now,
            updatedAt: now,
          }),
          {
            fallbackReplay: {
              label: `Despesa "${cleanTitle}"`,
              collectionName: 'expenses',
              docId: expId,
              opType: 'set',
              payload: plainPayload,
              timestampFields: ['createdAt', 'updatedAt'],
            },
          }
        );
      }
      void recordAuditLog(
        { uid: currentUid, displayName: currentUserName, role: userRole },
        'REGISTAR_DESPESA',
        `Despesa registada: "${cleanTitle}" (${formatAOA(numeric)}) · Beneficiário: ${cleanBen}`,
        expId
      );
      setShowExpenseForm(false);
      setETitle('');
      setEEventId('');
      setEAmount('');
      setEBeneficiary('');
      setENotes('');
      setActionSuccess(
        isLiveOnline
          ? 'Gasto registado com sucesso.'
          : 'Gasto guardado no dispositivo. Será enviado ao Firebase quando voltar a ligar.'
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setActionError(
        /permission|insufficient/i.test(msg)
          ? 'Sem permissão para gravar no Firebase (PERMISSION_DENIED). O gasto ficou registado no dispositivo.'
          : 'Não foi possível confirmar no Firebase. O gasto ficou guardado no dispositivo.'
      );
      console.error('Erro ao registar gasto:', error);
    } finally {
      setSaving(false);
    }
  };

  const handleMarkExpensePaid = async (expense: Expense) => {
    if (!canManageTreasury || expense.status === 'paid') return;
    setActionError(null);
    try {
      applyOptimisticCollectionCache<Expense>('expenses', (prev) =>
        prev.map((item) => (item.id === expense.id ? { ...item, status: 'paid' } : item))
      );
      const isLiveOnline =
        typeof navigator !== 'undefined' && navigator.onLine && Boolean(auth.currentUser);
      if (!isLiveOnline) {
        enqueueOfflineReplay({
          label: `Pagar despesa "${expense.title}"`,
          collectionName: 'expenses',
          docId: expense.id,
          opType: 'update',
          payload: { status: 'paid' },
          timestampFields: ['updatedAt'],
        });
      } else {
        await fastCommit(
          `Pagar despesa "${expense.title}"`,
          `expenses/${expense.id}`,
          updateDoc(doc(db, 'expenses', expense.id), {
            status: 'paid',
            updatedAt: serverTimestamp(),
          }),
          {
            fallbackReplay: {
              label: `Pagar despesa "${expense.title}"`,
              collectionName: 'expenses',
              docId: expense.id,
              opType: 'update',
              payload: { status: 'paid' },
              timestampFields: ['updatedAt'],
            },
          }
        );
      }
      void recordAuditLog(
        { uid: currentUid, displayName: currentUserName, role: userRole },
        'PAGAR_DESPESA',
        `Despesa marcada como paga: "${expense.title}" (${formatAOA(expense.amountAOA)})`,
        expense.id
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setActionError(
        /permission|insufficient/i.test(msg)
          ? 'Sem permissão para atualizar no Firebase (PERMISSION_DENIED). Ficou registado no dispositivo.'
          : 'Não foi possível atualizar o estado do gasto no Firebase. Ficou guardado no dispositivo.'
      );
      console.error('Erro ao pagar despesa:', error);
    }
  };

  const handleAddEnterprise = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageTreasury) return;
    setActionError(null);
    setActionSuccess(null);
    const numeric = Number(entAnnual || 0);
    if (!entName.trim() || !entManager.trim() || Number.isNaN(numeric) || numeric < 0) return;
    setSaving(true);
    try {
      const entId = makeSafeId('ent');
      const plainPayload: Record<string, unknown> = {
        familyId: FAMILY_ID,
        name: sanitizeField(entName, 140),
        sector: sanitizeField(entSector || 'Comércio & Serviços', 80),
        location: sanitizeField(entLocation, 120),
        inAngola: entInAngola,
        managerName: sanitizeField(entManager, 120),
        annualContributionAOA: numeric,
        status: 'active',
        ...(entDesc.trim() ? { description: sanitizeField(entDesc, 500) } : {}),
        createdBy: currentUid,
      };
      applyOptimisticCollectionCache<FamilyEnterprise>('enterprises', (prev) => [
        {
          id: entId,
          ...(plainPayload as Omit<FamilyEnterprise, 'id'>),
          createdAt: { seconds: Math.floor(Date.now() / 1000) },
          updatedAt: { seconds: Math.floor(Date.now() / 1000) },
        },
        ...prev.filter((item) => item.id !== entId),
      ]);
      const isLiveOnline =
        typeof navigator !== 'undefined' && navigator.onLine && Boolean(auth.currentUser);
      if (!isLiveOnline) {
        enqueueOfflineReplay({
          label: `Nova empresa "${plainPayload.name}"`,
          collectionName: 'enterprises',
          docId: entId,
          opType: 'set',
          payload: plainPayload,
          timestampFields: ['createdAt', 'updatedAt'],
        });
      } else {
        const now = serverTimestamp();
        await fastCommit(
          `Nova empresa "${plainPayload.name}"`,
          `enterprises/${entId}`,
          setDoc(doc(db, 'enterprises', entId), {
            ...plainPayload,
            createdAt: now,
            updatedAt: now,
          }),
          {
            fallbackReplay: {
              label: `Nova empresa "${plainPayload.name}"`,
              collectionName: 'enterprises',
              docId: entId,
              opType: 'set',
              payload: plainPayload,
              timestampFields: ['createdAt', 'updatedAt'],
            },
          }
        );
      }
      void recordAuditLog(
        { uid: currentUid, displayName: currentUserName, role: userRole },
        'CRIAR_EMPRESA',
        `Empresa familiar registada: "${plainPayload.name}"`,
        entId
      );
      setShowEntForm(false);
      setEntName('');
      setEntSector('');
      setEntManager('');
      setEntAnnual('');
      setEntDesc('');
      setActionSuccess(
        isLiveOnline
          ? 'Empresa familiar registada com sucesso.'
          : 'Empresa guardada no dispositivo. Será enviada ao Firebase quando voltar a ligar.'
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setActionError(
        /permission|insufficient/i.test(msg)
          ? 'Sem permissão para gravar no Firebase (PERMISSION_DENIED). A empresa ficou registada no dispositivo.'
          : 'Não foi possível confirmar no Firebase. A empresa ficou guardada no dispositivo.'
      );
      console.error('Erro ao registar empresa:', error);
    } finally {
      setSaving(false);
    }
  };

  const handleAddLoan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageTreasury) return;
    setActionError(null);
    setActionSuccess(null);

    const cleanParty = sanitizeField(lPartyName, 140);
    const cleanPurpose = sanitizeField(lPurpose, 200);
    const cleanNotes = sanitizeField(lNotes, FIELD_LIMITS.notes);
    const cleanFundOrigin = sanitizeField(
      lFundOrigin ||
        (lType === 'emprestimo_concedido'
          ? 'Caixa Geral da Família'
          : 'Financiamento Externo'),
      FIELD_LIMITS.fundOrigin
    );
    const principal = Number(lPrincipal);
    const parsedRate = Math.min(100, Math.max(0, Number(lInterestRate) || 0));
    const safeRate = Math.round(parsedRate * 100) / 100;

    if (cleanParty.length < 2) {
      setActionError('Indique o nome do mutuário/credor (mínimo 2 caracteres).');
      return;
    }
    if (cleanPurpose.length < 2) {
      setActionError('Indique a finalidade do empréstimo ou dívida.');
      return;
    }
    if (Number.isNaN(principal) || principal <= 0) {
      setActionError('O valor principal deve ser superior a zero.');
      return;
    }

    setSaving(true);
    try {
      const loanId = makeSafeId('loan');
      const linkedEvent = lEventId ? events.find((ev) => ev.id === lEventId) : undefined;
      const selectedMember = lMemberId ? members.find((m) => m.id === lMemberId) : undefined;
      const effectiveDebtorUid = lDebtorUid || selectedMember?.linkedUid || '';

      const loanPayload = {
        familyId: FAMILY_ID,
        loanType: lType,
        partyName: cleanParty,
        ...(selectedMember ? { memberId: selectedMember.id } : {}),
        ...(effectiveDebtorUid ? { debtorUid: effectiveDebtorUid } : {}),
        ...(linkedEvent
          ? {
              eventId: linkedEvent.id,
              eventTitle: sanitizeField(linkedEvent.title, 160),
            }
          : {}),
        principalAOA: principal,
        paidAmountAOA: 0,
        remainingAmountAOA: principal,
        interestRatePercent: safeRate,
        interestPeriod: lInterestPeriod,
        date: lDate,
        ...(lDueDate ? { dueDate: lDueDate } : {}),
        ...(cleanFundOrigin ? { fundOrigin: cleanFundOrigin } : {}),
        purpose: cleanPurpose,
        ...(cleanNotes ? { notes: cleanNotes } : {}),
        status: 'active' as const,
        recordedBy: currentUid,
      };

      const expId = lPostToTreasury && lType === 'emprestimo_concedido' ? makeSafeId('exp') : null;
      const expensePayload = expId
        ? {
            familyId: FAMILY_ID,
            title: sanitizeField(`Empréstimo: ${cleanParty}`, 140),
            category: 'Concessao Emprestimo' as const,
            amountAOA: principal,
            date: lDate,
            beneficiary: cleanParty,
            status: 'paid' as const,
            ...(cleanNotes ? { notes: cleanNotes } : {}),
            ...(linkedEvent
              ? {
                  eventId: linkedEvent.id,
                  eventTitle: sanitizeField(linkedEvent.title, 160),
                }
              : {}),
            loanId,
            recordedBy: currentUid,
          }
        : null;

      const cntId = lPostToTreasury && lType !== 'emprestimo_concedido' ? makeSafeId('cnt') : null;
      const contribPayload = cntId
        ? {
            familyId: FAMILY_ID,
            ...(selectedMember ? { memberId: selectedMember.id } : {}),
            memberName: cleanParty,
            originRegion: (selectedMember
              ? selectedMember.residesInAngola
                ? 'Angola'
                : 'Diaspora'
              : 'Angola') as 'Angola' | 'Diaspora',
            country: selectedMember?.country || 'Angola',
            category: 'Emprestimo Recebido' as const,
            amount: principal,
            currency: 'AOA' as const,
            amountAOA: principal,
            date: lDate,
            reference: sanitizeField(`DIV-${loanId.slice(-6).toUpperCase()}`, 80),
            ...(cleanFundOrigin ? { fundOrigin: cleanFundOrigin } : {}),
            status: 'confirmed' as const,
            ...(cleanNotes ? { notes: cleanNotes } : {}),
            ...(linkedEvent
              ? {
                  eventId: linkedEvent.id,
                  eventTitle: sanitizeField(linkedEvent.title, 160),
                }
              : {}),
            loanId,
            recordedBy: currentUid,
          }
        : null;

      const nowSec = Math.floor(Date.now() / 1000);
      applyOptimisticCollectionCache<FamilyLoan>('loans', (prev) => [
        {
          id: loanId,
          ...loanPayload,
          createdAt: { seconds: nowSec },
          updatedAt: { seconds: nowSec },
        },
        ...prev.filter((l) => l.id !== loanId),
      ]);
      if (expId && expensePayload) {
        applyOptimisticCollectionCache<Expense>('expenses', (prev) => [
          {
            id: expId,
            ...expensePayload,
            createdAt: { seconds: nowSec },
            updatedAt: { seconds: nowSec },
          },
          ...prev.filter((ex) => ex.id !== expId),
        ]);
      }
      if (cntId && contribPayload) {
        applyOptimisticCollectionCache<Contribution>('contributions', (prev) => [
          {
            id: cntId,
            ...contribPayload,
            createdAt: { seconds: nowSec },
            updatedAt: { seconds: nowSec },
          },
          ...prev.filter((c) => c.id !== cntId),
        ]);
      }

      const loanReplay = {
        label: `Empréstimo (${cleanParty})`,
        collectionName: 'loans' as const,
        docId: loanId,
        opType: 'set' as const,
        payload: loanPayload,
        timestampFields: ['createdAt', 'updatedAt'],
      };
      const extraLoanReplays: Array<Parameters<typeof enqueueOfflineReplay>[0]> = [loanReplay];
      if (expId && expensePayload) {
        extraLoanReplays.push({
          label: `Despesa empréstimo (${cleanParty})`,
          collectionName: 'expenses' as const,
          docId: expId,
          opType: 'set' as const,
          payload: expensePayload,
          timestampFields: ['createdAt', 'updatedAt'],
        });
      }
      if (cntId && contribPayload) {
        extraLoanReplays.push({
          label: `Entrada dívida (${cleanParty})`,
          collectionName: 'contributions' as const,
          docId: cntId,
          opType: 'set' as const,
          payload: contribPayload,
          timestampFields: ['createdAt', 'updatedAt'],
        });
      }

      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        extraLoanReplays.forEach((op, idx) =>
          enqueueOfflineReplay(op, idx > 0 ? { silentToast: true } : undefined)
        );
      } else {
        const now = serverTimestamp();
        const batch = writeBatch(db);
        batch.set(doc(db, 'loans', loanId), {
          ...loanPayload,
          createdAt: now,
          updatedAt: now,
        });
        if (expId && expensePayload) {
          batch.set(doc(db, 'expenses', expId), {
            ...expensePayload,
            createdAt: now,
            updatedAt: now,
          });
        }
        if (cntId && contribPayload) {
          batch.set(doc(db, 'contributions', cntId), {
            ...contribPayload,
            createdAt: now,
            updatedAt: now,
          });
        }
        await fastCommit(
          `Empréstimo (${cleanParty})`,
          `loans/${loanId}`,
          batch.commit(),
          { fallbackReplays: extraLoanReplays }
        );
      }

      setShowLoanForm(false);
      setLMemberId('');
      setLDebtorUid('');
      setLPartyName('');
      setLEventId('');
      setLPrincipal('');
      setLInterestRate(String(defaultInterestRate));
      setLInterestPeriod(defaultInterestPeriod);
      setLFundOrigin('Caixa Geral da Família');
      setLDueDate('');
      setLPurpose('');
      setLNotes('');
      setActionSuccess(
        !isOnline
          ? 'Registo guardado offline no dispositivo. Será sincronizado automaticamente quando ficar online.'
          : lType === 'emprestimo_concedido'
          ? 'Empréstimo concedido registado com sucesso.'
          : 'Dívida contraída registada com sucesso.'
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setActionError(
        /permission|insufficient/i.test(msg)
          ? 'Sem permissão para gravar no Firebase (PERMISSION_DENIED). O empréstimo ficou registado no dispositivo.'
          : 'Não foi possível confirmar no Firebase. O empréstimo ficou guardado no dispositivo.'
      );
      console.error('Erro ao registar empréstimo:', error);
    } finally {
      setSaving(false);
    }
  };

  const fetchSettlementsForLoan = async (loanId: string) => {
    setLoadingSettlementsFor(loanId);
    const cacheKey = `loanSettlements_${loanId}`;
    const cached = readOfflineSnapshot<LoanSettlement[]>(cacheKey) || [];
    if (cached.length > 0) {
      const overlaidCached = overlayPendingReplayOps<LoanSettlement>(
        `loans/${loanId}/settlements`,
        cached
      ).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
      setSettlementsByLoan((prev) => ({ ...prev, [loanId]: overlaidCached }));
    }
    try {
      const q = query(
        collection(db, 'loans', loanId, 'settlements'),
        where('familyId', '==', FAMILY_ID),
        limit(200)
      );
      const snap = await getDocs(q);
      const serverList = snap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<LoanSettlement, 'id'>),
      }));
      const overlaid = overlayPendingReplayOps<LoanSettlement>(
        `loans/${loanId}/settlements`,
        serverList
      ).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
      writeOfflineSnapshot(cacheKey, overlaid);
      setSettlementsByLoan((prev) => ({ ...prev, [loanId]: overlaid }));
    } catch (error) {
      if (cached.length === 0) {
        setActionError('Não foi possível carregar o histórico de liquidações.');
      }
      console.error(error);
    } finally {
      setLoadingSettlementsFor(null);
    }
  };

  const handleToggleLoanHistory = (loanId: string) => {
    if (expandedLoanId === loanId) {
      setExpandedLoanId(null);
      return;
    }
    setExpandedLoanId(loanId);
    if (!settlementsByLoan[loanId]) {
      void fetchSettlementsForLoan(loanId);
    }
  };

  const openSettlementModal = (loan: FamilyLoan) => {
    const today = new Date().toISOString().slice(0, 10);
    const metrics = calculateLoanMetrics(
      loan,
      defaultInterestRate,
      defaultInterestPeriod,
      today
    );
    setSettlingLoan(loan);
    setSAmount(String(metrics.remainingWithInterestAOA || loan.remainingAmountAOA));
    setSDate(today);
    setSMethod('Dinheiro');
    setSFundOrigin(
      loan.loanType === 'emprestimo_concedido'
        ? 'Reembolso do Mutuário / Rendimento Próprio'
        : 'Caixa Geral da Família'
    );
    setSNotes('');
    setSPostToTreasury(true);
    setSettlementError(null);
  };

  const handleRecordSettlement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageTreasury || !settlingLoan) return;
    setSettlementError(null);
    setActionError(null);

    const metrics = calculateLoanMetrics(
      settlingLoan,
      defaultInterestRate,
      defaultInterestPeriod,
      sDate
    );
    const maxAllowed = Math.max(
      settlingLoan.remainingAmountAOA,
      metrics.remainingWithInterestAOA
    );
    const numericAmount = Number(sAmount);
    if (Number.isNaN(numericAmount) || numericAmount <= 0) {
      setSettlementError('Indique um valor de liquidação positivo.');
      return;
    }
    if (numericAmount > maxAllowed + 0.01) {
      setSettlementError(
        `O valor não pode ultrapassar o saldo total em aberto c/ juros (${formatAOA(
          maxAllowed
        )}).`
      );
      return;
    }

    const cleanFundOrigin = sanitizeField(sFundOrigin, FIELD_LIMITS.fundOrigin);
    if (cleanFundOrigin.length < 2) {
      setSettlementError('Indique a origem do valor utilizado nesta liquidação.');
      return;
    }

    setSaving(true);
    try {
      const stlId = makeSafeId('stl');

      const unpaidInterest = Math.max(
        0,
        metrics.remainingWithInterestAOA - settlingLoan.remainingAmountAOA
      );
      const interestPortion = Math.round(Math.min(numericAmount, unpaidInterest) * 100) / 100;
      const principalPortion =
        Math.round(Math.max(0, numericAmount - interestPortion) * 100) / 100;

      const rawRemainingWithInterest = metrics.remainingWithInterestAOA - numericAmount;
      const isFullySettled = rawRemainingWithInterest <= 0.01;
      const nextRemaining = isFullySettled
        ? 0
        : Math.max(0, Math.round((settlingLoan.remainingAmountAOA - principalPortion) * 100) / 100);
      const nextPaid = Math.round(((settlingLoan.paidAmountAOA || 0) + numericAmount) * 100) / 100;
      const nextStatus: LoanStatus = isFullySettled ? 'settled' : 'partially_paid';

      const cleanNotes = sanitizeField(sNotes, 300);
      const rawRecorder = sanitizeField(currentUserName || 'Tesouraria', 120);
      const recorderName = rawRecorder.length >= 2 ? rawRecorder : 'Tesouraria';

      const settlementPayload = {
        familyId: FAMILY_ID,
        loanId: settlingLoan.id,
        amountAOA: numericAmount,
        principalPortionAOA: principalPortion,
        interestPortionAOA: interestPortion,
        fundOrigin: cleanFundOrigin,
        date: sDate,
        paymentMethod: sMethod,
        treasuryPosted: sPostToTreasury,
        ...(cleanNotes ? { notes: cleanNotes } : {}),
        recordedBy: currentUid,
        recordedByName: recorderName,
      };
      const loanUpdatePayload = {
        paidAmountAOA: nextPaid,
        remainingAmountAOA: nextRemaining,
        status: nextStatus,
        ...(nextStatus === 'settled' ? { settledDate: sDate } : {}),
      };

      const linkedMember = settlingLoan.memberId
        ? members.find((m) => m.id === settlingLoan.memberId)
        : undefined;
      const cleanParty = sanitizeField(settlingLoan.partyName, 140);

      const cntId =
        sPostToTreasury && settlingLoan.loanType === 'emprestimo_concedido'
          ? makeSafeId('cnt')
          : null;
      const contribPayload = cntId
        ? {
            familyId: FAMILY_ID,
            ...(linkedMember ? { memberId: linkedMember.id } : {}),
            memberName: cleanParty,
            originRegion: (linkedMember
              ? linkedMember.residesInAngola
                ? 'Angola'
                : 'Diaspora'
              : 'Angola') as 'Angola' | 'Diaspora',
            country: linkedMember?.country || 'Angola',
            category: 'Liquidacao Emprestimo' as const,
            amount: numericAmount,
            currency: 'AOA' as const,
            amountAOA: numericAmount,
            date: sDate,
            reference: sanitizeField(
              `LIQ-${settlingLoan.id.slice(-6).toUpperCase()}`,
              80
            ),
            fundOrigin: cleanFundOrigin,
            status: 'confirmed' as const,
            ...(cleanNotes ? { notes: cleanNotes } : {}),
            ...(settlingLoan.eventId
              ? {
                  eventId: settlingLoan.eventId,
                  eventTitle: sanitizeField(settlingLoan.eventTitle || '', 160),
                }
              : {}),
            loanId: settlingLoan.id,
            settlementId: stlId,
            principalPortionAOA: principalPortion,
            interestPortionAOA: interestPortion,
            recordedBy: currentUid,
          }
        : null;

      const expId =
        sPostToTreasury && settlingLoan.loanType !== 'emprestimo_concedido'
          ? makeSafeId('exp')
          : null;
      const expensePayload = expId
        ? {
            familyId: FAMILY_ID,
            title: sanitizeField(`Liquidação Dívida: ${cleanParty}`, 140),
            category: 'Liquidacao Divida' as const,
            amountAOA: numericAmount,
            date: sDate,
            beneficiary: cleanParty,
            status: 'paid' as const,
            ...(cleanNotes ? { notes: cleanNotes } : {}),
            ...(settlingLoan.eventId
              ? {
                  eventId: settlingLoan.eventId,
                  eventTitle: sanitizeField(settlingLoan.eventTitle || '', 160),
                }
              : {}),
            loanId: settlingLoan.id,
            settlementId: stlId,
            principalPortionAOA: principalPortion,
            interestPortionAOA: interestPortion,
            recordedBy: currentUid,
          }
        : null;

      const nowSec = Math.floor(Date.now() / 1000);
      applyOptimisticCollectionCache<FamilyLoan>('loans', (prev) =>
        prev.map((l) =>
          l.id === settlingLoan.id
            ? { ...l, ...loanUpdatePayload, updatedAt: { seconds: nowSec } }
            : l
        )
      );
      if (cntId && contribPayload) {
        applyOptimisticCollectionCache<Contribution>('contributions', (prev) => [
          {
            id: cntId,
            ...contribPayload,
            createdAt: { seconds: nowSec },
            updatedAt: { seconds: nowSec },
          },
          ...prev.filter((c) => c.id !== cntId),
        ]);
      }
      if (expId && expensePayload) {
        applyOptimisticCollectionCache<Expense>('expenses', (prev) => [
          {
            id: expId,
            ...expensePayload,
            createdAt: { seconds: nowSec },
            updatedAt: { seconds: nowSec },
          },
          ...prev.filter((ex) => ex.id !== expId),
        ]);
      }
      const nextSettlementsList: LoanSettlement[] = [
        {
          id: stlId,
          ...settlementPayload,
          createdAt: { seconds: nowSec },
        },
        ...(settlementsByLoan[settlingLoan.id] || []).filter((s) => s.id !== stlId),
      ];
      setSettlementsByLoan((prev) => ({
        ...prev,
        [settlingLoan.id]: nextSettlementsList,
      }));
      writeOfflineSnapshot(`loanSettlements_${settlingLoan.id}`, nextSettlementsList);

      const settleFallbackReplays = [
        {
          label: `Liquidação (${settlingLoan.partyName})`,
          collectionName: `loans/${settlingLoan.id}/settlements`,
          docId: stlId,
          opType: 'set' as const,
          payload: settlementPayload,
          timestampFields: ['createdAt'],
        },
        {
          label: `Atualizar empréstimo (${settlingLoan.partyName})`,
          collectionName: 'loans',
          docId: settlingLoan.id,
          opType: 'update' as const,
          payload: loanUpdatePayload,
          timestampFields: ['updatedAt'],
        },
        ...(cntId && contribPayload
          ? [
              {
                label: `Entrada liquidação (${cleanParty})`,
                collectionName: 'contributions',
                docId: cntId,
                opType: 'set' as const,
                payload: contribPayload,
                timestampFields: ['createdAt', 'updatedAt'],
              },
            ]
          : []),
        ...(expId && expensePayload
          ? [
              {
                label: `Saída liquidação (${cleanParty})`,
                collectionName: 'expenses',
                docId: expId,
                opType: 'set' as const,
                payload: expensePayload,
                timestampFields: ['createdAt', 'updatedAt'],
              },
            ]
          : []),
      ];

      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        settleFallbackReplays.forEach((op, idx) =>
          enqueueOfflineReplay(op, idx > 0 ? { silentToast: true } : undefined)
        );
      } else {
        const now = serverTimestamp();
        const batch = writeBatch(db);
        batch.set(doc(db, 'loans', settlingLoan.id, 'settlements', stlId), {
          ...settlementPayload,
          createdAt: now,
        });
        batch.update(doc(db, 'loans', settlingLoan.id), {
          ...loanUpdatePayload,
          updatedAt: now,
        });
        if (cntId && contribPayload) {
          batch.set(doc(db, 'contributions', cntId), {
            ...contribPayload,
            createdAt: now,
            updatedAt: now,
          });
        }
        if (expId && expensePayload) {
          batch.set(doc(db, 'expenses', expId), {
            ...expensePayload,
            createdAt: now,
            updatedAt: now,
          });
        }
        await fastCommit(
          `Liquidação (${settlingLoan.partyName})`,
          `loans/${settlingLoan.id}/settlements/${stlId}`,
          batch.commit(),
          { fallbackReplays: settleFallbackReplays }
        );
      }

      void recordAuditLog(
        { uid: currentUid, displayName: currentUserName, role: userRole },
        'LIQUIDACAO_EMPRESTIMO',
        `Liquidação (${nextStatus}) de ${settlingLoan.partyName}: ${formatAOA(numericAmount)}`,
        settlingLoan.id
      );
      const closedLoanId = settlingLoan.id;
      setSettlingLoan(null);
      setActionSuccess(
        !isOnline
          ? 'Liquidação guardada offline no dispositivo. Será sincronizada automaticamente quando ficar online.'
          : nextStatus === 'settled'
          ? 'Liquidação total concluída e registada.'
          : 'Liquidação parcial registada com sucesso.'
      );
      if (isOnline && (expandedLoanId === closedLoanId || settlementsByLoan[closedLoanId])) {
        void fetchSettlementsForLoan(closedLoanId);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setSettlementError(
        /permission|insufficient/i.test(msg)
          ? 'Sem permissão para gravar no Firebase (PERMISSION_DENIED). A liquidação ficou guardada no dispositivo.'
          : 'Não foi possível confirmar no Firebase. A liquidação ficou guardada no dispositivo.'
      );
      console.error('Erro ao liquidar empréstimo:', error);
    } finally {
      setSaving(false);
    }
  };

  // =========================================================================
  // SUPER ADMIN: Edit & Delete Handlers across Treasury Records
  // =========================================================================
  const openEditContribModal = (c: Contribution) => {
    if (!canManageTreasury) return;
    setEditingContrib(c);
    setEcMemberName(c.memberName);
    setEcRegion(c.originRegion);
    setEcCountry(c.country);
    setEcCategory(c.category);
    setEcAmount(String(c.amount));
    setEcCurrency(c.currency);
    setEcDate(c.date);
    setEcFundOrigin(c.fundOrigin || '');
    setEcRef(c.reference || '');
    setEcNotes(c.notes || '');
    setEcEventId(c.eventId || '');
    setEcStatus(c.status);
    setActionError(null);
  };

  const handleSaveEditContrib = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageTreasury || !editingContrib) return;
    const numeric = Number(ecAmount);
    const cleanName = sanitizeField(ecMemberName, FIELD_LIMITS.fullName);
    const cleanOrigin = sanitizeField(ecFundOrigin, FIELD_LIMITS.fundOrigin);
    if (cleanName.length < 2 || Number.isNaN(numeric) || numeric <= 0) {
      setActionError('Indique um nome de contribuinte válido e valor positivo.');
      return;
    }
    setSaving(true);
    try {
      const amountAOA = Math.round(numeric * RATES_TO_AOA[ecCurrency]);
      const linkedEvent = ecEventId ? events.find((ev) => ev.id === ecEventId) : undefined;
      const cleanRef = sanitizeField(ecRef, 80);
      const cleanNotes = sanitizeField(ecNotes, 300);
      const cleanCountry = sanitizeField(ecCountry, FIELD_LIMITS.country) || 'Angola';
      const matchedMember = members.find(
        (m) => normalizeText(m.fullName) === normalizeText(cleanName)
      );

      const isLiveOnline =
        typeof navigator !== 'undefined' && navigator.onLine && Boolean(auth.currentUser);
      applyOptimisticCollectionCache<Contribution>('contributions', (prev) =>
        prev.map((item) =>
          item.id === editingContrib.id
            ? {
                ...item,
                memberId: matchedMember?.id,
                memberName: cleanName,
                originRegion: ecRegion,
                country: cleanCountry,
                category: ecCategory,
                amount: numeric,
                currency: ecCurrency,
                amountAOA,
                date: ecDate,
                status: ecStatus,
                fundOrigin: cleanOrigin || undefined,
                reference: cleanRef || undefined,
                notes: cleanNotes || undefined,
                eventId: linkedEvent?.id,
                eventTitle: linkedEvent ? sanitizeField(linkedEvent.title, 160) : undefined,
              }
            : item
        )
      );

      if (!isLiveOnline) {
        enqueueOfflineReplay({
          label: `Edição da contribuição de ${cleanName}`,
          collectionName: 'contributions',
          docId: editingContrib.id,
          opType: 'update',
          payload: {
            memberId: matchedMember ? matchedMember.id : '__deleteField__',
            memberName: cleanName,
            originRegion: ecRegion,
            country: cleanCountry,
            category: ecCategory,
            amount: numeric,
            currency: ecCurrency,
            amountAOA,
            date: ecDate,
            status: ecStatus,
            fundOrigin: cleanOrigin || '__deleteField__',
            reference: cleanRef || '__deleteField__',
            notes: cleanNotes || '__deleteField__',
            eventId: linkedEvent ? linkedEvent.id : '__deleteField__',
            eventTitle: linkedEvent ? sanitizeField(linkedEvent.title, 160) : '__deleteField__',
          },
          timestampFields: ['updatedAt'],
        });
      } else {
        await fastCommit(
          `Edição da contribuição de ${cleanName}`,
          `contributions/${editingContrib.id}`,
          updateDoc(doc(db, 'contributions', editingContrib.id), {
            memberId: matchedMember ? matchedMember.id : deleteField(),
            memberName: cleanName,
            originRegion: ecRegion,
            country: cleanCountry,
            category: ecCategory,
            amount: numeric,
            currency: ecCurrency,
            amountAOA,
            date: ecDate,
            status: ecStatus,
            fundOrigin: cleanOrigin ? cleanOrigin : deleteField(),
            reference: cleanRef ? cleanRef : deleteField(),
            notes: cleanNotes ? cleanNotes : deleteField(),
            eventId: linkedEvent ? linkedEvent.id : deleteField(),
            eventTitle: linkedEvent ? sanitizeField(linkedEvent.title, 160) : deleteField(),
            updatedAt: serverTimestamp(),
          }),
          {
            fallbackReplay: {
              label: `Edição da contribuição de ${cleanName}`,
              collectionName: 'contributions',
              docId: editingContrib.id,
              opType: 'update',
              payload: {
                memberId: matchedMember ? matchedMember.id : '__deleteField__',
                memberName: cleanName,
                originRegion: ecRegion,
                country: cleanCountry,
                category: ecCategory,
                amount: numeric,
                currency: ecCurrency,
                amountAOA,
                date: ecDate,
                status: ecStatus,
                fundOrigin: cleanOrigin || '__deleteField__',
                reference: cleanRef || '__deleteField__',
                notes: cleanNotes || '__deleteField__',
                eventId: linkedEvent ? linkedEvent.id : '__deleteField__',
                eventTitle: linkedEvent ? sanitizeField(linkedEvent.title, 160) : '__deleteField__',
              },
              timestampFields: ['updatedAt'],
            },
          }
        );
      }

      void recordAuditLog(
        { uid: currentUid, displayName: currentUserName, role: userRole },
        'EDITAR_CONTRIBUICAO',
        `Editou contribuição de ${cleanName}: ${formatAOA(amountAOA)} (${ecStatus})`,
        editingContrib.id
      );
      setEditingContrib(null);
      setActionSuccess(
        isLiveOnline
          ? 'Contribuição atualizada com sucesso.'
          : 'Edição guardada no dispositivo. Será sincronizada quando voltar a ligar.'
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setActionError(
        /permission|insufficient/i.test(msg)
          ? 'Sem permissão para atualizar no Firebase (PERMISSION_DENIED). A edição ficou guardada no dispositivo.'
          : 'Não foi possível confirmar a edição no Firebase. Ficou guardada no dispositivo.'
      );
      console.error('Erro ao atualizar contribuição:', error);
    } finally {
      setSaving(false);
    }
  };

  const openEditExpenseModal = (ex: Expense) => {
    if (!canManageTreasury) return;
    setEditingExpense(ex);
    setEeTitle(ex.title);
    setEeCategory(ex.category);
    setEeAmount(String(ex.amountAOA));
    setEeBeneficiary(ex.beneficiary);
    setEeDate(ex.date);
    setEeNotes(ex.notes || '');
    setEeEventId(ex.eventId || '');
    setEeStatus(ex.status);
    setActionError(null);
  };

  const handleSaveEditExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageTreasury || !editingExpense) return;
    const numeric = Number(eeAmount);
    const cleanTitle = sanitizeField(eeTitle, 140);
    const cleanBen = sanitizeField(eeBeneficiary, 140);
    if (cleanTitle.length < 3 || cleanBen.length < 2 || Number.isNaN(numeric) || numeric <= 0) {
      setActionError('Indique título, beneficiário válidos e valor positivo.');
      return;
    }
    setSaving(true);
    try {
      const linkedEvent = eeEventId ? events.find((ev) => ev.id === eeEventId) : undefined;
      const cleanNotes = sanitizeField(eeNotes, FIELD_LIMITS.notes);
      applyOptimisticCollectionCache<Expense>('expenses', (prev) =>
        prev.map((item) =>
          item.id === editingExpense.id
            ? {
                ...item,
                title: cleanTitle,
                category: eeCategory,
                amountAOA: numeric,
                date: eeDate,
                beneficiary: cleanBen,
                status: eeStatus,
                notes: cleanNotes || undefined,
                eventId: linkedEvent?.id,
                eventTitle: linkedEvent ? sanitizeField(linkedEvent.title, 160) : undefined,
              }
            : item
        )
      );
      const isLiveOnline =
        typeof navigator !== 'undefined' && navigator.onLine && Boolean(auth.currentUser);
      if (!isLiveOnline) {
        enqueueOfflineReplay({
          label: `Edição do gasto "${cleanTitle}"`,
          collectionName: 'expenses',
          docId: editingExpense.id,
          opType: 'update',
          payload: {
            title: cleanTitle,
            category: eeCategory,
            amountAOA: numeric,
            date: eeDate,
            beneficiary: cleanBen,
            status: eeStatus,
            notes: cleanNotes || '__deleteField__',
            eventId: linkedEvent ? linkedEvent.id : '__deleteField__',
            eventTitle: linkedEvent ? sanitizeField(linkedEvent.title, 160) : '__deleteField__',
          },
          timestampFields: ['updatedAt'],
        });
      } else {
        await fastCommit(
          `Edição do gasto "${cleanTitle}"`,
          `expenses/${editingExpense.id}`,
          updateDoc(doc(db, 'expenses', editingExpense.id), {
            title: cleanTitle,
            category: eeCategory,
            amountAOA: numeric,
            date: eeDate,
            beneficiary: cleanBen,
            status: eeStatus,
            notes: cleanNotes ? cleanNotes : deleteField(),
            eventId: linkedEvent ? linkedEvent.id : deleteField(),
            eventTitle: linkedEvent ? sanitizeField(linkedEvent.title, 160) : deleteField(),
            updatedAt: serverTimestamp(),
          }),
          {
            fallbackReplay: {
              label: `Edição do gasto "${cleanTitle}"`,
              collectionName: 'expenses',
              docId: editingExpense.id,
              opType: 'update',
              payload: {
                title: cleanTitle,
                category: eeCategory,
                amountAOA: numeric,
                date: eeDate,
                beneficiary: cleanBen,
                status: eeStatus,
                notes: cleanNotes || '__deleteField__',
                eventId: linkedEvent ? linkedEvent.id : '__deleteField__',
                eventTitle: linkedEvent ? sanitizeField(linkedEvent.title, 160) : '__deleteField__',
              },
              timestampFields: ['updatedAt'],
            },
          }
        );
      }
      void recordAuditLog(
        { uid: currentUid, displayName: currentUserName, role: userRole },
        'EDITAR_DESPESA',
        `Admin editou gasto "${cleanTitle}": ${formatAOA(numeric)} (${eeStatus})`,
        editingExpense.id
      );
      setEditingExpense(null);
      setActionSuccess(
        isLiveOnline
          ? 'Gasto atualizado com sucesso.'
          : 'Edição guardada no dispositivo. Será sincronizada quando voltar a ligar.'
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setActionError(
        /permission|insufficient/i.test(msg)
          ? 'Sem permissão para atualizar no Firebase (PERMISSION_DENIED). A edição ficou guardada no dispositivo.'
          : 'Não foi possível confirmar a edição no Firebase. Ficou guardada no dispositivo.'
      );
      console.error('Erro ao atualizar gasto:', error);
    } finally {
      setSaving(false);
    }
  };

  const openEditLoanModal = (loan: FamilyLoan) => {
    if (!canManageTreasury) return;
    setEditingLoan(loan);
    setElType(loan.loanType);
    setElPartyName(loan.partyName);
    setElPrincipal(String(loan.principalAOA));
    setElPaidAmount(String(loan.paidAmountAOA || 0));
    setElRate(String(loan.interestRatePercent ?? defaultInterestRate));
    setElPeriod(loan.interestPeriod || defaultInterestPeriod);
    setElDate(loan.date);
    setElDueDate(loan.dueDate || '');
    setElFundOrigin(loan.fundOrigin || '');
    setElPurpose(loan.purpose);
    setElNotes(loan.notes || '');
    setElStatus(loan.status);
    setActionError(null);
  };

  const handleSaveEditLoan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageTreasury || !editingLoan) return;
    const cleanParty = sanitizeField(elPartyName, 140);
    const cleanPurpose = sanitizeField(elPurpose, 200);
    const cleanOrigin = sanitizeField(elFundOrigin, FIELD_LIMITS.fundOrigin);
    const cleanNotes = sanitizeField(elNotes, FIELD_LIMITS.notes);
    const principal = Number(elPrincipal);
    const paid = Math.max(0, Number(elPaidAmount) || 0);
    const safeRate = Math.round(Math.min(100, Math.max(0, Number(elRate) || 0)) * 100) / 100;
    if (cleanParty.length < 2 || cleanPurpose.length < 2 || Number.isNaN(principal) || principal <= 0) {
      setActionError('Indique mutuário/credor, finalidade e valor principal positivos.');
      return;
    }
    const loadedSettlements = settlementsByLoan[editingLoan.id];
    const principalAlreadyPaidFromSettlements =
      loadedSettlements && loadedSettlements.length > 0
        ? loadedSettlements.reduce(
            (sum, item) => sum + (Number(item.principalPortionAOA ?? item.amountAOA) || 0),
            0
          )
        : null;
    const nextRemaining =
      elStatus === 'settled'
        ? 0
        : principalAlreadyPaidFromSettlements !== null
        ? Math.max(0, Math.round((principal - principalAlreadyPaidFromSettlements) * 100) / 100)
        : Math.max(0, Math.round((principal - paid) * 100) / 100);
    setSaving(true);
    try {
      const editLoanReplayPayload = {
        loanType: elType,
        partyName: cleanParty,
        principalAOA: principal,
        paidAmountAOA: paid,
        remainingAmountAOA: nextRemaining,
        interestRatePercent: safeRate,
        interestPeriod: elPeriod,
        date: elDate,
        dueDate: elDueDate || '__deleteField__',
        fundOrigin: cleanOrigin || '__deleteField__',
        purpose: cleanPurpose,
        notes: cleanNotes || '__deleteField__',
        status: elStatus,
        ...(elStatus === 'settled'
          ? { settledDate: editingLoan.settledDate || new Date().toISOString().slice(0, 10) }
          : { settledDate: '__deleteField__' }),
      };

      applyOptimisticCollectionCache<FamilyLoan>('loans', (prev) =>
        prev.map((item) =>
          item.id === editingLoan.id
            ? {
                ...item,
                loanType: elType,
                partyName: cleanParty,
                principalAOA: principal,
                paidAmountAOA: paid,
                remainingAmountAOA: nextRemaining,
                interestRatePercent: safeRate,
                interestPeriod: elPeriod,
                date: elDate,
                dueDate: elDueDate || undefined,
                fundOrigin: cleanOrigin || undefined,
                purpose: cleanPurpose,
                notes: cleanNotes || undefined,
                status: elStatus,
              }
            : item
        )
      );

      const isLiveOnline =
        typeof navigator !== 'undefined' && navigator.onLine && Boolean(auth.currentUser);
      if (!isLiveOnline) {
        enqueueOfflineReplay({
          label: `Edição de empréstimo (${cleanParty})`,
          collectionName: 'loans',
          docId: editingLoan.id,
          opType: 'update',
          payload: editLoanReplayPayload,
          timestampFields: ['updatedAt'],
        });
      } else {
        await fastCommit(
          `Edição de empréstimo (${cleanParty})`,
          `loans/${editingLoan.id}`,
          updateDoc(doc(db, 'loans', editingLoan.id), {
            loanType: elType,
            partyName: cleanParty,
            principalAOA: principal,
            paidAmountAOA: paid,
            remainingAmountAOA: nextRemaining,
            interestRatePercent: safeRate,
            interestPeriod: elPeriod,
            date: elDate,
            dueDate: elDueDate ? elDueDate : deleteField(),
            fundOrigin: cleanOrigin ? cleanOrigin : deleteField(),
            purpose: cleanPurpose,
            notes: cleanNotes ? cleanNotes : deleteField(),
            status: elStatus,
            settledDate:
              elStatus === 'settled'
                ? editingLoan.settledDate || new Date().toISOString().slice(0, 10)
                : deleteField(),
            updatedAt: serverTimestamp(),
          }),
          {
            fallbackReplay: {
              label: `Edição de empréstimo (${cleanParty})`,
              collectionName: 'loans',
              docId: editingLoan.id,
              opType: 'update',
              payload: editLoanReplayPayload,
              timestampFields: ['updatedAt'],
            },
          }
        );
      }
      void recordAuditLog(
        { uid: currentUid, displayName: currentUserName, role: userRole },
        'EDITAR_EMPRESTIMO',
        `Admin editou empréstimo/dívida de ${cleanParty}: ${formatAOA(principal)}`,
        editingLoan.id
      );
      setEditingLoan(null);
      setActionSuccess(
        isLiveOnline
          ? 'Registo de empréstimo/dívida atualizado com sucesso.'
          : 'Alteração guardada no dispositivo. Será sincronizada automaticamente.'
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setActionError(
        /permission|insufficient/i.test(msg)
          ? 'Sem permissão para atualizar no Firebase (PERMISSION_DENIED). A edição ficou guardada no dispositivo.'
          : 'Não foi possível confirmar no Firebase. A edição ficou guardada no dispositivo.'
      );
      console.error('Erro ao editar empréstimo:', error);
    } finally {
      setSaving(false);
    }
  };

  const openEditSettlementModal = (loan: FamilyLoan, st: LoanSettlement) => {
    if (!canManageTreasury) return;
    setEditingSettlement({ loan, settlement: st });
    setEsAmount(String(st.amountAOA));
    setEsDate(st.date);
    setEsMethod(st.paymentMethod);
    setEsFundOrigin(st.fundOrigin || '');
    setEsNotes(st.notes || '');
    setActionError(null);
  };

  const recalculateLoanTotalsFromSettlements = (
    loan: FamilyLoan,
    updatedList: LoanSettlement[]
  ) => {
    const totalPaid = Math.round(
      updatedList.reduce((sum, item) => sum + (Number(item.amountAOA) || 0), 0) * 100
    ) / 100;
    const totalPrincipalPaid = updatedList.reduce(
      (sum, item) => sum + (Number(item.principalPortionAOA ?? item.amountAOA) || 0),
      0
    );
    const nextRemaining = Math.max(
      0,
      Math.round((loan.principalAOA - totalPrincipalPaid) * 100) / 100
    );
    const nextStatus: LoanStatus =
      nextRemaining <= 0.01 ? 'settled' : totalPaid > 0 ? 'partially_paid' : 'active';
    const latestDate = updatedList
      .map((s) => s.date)
      .filter(Boolean)
      .sort()
      .pop();
    return {
      paidAmountAOA: totalPaid,
      remainingAmountAOA: nextRemaining,
      status: nextStatus,
      settledDate: nextStatus === 'settled' ? latestDate || loan.settledDate || new Date().toISOString().slice(0, 10) : undefined,
    };
  };

  const handleSaveEditSettlement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageTreasury || !editingSettlement) return;
    const { loan, settlement } = editingSettlement;
    const numeric = Number(esAmount);
    if (Number.isNaN(numeric) || numeric <= 0) {
      setActionError('O valor da liquidação deve ser superior a zero.');
      return;
    }
    const cleanOrigin = sanitizeField(esFundOrigin, FIELD_LIMITS.fundOrigin);
    const cleanNotes = sanitizeField(esNotes, 300);
    setSaving(true);
    try {
      const prevInterest = Number(settlement.interestPortionAOA || 0);
      const nextInterest = Math.min(prevInterest, numeric);
      const nextPrincipal = Math.round(Math.max(0, numeric - nextInterest) * 100) / 100;

      const currentList = settlementsByLoan[loan.id] || [];
      const nextList = currentList.map((item) =>
        item.id === settlement.id
          ? {
              ...item,
              amountAOA: numeric,
              principalPortionAOA: nextPrincipal,
              interestPortionAOA: nextInterest,
              date: esDate,
              paymentMethod: esMethod,
              fundOrigin: cleanOrigin || undefined,
              notes: cleanNotes || undefined,
            }
          : item
      );
      const recalc = recalculateLoanTotalsFromSettlements(loan, nextList);

      const linkedContribs = contributions.filter((c) => c.settlementId === settlement.id);
      const linkedExpenses = expenses.filter((ex) => ex.settlementId === settlement.id);

      const editSettlementReplays: Array<Parameters<typeof enqueueOfflineReplay>[0]> = [
        {
          label: `Edição de liquidação (${loan.partyName})`,
          collectionName: `loans/${loan.id}/settlements`,
          docId: settlement.id,
          opType: 'update' as const,
          payload: {
            amountAOA: numeric,
            principalPortionAOA: nextPrincipal,
            interestPortionAOA: nextInterest,
            date: esDate,
            paymentMethod: esMethod,
            fundOrigin: cleanOrigin || '__deleteField__',
            notes: cleanNotes || '__deleteField__',
          },
          timestampFields: [],
        },
        {
          label: `Recálculo de empréstimo (${loan.partyName})`,
          collectionName: 'loans',
          docId: loan.id,
          opType: 'update' as const,
          payload: {
            paidAmountAOA: recalc.paidAmountAOA,
            remainingAmountAOA: recalc.remainingAmountAOA,
            status: recalc.status,
            settledDate: recalc.settledDate || '__deleteField__',
          },
          timestampFields: ['updatedAt'],
        },
        ...linkedContribs.map((c) => ({
          label: `Atualizar entrada liquidação (${loan.partyName})`,
          collectionName: 'contributions',
          docId: c.id,
          opType: 'update' as const,
          payload: {
            amount: numeric,
            amountAOA: numeric,
            principalPortionAOA: nextPrincipal,
            interestPortionAOA: nextInterest,
            date: esDate,
            fundOrigin: cleanOrigin || '__deleteField__',
            notes: cleanNotes || '__deleteField__',
          },
          timestampFields: ['updatedAt'],
        })),
        ...linkedExpenses.map((ex) => ({
          label: `Atualizar saída liquidação (${loan.partyName})`,
          collectionName: 'expenses',
          docId: ex.id,
          opType: 'update' as const,
          payload: {
            amountAOA: numeric,
            principalPortionAOA: nextPrincipal,
            interestPortionAOA: nextInterest,
            date: esDate,
            notes: cleanNotes || '__deleteField__',
          },
          timestampFields: ['updatedAt'],
        })),
      ];

      setSettlementsByLoan((prev) => ({ ...prev, [loan.id]: nextList }));
      writeOfflineSnapshot(`loanSettlements_${loan.id}`, nextList);
      applyOptimisticCollectionCache<FamilyLoan>('loans', (prev) =>
        prev.map((item) => (item.id === loan.id ? { ...item, ...recalc } : item))
      );
      if (linkedContribs.length > 0) {
        const linkedIds = new Set(linkedContribs.map((c) => c.id));
        applyOptimisticCollectionCache<Contribution>('contributions', (prev) =>
          prev.map((c) =>
            linkedIds.has(c.id)
              ? {
                  ...c,
                  amount: numeric,
                  amountAOA: numeric,
                  principalPortionAOA: nextPrincipal,
                  interestPortionAOA: nextInterest,
                  date: esDate,
                  fundOrigin: cleanOrigin || undefined,
                  notes: cleanNotes || undefined,
                }
              : c
          )
        );
      }
      if (linkedExpenses.length > 0) {
        const linkedIds = new Set(linkedExpenses.map((ex) => ex.id));
        applyOptimisticCollectionCache<Expense>('expenses', (prev) =>
          prev.map((ex) =>
            linkedIds.has(ex.id)
              ? {
                  ...ex,
                  amountAOA: numeric,
                  principalPortionAOA: nextPrincipal,
                  interestPortionAOA: nextInterest,
                  date: esDate,
                  notes: cleanNotes || undefined,
                }
              : ex
          )
        );
      }

      const isLiveOnline =
        typeof navigator !== 'undefined' && navigator.onLine && Boolean(auth.currentUser);
      if (!isLiveOnline) {
        editSettlementReplays.forEach((op, idx) =>
          enqueueOfflineReplay(op, idx > 0 ? { silentToast: true } : undefined)
        );
      } else {
        const batch = writeBatch(db);
        batch.update(doc(db, 'loans', loan.id, 'settlements', settlement.id), {
          amountAOA: numeric,
          principalPortionAOA: nextPrincipal,
          interestPortionAOA: nextInterest,
          date: esDate,
          paymentMethod: esMethod,
          fundOrigin: cleanOrigin ? cleanOrigin : deleteField(),
          notes: cleanNotes ? cleanNotes : deleteField(),
        });
        batch.update(doc(db, 'loans', loan.id), {
          paidAmountAOA: recalc.paidAmountAOA,
          remainingAmountAOA: recalc.remainingAmountAOA,
          status: recalc.status,
          settledDate: recalc.settledDate ? recalc.settledDate : deleteField(),
          updatedAt: serverTimestamp(),
        });
        for (const c of linkedContribs) {
          batch.update(doc(db, 'contributions', c.id), {
            amount: numeric,
            amountAOA: numeric,
            principalPortionAOA: nextPrincipal,
            interestPortionAOA: nextInterest,
            date: esDate,
            fundOrigin: cleanOrigin ? cleanOrigin : deleteField(),
            notes: cleanNotes ? cleanNotes : deleteField(),
            updatedAt: serverTimestamp(),
          });
        }
        for (const ex of linkedExpenses) {
          batch.update(doc(db, 'expenses', ex.id), {
            amountAOA: numeric,
            principalPortionAOA: nextPrincipal,
            interestPortionAOA: nextInterest,
            date: esDate,
            notes: cleanNotes ? cleanNotes : deleteField(),
            updatedAt: serverTimestamp(),
          });
        }
        await fastCommit(
          `Edição de liquidação (${loan.partyName})`,
          `loans/${loan.id}`,
          batch.commit(),
          { fallbackReplays: editSettlementReplays }
        );
      }
      void recordAuditLog(
        { uid: currentUid, displayName: currentUserName, role: userRole },
        'EDITAR_LIQUIDACAO',
        `Admin editou liquidação de ${loan.partyName}: ${formatAOA(numeric)}`,
        settlement.id
      );
      setEditingSettlement(null);
      setActionSuccess(
        isLiveOnline
          ? 'Liquidação atualizada e saldo do empréstimo recalculado.'
          : 'Edição guardada no dispositivo. Será sincronizada automaticamente.'
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setActionError(
        /permission|insufficient/i.test(msg)
          ? 'Sem permissão para atualizar no Firebase (PERMISSION_DENIED). A edição ficou guardada no dispositivo.'
          : 'Não foi possível confirmar no Firebase. A edição ficou guardada no dispositivo.'
      );
      console.error('Erro ao editar liquidação:', error);
    } finally {
      setSaving(false);
    }
  };

  const openEditEnterpriseModal = (ent: FamilyEnterprise) => {
    if (!canManageTreasury) return;
    setEditingEnterprise(ent);
    setEentName(ent.name);
    setEentSector(ent.sector);
    setEentLocation(ent.location);
    setEentInAngola(ent.inAngola);
    setEentManager(ent.managerName);
    setEentAnnual(String(ent.annualContributionAOA));
    setEentStatus(ent.status);
    setEentDesc(ent.description || '');
    setActionError(null);
  };

  const handleSaveEditEnterprise = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageTreasury || !editingEnterprise) return;
    const numeric = Number(eentAnnual || 0);
    const cleanName = sanitizeField(eentName, 140);
    const cleanSector = sanitizeField(eentSector || 'Comércio & Serviços', 80);
    const cleanLoc = sanitizeField(eentLocation, 120);
    const cleanManager = sanitizeField(eentManager, 120);
    const cleanDesc = sanitizeField(eentDesc, 500);
    if (cleanName.length < 2 || cleanManager.length < 2 || Number.isNaN(numeric) || numeric < 0) {
      setActionError('Indique nome da empresa, gestor válidos e valor anual não negativo.');
      return;
    }
    setSaving(true);
    try {
      const entUpdatePayload = {
        name: cleanName,
        sector: cleanSector,
        location: cleanLoc,
        inAngola: eentInAngola,
        managerName: cleanManager,
        annualContributionAOA: numeric,
        status: eentStatus,
        description: cleanDesc || '__deleteField__',
      };
      applyOptimisticCollectionCache<FamilyEnterprise>('enterprises', (prev) =>
        prev.map((item) =>
          item.id === editingEnterprise.id
            ? {
                ...item,
                name: cleanName,
                sector: cleanSector,
                location: cleanLoc,
                inAngola: eentInAngola,
                managerName: cleanManager,
                annualContributionAOA: numeric,
                status: eentStatus,
                description: cleanDesc || undefined,
              }
            : item
        )
      );
      const isLiveOnline =
        typeof navigator !== 'undefined' && navigator.onLine && Boolean(auth.currentUser);
      if (!isLiveOnline) {
        enqueueOfflineReplay({
          label: `Edição da empresa "${cleanName}"`,
          collectionName: 'enterprises',
          docId: editingEnterprise.id,
          opType: 'update',
          payload: entUpdatePayload,
          timestampFields: ['updatedAt'],
        });
      } else {
        await fastCommit(
          `Edição da empresa "${cleanName}"`,
          `enterprises/${editingEnterprise.id}`,
          updateDoc(doc(db, 'enterprises', editingEnterprise.id), {
            name: cleanName,
            sector: cleanSector,
            location: cleanLoc,
            inAngola: eentInAngola,
            managerName: cleanManager,
            annualContributionAOA: numeric,
            status: eentStatus,
            description: cleanDesc ? cleanDesc : deleteField(),
            updatedAt: serverTimestamp(),
          }),
          {
            fallbackReplay: {
              label: `Edição da empresa "${cleanName}"`,
              collectionName: 'enterprises',
              docId: editingEnterprise.id,
              opType: 'update',
              payload: entUpdatePayload,
              timestampFields: ['updatedAt'],
            },
          }
        );
      }
      void recordAuditLog(
        { uid: currentUid, displayName: currentUserName, role: userRole },
        'EDITAR_EMPRESA',
        `Admin editou empresa familiar "${cleanName}"`,
        editingEnterprise.id
      );
      setEditingEnterprise(null);
      setActionSuccess(
        isLiveOnline
          ? 'Empresa familiar atualizada com sucesso.'
          : 'Edição guardada no dispositivo. Será sincronizada automaticamente.'
      );
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setActionError(
        /permission|insufficient/i.test(msg)
          ? 'Sem permissão para atualizar no Firebase (PERMISSION_DENIED). A edição ficou guardada no dispositivo.'
          : 'Não foi possível confirmar no Firebase. A edição ficou guardada no dispositivo.'
      );
      console.error('Erro ao editar empresa:', error);
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmPendingDelete = async () => {
    if (!canManageTreasury || !pendingDelete) return;
    const target = pendingDelete;
    setSaving(true);
    setActionError(null);
    try {
      const isLiveOnline =
        typeof navigator !== 'undefined' && navigator.onLine && Boolean(auth.currentUser);
      if (target.kind === 'contribution') {
        applyOptimisticCollectionCache<Contribution>('contributions', (prev) =>
          prev.filter((item) => item.id !== target.id)
        );
        const delOp = {
          label: `Remoção de contribuição (${target.label})`,
          collectionName: 'contributions',
          docId: target.id,
          opType: 'delete' as const,
          payload: {},
        };
        if (!isLiveOnline) {
          enqueueOfflineReplay(delOp);
        } else {
          await fastCommit(
            delOp.label,
            `contributions/${target.id}`,
            deleteDoc(doc(db, 'contributions', target.id)),
            { fallbackReplay: delOp }
          );
        }
        void recordAuditLog(
          { uid: currentUid, displayName: currentUserName, role: userRole },
          'ELIMINAR_CONTRIBUICAO',
          `Admin eliminou contribuição: ${target.label}`,
          target.id
        );
      } else if (target.kind === 'expense') {
        applyOptimisticCollectionCache<Expense>('expenses', (prev) =>
          prev.filter((item) => item.id !== target.id)
        );
        const delOp = {
          label: `Remoção de despesa (${target.label})`,
          collectionName: 'expenses',
          docId: target.id,
          opType: 'delete' as const,
          payload: {},
        };
        if (!isLiveOnline) {
          enqueueOfflineReplay(delOp);
        } else {
          await fastCommit(
            delOp.label,
            `expenses/${target.id}`,
            deleteDoc(doc(db, 'expenses', target.id)),
            { fallbackReplay: delOp }
          );
        }
        void recordAuditLog(
          { uid: currentUid, displayName: currentUserName, role: userRole },
          'ELIMINAR_DESPESA',
          `Admin eliminou despesa: ${target.label}`,
          target.id
        );
      } else if (target.kind === 'enterprise') {
        applyOptimisticCollectionCache<FamilyEnterprise>('enterprises', (prev) =>
          prev.filter((item) => item.id !== target.id)
        );
        const delOp = {
          label: `Remoção de empresa (${target.label})`,
          collectionName: 'enterprises',
          docId: target.id,
          opType: 'delete' as const,
          payload: {},
        };
        if (!isLiveOnline) {
          enqueueOfflineReplay(delOp);
        } else {
          await fastCommit(
            delOp.label,
            `enterprises/${target.id}`,
            deleteDoc(doc(db, 'enterprises', target.id)),
            { fallbackReplay: delOp }
          );
        }
        void recordAuditLog(
          { uid: currentUid, displayName: currentUserName, role: userRole },
          'ELIMINAR_EMPRESA',
          `Admin eliminou empresa: ${target.label}`,
          target.id
        );
      } else if (target.kind === 'loan') {
        const linkedContribs = contributions.filter((c) => c.loanId === target.id);
        const linkedExpenses = expenses.filter((ex) => ex.loanId === target.id);
        applyOptimisticCollectionCache<FamilyLoan>('loans', (prev) =>
          prev.filter((item) => item.id !== target.id)
        );
        if (linkedContribs.length > 0) {
          const linkedIds = new Set(linkedContribs.map((c) => c.id));
          applyOptimisticCollectionCache<Contribution>('contributions', (prev) =>
            prev.filter((c) => !linkedIds.has(c.id))
          );
        }
        if (linkedExpenses.length > 0) {
          const linkedIds = new Set(linkedExpenses.map((ex) => ex.id));
          applyOptimisticCollectionCache<Expense>('expenses', (prev) =>
            prev.filter((ex) => !linkedIds.has(ex.id))
          );
        }
        const delLoanOp = {
          label: `Remoção de empréstimo (${target.label})`,
          collectionName: 'loans',
          docId: target.id,
          opType: 'delete' as const,
          payload: {},
        };
        const linkedDeleteReplays: Array<Parameters<typeof enqueueOfflineReplay>[0]> = [
          ...linkedContribs.map((c) => ({
            label: `Remoção entrada vinculada (${target.label})`,
            collectionName: 'contributions',
            docId: c.id,
            opType: 'delete' as const,
            payload: {},
          })),
          ...linkedExpenses.map((ex) => ({
            label: `Remoção despesa vinculada (${target.label})`,
            collectionName: 'expenses',
            docId: ex.id,
            opType: 'delete' as const,
            payload: {},
          })),
        ];
        if (!isLiveOnline) {
          [delLoanOp, ...linkedDeleteReplays].forEach((op, idx) =>
            enqueueOfflineReplay(op, idx > 0 ? { silentToast: true } : undefined)
          );
        } else {
          const stlSnap = await getDocs(
            query(
              collection(db, 'loans', target.id, 'settlements'),
              where('familyId', '==', FAMILY_ID),
              limit(200)
            )
          );
          const batch = writeBatch(db);
          const deleteReplays: Array<Parameters<typeof enqueueOfflineReplay>[0]> = [
            delLoanOp,
            ...linkedDeleteReplays,
            ...stlSnap.docs.map((d) => ({
              label: `Remoção de liquidação (${target.label})`,
              collectionName: `loans/${target.id}/settlements`,
              docId: d.id,
              opType: 'delete' as const,
              payload: {},
            })),
          ];
          stlSnap.docs.forEach((d) => batch.delete(d.ref));
          linkedContribs.forEach((c) => batch.delete(doc(db, 'contributions', c.id)));
          linkedExpenses.forEach((ex) => batch.delete(doc(db, 'expenses', ex.id)));
          batch.delete(doc(db, 'loans', target.id));
          await fastCommit(
            delLoanOp.label,
            `loans/${target.id}`,
            batch.commit(),
            { fallbackReplays: deleteReplays }
          );
        }
        writeOfflineSnapshot(`loanSettlements_${target.id}`, []);
        void recordAuditLog(
          { uid: currentUid, displayName: currentUserName, role: userRole },
          'ELIMINAR_EMPRESTIMO',
          `Admin eliminou empréstimo/dívida e lançamentos vinculados: ${target.label}`,
          target.id
        );
      } else if (target.kind === 'settlement' && target.parentLoan) {
        const loan = target.parentLoan;
        const linkedContribs = contributions.filter((c) => c.settlementId === target.id);
        const linkedExpenses = expenses.filter((ex) => ex.settlementId === target.id);
        const nextList = (settlementsByLoan[loan.id] || []).filter((s) => s.id !== target.id);
        const recalc = recalculateLoanTotalsFromSettlements(loan, nextList);
        setSettlementsByLoan((prev) => ({ ...prev, [loan.id]: nextList }));
        writeOfflineSnapshot(`loanSettlements_${loan.id}`, nextList);
        applyOptimisticCollectionCache<FamilyLoan>('loans', (prev) =>
          prev.map((item) => (item.id === loan.id ? { ...item, ...recalc } : item))
        );
        if (linkedContribs.length > 0) {
          const linkedIds = new Set(linkedContribs.map((c) => c.id));
          applyOptimisticCollectionCache<Contribution>('contributions', (prev) =>
            prev.filter((c) => !linkedIds.has(c.id))
          );
        }
        if (linkedExpenses.length > 0) {
          const linkedIds = new Set(linkedExpenses.map((ex) => ex.id));
          applyOptimisticCollectionCache<Expense>('expenses', (prev) =>
            prev.filter((ex) => !linkedIds.has(ex.id))
          );
        }
        const delSettlementReplays: Array<Parameters<typeof enqueueOfflineReplay>[0]> = [
          {
            label: `Remoção de liquidação (${target.label})`,
            collectionName: `loans/${loan.id}/settlements`,
            docId: target.id,
            opType: 'delete' as const,
            payload: {},
          },
          {
            label: `Recálculo de empréstimo (${loan.partyName})`,
            collectionName: 'loans',
            docId: loan.id,
            opType: 'update' as const,
            payload: {
              paidAmountAOA: recalc.paidAmountAOA,
              remainingAmountAOA: recalc.remainingAmountAOA,
              status: recalc.status,
              settledDate: recalc.settledDate || '__deleteField__',
            },
            timestampFields: ['updatedAt'],
          },
          ...linkedContribs.map((c) => ({
            label: `Remoção entrada liquidação (${target.label})`,
            collectionName: 'contributions',
            docId: c.id,
            opType: 'delete' as const,
            payload: {},
          })),
          ...linkedExpenses.map((ex) => ({
            label: `Remoção saída liquidação (${target.label})`,
            collectionName: 'expenses',
            docId: ex.id,
            opType: 'delete' as const,
            payload: {},
          })),
        ];
        if (!isLiveOnline) {
          delSettlementReplays.forEach((op, idx) =>
            enqueueOfflineReplay(op, idx > 0 ? { silentToast: true } : undefined)
          );
        } else {
          const batch = writeBatch(db);
          batch.delete(doc(db, 'loans', loan.id, 'settlements', target.id));
          batch.update(doc(db, 'loans', loan.id), {
            paidAmountAOA: recalc.paidAmountAOA,
            remainingAmountAOA: recalc.remainingAmountAOA,
            status: recalc.status,
            settledDate: recalc.settledDate ? recalc.settledDate : deleteField(),
            updatedAt: serverTimestamp(),
          });
          linkedContribs.forEach((c) => batch.delete(doc(db, 'contributions', c.id)));
          linkedExpenses.forEach((ex) => batch.delete(doc(db, 'expenses', ex.id)));
          await fastCommit(
            `Remoção de liquidação`,
            `loans/${loan.id}`,
            batch.commit(),
            { fallbackReplays: delSettlementReplays }
          );
        }
        void recordAuditLog(
          { uid: currentUid, displayName: currentUserName, role: userRole },
          'ELIMINAR_LIQUIDACAO',
          `Admin eliminou liquidação de ${loan.partyName}: ${target.label}`,
          target.id
        );
      }

      setPendingDelete(null);
      setActionSuccess('Registo eliminado com sucesso.');
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setActionError(
        /permission|insufficient/i.test(msg)
          ? 'Sem permissão no Firebase (PERMISSION_DENIED) para eliminar este registo.'
          : 'Não foi possível confirmar a eliminação no Firebase. A alteração ficou guardada no dispositivo.'
      );
      console.error('Erro ao eliminar registo financeiro:', error);
    } finally {
      setSaving(false);
    }
  };

  const maxRegion = Math.max(1, stats.angolaIn, stats.diasporaIn);
  const maxCategorySpend = Math.max(1, ...Object.values(stats.byExpenseCategory));
  const myDebtorLoans = useMemo(
    () =>
      loans.filter(
        (l) => l.debtorUid === currentUid || l.memberId === currentUid
      ),
    [loans, currentUid]
  );

  if (!isCoreFamilyMember) {
    return (
      <div className="bg-white border border-[#DCE6F5] rounded-2xl p-8 text-center space-y-3 max-w-xl mx-auto">
        <div className="w-12 h-12 rounded-full bg-[#DCEEFF] text-[#0A2E6E] flex items-center justify-center mx-auto">
          <Lock className="w-6 h-6" />
        </div>
        <h2 className="text-lg font-bold text-[#0A2E6E]">
          Área Financeira Restrita à Família
        </h2>
        <p className="text-sm text-slate-600 leading-relaxed">
          O módulo de Caixa, Tesouraria e Dívidas da Família é reservado aos membros da linhagem Ne Nkanga (Família, Filho e Neto). O perfil de Amigo ou Convidado pode consultar e reagir às publicações da família.
        </p>
      </div>
    );
  }

  if (!canViewTreasuryContent) {
    return (
      <div className="space-y-6 max-w-2xl mx-auto">
        <div className="bg-white border border-amber-200 rounded-2xl p-8 text-center space-y-4">
          <div className="w-14 h-14 rounded-full bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-7 h-7" />
          </div>
          <h2 className="text-xl font-bold text-[#0A2E6E]">
            {isAccessRevoked
              ? 'Visualização da Caixa Temporariamente Revogada'
              : 'Acesso Reservado a Membros Contribuintes'}
          </h2>
          <p className="text-sm text-slate-600 leading-relaxed">
            {isAccessRevoked
              ? 'O Administrador Geral suspendeu a visualização dos saldos gerais, dívidas, despesas e contribuições da Caixa da Família para a sua conta.'
              : 'Não existem contribuições registadas em seu nome na Caixa da Família. Para garantir a transparência entre contribuintes, nenhuma informação financeira é exibida até que um Administrador ou Mais Velho registe a sua primeira contribuição.'}
          </p>
          <p className="text-xs text-slate-500">
            Apenas Administradores Gerais e Mais Velhos podem registar ou editar informações da Caixa. Contacte a administração da família para regularizar ou atualizar o seu estado.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#0A2E6E]">
            Caixa da Família, Empréstimos & Empresas
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Transparência financeira das contribuições (Angola e Diáspora), eventos, empréstimos, dívidas e iniciativas familiares.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            if (canDownloadProtectedFiles) {
              setPdfPreviewPayload({
                kind: 'treasury',
                contributions,
                expenses,
                enterprises,
                settings,
                loans,
                treasuryReportMode: reportMode,
                treasuryMemberRows: memberReportRows,
              });
            } else {
              onRequestFileAccess();
            }
          }}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
            canDownloadProtectedFiles
              ? 'bg-[#F4B400] text-slate-950 hover:bg-[#c58a10]'
              : 'bg-slate-100 text-[#0A2E6E] border border-[#DCE6F5] hover:bg-blue-50'
          }`}
        >
          {canDownloadProtectedFiles ? (
            <Download className="w-4 h-4" />
          ) : (
            <Lock className="w-4 h-4 text-[#F4B400]" />
          )}
          <span>
            {canDownloadProtectedFiles
              ? 'Relatório Financeiro em PDF'
              : 'Solicitar Liberação PDF'}
          </span>
        </button>
      </div>

      {/* Feedback Banner */}
      {actionError && (
        <div className="flex items-center justify-between gap-3 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-xs font-medium">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{actionError}</span>
          </div>
          <button type="button" onClick={() => setActionError(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {actionSuccess && (
        <div className="flex items-center justify-between gap-3 bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-xl text-xs font-medium">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{actionSuccess}</span>
          </div>
          <button type="button" onClick={() => setActionSuccess(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Consolidated Treasury & Contributor Command Panel (Compact 4-Card Neon Strip) */}
      <div className="relative overflow-hidden bg-gradient-to-br from-[#061530] via-[#0A2558] to-[#071A3E] border border-[#1E4A8F] rounded-2xl p-3.5 sm:p-4 space-y-3 shadow-md">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-[#00E5FF] via-[#00F5A0] via-60% to-[#FFD000]"
        />
        {/* Slim Consolidated Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 px-0.5">
          <div className="flex items-center gap-2 min-w-0">
            <UserCheck className="w-4 h-4 text-[#00F5A0] shrink-0" />
            <h2 className="text-xs sm:text-sm font-bold text-white truncate">
              Resumo Consolidado da Caixa — {currentUser?.displayName || currentUserName}
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-semibold text-blue-200/90 tabular-nums">
              Empresas: <strong className="text-[#FFD000]">{formatAOA(stats.enterpriseAnnual)}</strong> ({enterprises.length})
            </span>
            <span
              className={`px-2 py-0.5 rounded-md text-[10.5px] font-bold border ${
                personalSummary.isContributor
                  ? 'bg-emerald-500/15 text-[#00F5A0] border-emerald-400/35'
                  : 'bg-white/10 text-blue-100 border-white/15'
              }`}
            >
              {personalSummary.isContributor ? 'Contribuinte Ativo' : 'Sem contrib. confirmadas'}
            </span>
          </div>
        </div>

        {/* 4 Compact High-Density KPI Cards with Comparative Animated Neon Waves */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* Card 1: Saldo & Fluxo Geral */}
          <div className="bg-white/8 backdrop-blur-xs border border-cyan-400/25 rounded-xl overflow-hidden flex flex-col justify-between hover:border-cyan-300/55 transition-colors">
            <div className="p-3.5 pb-2 space-y-1">
              <div className="flex items-center justify-between text-[11px] font-semibold text-blue-200">
                <span>Saldo Geral da Caixa</span>
                <Landmark className="w-4 h-4 text-[#00E5FF]" />
              </div>
              <p className="text-xl font-extrabold text-white tabular-nums tracking-tight">
                {formatAOA(stats.balance)}
              </p>
              <div className="flex flex-wrap items-center justify-between gap-x-2 text-[10.5px] text-blue-200/85 tabular-nums">
                <span>Pend.: <strong className="text-[#FFD000]">{formatAOA(stats.pendingIn)}</strong></span>
                <span>
                  {stats.loanInterestEarnedAOA > 0
                    ? <>Juros: <strong className="text-[#00F5A0]">+{formatAOA(stats.loanInterestEarnedAOA)}</strong></>
                    : <>Entr.: <strong className="text-[#00F5A0]">{formatAOA(stats.totalIn)}</strong></>}
                </span>
              </div>
            </div>
            <ComparativeWaveSparkline
              series={[
                { label: 'Saldo', values: kpiSparklines.balance, color: '#00E5FF' },
                { label: 'Receitas', values: kpiSparklines.totalIn, color: '#00F5A0' },
                { label: 'Despesas', values: kpiSparklines.totalOut, color: '#FF3D71' },
              ]}
              tone="dark"
              height={72}
              ariaLabel="Comparação do saldo geral: Saldo, Receitas e Despesas"
            />
          </div>

          {/* Card 2: Receitas & Despesas */}
          <div className="bg-white/8 backdrop-blur-xs border border-emerald-400/25 rounded-xl overflow-hidden flex flex-col justify-between hover:border-emerald-300/55 transition-colors">
            <div className="p-3.5 pb-2 space-y-1">
              <div className="flex items-center justify-between text-[11px] font-semibold text-blue-200">
                <span>Receitas & Despesas</span>
                <TrendingUp className="w-4 h-4 text-[#00F5A0]" />
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <p className="text-xl font-extrabold text-[#00F5A0] tabular-nums tracking-tight">
                  {formatAOA(stats.totalIn)}
                </p>
                <span className="text-[10.5px] font-bold text-[#FF3D71] tabular-nums whitespace-nowrap">
                  −{formatAOA(stats.totalOut)}
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-x-2 text-[10.5px] text-blue-200/85 tabular-nums">
                <span>Reais: {formatAOA(stats.operatingInAOA)}</span>
                <span>{formatAOA(stats.eventInTotal)} ev.</span>
              </div>
            </div>
            <ComparativeWaveSparkline
              series={[
                { label: 'Receitas', values: kpiSparklines.totalIn, color: '#00F5A0' },
                { label: 'Despesas', values: kpiSparklines.totalOut, color: '#FF3D71' },
                { label: 'Pendentes', values: kpiSparklines.pendingIn, color: '#FFD000', dashed: true },
              ]}
              tone="dark"
              height={72}
              ariaLabel="Comparação de receitas, despesas e pendentes"
            />
          </div>

          {/* Card 3: Empréstimos & Dívidas */}
          <div className="bg-white/8 backdrop-blur-xs border border-amber-400/25 rounded-xl overflow-hidden flex flex-col justify-between hover:border-amber-300/55 transition-colors">
            <div className="p-3.5 pb-2 space-y-1">
              <div className="flex items-center justify-between text-[11px] font-semibold text-blue-200">
                <span>Empréstimos & Dívidas</span>
                <HandCoins className="w-4 h-4 text-[#FFD000]" />
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <p className="text-xl font-extrabold text-[#00E5FF] tabular-nums tracking-tight">
                  {formatAOA(stats.openLoansReceivableWithInterest)}
                </p>
                <span className="text-[10.5px] font-bold text-[#FFD000] tabular-nums whitespace-nowrap">
                  {stats.openLoansCount} emp.
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-x-2 text-[10.5px] text-blue-200/85 tabular-nums">
                <span>Dívidas: <strong className="text-[#FF3D71]">{formatAOA(stats.openDebtsPayableWithInterest)}</strong></span>
                <span>Cap.: {formatAOA(stats.openLoansReceivable)}</span>
              </div>
            </div>
            <ComparativeWaveSparkline
              series={[
                { label: 'A Receber', values: kpiSparklines.openLoans, color: '#00E5FF' },
                { label: 'Dívidas', values: kpiSparklines.openDebts, color: '#FFD000' },
                { label: 'Outros', values: kpiSparklines.interestAndOthers, color: '#C06CFF', dashed: true },
              ]}
              tone="dark"
              height={72}
              ariaLabel="Comparação de empréstimos a receber, dívidas e outros"
            />
          </div>

          {/* Card 4: Sua Contribuição & Empresas */}
          <div className="bg-white/8 backdrop-blur-xs border border-purple-400/25 rounded-xl overflow-hidden flex flex-col justify-between hover:border-purple-300/55 transition-colors">
            <div className="p-3.5 pb-2 space-y-1">
              <div className="flex items-center justify-between text-[11px] font-semibold text-blue-200">
                <span>Você & Empresas Ativas</span>
                <Building2 className="w-4 h-4 text-[#C06CFF]" />
              </div>
              <p className="text-xl font-extrabold text-[#FFD000] tabular-nums tracking-tight">
                {formatAOA(personalSummary.myConfirmedAOA)}
              </p>
              <div className="flex flex-wrap items-center justify-between gap-x-2 text-[10.5px] text-blue-200/85 tabular-nums">
                <span>{personalSummary.myCount} contrib. pessoal(ais)</span>
                {personalSummary.myOpenDebtAOA + personalSummary.myOpenLoanAOA > 0 ? (
                  <span className="text-[#FF3D71]">
                    Conta: {formatAOA(personalSummary.myOpenDebtAOA + personalSummary.myOpenLoanAOA)}
                  </span>
                ) : (
                  <span>Emp.: <strong className="text-[#C06CFF]">{formatAOA(stats.enterpriseAnnual)}</strong></span>
                )}
              </div>
            </div>
            <ComparativeWaveSparkline
              series={[
                {
                  label: 'Você',
                  values: personalWaveTimeline.points.map((p) => p.values.membro || 0),
                  color: '#00F5A0',
                },
                {
                  label: 'Média Fam.',
                  values: personalWaveTimeline.points.map((p) => p.values.mediaFamilia || 0),
                  color: '#00E5FF',
                  dashed: true,
                },
                { label: 'Empresas', values: kpiSparklines.enterprises, color: '#C06CFF' },
              ]}
              tone="dark"
              height={72}
              ariaLabel="Comparação da sua contribuição face à média da família e empresas"
            />
          </div>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Áreas da Caixa & Empresas"
          className="flex items-center gap-1 p-1 bg-slate-100/90 rounded-xl border border-[#DCE6F5] overflow-x-auto max-w-full"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'contributions'}
            onClick={() => setTab('contributions')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap transition-colors ${
              tab === 'contributions'
                ? 'bg-white text-[#0A2E6E] shadow-xs ring-1 ring-[#DCE6F5]'
                : 'text-slate-600 hover:text-[#0A2E6E] hover:bg-white/60'
            }`}
          >
            <span>Contribuições</span>
            <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold tabular-nums ${tab === 'contributions' ? 'bg-[#DCEEFF] text-[#0A2E6E]' : 'bg-slate-200/80 text-slate-600'}`}>
              {contributions.length}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'expenses'}
            onClick={() => setTab('expenses')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap transition-colors ${
              tab === 'expenses'
                ? 'bg-white text-[#0A2E6E] shadow-xs ring-1 ring-[#DCE6F5]'
                : 'text-slate-600 hover:text-[#0A2E6E] hover:bg-white/60'
            }`}
          >
            <span>Gastos</span>
            <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold tabular-nums ${tab === 'expenses' ? 'bg-[#DCEEFF] text-[#0A2E6E]' : 'bg-slate-200/80 text-slate-600'}`}>
              {expenses.length}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'loans'}
            onClick={() => setTab('loans')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap transition-colors ${
              tab === 'loans'
                ? 'bg-white text-[#0A2E6E] shadow-xs ring-1 ring-[#DCE6F5]'
                : 'text-slate-600 hover:text-[#0A2E6E] hover:bg-white/60'
            }`}
          >
            <span>Empréstimos</span>
            <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold tabular-nums ${tab === 'loans' ? 'bg-[#DCEEFF] text-[#0A2E6E]' : 'bg-slate-200/80 text-slate-600'}`}>
              {loans.length}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'enterprises'}
            onClick={() => setTab('enterprises')}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap transition-colors ${
              tab === 'enterprises'
                ? 'bg-white text-[#0A2E6E] shadow-xs ring-1 ring-[#DCE6F5]'
                : 'text-slate-600 hover:text-[#0A2E6E] hover:bg-white/60'
            }`}
          >
            <span>Empresas</span>
            <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-bold tabular-nums ${tab === 'enterprises' ? 'bg-[#DCEEFF] text-[#0A2E6E]' : 'bg-slate-200/80 text-slate-600'}`}>
              {enterprises.length}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'stats'}
            onClick={() => setTab('stats')}
            className={`px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap transition-colors ${
              tab === 'stats'
                ? 'bg-white text-[#0A2E6E] shadow-xs ring-1 ring-[#DCE6F5]'
                : 'text-slate-600 hover:text-[#0A2E6E] hover:bg-white/60'
            }`}
          >
            Estatísticas
          </button>
          {isSuperAdmin && (
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'access'}
              onClick={() => setTab('access')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg whitespace-nowrap transition-colors ${
                tab === 'access'
                  ? 'bg-white text-[#0A2E6E] shadow-xs ring-1 ring-[#DCE6F5]'
                  : 'text-slate-600 hover:text-[#0A2E6E] hover:bg-white/60'
              }`}
            >
              <span>Acesso</span>
              {revokedCount > 0 && (
                <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 tabular-nums">
                  {revokedCount} rev.
                </span>
              )}
            </button>
          )}
        </div>

        {tab === 'contributions' && canManageTreasury && (
          <button
            type="button"
            onClick={() => setShowContribForm(!showContribForm)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-semibold hover:bg-[#0A2E6E] whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Registar Contribuição</span>
          </button>
        )}

        {tab === 'expenses' && canManageTreasury && (
          <button
            type="button"
            onClick={() => setShowExpenseForm(!showExpenseForm)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-semibold hover:bg-[#0A2E6E] whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Registar Gasto</span>
          </button>
        )}

        {tab === 'loans' && canManageTreasury && (
          <button
            type="button"
            onClick={() => {
              if (!showLoanForm) {
                setLInterestRate(String(defaultInterestRate));
                setLInterestPeriod(defaultInterestPeriod);
              }
              setShowLoanForm(!showLoanForm);
            }}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-semibold hover:bg-[#0A2E6E] whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Novo Empréstimo / Dívida</span>
          </button>
        )}

        {tab === 'enterprises' && canManageTreasury && (
          <button
            type="button"
            onClick={() => setShowEntForm(!showEntForm)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-semibold hover:bg-[#0A2E6E] whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Nova Empresa Familiar</span>
          </button>
        )}
      </div>

      {/* CONTRIBUTIONS TAB */}
      {tab === 'contributions' && (
        <div className="space-y-4">
          {showContribForm && canManageTreasury && (
            <form
              onSubmit={handleAddContribution}
              className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-3 gap-4"
            >
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Selecionar Membro (Opcional)
                </label>
                <select
                  value={cMemberId}
                  onChange={(e) => handleSelectMemberForContrib(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Outro / Escrever manualmente</option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.fullName} ({m.country})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Nome do Contribuinte *
                </label>
                <SmartSuggestInput<FamilyMember | undefined>
                  value={cMemberName}
                  onChange={(val) => {
                    setCMemberName(val);
                    const exact = members.find(
                      (m) => normalizeText(m.fullName) === normalizeText(val)
                    );
                    if (exact) {
                      setCMemberId(exact.id);
                      setCRegion(exact.residesInAngola ? 'Angola' : 'Diaspora');
                      setCCountry(exact.country || (exact.residesInAngola ? 'Angola' : ''));
                    } else {
                      setCMemberId('');
                    }
                  }}
                  options={memberNameOptions}
                  onSelectOption={(opt) => {
                    if (opt.data) {
                      setCMemberId(opt.data.id);
                      setCRegion(opt.data.residesInAngola ? 'Angola' : 'Diaspora');
                      setCCountry(opt.data.country || (opt.data.residesInAngola ? 'Angola' : ''));
                    }
                  }}
                  headerLabel="Membros e contribuintes registados"
                  placeholder="Escreva para filtrar sugestões..."
                  maxLength={FIELD_LIMITS.fullName}
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Categoria
                </label>
                <select
                  value={cCategory}
                  onChange={(e) => setCCategory(e.target.value as ContributionCategory)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="Quota Mensal">Quota Mensal</option>
                  <option value="Fundo Aldeia Tanga">Fundo Aldeia Tanga</option>
                  <option value="Fundo Solidario">Fundo Solidário</option>
                  <option value="Fundo Educacao">Fundo Educação</option>
                  <option value="Empresa Familiar">Empresa Familiar</option>
                  <option value="Doacao Especial">Doação Especial</option>
                  <option value="Receita de Evento">Receita de Evento</option>
                  <option value="Liquidacao Emprestimo">Liquidação de Empréstimo</option>
                  <option value="Emprestimo Recebido">Empréstimo Recebido</option>
                </select>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Valor *
                  </label>
                  <input
                    type="number"
                    min="1"
                    step="any"
                    value={cAmount}
                    onChange={(e) => setCAmount(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Moeda
                  </label>
                  <select
                    value={cCurrency}
                    onChange={(e) => setCCurrency(e.target.value as CurrencyCode)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="AOA">AOA (Kz)</option>
                    <option value="EUR">EUR (€)</option>
                    <option value="USD">USD ($)</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Origem & País
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    value={cRegion}
                    onChange={(e) => setCRegion(e.target.value as 'Angola' | 'Diaspora')}
                    className="px-2 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="Angola">Angola</option>
                    <option value="Diaspora">Diáspora</option>
                  </select>
                  <input
                    type="text"
                    value={cCountry}
                    onChange={(e) => setCCountry(e.target.value)}
                    className="px-2.5 py-2 text-sm border border-slate-300 rounded-lg"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Data
                  </label>
                  <input
                    type="date"
                    value={cDate}
                    onChange={(e) => setCDate(e.target.value)}
                    className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-lg"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Referência
                  </label>
                  <input
                    type="text"
                    value={cRef}
                    onChange={(e) => setCRef(e.target.value)}
                    placeholder="REF-..."
                    className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Origem do Valor Arrecadado *
                </label>
                <input
                  type="text"
                  list="fund-origin-presets"
                  value={cFundOrigin}
                  onChange={(e) => setCFundOrigin(e.target.value)}
                  maxLength={FIELD_LIMITS.fundOrigin}
                  placeholder="Ex: Salário / Rendimento Próprio, Empresa Familiar, Receita de Evento..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  required
                />
                <datalist id="fund-origin-presets">
                  <option value="Quota Pessoal / Rendimento Próprio" />
                  <option value="Empresa Familiar" />
                  <option value="Receita de Evento Familiar" />
                  <option value="Transferência da Diáspora" />
                  <option value="Doação de Membro" />
                  <option value="Reembolso / Caixa Familiar" />
                </datalist>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Associar a Evento (Opcional)
                </label>
                <select
                  value={cEventId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setCEventId(id);
                    if (id && cCategory === 'Quota Mensal') {
                      setCCategory('Receita de Evento');
                      setCFundOrigin('Receita de Evento Familiar');
                    }
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Sem vínculo a evento</option>
                  {events.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.title} ({ev.date})
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-3 flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowContribForm(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 text-xs font-semibold bg-[#155EEF] text-white rounded-lg hover:bg-[#0A2E6E]"
                >
                  {saving ? 'A gravar...' : 'Guardar Contribuição'}
                </button>
              </div>
            </form>
          )}

          {/* Advanced Contributions Filter Bar & Member Breakdown */}
          <div className="bg-white border border-[#DCE6F5] rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-[#0A2E6E]">
                <Filter className="w-4 h-4 text-[#155EEF]" />
                <span>Filtrar Contribuições da Caixa</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setReportMode('summary')}
                    className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
                      reportMode === 'summary'
                        ? 'bg-[#0A2E6E] text-white shadow-xs'
                        : 'text-slate-600 hover:text-[#0A2E6E]'
                    }`}
                  >
                    Resumo (A-Z)
                  </button>
                  <button
                    type="button"
                    onClick={() => setReportMode('detailed')}
                    className={`px-2.5 py-1 rounded-md text-xs font-semibold transition-colors ${
                      reportMode === 'detailed'
                        ? 'bg-[#0A2E6E] text-white shadow-xs'
                        : 'text-slate-600 hover:text-[#0A2E6E]'
                    }`}
                  >
                    Detalhado
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setShowMemberSummaryPanel((v) => !v)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#DCE6F5] bg-[#F8FAFF] text-xs font-semibold text-[#0A2E6E] hover:bg-blue-50"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>
                    {showMemberSummaryPanel ? 'Ocultar Resumo' : `Ver Resumo (${memberReportRows.length})`}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadCsvFile(
                      reportMode === 'summary'
                        ? `Resumo_Caixa_Membros_${new Date().toISOString().slice(0, 10)}.csv`
                        : `Contribuicoes_Caixa_${new Date().toISOString().slice(0, 10)}.csv`,
                      reportMode === 'summary'
                        ? buildTreasurySummaryCsv(memberReportRows, { expenses, loans })
                        : buildContributionsCsv(filteredContributions)
                    )
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-emerald-200 bg-emerald-50 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>{reportMode === 'summary' ? 'CSV Resumo' : 'CSV Detalhado'}</span>
                </button>
                {(cMemberFilterKey !== 'all' ||
                  cSearch ||
                  cCategoryFilter !== 'all' ||
                  cRegionFilter !== 'all' ||
                  cStatusFilter !== 'all' ||
                  cDateFrom ||
                  cDateTo ||
                  contribFilter !== 'all') && (
                  <button
                    type="button"
                    onClick={() => {
                      setContribFilter('all');
                      setCMemberFilterKey('all');
                      setCSearch('');
                      setCCategoryFilter('all');
                      setCRegionFilter('all');
                      setCStatusFilter('all');
                      setCDateFrom('');
                      setCDateTo('');
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-100"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Limpar</span>
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              <SmartSuggestInput
                value={cSearch}
                onChange={setCSearch}
                options={contribSearchOptions}
                icon={<Search className="w-3.5 h-3.5" />}
                headerLabel="Filtrar por membro registado"
                placeholder="Pesquisar membro, origem, ref..."
                inputClassName="py-1.5 text-xs"
              />
              <select
                value={cMemberFilterKey}
                onChange={(e) => setCMemberFilterKey(e.target.value)}
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white font-medium"
              >
                <option value="all">Todos os Membros ({memberSummaries.length})</option>
                {memberSummaries.map((ms) => (
                  <option key={ms.memberKey} value={ms.memberKey}>
                    {ms.displayName} ({formatAOA(ms.confirmedAOA)})
                  </option>
                ))}
              </select>
              <select
                value={cCategoryFilter}
                onChange={(e) => setCCategoryFilter(e.target.value)}
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="all">Todas as Categorias</option>
                <option value="Quota Mensal">Quota Mensal</option>
                <option value="Fundo Aldeia Tanga">Fundo Aldeia Tanga</option>
                <option value="Fundo Solidario">Fundo Solidário</option>
                <option value="Fundo Educacao">Fundo Educação</option>
                <option value="Empresa Familiar">Empresa Familiar</option>
                <option value="Doacao Especial">Doação Especial</option>
                <option value="Receita de Evento">Receita de Evento</option>
                <option value="Liquidacao Emprestimo">Liquidação de Empréstimo</option>
                <option value="Emprestimo Recebido">Empréstimo Recebido</option>
              </select>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={cRegionFilter}
                  onChange={(e) => setCRegionFilter(e.target.value as 'all' | 'Angola' | 'Diaspora')}
                  className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                >
                  <option value="all">Todas Regiões</option>
                  <option value="Angola">Angola</option>
                  <option value="Diaspora">Diáspora</option>
                </select>
                <select
                  value={cStatusFilter}
                  onChange={(e) => setCStatusFilter(e.target.value as 'all' | 'confirmed' | 'pending')}
                  className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                >
                  <option value="all">Todos Estados</option>
                  <option value="confirmed">Confirmado</option>
                  <option value="pending">Pendente</option>
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg border border-slate-200">
                  <button
                    type="button"
                    onClick={() => setContribFilter('all')}
                    className={`px-3 py-1 text-xs font-semibold rounded-md ${
                      contribFilter === 'all' ? 'bg-white text-[#0A2E6E] shadow-sm' : 'text-slate-600'
                    }`}
                  >
                    Todas ({contributions.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setContribFilter('events')}
                    className={`px-3 py-1 text-xs font-semibold rounded-md ${
                      contribFilter === 'events' ? 'bg-white text-[#0A2E6E] shadow-sm' : 'text-slate-600'
                    }`}
                  >
                    De Eventos ({contributions.filter((c) => Boolean(c.eventId)).length})
                  </button>
                </div>
                <div className="flex items-center gap-1.5 text-xs text-slate-600">
                  <span>De:</span>
                  <input
                    type="date"
                    value={cDateFrom}
                    onChange={(e) => setCDateFrom(e.target.value)}
                    className="px-2 py-1 text-xs border border-slate-300 rounded-lg"
                  />
                  <span>Até:</span>
                  <input
                    type="date"
                    value={cDateTo}
                    onChange={(e) => setCDateTo(e.target.value)}
                    className="px-2 py-1 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div className="text-xs font-semibold text-[#0A2E6E] tabular-nums">
                {filteredContributions.length} registo(s) · Confirmado:{' '}
                <span className="text-emerald-700">{formatAOA(filteredContribTotals.confirmed)}</span>
                {filteredContribTotals.pending > 0 && (
                  <span className="text-amber-700">
                    {' '}· Pendente: {formatAOA(filteredContribTotals.pending)}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Individual Member Wave Chart (auto-shown when searching or selecting a member) */}
          {(() => {
            const selectedMemberRow =
              cMemberFilterKey !== 'all'
                ? memberReportRows.find((mr) => mr.memberKey === cMemberFilterKey)
                : null;
            const searchQuery = cSearch.trim();
            let searchMatches: Array<{ memberId?: string; linkedUid?: string; displayName: string; key: string }> = [];

            if (!selectedMemberRow && searchQuery.length >= 2) {
              const normQ = normalizeText(searchQuery);
              const seen = new Set<string>();
              for (const mr of memberReportRows) {
                if (normalizeText(mr.displayName).includes(normQ) && !seen.has(mr.memberKey)) {
                  seen.add(mr.memberKey);
                  searchMatches.push({
                    key: mr.memberKey,
                    memberId: mr.memberId,
                    linkedUid: mr.linkedUid,
                    displayName: mr.displayName,
                  });
                }
              }
              for (const m of members) {
                const mk = normalizeText(m.fullName);
                if (mk.includes(normQ) && !seen.has(mk) && !searchMatches.some((s) => normalizeText(s.displayName) === mk)) {
                  seen.add(mk);
                  searchMatches.push({
                    key: mk,
                    memberId: m.id,
                    linkedUid: m.linkedUid,
                    displayName: m.fullName,
                  });
                }
              }
              searchMatches = searchMatches
                .sort((a, b) => a.displayName.localeCompare(b.displayName, 'pt', { sensitivity: 'base' }))
                .slice(0, 6);
            }

            const activeTarget = selectedMemberRow
              ? {
                  memberId: selectedMemberRow.memberId,
                  linkedUid: selectedMemberRow.linkedUid,
                  displayName: selectedMemberRow.displayName,
                }
              : searchMatches.length > 0
              ? searchMatches[0]
              : null;

            return (
              <>
                {activeTarget && (
                  <div className="space-y-2">
                    {!selectedMemberRow && searchMatches.length > 1 && (
                      <div className="flex flex-wrap items-center gap-1.5 px-1">
                        <span className="text-[11px] font-semibold text-slate-500">
                          Gráfico individual — selecionar membro:
                        </span>
                        {searchMatches.map((match) => (
                          <button
                            key={match.key}
                            type="button"
                            onClick={() => setCMemberFilterKey(match.key)}
                            className="px-2.5 py-1 rounded-full text-[11px] font-semibold border border-[#DCE6F5] bg-white text-[#0A2E6E] hover:bg-blue-50"
                          >
                            {match.displayName}
                          </button>
                        ))}
                      </div>
                    )}
                    <MemberTreasuryWaveCard
                      target={activeTarget}
                      contributions={contributions}
                      loans={loans}
                      events={events}
                      attendancesByEvent={meetingAttendancesByEvent}
                      allMembers={members}
                      onClearSelection={() => {
                        setCMemberFilterKey('all');
                        setCSearch('');
                      }}
                    />
                  </div>
                )}

                {!activeTarget && (
                  <TreasuryComparisonWaveCard
                    contributions={contributions}
                    expenses={expenses}
                    loans={loans}
                    enterprises={enterprises}
                    height={295}
                  />
                )}
              </>
            );
          })()}

          {/* Per-Member Contribution & Meeting Attendance Summary Table (Alphabetical) */}
          {(showMemberSummaryPanel || reportMode === 'summary') && memberReportRows.length > 0 && (
            <div className="bg-white border border-[#DCE6F5] rounded-xl overflow-hidden">
              <div className="px-4 py-3 bg-[#F8FAFF] border-b border-[#DCE6F5] flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-xs sm:text-sm font-bold text-[#0A2E6E]">
                    Resumo por Membro — Ordem Alfabética ({memberReportRows.length})
                  </h3>
                  <p className="text-[11px] text-slate-500">
                    Total contribuído, número de contribuições e assiduidade nas reuniões da família. Clique num membro para filtrar os movimentos detalhados.
                  </p>
                </div>
                {cMemberFilterKey !== 'all' && (
                  <button
                    type="button"
                    onClick={() => setCMemberFilterKey('all')}
                    className="text-xs font-semibold text-[#155EEF] hover:underline"
                  >
                    Ver todos os membros
                  </button>
                )}
              </div>
              <div className={`overflow-x-auto ${reportMode === 'detailed' ? 'max-h-72' : ''}`}>
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                      <th className="py-2.5 px-4">Membro (A-Z)</th>
                      <th className="py-2.5 px-3 text-right">Total Contribuído</th>
                      <th className="py-2.5 px-3 text-right">Confirmado</th>
                      <th className="py-2.5 px-3 text-center">Nº Contrib.</th>
                      <th className="py-2.5 px-3 text-center">Reuniões</th>
                      <th className="py-2.5 px-3 text-center">Assiduidade</th>
                      <th className="py-2.5 px-4">Última Data</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {memberReportRows
                      .filter((mr) => {
                        if (!cSearch.trim()) return true;
                        return normalizeText(mr.displayName).includes(normalizeText(cSearch));
                      })
                      .map((mr) => {
                        const activeRow = cMemberFilterKey === mr.memberKey;
                        return (
                          <tr
                            key={mr.memberKey}
                            onClick={() => {
                              setCMemberFilterKey(activeRow ? 'all' : mr.memberKey);
                              if (reportMode === 'summary' && !activeRow) {
                                setReportMode('detailed');
                              }
                            }}
                            className={`cursor-pointer transition-colors ${
                              activeRow ? 'bg-blue-50/80' : 'hover:bg-slate-50'
                            }`}
                          >
                            <td className="py-2.5 px-4 font-bold text-[#0A2E6E]">
                              {mr.displayName}
                              {mr.treasuryAccessRevoked && (
                                <span className="ml-2 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-semibold">
                                  Revogado
                                </span>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono font-bold text-[#0A2E6E] tabular-nums whitespace-nowrap">
                              {formatAOA(mr.totalContributedAOA)}
                              {mr.pendingAOA > 0 && (
                                <div className="text-[10px] font-normal text-amber-700">
                                  Pend.: {formatAOA(mr.pendingAOA)}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono text-emerald-700 tabular-nums whitespace-nowrap">
                              {formatAOA(mr.confirmedAOA)}
                            </td>
                            <td className="py-2.5 px-3 text-center font-mono tabular-nums font-semibold">
                              {mr.contributionCount}
                            </td>
                            <td className="py-2.5 px-3 text-center font-mono tabular-nums text-slate-700 whitespace-nowrap">
                              {mr.totalMeetings > 0
                                ? `${mr.meetingsAttended} / ${mr.totalMeetings}`
                                : '—'}
                            </td>
                            <td className="py-2.5 px-3 text-center whitespace-nowrap">
                              {mr.totalMeetings > 0 ? (
                                <div className="inline-flex items-center gap-1.5">
                                  <div className="w-12 h-1.5 rounded-full bg-slate-200 overflow-hidden">
                                    <div
                                      className={`h-full rounded-full ${
                                        mr.attendancePct >= 75
                                          ? 'bg-emerald-600'
                                          : mr.attendancePct >= 40
                                          ? 'bg-amber-500'
                                          : 'bg-rose-500'
                                      }`}
                                      style={{ width: `${Math.min(100, mr.attendancePct)}%` }}
                                    />
                                  </div>
                                  <span className="font-mono font-semibold text-slate-700 tabular-nums">
                                    {mr.attendancePct}%
                                  </span>
                                </div>
                              ) : (
                                <span className="text-slate-400">—</span>
                              )}
                            </td>
                            <td className="py-2.5 px-4 font-mono text-slate-500 tabular-nums whitespace-nowrap">
                              {mr.lastContributionDate || '—'}
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Expenses & Loans Summary Cards inside Resumo view */}
          {(showMemberSummaryPanel || reportMode === 'summary') && (expenses.length > 0 || loans.length > 0) && (() => {
            const expSummary = buildExpenseSummaryBreakdown(expenses);
            return (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="bg-white border border-rose-200 rounded-xl overflow-hidden">
                  <div className="px-4 py-3 bg-rose-50/70 border-b border-rose-200 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-xs sm:text-sm font-bold text-rose-900">
                        Resumo de Despesas por Categoria ({expenses.length})
                      </h3>
                      <p className="text-[11px] text-rose-700/90">
                        Pagas: {formatAOA(expSummary.totalPaidAOA)} · Aprov.: {formatAOA(expSummary.totalApprovedAOA)} · Pend.: {formatAOA(expSummary.totalPendingAOA)}
                      </p>
                    </div>
                  </div>
                  {expSummary.byCategory.length === 0 ? (
                    <div className="p-4 text-xs text-slate-500">Sem despesas registadas.</div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                            <th className="py-2 px-4">Categoria</th>
                            <th className="py-2 px-3 text-center">Nº</th>
                            <th className="py-2 px-4 text-right">Total</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {expSummary.byCategory.map((cat) => (
                            <tr key={cat.category} className="hover:bg-slate-50">
                              <td className="py-2 px-4 font-semibold text-slate-800">{cat.category}</td>
                              <td className="py-2 px-3 text-center font-mono tabular-nums">{cat.count}</td>
                              <td className="py-2 px-4 text-right font-mono font-bold text-rose-700 tabular-nums whitespace-nowrap">
                                {formatAOA(cat.totalAOA)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>

                <div className="bg-white border border-amber-200 rounded-xl overflow-hidden">
                  <div className="px-4 py-3 bg-amber-50/70 border-b border-amber-200 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-xs sm:text-sm font-bold text-amber-900">
                        Resumo de Empréstimos & Dívidas ({loans.length})
                      </h3>
                      <p className="text-[11px] text-amber-800/90">
                        A receber: {formatAOA(stats.openLoansReceivableWithInterest)} · Dívidas a pagar: {formatAOA(stats.openDebtsPayableWithInterest)}
                      </p>
                    </div>
                  </div>
                  {loans.length === 0 ? (
                    <div className="p-4 text-xs text-slate-500">Sem empréstimos ou dívidas registados.</div>
                  ) : (
                    <div className="overflow-x-auto max-h-64">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold">
                            <th className="py-2 px-3">Tipo / Parte</th>
                            <th className="py-2 px-2 text-right">Principal</th>
                            <th className="py-2 px-2 text-right">Pago</th>
                            <th className="py-2 px-3 text-right">Saldo c/ Juros</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {loans.map((l) => {
                            const m = loanMetricsById.get(l.id);
                            return (
                              <tr key={l.id} className="hover:bg-slate-50">
                                <td className="py-2 px-3">
                                  <div className="font-semibold text-slate-800">{l.partyName}</div>
                                  <div className="text-[10px] text-slate-500">
                                    {l.loanType === 'emprestimo_concedido' ? 'Empréstimo' : 'Dívida'} ·{' '}
                                    {l.status === 'settled'
                                      ? 'Liquidado'
                                      : l.status === 'partially_paid'
                                      ? 'Parcial'
                                      : 'Em Aberto'}
                                  </div>
                                </td>
                                <td className="py-2 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                                  {formatAOA(l.principalAOA)}
                                </td>
                                <td className="py-2 px-2 text-right font-mono text-emerald-700 tabular-nums whitespace-nowrap">
                                  {formatAOA(l.paidAmountAOA)}
                                </td>
                                <td className="py-2 px-3 text-right font-mono font-bold text-[#0A2E6E] tabular-nums whitespace-nowrap">
                                  {formatAOA(m ? m.remainingWithInterestAOA : l.remainingAmountAOA)}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {reportMode === 'detailed' && (
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4">Data</th>
                    <th className="py-3 px-4">Membro / Origem</th>
                    <th className="py-3 px-4">Região</th>
                    <th className="py-3 px-4">Categoria</th>
                    <th className="py-3 px-4 text-right">Equivalente (Kz)</th>
                    <th className="py-3 px-4">Estado</th>
                    <th className="py-3 px-4 text-right">Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredContributions.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50">
                      <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                        {c.date}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-900">{c.memberName}</div>
                        {c.fundOrigin && (
                          <div className="text-[11px] font-medium text-[#0A2E6E] mt-0.5">
                            Origem: {c.fundOrigin}
                          </div>
                        )}
                        {c.reference && (
                          <div className="text-xs font-normal font-mono text-slate-400">
                            {c.reference}
                          </div>
                        )}
                        {c.eventTitle && (
                          <div className="inline-flex items-center gap-1 mt-1 px-2 py-0.5 rounded bg-blue-50 text-[#155EEF] text-[11px] font-semibold">
                            <Calendar className="w-3 h-3" />
                            <span>Evento: {c.eventTitle}</span>
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600">
                        {c.originRegion} · {c.country}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700">{c.category}</td>
                      <td className="py-3 px-4 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                        {formatAOA(c.amountAOA)}
                        {c.currency !== 'AOA' && (
                          <div className="text-xs font-normal text-slate-500">
                            ({c.amount} {c.currency})
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs">
                        {c.status === 'confirmed' ? (
                          <span className="font-semibold text-emerald-700">Confirmado</span>
                        ) : (
                          <span className="font-semibold text-amber-700">Pendente</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {c.status === 'pending' && canManageTreasury && (
                            <button
                              type="button"
                              onClick={() => void handleConfirmContribution(c)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-50 text-emerald-700 text-xs font-semibold hover:bg-emerald-100"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>Confirmar</span>
                            </button>
                          )}
                          {canManageTreasury && (
                            <>
                              <button
                                type="button"
                                onClick={() => openEditContribModal(c)}
                                title="Editar contribuição (Admin / Mais Velho)"
                                className="p-1.5 rounded-md text-slate-500 hover:text-[#155EEF] hover:bg-blue-50"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setPendingDelete({
                                    kind: 'contribution',
                                    id: c.id,
                                    label: `${c.memberName} (${formatAOA(c.amountAOA)})`,
                                  })
                                }
                                title="Eliminar contribuição (Admin / Mais Velho)"
                                className="p-1.5 rounded-md text-slate-500 hover:text-red-600 hover:bg-red-50"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                          {!canManageTreasury && (
                            <span className="text-xs text-slate-400">—</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {filteredContributions.length === 0 && (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-sm text-slate-500">
                        Ainda não existem contribuições neste filtro.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
          )}
        </div>
      )}

      {/* EXPENSES TAB */}
      {tab === 'expenses' && (
        <div className="space-y-4">
          {showExpenseForm && canManageTreasury && (
            <form
              onSubmit={handleAddExpense}
              className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-3 gap-4"
            >
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Descrição do Gasto *
                </label>
                <input
                  type="text"
                  value={eTitle}
                  onChange={(e) => setETitle(e.target.value)}
                  maxLength={140}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Categoria
                </label>
                <select
                  value={eCategory}
                  onChange={(e) => setECategory(e.target.value as ExpenseCategory)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="Apoio Social">Apoio Social</option>
                  <option value="Saude">Saúde</option>
                  <option value="Educacao">Educação</option>
                  <option value="Infraestrutura Tanga">Infraestrutura Tanga</option>
                  <option value="Eventos Familiares">Eventos Familiares</option>
                  <option value="Administrativo">Administrativo</option>
                  <option value="Concessao Emprestimo">Concessão de Empréstimo</option>
                  <option value="Liquidacao Divida">Liquidação de Dívida</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Valor em Kz (AOA) *
                </label>
                <input
                  type="number"
                  min="1"
                  step="any"
                  value={eAmount}
                  onChange={(e) => setEAmount(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Beneficiário *
                </label>
                <SmartSuggestInput
                  value={eBeneficiary}
                  onChange={setEBeneficiary}
                  options={beneficiaryOptions}
                  headerLabel="Beneficiários e membros registados"
                  placeholder="Escreva para filtrar sugestões..."
                  maxLength={140}
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Data
                </label>
                <input
                  type="date"
                  value={eDate}
                  onChange={(e) => setEDate(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  required
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Observações
                </label>
                <input
                  type="text"
                  value={eNotes}
                  onChange={(e) => setENotes(e.target.value)}
                  maxLength={FIELD_LIMITS.notes}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Associar a Evento (Opcional)
                </label>
                <select
                  value={eEventId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setEEventId(id);
                    if (id && eCategory === 'Apoio Social') {
                      setECategory('Eventos Familiares');
                    }
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Sem vínculo a evento</option>
                  {events.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.title} ({ev.date})
                    </option>
                  ))}
                </select>
              </div>
              <div className="sm:col-span-3 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowExpenseForm(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 rounded-lg hover:bg-slate-100"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 text-xs font-semibold bg-[#155EEF] text-white rounded-lg hover:bg-[#0A2E6E]"
                >
                  {saving ? 'A registar...' : 'Registar Gasto'}
                </button>
              </div>
            </form>
          )}

          {/* Advanced Expenses Filter Bar & Spent Breakdown */}
          <div className="bg-white border border-[#DCE6F5] rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-[#0A2E6E]">
                <Filter className="w-4 h-4 text-[#155EEF]" />
                <span>Filtrar Gastos Realizados</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowExpenseBreakdownPanel((v) => !v)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#DCE6F5] bg-[#F8FAFF] text-xs font-semibold text-[#0A2E6E] hover:bg-blue-50"
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>
                    {showExpenseBreakdownPanel ? 'Ocultar Resumo de Gastos' : 'Ver Resumo de Gastos'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadCsvFile(
                      `Gastos_Caixa_${new Date().toISOString().slice(0, 10)}.csv`,
                      buildExpensesCsv(filteredExpenses)
                    )
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-emerald-200 bg-emerald-50 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  <span>Exportar CSV</span>
                </button>
                {(eSearch ||
                  eCategoryFilter !== 'all' ||
                  eStatusFilter !== 'all' ||
                  eDateFrom ||
                  eDateTo ||
                  expenseFilter !== 'all') && (
                  <button
                    type="button"
                    onClick={() => {
                      setExpenseFilter('all');
                      setESearch('');
                      setECategoryFilter('all');
                      setEStatusFilter('all');
                      setEDateFrom('');
                      setEDateTo('');
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 text-xs font-semibold text-slate-600 hover:bg-slate-100"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Limpar</span>
                  </button>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              <SmartSuggestInput
                value={eSearch}
                onChange={setESearch}
                options={beneficiaryOptions}
                icon={<Search className="w-3.5 h-3.5" />}
                headerLabel="Filtrar por beneficiário registado"
                placeholder="Pesquisar gasto, beneficiário, notas..."
                inputClassName="py-1.5 text-xs"
              />
              <select
                value={eCategoryFilter}
                onChange={(e) => setECategoryFilter(e.target.value)}
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="all">Todas as Categorias</option>
                <option value="Apoio Social">Apoio Social</option>
                <option value="Saude">Saúde</option>
                <option value="Educacao">Educação</option>
                <option value="Infraestrutura Tanga">Infraestrutura Tanga</option>
                <option value="Eventos Familiares">Eventos Familiares</option>
                <option value="Administrativo">Administrativo</option>
                <option value="Concessao Emprestimo">Concessão de Empréstimo</option>
                <option value="Liquidacao Divida">Liquidação de Dívida</option>
              </select>
              <select
                value={eStatusFilter}
                onChange={(e) =>
                  setEStatusFilter(e.target.value as 'all' | 'paid' | 'approved' | 'pending')
                }
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="all">Todos Estados</option>
                <option value="paid">Pago</option>
                <option value="approved">Aprovado</option>
                <option value="pending">Pendente</option>
              </select>
              <div className="flex items-center gap-1.5 text-xs text-slate-600">
                <input
                  type="date"
                  value={eDateFrom}
                  onChange={(e) => setEDateFrom(e.target.value)}
                  className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded-lg"
                  title="Data inicial"
                />
                <input
                  type="date"
                  value={eDateTo}
                  onChange={(e) => setEDateTo(e.target.value)}
                  className="w-full px-2 py-1.5 text-xs border border-slate-300 rounded-lg"
                  title="Data final"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg border border-slate-200">
                <button
                  type="button"
                  onClick={() => setExpenseFilter('all')}
                  className={`px-3 py-1 text-xs font-semibold rounded-md ${
                    expenseFilter === 'all' ? 'bg-white text-[#0A2E6E] shadow-sm' : 'text-slate-600'
                  }`}
                >
                  Todos ({expenses.length})
                </button>
                <button
                  type="button"
                  onClick={() => setExpenseFilter('events')}
                  className={`px-3 py-1 text-xs font-semibold rounded-md ${
                    expenseFilter === 'events' ? 'bg-white text-[#0A2E6E] shadow-sm' : 'text-slate-600'
                  }`}
                >
                  De Eventos ({expenses.filter((ex) => Boolean(ex.eventId)).length})
                </button>
              </div>
              <div className="text-xs font-semibold text-[#0A2E6E] tabular-nums">
                {filteredExpenses.length} gasto(s) · Pagos:{' '}
                <span className="text-emerald-700">{formatAOA(filteredExpenseSummary.totalPaidAOA)}</span>
                {' · '}Aprovados:{' '}
                <span className="text-[#155EEF]">{formatAOA(filteredExpenseSummary.totalApprovedAOA)}</span>
                {filteredExpenseSummary.totalPendingAOA > 0 && (
                  <span className="text-amber-700">
                    {' '}· Pendentes: {formatAOA(filteredExpenseSummary.totalPendingAOA)}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Realized Expenses Summary by Category & Beneficiary */}
          {showExpenseBreakdownPanel && filteredExpenses.length > 0 && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="bg-white border border-[#DCE6F5] rounded-xl p-4 space-y-2.5">
                <h3 className="text-xs font-bold text-[#0A2E6E]">
                  Gastos Realizados por Categoria (Filtro Atual)
                </h3>
                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {filteredExpenseSummary.byCategory.map((row) => (
                    <div
                      key={row.category}
                      onClick={() =>
                        setECategoryFilter(
                          eCategoryFilter === row.category ? 'all' : row.category
                        )
                      }
                      className="flex items-center justify-between text-xs py-1 px-2 rounded-lg hover:bg-slate-50 cursor-pointer"
                    >
                      <span className="font-medium text-slate-700">
                        {row.category} <span className="text-slate-400">({row.count})</span>
                      </span>
                      <span className="font-mono font-bold text-red-700 tabular-nums">
                        {formatAOA(row.totalAOA)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
              <div className="bg-white border border-[#DCE6F5] rounded-xl p-4 space-y-2.5">
                <h3 className="text-xs font-bold text-[#0A2E6E]">
                  Principais Beneficiários & Destinos (Filtro Atual)
                </h3>
                <div className="space-y-1.5 max-h-48 overflow-y-auto">
                  {filteredExpenseSummary.byBeneficiary.slice(0, 10).map((row) => (
                    <div
                      key={row.beneficiary}
                      onClick={() => setESearch(row.beneficiary)}
                      className="flex items-center justify-between text-xs py-1 px-2 rounded-lg hover:bg-slate-50 cursor-pointer"
                    >
                      <span className="font-medium text-slate-700 truncate pr-2">
                        {row.beneficiary} <span className="text-slate-400">({row.count})</span>
                      </span>
                      <span className="font-mono font-bold text-[#0A2E6E] tabular-nums shrink-0">
                        {formatAOA(row.totalAOA)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4">Data</th>
                    <th className="py-3 px-4">Descrição</th>
                    <th className="py-3 px-4">Categoria</th>
                    <th className="py-3 px-4">Beneficiário</th>
                    <th className="py-3 px-4 text-right">Valor (Kz)</th>
                    <th className="py-3 px-4">Estado</th>
                    <th className="py-3 px-4 text-right">Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredExpenses.map((ex) => (
                    <tr key={ex.id} className="hover:bg-slate-50">
                      <td className="py-3 px-4 font-mono text-xs text-slate-600 tabular-nums whitespace-nowrap">
                        {ex.date}
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-900">{ex.title}</div>
                        {ex.notes && <div className="text-xs text-slate-500">{ex.notes}</div>}
                        {ex.eventTitle && (
                          <div className="inline-flex items-center gap-1 mt-1 px-2 py-0.5 rounded bg-amber-50 text-amber-800 text-[11px] font-semibold">
                            <Calendar className="w-3 h-3" />
                            <span>Evento: {ex.eventTitle}</span>
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700">{ex.category}</td>
                      <td className="py-3 px-4 text-xs text-slate-700">{ex.beneficiary}</td>
                      <td className="py-3 px-4 text-right font-mono font-semibold text-slate-900 tabular-nums whitespace-nowrap">
                        {formatAOA(ex.amountAOA)}
                      </td>
                      <td className="py-3 px-4 text-xs font-semibold">
                        {ex.status === 'paid' ? (
                          <span className="text-emerald-700">Pago</span>
                        ) : ex.status === 'approved' ? (
                          <span className="text-[#155EEF]">Aprovado</span>
                        ) : (
                          <span className="text-amber-700">Pendente</span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {ex.status !== 'paid' && canManageTreasury && (
                            <button
                              type="button"
                              onClick={() => void handleMarkExpensePaid(ex)}
                              className="px-2.5 py-1 rounded-md bg-blue-50 text-[#155EEF] text-xs font-semibold hover:bg-blue-100"
                            >
                              Marcar Pago
                            </button>
                          )}
                          {canManageTreasury && (
                            <>
                              <button
                                type="button"
                                onClick={() => openEditExpenseModal(ex)}
                                title="Editar despesa (Admin / Mais Velho)"
                                className="p-1.5 rounded-md text-slate-500 hover:text-[#155EEF] hover:bg-blue-50"
                              >
                                <Edit3 className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setPendingDelete({
                                    kind: 'expense',
                                    id: ex.id,
                                    label: `${ex.title} (${formatAOA(ex.amountAOA)})`,
                                  })
                                }
                                title="Eliminar despesa (Admin / Mais Velho)"
                                className="p-1.5 rounded-md text-slate-500 hover:text-red-600 hover:bg-red-50"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </>
                          )}
                          {!canManageTreasury && (
                            <span className="text-xs text-slate-400">—</span>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {filteredExpenses.length === 0 && (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-sm text-slate-500">
                        Sem gastos registados neste filtro.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* LOANS & DEBTS TAB */}
      {tab === 'loans' && (
        <div className="space-y-4">
          {showLoanForm && canManageTreasury && (
            <form
              onSubmit={handleAddLoan}
              className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-3 gap-4"
            >
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Natureza do Registo *
                </label>
                <select
                  value={lType}
                  onChange={(e) => {
                    const nextType = e.target.value as LoanType;
                    setLType(nextType);
                    setLFundOrigin(
                      nextType === 'emprestimo_concedido'
                        ? 'Caixa Geral da Família'
                        : 'Financiamento Externo / Membro'
                    );
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="emprestimo_concedido">
                    Empréstimo Concedido (Caixa empresta)
                  </option>
                  <option value="divida_contraida">
                    Dívida Contraída (Família deve pagar)
                  </option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Associar Membro (Registo Civil)
                </label>
                <select
                  value={lMemberId}
                  onChange={(e) => handleSelectMemberForLoan(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Outro / Entidade externa</option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.fullName} ({m.country})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  {lType === 'emprestimo_concedido'
                    ? 'Mutuário / Devedor (Quem recebe) *'
                    : 'Credor (A quem se deve) *'}
                </label>
                <SmartSuggestInput<{ memberId?: string; linkedUid?: string } | undefined>
                  value={lPartyName}
                  onChange={setLPartyName}
                  options={loanPartyOptions}
                  onSelectOption={(opt) => {
                    if (opt.data?.memberId) setLMemberId(opt.data.memberId);
                    if (opt.data?.linkedUid) setLDebtorUid(opt.data.linkedUid);
                  }}
                  headerLabel="Membros e nomes registados"
                  placeholder="Nome completo ou entidade"
                  maxLength={140}
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Conta do Devedor (para ver sua dívida)
                </label>
                <select
                  value={lDebtorUid}
                  onChange={(e) => {
                    const uid = e.target.value;
                    setLDebtorUid(uid);
                    const acc = directory.find((u) => u.uid === uid);
                    if (acc && !lPartyName.trim()) {
                      setLPartyName(acc.displayName);
                    }
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Sem vínculo direto a conta</option>
                  {directory
                    .filter((d) => d.status === 'active')
                    .map((d) => (
                      <option key={d.uid} value={d.uid}>
                        {d.displayName} {d.username ? `(@${d.username})` : ''}
                      </option>
                    ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Valor Principal em Kz (AOA) *
                </label>
                <input
                  type="number"
                  min="1"
                  step="any"
                  value={lPrincipal}
                  onChange={(e) => setLPrincipal(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
                  required
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Taxa de Juros (%)
                  </label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.1"
                    value={lInterestRate}
                    onChange={(e) => setLInterestRate(e.target.value)}
                    className="w-full px-2.5 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Período
                  </label>
                  <select
                    value={lInterestPeriod}
                    onChange={(e) =>
                      setLInterestPeriod(e.target.value as LoanInterestPeriod)
                    }
                    className="w-full px-2 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="monthly">Por Mês</option>
                    <option value="annual">Por Ano</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Data do Empréstimo *
                </label>
                <input
                  type="date"
                  value={lDate}
                  onChange={(e) => setLDate(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Data de Vencimento (Opcional)
                </label>
                <input
                  type="date"
                  value={lDueDate}
                  onChange={(e) => setLDueDate(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Origem do Valor *
                </label>
                <input
                  type="text"
                  value={lFundOrigin}
                  onChange={(e) => setLFundOrigin(e.target.value)}
                  maxLength={FIELD_LIMITS.fundOrigin}
                  placeholder="Ex: Caixa Geral da Família, Fundo Solidário..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  required
                />
              </div>

              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Finalidade / Motivo *
                </label>
                <input
                  type="text"
                  value={lPurpose}
                  onChange={(e) => setLPurpose(e.target.value)}
                  maxLength={200}
                  placeholder="Ex: Apoio escolar, logística de cerimónia, capital inicial..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Evento Associado (Opcional)
                </label>
                <select
                  value={lEventId}
                  onChange={(e) => setLEventId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Sem vínculo a evento</option>
                  {events.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.title} ({ev.date})
                    </option>
                  ))}
                </select>
              </div>

              <div className="sm:col-span-3">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Notas / Condições de Pagamento
                </label>
                <input
                  type="text"
                  value={lNotes}
                  onChange={(e) => setLNotes(e.target.value)}
                  maxLength={FIELD_LIMITS.notes}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div className="sm:col-span-3 flex flex-wrap items-center justify-between gap-3 pt-1">
                <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={lPostToTreasury}
                    onChange={(e) => setLPostToTreasury(e.target.checked)}
                    className="rounded border-slate-300 text-[#155EEF]"
                  />
                  <span>
                    {lType === 'emprestimo_concedido'
                      ? 'Registar saída imediata na Caixa da Família (Concessão de Empréstimo)'
                      : 'Registar entrada imediata na Caixa da Família (Empréstimo Recebido)'}
                  </span>
                </label>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setShowLoanForm(false)}
                    className="px-4 py-2 text-xs font-medium text-slate-600 rounded-lg hover:bg-slate-100"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-5 py-2 text-xs font-semibold bg-[#155EEF] text-white rounded-lg hover:bg-[#0A2E6E]"
                  >
                    {saving ? 'A gravar...' : 'Guardar Registo'}
                  </button>
                </div>
              </div>
            </form>
          )}

          {/* Debtors Summary & Accumulated Interest Overview */}
          {stats.debtorsBreakdown.length > 0 && (
            <div className="bg-white border border-[#DCE6F5] rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-[#0A2E6E] flex items-center gap-1.5">
                    <Percent className="w-4 h-4 text-[#155EEF]" />
                    <span>Quadro de Devedores, Total em Empréstimo & Juros Acumulados</span>
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Taxa padrão configurada pelos Mais Velhos / Administrador:{' '}
                    <strong>
                      {formatInterestRateLabel(defaultInterestRate, defaultInterestPeriod)}
                    </strong>
                  </p>
                </div>
                <div className="flex flex-wrap gap-3 text-xs">
                  <div className="px-3 py-1.5 rounded-lg bg-[#F2F6FC] border border-[#DCE6F5]">
                    <span className="text-slate-500">Total Emprestado:</span>{' '}
                    <strong className="font-mono text-[#0A2E6E]">
                      {formatAOA(stats.totalLoansGrantedAOA)}
                    </strong>
                  </div>
                  <div className="px-3 py-1.5 rounded-lg bg-amber-50 border border-amber-200">
                    <span className="text-amber-800">Juros Acumulados:</span>{' '}
                    <strong className="font-mono text-amber-900">
                      +{formatAOA(stats.openLoansAccruedInterestAOA)}
                    </strong>
                  </div>
                  <div className="px-3 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200">
                    <span className="text-emerald-800">Em Aberto c/ Juros:</span>{' '}
                    <strong className="font-mono text-emerald-900">
                      {formatAOA(stats.openLoansReceivableWithInterest)}
                    </strong>
                  </div>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 font-semibold text-slate-600">
                      <th className="py-2.5 px-3">Devedor</th>
                      <th className="py-2.5 px-3">Empréstimo / Liquidação</th>
                      <th className="py-2.5 px-3">Origem do Valor</th>
                      <th className="py-2.5 px-3 text-right">Principal</th>
                      <th className="py-2.5 px-3 text-right">Juros Acum.</th>
                      <th className="py-2.5 px-3 text-right">Liquidado</th>
                      <th className="py-2.5 px-3 text-right">Saldo c/ Juros</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {stats.debtorsBreakdown.map((d) => (
                      <tr key={d.partyName} className="hover:bg-slate-50">
                        <td className="py-2.5 px-3 font-bold text-[#0A2E6E]">
                          {d.partyName}
                          <div className="text-[11px] font-normal text-slate-500">
                            {d.loansCount} registo(s) · {d.openCount} em aberto
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-slate-600">
                          <div>Empréstimo: {d.latestLoanDate}</div>
                          {d.latestSettledDate && (
                            <div className="text-emerald-700 font-medium">
                              Liquidação: {d.latestSettledDate}
                            </div>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-slate-600">
                          {d.origins.length > 0 ? d.origins.join(', ') : 'Caixa da Família'}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                          {formatAOA(d.principalAOA)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-amber-700 tabular-nums">
                          +{formatAOA(d.accruedInterestAOA)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-emerald-700 tabular-nums">
                          {formatAOA(d.paidAOA)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold text-[#0A2E6E] tabular-nums">
                          {formatAOA(d.remainingWithInterestAOA)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Filter Toggle */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg border border-slate-200">
              <button
                type="button"
                onClick={() => setLoanFilter('all')}
                className={`px-3 py-1 text-xs font-semibold rounded-md ${
                  loanFilter === 'all' ? 'bg-white text-[#0A2E6E] shadow-sm' : 'text-slate-600'
                }`}
              >
                Todos ({loans.length})
              </button>
              <button
                type="button"
                onClick={() => setLoanFilter('emprestimo_concedido')}
                className={`px-3 py-1 text-xs font-semibold rounded-md ${
                  loanFilter === 'emprestimo_concedido'
                    ? 'bg-white text-[#0A2E6E] shadow-sm'
                    : 'text-slate-600'
                }`}
              >
                Empréstimos Concedidos (
                {loans.filter((l) => l.loanType === 'emprestimo_concedido').length})
              </button>
              <button
                type="button"
                onClick={() => setLoanFilter('divida_contraida')}
                className={`px-3 py-1 text-xs font-semibold rounded-md ${
                  loanFilter === 'divida_contraida'
                    ? 'bg-white text-[#0A2E6E] shadow-sm'
                    : 'text-slate-600'
                }`}
              >
                Dívidas Contraídas (
                {loans.filter((l) => l.loanType === 'divida_contraida').length})
              </button>
            </div>
          </div>

          <div className="space-y-4">
            {filteredLoans.map((loan) => {
              const metrics =
                loanMetricsById.get(loan.id) ||
                calculateLoanMetrics(loan, defaultInterestRate, defaultInterestPeriod);
              const statusMeta = LOAN_STATUS_META[loan.status];
              const isExpanded = expandedLoanId === loan.id;
              const historyList = settlementsByLoan[loan.id] || [];

              return (
                <div
                  key={loan.id}
                  className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
                >
                  <div className="flex flex-col md:flex-row md:items-start justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`px-2.5 py-0.5 rounded text-[11px] font-bold border ${
                            loan.loanType === 'emprestimo_concedido'
                              ? 'bg-[#DCEEFF] text-[#0A2E6E] border-blue-200'
                              : 'bg-amber-50 text-amber-800 border-amber-200'
                          }`}
                        >
                          {loan.loanType === 'emprestimo_concedido'
                            ? 'Empréstimo Concedido'
                            : 'Dívida Contraída'}
                        </span>
                        <span
                          className={`px-2.5 py-0.5 rounded text-[11px] font-bold border ${statusMeta.badgeClass}`}
                        >
                          {statusMeta.label}
                        </span>
                        <span className="px-2 py-0.5 rounded bg-slate-100 text-[11px] font-semibold text-slate-700">
                          Juro: {formatInterestRateLabel(metrics.ratePercent, metrics.period)}
                        </span>
                        <span className="font-mono text-xs text-slate-500">
                          Data: {loan.date}
                        </span>
                        {loan.dueDate && (
                          <span className="text-xs text-slate-500">
                            · Vencimento: <strong>{loan.dueDate}</strong>
                          </span>
                        )}
                        {loan.settledDate && (
                          <span className="text-xs text-emerald-700 font-semibold">
                            · Liquidação Total: <strong>{loan.settledDate}</strong>
                          </span>
                        )}
                      </div>
                      <h3 className="text-base font-bold text-[#0A2E6E]">{loan.partyName}</h3>
                      <p className="text-sm text-slate-600">{loan.purpose}</p>
                      {loan.fundOrigin && (
                        <p className="text-xs text-slate-600">
                          Origem do Valor: <strong>{loan.fundOrigin}</strong>
                        </p>
                      )}
                      {loan.notes && (
                        <p className="text-xs text-slate-500 italic">{loan.notes}</p>
                      )}
                      {loan.eventTitle && (
                        <div className="inline-flex items-center gap-1 mt-1 px-2 py-0.5 rounded bg-blue-50 text-[#155EEF] text-[11px] font-semibold">
                          <Calendar className="w-3 h-3" />
                          <span>Evento: {loan.eventTitle}</span>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {canManageTreasury && loan.status !== 'settled' && (
                        <button
                          type="button"
                          onClick={() => openSettlementModal(loan)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-semibold hover:bg-[#0A2E6E]"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>Registar Liquidação</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => handleToggleLoanHistory(loan.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 text-slate-700 text-xs font-semibold hover:bg-slate-50"
                      >
                        <History className="w-3.5 h-3.5" />
                        <span>Histórico</span>
                        {isExpanded ? (
                          <ChevronUp className="w-3.5 h-3.5" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5" />
                        )}
                      </button>
                      {canManageTreasury && (
                        <>
                          <button
                            type="button"
                            onClick={() => openEditLoanModal(loan)}
                            title="Editar empréstimo/dívida (Admin / Mais Velho)"
                            className="p-2 rounded-lg border border-slate-200 text-slate-600 hover:text-[#155EEF] hover:bg-blue-50"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setPendingDelete({
                                kind: 'loan',
                                id: loan.id,
                                label: `${loan.partyName} (${formatAOA(loan.principalAOA)})`,
                              })
                            }
                            title="Eliminar empréstimo/dívida (Admin / Mais Velho)"
                            className="p-2 rounded-lg border border-slate-200 text-slate-600 hover:text-red-600 hover:bg-red-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Progress & Numbers (with Accumulated Interest) */}
                  <div className="space-y-2 pt-2 border-t border-slate-100">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                      <div>
                        <span className="text-slate-500 block">Valor Principal</span>
                        <span className="font-mono font-bold text-slate-900 tabular-nums">
                          {formatAOA(loan.principalAOA)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">
                          Juros Acum. (+{metrics.accumulatedInterestRatePct}% · {metrics.elapsedDays}d)
                        </span>
                        <span className="font-mono font-bold text-amber-700 tabular-nums">
                          +{formatAOA(metrics.accumulatedInterestAOA)}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block">Total Liquidado</span>
                        <span className="font-mono font-bold text-emerald-700 tabular-nums">
                          {formatAOA(loan.paidAmountAOA)} ({metrics.settlementProgressPct}%)
                        </span>
                      </div>
                      <div className="sm:text-right">
                        <span className="text-slate-500 block">Saldo c/ Juros</span>
                        <span className="font-mono font-bold text-[#0A2E6E] tabular-nums">
                          {formatAOA(metrics.remainingWithInterestAOA)}
                        </span>
                      </div>
                    </div>
                    <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${
                          loan.status === 'settled' ? 'bg-emerald-600' : 'bg-[#155EEF]'
                        }`}
                        style={{ width: `${metrics.settlementProgressPct}%` }}
                      />
                    </div>
                  </div>

                  {/* Expanded Settlements History */}
                  {isExpanded && (
                    <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-2">
                      <div className="text-xs font-bold text-[#0A2E6E]">
                        Histórico de Liquidações
                      </div>
                      {loadingSettlementsFor === loan.id ? (
                        <p className="text-xs text-slate-500">A carregar movimentos...</p>
                      ) : historyList.length === 0 ? (
                        <p className="text-xs text-slate-500">
                          Ainda não foram registadas liquidações para este item.
                        </p>
                      ) : (
                        <div className="divide-y divide-slate-200">
                          {historyList.map((st) => (
                            <div
                              key={st.id}
                              className="py-2 flex flex-wrap items-center justify-between gap-2 text-xs"
                            >
                              <div>
                                <span className="font-mono text-slate-600">{st.date}</span>
                                <span className="mx-1.5 text-slate-300">·</span>
                                <span className="font-semibold text-slate-800">
                                  {st.paymentMethod}
                                </span>
                                <span className="mx-1.5 text-slate-300">·</span>
                                <span className="text-slate-500">
                                  por {st.recordedByName}
                                </span>
                                {st.fundOrigin && (
                                  <span className="ml-2 text-slate-600">
                                    · Origem: <strong>{st.fundOrigin}</strong>
                                  </span>
                                )}
                                {typeof st.interestPortionAOA === 'number' &&
                                  st.interestPortionAOA > 0 && (
                                    <span className="ml-2 text-amber-700 font-medium">
                                      (Juros: {formatAOA(st.interestPortionAOA)})
                                    </span>
                                  )}
                                {st.treasuryPosted && (
                                  <span className="ml-2 px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-semibold">
                                    Lançado na Caixa
                                  </span>
                                )}
                                {st.notes && (
                                  <div className="text-slate-500 mt-0.5">{st.notes}</div>
                                )}
                              </div>
                              <div className="flex items-center gap-2">
                                <div className="font-mono font-bold text-emerald-700 tabular-nums">
                                  +{formatAOA(st.amountAOA)}
                                </div>
                                {canManageTreasury && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() => openEditSettlementModal(loan, st)}
                                      title="Editar liquidação (Admin / Mais Velho)"
                                      className="p-1 rounded text-slate-500 hover:text-[#155EEF] hover:bg-blue-50"
                                    >
                                      <Edit3 className="w-3.5 h-3.5" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setPendingDelete({
                                          kind: 'settlement',
                                          id: st.id,
                                          label: `${st.date} (${formatAOA(st.amountAOA)})`,
                                          parentLoan: loan,
                                        })
                                      }
                                      title="Eliminar liquidação (Admin / Mais Velho)"
                                      className="p-1 rounded text-slate-500 hover:text-red-600 hover:bg-red-50"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </>
                                )}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            {filteredLoans.length === 0 && (
              <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
                Nenhum empréstimo ou dívida registado neste filtro.
              </div>
            )}
          </div>
        </div>
      )}

      {/* ENTERPRISES TAB */}
      {tab === 'enterprises' && (
        <div className="space-y-4">
          {showEntForm && canManageTreasury && (
            <form
              onSubmit={handleAddEnterprise}
              className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-3 gap-4"
            >
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Nome da Empresa / Projeto *
                </label>
                <input
                  type="text"
                  value={entName}
                  onChange={(e) => setEntName(e.target.value)}
                  maxLength={140}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Setor de Atividade
                </label>
                <input
                  type="text"
                  value={entSector}
                  onChange={(e) => setEntSector(e.target.value)}
                  placeholder="Ex: Agricultura, Logística"
                  maxLength={80}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Gestor Responsável *
                </label>
                <SmartSuggestInput
                  value={entManager}
                  onChange={setEntManager}
                  options={enterpriseManagerOptions}
                  headerLabel="Membros e gestores registados"
                  placeholder="Escreva para filtrar sugestões..."
                  maxLength={120}
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Localização *
                </label>
                <input
                  type="text"
                  value={entLocation}
                  onChange={(e) => setEntLocation(e.target.value)}
                  maxLength={120}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Âmbito
                </label>
                <select
                  value={entInAngola ? 'angola' : 'diaspora'}
                  onChange={(e) => setEntInAngola(e.target.value === 'angola')}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="angola">Em Angola</option>
                  <option value="diaspora">Diáspora / Internacional</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Contribuição Anual à Caixa (Kz)
                </label>
                <input
                  type="number"
                  min="0"
                  value={entAnnual}
                  onChange={(e) => setEntAnnual(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
                  required
                />
              </div>
              <div className="sm:col-span-3">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Descrição
                </label>
                <input
                  type="text"
                  value={entDesc}
                  onChange={(e) => setEntDesc(e.target.value)}
                  maxLength={500}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="sm:col-span-3 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowEntForm(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 rounded-lg hover:bg-slate-100"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 text-xs font-semibold bg-[#155EEF] text-white rounded-lg hover:bg-[#0A2E6E]"
                >
                  {saving ? 'A gravar...' : 'Guardar Empresa'}
                </button>
              </div>
            </form>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {enterprises.map((ent) => (
              <div key={ent.id} className="bg-white border border-slate-200 rounded-xl p-5 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="font-bold text-[#0A2E6E]">{ent.name}</h3>
                    <p className="text-xs text-slate-500">
                      <span>{ent.sector}</span>
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      <span>{ent.location}</span>
                    </p>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-xs font-semibold text-emerald-700">
                      {ent.status === 'active'
                        ? 'Ativa'
                        : ent.status === 'planning'
                        ? 'Em Planeamento'
                        : 'Pausada'}
                    </span>
                    {canManageTreasury && (
                      <>
                        <button
                          type="button"
                          onClick={() => openEditEnterpriseModal(ent)}
                          title="Editar empresa (Admin / Mais Velho)"
                          className="p-1 rounded text-slate-500 hover:text-[#155EEF] hover:bg-blue-50"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            setPendingDelete({
                              kind: 'enterprise',
                              id: ent.id,
                              label: ent.name,
                            })
                          }
                          title="Eliminar empresa (Admin / Mais Velho)"
                          className="p-1 rounded text-slate-500 hover:text-red-600 hover:bg-red-50"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
                {ent.description && (
                  <p className="text-sm text-slate-600 leading-relaxed">{ent.description}</p>
                )}
                <div className="pt-3 border-t border-slate-100 flex items-center justify-between text-xs">
                  <span className="text-slate-600">
                    Gestor: <strong>{ent.managerName}</strong>
                  </span>
                  <span className="font-mono font-bold text-[#155EEF] tabular-nums">
                    {formatAOA(ent.annualContributionAOA)}/ano
                  </span>
                </div>
              </div>
            ))}
            {enterprises.length === 0 && (
              <div className="md:col-span-2 bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
                Nenhuma empresa ou cooperativa familiar registada ainda.
              </div>
            )}
          </div>
        </div>
      )}

      {/* STATISTICS TAB */}
      {tab === 'stats' && (
        <div className="space-y-6">
          <TreasuryComparisonWaveCard
            contributions={contributions}
            expenses={expenses}
            loans={loans}
            enterprises={enterprises}
            title="Gráficos Ondulados de Comparação da Caixa"
            subtitle="Receitas (contribuições), despesas, empréstimos concedidos e dívidas/empresas ao longo dos meses."
            height={340}
          />
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
              <h3 className="text-base font-bold text-[#0A2E6E]">
                Origem das Contribuições: Angola vs. Diáspora
              </h3>
              <div className="space-y-4">
                <div>
                  <div className="flex justify-between text-xs font-semibold mb-1.5">
                    <span className="text-slate-700">Residentes em Angola</span>
                    <span className="font-mono tabular-nums text-[#155EEF]">
                      {formatAOA(stats.angolaIn)}
                    </span>
                  </div>
                  <div className="w-full h-3 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#155EEF] rounded-full"
                      style={{ width: `${Math.round((stats.angolaIn / maxRegion) * 100)}%` }}
                    />
                  </div>
                </div>

                <div>
                  <div className="flex justify-between text-xs font-semibold mb-1.5">
                    <span className="text-slate-700">Comunidade na Diáspora</span>
                    <span className="font-mono tabular-nums text-[#F4B400]">
                      {formatAOA(stats.diasporaIn)}
                    </span>
                  </div>
                  <div className="w-full h-3 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#F4B400] rounded-full"
                      style={{ width: `${Math.round((stats.diasporaIn / maxRegion) * 100)}%` }}
                    />
                  </div>
                </div>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
              <h3 className="text-base font-bold text-[#0A2E6E]">
                Distribuição dos Gastos por Categoria
              </h3>
              <div className="space-y-3">
                {Object.entries(stats.byExpenseCategory).length === 0 ? (
                  <p className="text-xs text-slate-500">Sem gastos registados para estatística.</p>
                ) : (
                  Object.entries(stats.byExpenseCategory).map(([cat, val]) => (
                    <div key={cat}>
                      <div className="flex justify-between text-xs font-semibold mb-1">
                        <span className="text-slate-700">{cat}</span>
                        <span className="font-mono tabular-nums text-slate-900">
                          {formatAOA(val)}
                        </span>
                      </div>
                      <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden">
                        <div
                          className="h-full bg-[#0A2E6E] rounded-full"
                          style={{ width: `${Math.round((val / maxCategorySpend) * 100)}%` }}
                        />
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          {/* Fund Origins Breakdown */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h3 className="text-base font-bold text-[#0A2E6E]">
              Origens dos Valores Arrecadados na Caixa
            </h3>
            {stats.byFundOrigin.length === 0 ? (
              <p className="text-xs text-slate-500">
                Ainda não existem contribuições confirmadas para detalhar origens.
              </p>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {stats.byFundOrigin.map((item) => (
                  <div
                    key={item.origin}
                    className="p-3.5 rounded-xl bg-[#F8FAFF] border border-[#DCE6F5] flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-[#0A2E6E] truncate">
                        {item.origin}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        {item.count} lançamento(s)
                      </div>
                    </div>
                    <span className="font-mono text-xs font-bold text-emerald-700 whitespace-nowrap">
                      {formatAOA(item.totalAOA)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Event Financial Summary Table */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-bold text-[#0A2E6E]">
                Resumo Financeiro por Evento na Caixa
              </h3>
              <span className="text-xs text-slate-500">
                Saldo dos Eventos:{' '}
                <strong className="font-mono text-[#0A2E6E]">
                  {formatAOA(stats.eventInTotal - stats.eventOutTotal)}
                </strong>
              </span>
            </div>

            {stats.eventBreakdown.length === 0 ? (
              <p className="text-xs text-slate-500">
                Ainda não existem contribuições ou gastos associados a eventos.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                      <th className="py-2.5 px-3">Evento</th>
                      <th className="py-2.5 px-3 text-right">Movimentos</th>
                      <th className="py-2.5 px-3 text-right">Entradas Confirmadas</th>
                      <th className="py-2.5 px-3 text-right">Despesas</th>
                      <th className="py-2.5 px-3 text-right">Saldo Líquido</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {stats.eventBreakdown.map((ev) => {
                      const net = ev.revenueAOA - ev.expenseAOA;
                      return (
                        <tr key={ev.eventId}>
                          <td className="py-2.5 px-3 font-semibold text-slate-800">{ev.title}</td>
                          <td className="py-2.5 px-3 text-right font-mono text-xs text-slate-500">
                            {ev.count}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono text-emerald-700 tabular-nums">
                            {formatAOA(ev.revenueAOA)}
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono text-red-600 tabular-nums">
                            {formatAOA(ev.expenseAOA)}
                          </td>
                          <td
                            className={`py-2.5 px-3 text-right font-mono font-bold tabular-nums ${
                              net >= 0 ? 'text-[#0A2E6E]' : 'text-red-700'
                            }`}
                          >
                            {formatAOA(net)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Monthly Cash Flow Table */}
          <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
            <h3 className="text-base font-bold text-[#0A2E6E]">
              Fluxo Mensal da Caixa (Entradas Confirmadas vs. Gastos)
            </h3>
            {monthlyCashflow.length === 0 ? (
              <p className="text-xs text-slate-500">
                Sem movimentos financeiros com data válida para consolidar por mês.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                      <th className="py-2.5 px-3">Mês</th>
                      <th className="py-2.5 px-3 text-right">Movimentos</th>
                      <th className="py-2.5 px-3 text-right">Entradas Confirmadas</th>
                      <th className="py-2.5 px-3 text-right">Despesas</th>
                      <th className="py-2.5 px-3 text-right">Saldo do Mês</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {monthlyCashflow.map((m) => (
                      <tr key={m.monthKey}>
                        <td className="py-2.5 px-3 font-mono font-semibold text-[#0A2E6E]">
                          {m.monthKey}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-xs text-slate-500 tabular-nums">
                          {m.movementsCount}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-emerald-700 tabular-nums">
                          {formatAOA(m.confirmedInAOA)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono text-red-600 tabular-nums">
                          {formatAOA(m.effectiveOutAOA)}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right font-mono font-bold tabular-nums ${
                            m.netAOA >= 0 ? 'text-[#0A2E6E]' : 'text-red-700'
                          }`}
                        >
                          {formatAOA(m.netAOA)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* SUPER ADMIN TREASURY ACCESS CONTROL TAB */}
      {tab === 'access' && isSuperAdmin && (
        <div className="space-y-4">
          <div className="bg-white border border-[#DCE6F5] rounded-xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-[#0A2E6E]">
                  Controlo de Visualização da Caixa por Membro Contribuinte
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  O Administrador Geral pode revogar ou restaurar o acesso de membros aos saldos, dívidas e despesas gerais quando deixam de contribuir.
                </p>
              </div>
              <span className="px-3 py-1 rounded-lg bg-amber-50 border border-amber-200 text-xs font-bold text-amber-800 whitespace-nowrap">
                {revokedCount} revogado(s)
              </span>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={accessSearch}
                  onChange={(e) => setAccessSearch(e.target.value)}
                  placeholder="Pesquisar membro por nome ou aldeia..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                />
              </div>
              <div className="inline-flex items-center p-0.5 bg-slate-100 rounded-lg border border-slate-200">
                {(
                  [
                    { key: 'all', label: 'Todos' },
                    { key: 'active', label: 'Com Acesso' },
                    { key: 'revoked', label: 'Revogados' },
                    { key: 'non_contributors', label: 'Sem Contribuições' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => setAccessFilter(item.key)}
                    className={`px-3 py-1 text-xs font-semibold rounded-md ${
                      accessFilter === item.key
                        ? 'bg-white text-[#0A2E6E] shadow-sm'
                        : 'text-slate-600'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <th className="py-3 px-4">Membro</th>
                    <th className="py-3 px-3">Papel</th>
                    <th className="py-3 px-3 text-right">Já Contribuiu</th>
                    <th className="py-3 px-3">Última Contribuição</th>
                    <th className="py-3 px-3">Estado Visualização</th>
                    <th className="py-3 px-4 text-right">Ação Admin</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {accessControlRows.map(({ entry, confirmedAOA, count, lastDate, revoked }) => {
                    const isSelfOrAdmin = entry.role === 'super_admin' || entry.uid === currentUid;
                    return (
                      <tr key={entry.uid} className="hover:bg-slate-50">
                        <td className="py-3 px-4">
                          <div className="font-bold text-[#0A2E6E]">{entry.displayName}</div>
                          <div className="text-[11px] text-slate-500">
                            {entry.village}
                            {entry.username ? ` · @${entry.username}` : ''}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-slate-600">{entry.role}</td>
                        <td className="py-3 px-3 text-right font-mono font-semibold tabular-nums">
                          <span className={confirmedAOA > 0 ? 'text-emerald-700' : 'text-slate-400'}>
                            {formatAOA(confirmedAOA)}
                          </span>
                          <span className="block text-[10px] text-slate-400">{count} reg.</span>
                        </td>
                        <td className="py-3 px-3 font-mono text-slate-600 tabular-nums">
                          {lastDate || 'Sem registo'}
                        </td>
                        <td className="py-3 px-3">
                          {isSelfOrAdmin ? (
                            <span className="font-semibold text-[#155EEF]">Administrador Geral</span>
                          ) : revoked ? (
                            <span className="font-bold text-red-700">Revogada</span>
                          ) : (
                            <span className="font-semibold text-emerald-700">Autorizada</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right">
                          {isSelfOrAdmin ? (
                            <span className="text-slate-400">Protegido</span>
                          ) : revoked ? (
                            <button
                              type="button"
                              disabled={togglingAccessUid === entry.uid}
                              onClick={() => void handleToggleTreasuryAccess(entry, false)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold hover:bg-emerald-100 disabled:opacity-50"
                            >
                              <UserCheck className="w-3.5 h-3.5" />
                              <span>Restaurar Acesso</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={togglingAccessUid === entry.uid}
                              onClick={() => void handleToggleTreasuryAccess(entry, true)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-red-50 text-red-700 border border-red-200 font-semibold hover:bg-red-100 disabled:opacity-50"
                            >
                              <UserX className="w-3.5 h-3.5" />
                              <span>Revogar Visualização</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                  {accessControlRows.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-500">
                        Nenhum membro encontrado neste filtro.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* SETTLEMENT MODAL */}
      {settlingLoan && (() => {
        const settlingMetrics = calculateLoanMetrics(
          settlingLoan,
          defaultInterestRate,
          defaultInterestPeriod,
          sDate
        );
        const maxSettlementAllowed = Math.max(
          settlingLoan.remainingAmountAOA,
          settlingMetrics.remainingWithInterestAOA
        );
        return (
          <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
            <div className="bg-white rounded-2xl border border-slate-200 max-w-lg w-full p-6 space-y-4 shadow-xl my-8">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <h3 className="text-lg font-bold text-[#0A2E6E]">
                    Registar Liquidação
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {settlingLoan.loanType === 'emprestimo_concedido'
                      ? 'Recebimento de empréstimo concedido'
                      : 'Pagamento de dívida contraída'}{' '}
                    · <strong>{settlingLoan.partyName}</strong>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSettlingLoan(null)}
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="bg-[#F8FAFF] border border-[#DCE6F5] rounded-xl p-3.5 space-y-1.5 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-600">Principal em aberto:</span>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    {formatAOA(settlingLoan.remainingAmountAOA)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">
                    Juros acumulados ({formatInterestRateLabel(settlingMetrics.ratePercent, settlingMetrics.period)} · {settlingMetrics.elapsedDays} dias):
                  </span>
                  <span className="font-mono font-semibold text-amber-700 tabular-nums">
                    +{formatAOA(settlingMetrics.accumulatedInterestAOA)}
                  </span>
                </div>
                <div className="flex justify-between pt-1.5 border-t border-[#DCE6F5]">
                  <span className="font-bold text-[#0A2E6E]">Total em aberto c/ juros:</span>
                  <span className="font-mono font-bold text-[#0A2E6E] text-sm tabular-nums">
                    {formatAOA(settlingMetrics.remainingWithInterestAOA)}
                  </span>
                </div>
              </div>

              {settlementError && (
                <div className="bg-red-50 border border-red-200 text-red-700 text-xs px-3 py-2 rounded-lg">
                  {settlementError}
                </div>
              )}

              <form onSubmit={handleRecordSettlement} className="space-y-4">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-semibold text-slate-700">
                      Valor a Liquidar (AOA) *
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setSAmount(String(settlingMetrics.remainingWithInterestAOA))
                      }
                      className="text-[11px] font-semibold text-[#155EEF] hover:underline"
                    >
                      Liquidar Totalidade c/ Juros
                    </button>
                  </div>
                  <input
                    type="number"
                    min="1"
                    max={maxSettlementAllowed}
                    step="any"
                    value={sAmount}
                    onChange={(e) => setSAmount(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
                    required
                  />
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Data de Liquidação *
                    </label>
                    <input
                      type="date"
                      value={sDate}
                      onChange={(e) => setSDate(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Meio de Pagamento
                    </label>
                    <select
                      value={sMethod}
                      onChange={(e) => setSMethod(e.target.value as LoanPaymentMethod)}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="Dinheiro">Dinheiro</option>
                      <option value="Transferencia">Transferência Bancária</option>
                      <option value="Multicaixa">Multicaixa / Express</option>
                      <option value="Outro">Outro</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Origem do Valor da Liquidação *
                  </label>
                  <input
                    type="text"
                    value={sFundOrigin}
                    onChange={(e) => setSFundOrigin(e.target.value)}
                    maxLength={FIELD_LIMITS.fundOrigin}
                    placeholder="Ex: Rendimento Próprio, Transferência, Caixa Geral..."
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Observações
                  </label>
                  <input
                    type="text"
                    value={sNotes}
                    onChange={(e) => setSNotes(e.target.value)}
                    maxLength={300}
                    placeholder="Comprovativo ou detalhe da parcela..."
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>

                <label className="flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={sPostToTreasury}
                    onChange={(e) => setSPostToTreasury(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-[#155EEF]"
                  />
                  <span>
                    {settlingLoan.loanType === 'emprestimo_concedido'
                      ? 'Lançar automaticamente na Caixa como entrada (Liquidação de Empréstimo)'
                      : 'Lançar automaticamente na Caixa como saída paga (Liquidação de Dívida)'}
                  </span>
                </label>

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setSettlingLoan(null)}
                    className="px-4 py-2 text-xs font-medium text-slate-600 rounded-lg hover:bg-slate-100"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={saving}
                    className="px-5 py-2 text-xs font-semibold bg-[#155EEF] text-white rounded-lg hover:bg-[#0A2E6E]"
                  >
                    {saving ? 'A liquidar...' : 'Confirmar Liquidação'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      {/* ADMIN / ELDER EDIT CONTRIBUTION MODAL */}
      {canManageTreasury && editingContrib && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-lg w-full p-6 space-y-4 shadow-xl my-6">
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-lg font-bold text-[#0A2E6E]">Editar Contribuição</h3>
              <button
                type="button"
                onClick={() => setEditingContrib(null)}
                className="p-1 rounded-lg text-slate-400 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveEditContrib} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Contribuinte *</label>
                <SmartSuggestInput<FamilyMember | undefined>
                  value={ecMemberName}
                  onChange={setEcMemberName}
                  options={memberNameOptions}
                  headerLabel="Membros e contribuintes registados"
                  maxLength={FIELD_LIMITS.fullName}
                  required
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Categoria</label>
                  <select
                    value={ecCategory}
                    onChange={(e) => setEcCategory(e.target.value as ContributionCategory)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="Quota Mensal">Quota Mensal</option>
                    <option value="Fundo Aldeia Tanga">Fundo Aldeia Tanga</option>
                    <option value="Fundo Solidario">Fundo Solidário</option>
                    <option value="Fundo Educacao">Fundo Educação</option>
                    <option value="Empresa Familiar">Empresa Familiar</option>
                    <option value="Doacao Especial">Doação Especial</option>
                    <option value="Receita de Evento">Receita de Evento</option>
                    <option value="Liquidacao Emprestimo">Liquidação de Empréstimo</option>
                    <option value="Emprestimo Recebido">Empréstimo Recebido</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Estado</label>
                  <select
                    value={ecStatus}
                    onChange={(e) => setEcStatus(e.target.value as 'confirmed' | 'pending')}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="confirmed">Confirmado</option>
                    <option value="pending">Pendente</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Valor *</label>
                  <input
                    type="number"
                    min="1"
                    step="any"
                    value={ecAmount}
                    onChange={(e) => setEcAmount(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Moeda</label>
                  <select
                    value={ecCurrency}
                    onChange={(e) => setEcCurrency(e.target.value as CurrencyCode)}
                    className="w-full px-2 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="AOA">AOA</option>
                    <option value="EUR">EUR</option>
                    <option value="USD">USD</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Data *</label>
                  <input
                    type="date"
                    value={ecDate}
                    onChange={(e) => setEcDate(e.target.value)}
                    className="w-full px-2 py-2 text-sm border border-slate-300 rounded-lg"
                    required
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Região</label>
                  <select
                    value={ecRegion}
                    onChange={(e) => setEcRegion(e.target.value as 'Angola' | 'Diaspora')}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="Angola">Angola</option>
                    <option value="Diaspora">Diáspora</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">País</label>
                  <input
                    type="text"
                    value={ecCountry}
                    onChange={(e) => setEcCountry(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Origem</label>
                  <input
                    type="text"
                    value={ecFundOrigin}
                    onChange={(e) => setEcFundOrigin(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Referência</label>
                  <input
                    type="text"
                    value={ecRef}
                    onChange={(e) => setEcRef(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Evento Associado</label>
                <select
                  value={ecEventId}
                  onChange={(e) => setEcEventId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Sem vínculo a evento</option>
                  {events.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.title} ({ev.date})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Notas</label>
                <input
                  type="text"
                  value={ecNotes}
                  onChange={(e) => setEcNotes(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingContrib(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 rounded-lg hover:bg-slate-100"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 text-xs font-semibold bg-[#155EEF] text-white rounded-lg hover:bg-[#0A2E6E]"
                >
                  {saving ? 'A guardar...' : 'Guardar Alterações'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ADMIN / ELDER EDIT EXPENSE MODAL */}
      {canManageTreasury && editingExpense && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-lg w-full p-6 space-y-4 shadow-xl my-6">
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-lg font-bold text-[#0A2E6E]">Editar Gasto / Despesa</h3>
              <button
                type="button"
                onClick={() => setEditingExpense(null)}
                className="p-1 rounded-lg text-slate-400 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveEditExpense} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Descrição *</label>
                <input
                  type="text"
                  value={eeTitle}
                  onChange={(e) => setEeTitle(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  required
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Categoria</label>
                  <select
                    value={eeCategory}
                    onChange={(e) => setEeCategory(e.target.value as ExpenseCategory)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="Apoio Social">Apoio Social</option>
                    <option value="Saude">Saúde</option>
                    <option value="Educacao">Educação</option>
                    <option value="Infraestrutura Tanga">Infraestrutura Tanga</option>
                    <option value="Eventos Familiares">Eventos Familiares</option>
                    <option value="Administrativo">Administrativo</option>
                    <option value="Concessao Emprestimo">Concessão de Empréstimo</option>
                    <option value="Liquidacao Divida">Liquidação de Dívida</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Estado</label>
                  <select
                    value={eeStatus}
                    onChange={(e) => setEeStatus(e.target.value as 'approved' | 'paid' | 'pending')}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="approved">Aprovado</option>
                    <option value="paid">Pago</option>
                    <option value="pending">Pendente</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Valor (AOA) *</label>
                  <input
                    type="number"
                    min="1"
                    step="any"
                    value={eeAmount}
                    onChange={(e) => setEeAmount(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Data *</label>
                  <input
                    type="date"
                    value={eeDate}
                    onChange={(e) => setEeDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    required
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Beneficiário *</label>
                <SmartSuggestInput
                  value={eeBeneficiary}
                  onChange={setEeBeneficiary}
                  options={beneficiaryOptions}
                  headerLabel="Beneficiários e membros registados"
                  maxLength={140}
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Evento Associado</label>
                <select
                  value={eeEventId}
                  onChange={(e) => setEeEventId(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Sem vínculo a evento</option>
                  {events.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.title} ({ev.date})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Observações</label>
                <input
                  type="text"
                  value={eeNotes}
                  onChange={(e) => setEeNotes(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingExpense(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 rounded-lg hover:bg-slate-100"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 text-xs font-semibold bg-[#155EEF] text-white rounded-lg hover:bg-[#0A2E6E]"
                >
                  {saving ? 'A guardar...' : 'Guardar Alterações'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ADMIN / ELDER EDIT LOAN MODAL */}
      {canManageTreasury && editingLoan && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-lg w-full p-6 space-y-4 shadow-xl my-6 max-h-[92vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-lg font-bold text-[#0A2E6E]">Editar Empréstimo / Dívida</h3>
              <button
                type="button"
                onClick={() => setEditingLoan(null)}
                className="p-1 rounded-lg text-slate-400 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveEditLoan} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Natureza</label>
                  <select
                    value={elType}
                    onChange={(e) => setElType(e.target.value as LoanType)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="emprestimo_concedido">Empréstimo Concedido</option>
                    <option value="divida_contraida">Dívida Contraída</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Estado</label>
                  <select
                    value={elStatus}
                    onChange={(e) => setElStatus(e.target.value as LoanStatus)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="active">Em Aberto</option>
                    <option value="partially_paid">Parcialmente Liquidado</option>
                    <option value="settled">Liquidado</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Mutuário / Credor *</label>
                <SmartSuggestInput<{ memberId?: string; linkedUid?: string } | undefined>
                  value={elPartyName}
                  onChange={setElPartyName}
                  options={loanPartyOptions}
                  headerLabel="Membros e nomes registados"
                  maxLength={140}
                  required
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Principal (AOA) *</label>
                  <input
                    type="number"
                    min="1"
                    step="any"
                    value={elPrincipal}
                    onChange={(e) => setElPrincipal(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Total Pago (AOA)</label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={elPaidAmount}
                    onChange={(e) => setElPaidAmount(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Taxa de Juro (%)</label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.1"
                    value={elRate}
                    onChange={(e) => setElRate(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Período</label>
                  <select
                    value={elPeriod}
                    onChange={(e) => setElPeriod(e.target.value as LoanInterestPeriod)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="monthly">Por Mês</option>
                    <option value="annual">Por Ano</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Data *</label>
                  <input
                    type="date"
                    value={elDate}
                    onChange={(e) => setElDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Vencimento</label>
                  <input
                    type="date"
                    value={elDueDate}
                    onChange={(e) => setElDueDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Origem do Valor</label>
                <input
                  type="text"
                  value={elFundOrigin}
                  onChange={(e) => setElFundOrigin(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Finalidade *</label>
                <input
                  type="text"
                  value={elPurpose}
                  onChange={(e) => setElPurpose(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Notas</label>
                <input
                  type="text"
                  value={elNotes}
                  onChange={(e) => setElNotes(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingLoan(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 rounded-lg hover:bg-slate-100"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 text-xs font-semibold bg-[#155EEF] text-white rounded-lg hover:bg-[#0A2E6E]"
                >
                  {saving ? 'A guardar...' : 'Guardar Alterações'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ADMIN / ELDER EDIT SETTLEMENT MODAL */}
      {canManageTreasury && editingSettlement && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-6 space-y-4 shadow-xl my-6">
            <div className="flex items-start justify-between gap-2">
              <div>
                <h3 className="text-lg font-bold text-[#0A2E6E]">Editar Liquidação</h3>
                <p className="text-xs text-slate-500">{editingSettlement.loan.partyName}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingSettlement(null)}
                className="p-1 rounded-lg text-slate-400 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveEditSettlement} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Valor (AOA) *</label>
                <input
                  type="number"
                  min="1"
                  step="any"
                  value={esAmount}
                  onChange={(e) => setEsAmount(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
                  required
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Data *</label>
                  <input
                    type="date"
                    value={esDate}
                    onChange={(e) => setEsDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Meio</label>
                  <select
                    value={esMethod}
                    onChange={(e) => setEsMethod(e.target.value as LoanPaymentMethod)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="Dinheiro">Dinheiro</option>
                    <option value="Transferencia">Transferência</option>
                    <option value="Multicaixa">Multicaixa</option>
                    <option value="Outro">Outro</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Origem</label>
                <input
                  type="text"
                  value={esFundOrigin}
                  onChange={(e) => setEsFundOrigin(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Notas</label>
                <input
                  type="text"
                  value={esNotes}
                  onChange={(e) => setEsNotes(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingSettlement(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 rounded-lg hover:bg-slate-100"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 text-xs font-semibold bg-[#155EEF] text-white rounded-lg hover:bg-[#0A2E6E]"
                >
                  {saving ? 'A guardar...' : 'Guardar e Recalcular'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ADMIN / ELDER EDIT ENTERPRISE MODAL */}
      {canManageTreasury && editingEnterprise && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-lg w-full p-6 space-y-4 shadow-xl my-6">
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-lg font-bold text-[#0A2E6E]">Editar Empresa Familiar</h3>
              <button
                type="button"
                onClick={() => setEditingEnterprise(null)}
                className="p-1 rounded-lg text-slate-400 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveEditEnterprise} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Nome da Empresa *</label>
                <input
                  type="text"
                  value={eentName}
                  onChange={(e) => setEentName(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  required
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Setor *</label>
                  <input
                    type="text"
                    value={eentSector}
                    onChange={(e) => setEentSector(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Estado</label>
                  <select
                    value={eentStatus}
                    onChange={(e) => setEentStatus(e.target.value as 'active' | 'planning' | 'paused')}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="active">Ativa</option>
                    <option value="planning">Em Planeamento</option>
                    <option value="paused">Pausada</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Gestor *</label>
                  <SmartSuggestInput
                    value={eentManager}
                    onChange={setEentManager}
                    options={enterpriseManagerOptions}
                    headerLabel="Membros e gestores registados"
                    maxLength={120}
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Contribuição Anual (Kz)</label>
                  <input
                    type="number"
                    min="0"
                    value={eentAnnual}
                    onChange={(e) => setEentAnnual(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Localização</label>
                  <input
                    type="text"
                    value={eentLocation}
                    onChange={(e) => setEentLocation(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Âmbito</label>
                  <select
                    value={eentInAngola ? 'angola' : 'diaspora'}
                    onChange={(e) => setEentInAngola(e.target.value === 'angola')}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="angola">Em Angola</option>
                    <option value="diaspora">Diáspora / Internacional</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Descrição</label>
                <input
                  type="text"
                  value={eentDesc}
                  onChange={(e) => setEentDesc(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingEnterprise(null)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 rounded-lg hover:bg-slate-100"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 text-xs font-semibold bg-[#155EEF] text-white rounded-lg hover:bg-[#0A2E6E]"
                >
                  {saving ? 'A guardar...' : 'Guardar Alterações'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ADMIN / ELDER DELETE CONFIRMATION MODAL */}
      {canManageTreasury && pendingDelete && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-md w-full p-6 space-y-4 shadow-xl">
            <h3 className="text-lg font-bold text-red-700">Confirmar Eliminação</h3>
            <p className="text-sm text-slate-600 leading-relaxed">
              Tem a certeza que deseja eliminar permanentemente{' '}
              <strong>{pendingDelete.label}</strong>? Esta ação será registada na auditoria do sistema.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPendingDelete(null)}
                disabled={saving}
                className="px-4 py-2 text-xs font-medium text-slate-600 rounded-lg hover:bg-slate-100"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void handleConfirmPendingDelete()}
                disabled={saving}
                className="px-4 py-2 text-xs font-semibold bg-red-600 text-white rounded-lg hover:bg-red-700"
              >
                {saving ? 'A eliminar...' : 'Eliminar Permanentemente'}
              </button>
            </div>
          </div>
        </div>
      )}

      <DocumentPreviewModal
        payload={pdfPreviewPayload}
        actor={{
          uid: currentUid,
          displayName: currentUserName,
          role: userRole,
        }}
        onClose={() => setPdfPreviewPayload(null)}
      />
    </div>
  );
};
