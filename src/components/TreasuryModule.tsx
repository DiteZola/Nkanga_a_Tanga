import React, { useMemo, useState } from 'react';
import {
  addDoc,
  collection,
  doc,
  getDocs,
  limit,
  query,
  serverTimestamp,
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
  HandCoins,
  History,
  Landmark,
  Lock,
  Percent,
  Plus,
  TrendingDown,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import { sanitizeField } from '../lib/antiDuplication';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  CalculatedLoanMetrics,
  calculateLoanMetrics,
  formatInterestRateLabel,
} from '../lib/loanInterest';
import { formatAOA, generateTreasuryPDF } from '../lib/pdfGenerator';
import {
  Contribution,
  ContributionCategory,
  CurrencyCode,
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
  currentUid,
  currentUserName = 'Tesouraria',
  userRole,
  canDownloadProtectedFiles,
  isCoreFamilyMember = true,
  onRequestFileAccess,
}) => {
  const [tab, setTab] = useState<
    'contributions' | 'expenses' | 'loans' | 'enterprises' | 'stats'
  >('contributions');
  const isTreasurer = userRole === 'super_admin' || userRole === 'treasurer';
  const defaultInterestRate = settings.defaultLoanInterestRate ?? 0;
  const defaultInterestPeriod: LoanInterestPeriod =
    settings.defaultLoanInterestPeriod || 'monthly';

  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // Filters
  const [contribFilter, setContribFilter] = useState<'all' | 'events'>('all');
  const [expenseFilter, setExpenseFilter] = useState<'all' | 'events'>('all');
  const [loanFilter, setLoanFilter] = useState<'all' | LoanType>('all');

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
    const confirmedContributions = contributions.filter((c) => c.status === 'confirmed');
    const totalIn = confirmedContributions.reduce((s, c) => s + c.amountAOA, 0);
    const pendingIn = contributions
      .filter((c) => c.status === 'pending')
      .reduce((s, c) => s + c.amountAOA, 0);
    const activeExpenses = expenses.filter(
      (e) => e.status === 'paid' || e.status === 'approved'
    );
    const totalOut = activeExpenses.reduce((s, e) => s + e.amountAOA, 0);
    const angolaIn = confirmedContributions
      .filter((c) => c.originRegion === 'Angola')
      .reduce((s, c) => s + c.amountAOA, 0);
    const diasporaIn = confirmedContributions
      .filter((c) => c.originRegion === 'Diaspora')
      .reduce((s, c) => s + c.amountAOA, 0);
    const enterpriseAnnual = enterprises
      .filter((ent) => ent.status === 'active')
      .reduce((s, ent) => s + ent.annualContributionAOA, 0);

    const byExpenseCategory = expenses.reduce<Record<string, number>>((acc, ex) => {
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

    // Fund Origin Breakdown (Contributions)
    const originMap = new Map<string, { origin: string; totalAOA: number; count: number }>();
    for (const c of confirmedContributions) {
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

    // Event Finances summary
    const eventInTotal = confirmedContributions
      .filter((c) => Boolean(c.eventId))
      .reduce((s, c) => s + c.amountAOA, 0);
    const eventOutTotal = activeExpenses
      .filter((e) => Boolean(e.eventId))
      .reduce((s, e) => s + e.amountAOA, 0);

    const eventMap = new Map<
      string,
      { eventId: string; title: string; revenueAOA: number; expenseAOA: number; count: number }
    >();
    const eventLookup = new Map(events.map((ev) => [ev.id, ev.title]));

    confirmedContributions.forEach((c) => {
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

    activeExpenses.forEach((ex) => {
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
      pendingIn,
      totalOut,
      balance: totalIn - totalOut,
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

  const filteredContributions = useMemo(
    () =>
      contribFilter === 'events'
        ? contributions.filter((c) => Boolean(c.eventId))
        : contributions,
    [contributions, contribFilter]
  );

  const filteredExpenses = useMemo(
    () =>
      expenseFilter === 'events'
        ? expenses.filter((e) => Boolean(e.eventId))
        : expenses,
    [expenses, expenseFilter]
  );

  const filteredLoans = useMemo(
    () =>
      loanFilter === 'all'
        ? loans
        : loans.filter((l) => l.loanType === loanFilter),
    [loans, loanFilter]
  );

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
      const now = serverTimestamp();
      await addDoc(collection(db, 'contributions'), {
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
        status: isTreasurer ? 'confirmed' : 'pending',
        recordedBy: currentUid,
        createdAt: now,
        updatedAt: now,
      });
      setShowContribForm(false);
      setCMemberId('');
      setCMemberName('');
      setCEventId('');
      setCAmount('');
      setCFundOrigin('Quota Pessoal / Rendimento Próprio');
      setCRef('');
      setActionSuccess('Contribuição registada com sucesso na Caixa da Família.');
    } catch (error) {
      setActionError('Não foi possível registar a contribuição.');
      handleFirestoreError(error, OperationType.CREATE, 'contributions');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmContribution = async (contrib: Contribution) => {
    if (!isTreasurer) return;
    setActionError(null);
    try {
      await updateDoc(doc(db, 'contributions', contrib.id), {
        status: 'confirmed',
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      setActionError('Não foi possível confirmar a contribuição.');
      handleFirestoreError(error, OperationType.UPDATE, `contributions/${contrib.id}`);
    }
  };

  const handleAddExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isTreasurer) return;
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
      const now = serverTimestamp();
      await addDoc(collection(db, 'expenses'), {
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
        createdAt: now,
        updatedAt: now,
      });
      setShowExpenseForm(false);
      setETitle('');
      setEEventId('');
      setEAmount('');
      setEBeneficiary('');
      setENotes('');
      setActionSuccess('Gasto registado com sucesso.');
    } catch (error) {
      setActionError('Não foi possível registar o gasto.');
      handleFirestoreError(error, OperationType.CREATE, 'expenses');
    } finally {
      setSaving(false);
    }
  };

  const handleMarkExpensePaid = async (expense: Expense) => {
    if (!isTreasurer || expense.status === 'paid') return;
    setActionError(null);
    try {
      await updateDoc(doc(db, 'expenses', expense.id), {
        status: 'paid',
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      setActionError('Não foi possível atualizar o estado do gasto.');
      handleFirestoreError(error, OperationType.UPDATE, `expenses/${expense.id}`);
    }
  };

  const handleAddEnterprise = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isTreasurer) return;
    setActionError(null);
    setActionSuccess(null);
    const numeric = Number(entAnnual || 0);
    if (!entName.trim() || !entManager.trim() || Number.isNaN(numeric) || numeric < 0) return;
    setSaving(true);
    try {
      const now = serverTimestamp();
      await addDoc(collection(db, 'enterprises'), {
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
        createdAt: now,
        updatedAt: now,
      });
      setShowEntForm(false);
      setEntName('');
      setEntSector('');
      setEntManager('');
      setEntAnnual('');
      setEntDesc('');
      setActionSuccess('Empresa familiar registada com sucesso.');
    } catch (error) {
      setActionError('Não foi possível guardar a empresa familiar.');
      handleFirestoreError(error, OperationType.CREATE, 'enterprises');
    } finally {
      setSaving(false);
    }
  };

  const handleAddLoan = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isTreasurer) return;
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
      const now = serverTimestamp();
      const loanId = makeSafeId('loan');
      const linkedEvent = lEventId ? events.find((ev) => ev.id === lEventId) : undefined;
      const selectedMember = lMemberId ? members.find((m) => m.id === lMemberId) : undefined;
      const effectiveDebtorUid = lDebtorUid || selectedMember?.linkedUid || '';

      const batch = writeBatch(db);
      const loanRef = doc(db, 'loans', loanId);

      batch.set(loanRef, {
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
        status: 'active',
        recordedBy: currentUid,
        createdAt: now,
        updatedAt: now,
      });

      if (lPostToTreasury) {
        if (lType === 'emprestimo_concedido') {
          const expId = makeSafeId('exp');
          batch.set(doc(db, 'expenses', expId), {
            familyId: FAMILY_ID,
            title: sanitizeField(`Empréstimo: ${cleanParty}`, 140),
            category: 'Concessao Emprestimo',
            amountAOA: principal,
            date: lDate,
            beneficiary: cleanParty,
            status: 'paid',
            ...(cleanNotes ? { notes: cleanNotes } : {}),
            ...(linkedEvent
              ? {
                  eventId: linkedEvent.id,
                  eventTitle: sanitizeField(linkedEvent.title, 160),
                }
              : {}),
            loanId,
            recordedBy: currentUid,
            createdAt: now,
            updatedAt: now,
          });
        } else {
          const cntId = makeSafeId('cnt');
          batch.set(doc(db, 'contributions', cntId), {
            familyId: FAMILY_ID,
            ...(selectedMember ? { memberId: selectedMember.id } : {}),
            memberName: cleanParty,
            originRegion: selectedMember
              ? selectedMember.residesInAngola
                ? 'Angola'
                : 'Diaspora'
              : 'Angola',
            country: selectedMember?.country || 'Angola',
            category: 'Emprestimo Recebido',
            amount: principal,
            currency: 'AOA',
            amountAOA: principal,
            date: lDate,
            reference: sanitizeField(`DIV-${loanId.slice(-6).toUpperCase()}`, 80),
            ...(cleanFundOrigin ? { fundOrigin: cleanFundOrigin } : {}),
            status: 'confirmed',
            ...(cleanNotes ? { notes: cleanNotes } : {}),
            ...(linkedEvent
              ? {
                  eventId: linkedEvent.id,
                  eventTitle: sanitizeField(linkedEvent.title, 160),
                }
              : {}),
            loanId,
            recordedBy: currentUid,
            createdAt: now,
            updatedAt: now,
          });
        }
      }

      await batch.commit();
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
        lType === 'emprestimo_concedido'
          ? 'Empréstimo concedido registado com sucesso.'
          : 'Dívida contraída registada com sucesso.'
      );
    } catch (error) {
      setActionError('Não foi possível registar o empréstimo/dívida.');
      handleFirestoreError(error, OperationType.WRITE, 'loans');
    } finally {
      setSaving(false);
    }
  };

  const fetchSettlementsForLoan = async (loanId: string) => {
    setLoadingSettlementsFor(loanId);
    try {
      const q = query(
        collection(db, 'loans', loanId, 'settlements'),
        where('familyId', '==', FAMILY_ID),
        limit(50)
      );
      const snap = await getDocs(q);
      const list = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<LoanSettlement, 'id'>) }))
        .sort((a, b) => (b.date || '').localeCompare(a.date || ''));
      setSettlementsByLoan((prev) => ({ ...prev, [loanId]: list }));
    } catch (error) {
      setActionError('Não foi possível carregar o histórico de liquidações.');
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
    if (!isTreasurer || !settlingLoan) return;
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
      const now = serverTimestamp();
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

      const batch = writeBatch(db);

      // 1. Settlement subcollection record
      batch.set(doc(db, 'loans', settlingLoan.id, 'settlements', stlId), {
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
        createdAt: now,
      });

      // 2. Parent loan update (only fields permitted for non-admin treasurers)
      batch.update(doc(db, 'loans', settlingLoan.id), {
        paidAmountAOA: nextPaid,
        remainingAmountAOA: nextRemaining,
        status: nextStatus,
        ...(nextStatus === 'settled' ? { settledDate: sDate } : {}),
        updatedAt: now,
      });

      // 3. Optional synchronized treasury entry
      if (sPostToTreasury) {
        const linkedMember = settlingLoan.memberId
          ? members.find((m) => m.id === settlingLoan.memberId)
          : undefined;
        const cleanParty = sanitizeField(settlingLoan.partyName, 140);

        if (settlingLoan.loanType === 'emprestimo_concedido') {
          const cntId = makeSafeId('cnt');
          batch.set(doc(db, 'contributions', cntId), {
            familyId: FAMILY_ID,
            ...(linkedMember ? { memberId: linkedMember.id } : {}),
            memberName: cleanParty,
            originRegion: linkedMember
              ? linkedMember.residesInAngola
                ? 'Angola'
                : 'Diaspora'
              : 'Angola',
            country: linkedMember?.country || 'Angola',
            category: 'Liquidacao Emprestimo',
            amount: numericAmount,
            currency: 'AOA',
            amountAOA: numericAmount,
            date: sDate,
            reference: sanitizeField(
              `LIQ-${settlingLoan.id.slice(-6).toUpperCase()}`,
              80
            ),
            fundOrigin: cleanFundOrigin,
            status: 'confirmed',
            ...(cleanNotes ? { notes: cleanNotes } : {}),
            ...(settlingLoan.eventId
              ? {
                  eventId: settlingLoan.eventId,
                  eventTitle: sanitizeField(settlingLoan.eventTitle || '', 160),
                }
              : {}),
            loanId: settlingLoan.id,
            recordedBy: currentUid,
            createdAt: now,
            updatedAt: now,
          });
        } else {
          const expId = makeSafeId('exp');
          batch.set(doc(db, 'expenses', expId), {
            familyId: FAMILY_ID,
            title: sanitizeField(`Liquidação Dívida: ${cleanParty}`, 140),
            category: 'Liquidacao Divida',
            amountAOA: numericAmount,
            date: sDate,
            beneficiary: cleanParty,
            status: 'paid',
            ...(cleanNotes ? { notes: cleanNotes } : {}),
            ...(settlingLoan.eventId
              ? {
                  eventId: settlingLoan.eventId,
                  eventTitle: sanitizeField(settlingLoan.eventTitle || '', 160),
                }
              : {}),
            loanId: settlingLoan.id,
            recordedBy: currentUid,
            createdAt: now,
            updatedAt: now,
          });
        }
      }

      await batch.commit();
      const closedLoanId = settlingLoan.id;
      setSettlingLoan(null);
      setActionSuccess(
        nextStatus === 'settled'
          ? 'Liquidação total concluída e registada.'
          : 'Liquidação parcial registada com sucesso.'
      );
      if (expandedLoanId === closedLoanId || settlementsByLoan[closedLoanId]) {
        void fetchSettlementsForLoan(closedLoanId);
      }
    } catch (error) {
      setSettlementError('Não foi possível concluir a liquidação.');
      handleFirestoreError(
        error,
        OperationType.WRITE,
        `loans/${settlingLoan.id}/settlements`
      );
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
      <div className="space-y-6">
        {myDebtorLoans.length > 0 ? (
          <>
            <div className="bg-white border border-[#DCE6F5] rounded-2xl p-6 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h1 className="text-2xl font-bold text-[#0A2E6E]">
                    As Minhas Dívidas & Empréstimos
                  </h1>
                  <p className="text-sm text-slate-600 mt-1">
                    Consulte o capital emprestado, a taxa de juros aplicada pela família, juros acumulados e datas de liquidação.
                  </p>
                </div>
                <div className="px-3 py-1.5 rounded-lg bg-[#F2F6FC] border border-[#DCE6F5] text-xs font-semibold text-[#0A2E6E]">
                  Taxa padrão: {formatInterestRateLabel(defaultInterestRate, defaultInterestPeriod)}
                </div>
              </div>

              <div className="space-y-4">
                {myDebtorLoans.map((loan) => {
                  const m =
                    loanMetricsById.get(loan.id) ||
                    calculateLoanMetrics(loan, defaultInterestRate, defaultInterestPeriod);
                  const statusMeta = LOAN_STATUS_META[loan.status];
                  const isExpanded = expandedLoanId === loan.id;
                  const historyList = settlementsByLoan[loan.id] || [];

                  return (
                    <div
                      key={loan.id}
                      className="border border-slate-200 rounded-xl p-5 space-y-3 bg-[#FAFCFF]"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span
                              className={`px-2.5 py-0.5 rounded text-[11px] font-bold border ${statusMeta.badgeClass}`}
                            >
                              {statusMeta.label}
                            </span>
                            <span className="text-xs font-mono text-slate-600">
                              Empréstimo em {loan.date}
                            </span>
                            {loan.dueDate && (
                              <span className="text-xs text-slate-500">
                                · Vencimento: <strong>{loan.dueDate}</strong>
                              </span>
                            )}
                            {loan.settledDate && (
                              <span className="text-xs text-emerald-700 font-semibold">
                                · Liquidado em {loan.settledDate}
                              </span>
                            )}
                          </div>
                          <h3 className="text-base font-bold text-[#0A2E6E] mt-1">
                            {loan.purpose}
                          </h3>
                          {loan.fundOrigin && (
                            <p className="text-xs text-slate-500">
                              Origem do valor: <strong>{loan.fundOrigin}</strong>
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => handleToggleLoanHistory(loan.id)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-semibold hover:bg-slate-50"
                        >
                          <History className="w-3.5 h-3.5" />
                          <span>Histórico de Pagamentos</span>
                        </button>
                      </div>

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-200 text-xs">
                        <div>
                          <span className="text-slate-500 block">Capital Inicial</span>
                          <span className="font-mono font-bold text-slate-900">
                            {formatAOA(loan.principalAOA)}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500 block">
                            Juros Acumulados ({m.accumulatedInterestRatePct}%)
                          </span>
                          <span className="font-mono font-bold text-amber-700">
                            +{formatAOA(m.accumulatedInterestAOA)} ({formatInterestRateLabel(m.ratePercent, m.period)})
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500 block">Total Liquidado</span>
                          <span className="font-mono font-bold text-emerald-700">
                            {formatAOA(loan.paidAmountAOA)}
                          </span>
                        </div>
                        <div>
                          <span className="text-slate-500 block">Saldo Total c/ Juros</span>
                          <span className="font-mono font-bold text-[#0A2E6E]">
                            {formatAOA(m.remainingWithInterestAOA)}
                          </span>
                        </div>
                      </div>

                      <div className="w-full h-2 bg-slate-200 rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full ${
                            loan.status === 'settled' ? 'bg-emerald-600' : 'bg-[#155EEF]'
                          }`}
                          style={{ width: `${m.settlementProgressPct}%` }}
                        />
                      </div>

                      {isExpanded && (
                        <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-2">
                          <div className="text-xs font-bold text-[#0A2E6E]">
                            Liquidações Registadas
                          </div>
                          {loadingSettlementsFor === loan.id ? (
                            <p className="text-xs text-slate-500">A carregar...</p>
                          ) : historyList.length === 0 ? (
                            <p className="text-xs text-slate-500">
                              Ainda não existem liquidações registadas.
                            </p>
                          ) : (
                            <div className="divide-y divide-slate-100 text-xs">
                              {historyList.map((st) => (
                                <div key={st.id} className="py-2 flex justify-between gap-2">
                                  <div>
                                    <span className="font-mono text-slate-600">{st.date}</span> ·{' '}
                                    <strong>{st.paymentMethod}</strong>
                                    {st.fundOrigin && (
                                      <span className="text-slate-500"> · Origem: {st.fundOrigin}</span>
                                    )}
                                  </div>
                                  <span className="font-mono font-bold text-emerald-700">
                                    +{formatAOA(st.amountAOA)}
                                  </span>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </>
        ) : (
          <div className="bg-white border border-[#DCE6F5] rounded-2xl p-8 text-center space-y-3 max-w-xl mx-auto">
            <div className="w-12 h-12 rounded-full bg-[#DCEEFF] text-[#0A2E6E] flex items-center justify-center mx-auto">
              <Lock className="w-6 h-6" />
            </div>
            <h2 className="text-lg font-bold text-[#0A2E6E]">
              Área Financeira Exclusiva da Família
            </h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              O acesso à Caixa geral da Família é reservado aos membros de linhagem familiar. Caso tenha algum empréstimo associado à sua conta, os valores e juros aparecerão automaticamente aqui.
            </p>
          </div>
        )}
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
              void generateTreasuryPDF(contributions, expenses, enterprises, settings, loans);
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

      {/* Main Financial KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-[#0A2E6E] text-white rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-blue-200">
            <span>Saldo Atual da Caixa</span>
            <Landmark className="w-4 h-4 text-amber-300" />
          </div>
          <p className="mt-2 text-2xl font-bold tabular-nums">{formatAOA(stats.balance)}</p>
          <p className="mt-1 text-xs text-blue-200 tabular-nums">
            Pendente confirmação: {formatAOA(stats.pendingIn)}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Contribuições & Receitas</span>
            <TrendingUp className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900 tabular-nums">
            {formatAOA(stats.totalIn)}
          </p>
          <p className="mt-1 text-xs text-slate-500 tabular-nums">
            {contributions.length} lançamentos ({formatAOA(stats.eventInTotal)} de eventos)
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Gastos Aprovados & Pagos</span>
            <TrendingDown className="w-4 h-4 text-red-600" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900 tabular-nums">
            {formatAOA(stats.totalOut)}
          </p>
          <p className="mt-1 text-xs text-slate-500 tabular-nums">
            {expenses.length} despesas ({formatAOA(stats.eventOutTotal)} de eventos)
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Previsão Empresas Ativas</span>
            <Building2 className="w-4 h-4 text-[#F4B400]" />
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900 tabular-nums">
            {formatAOA(stats.enterpriseAnnual)}
          </p>
          <p className="mt-1 text-xs text-slate-500 tabular-nums">
            {enterprises.length} iniciativas familiares
          </p>
        </div>
      </div>

      {/* Loans & Debts Compact KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="bg-[#F8FAFF] border border-[#DCE6F5] rounded-xl p-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-[#DCEEFF] text-[#0A2E6E] flex items-center justify-center shrink-0">
              <HandCoins className="w-5 h-5" />
            </div>
            <div>
              <div className="text-xs font-semibold text-slate-500">
                A Receber (Empréstimos Concedidos)
              </div>
              <div className="text-lg font-bold text-[#0A2E6E] tabular-nums">
                {formatAOA(stats.openLoansReceivable)}
              </div>
            </div>
          </div>
          <span className="text-xs font-semibold text-[#155EEF] whitespace-nowrap">
            {stats.openLoansCount} em aberto
          </span>
        </div>

        <div className="bg-[#FFFDF5] border border-[#F4D88A] rounded-xl p-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-amber-100 text-amber-800 flex items-center justify-center shrink-0">
              <Wallet className="w-5 h-5" />
            </div>
            <div>
              <div className="text-xs font-semibold text-slate-500">
                Dívidas em Aberto (A Pagar)
              </div>
              <div className="text-lg font-bold text-slate-900 tabular-nums">
                {formatAOA(stats.openDebtsPayable)}
              </div>
            </div>
          </div>
          <span className="text-xs font-semibold text-amber-800 whitespace-nowrap">
            {stats.openDebtsCount} em aberto
          </span>
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center p-1 bg-slate-100 rounded-lg border border-slate-200 overflow-x-auto">
          <button
            type="button"
            onClick={() => setTab('contributions')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap ${
              tab === 'contributions' ? 'bg-white text-[#0A2E6E] shadow-sm' : 'text-slate-600'
            }`}
          >
            Contribuições ({contributions.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('expenses')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap ${
              tab === 'expenses' ? 'bg-white text-[#0A2E6E] shadow-sm' : 'text-slate-600'
            }`}
          >
            Gastos ({expenses.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('loans')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap ${
              tab === 'loans' ? 'bg-white text-[#0A2E6E] shadow-sm' : 'text-slate-600'
            }`}
          >
            Empréstimos & Dívidas ({loans.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('enterprises')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap ${
              tab === 'enterprises' ? 'bg-white text-[#0A2E6E] shadow-sm' : 'text-slate-600'
            }`}
          >
            Empresas Familiares ({enterprises.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('stats')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap ${
              tab === 'stats' ? 'bg-white text-[#0A2E6E] shadow-sm' : 'text-slate-600'
            }`}
          >
            Estatísticas
          </button>
        </div>

        {tab === 'contributions' && (
          <button
            type="button"
            onClick={() => setShowContribForm(!showContribForm)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-semibold hover:bg-[#0A2E6E] whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>{isTreasurer ? 'Registar Contribuição' : 'Enviar Comprovativo'}</span>
          </button>
        )}

        {tab === 'expenses' && isTreasurer && (
          <button
            type="button"
            onClick={() => setShowExpenseForm(!showExpenseForm)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-semibold hover:bg-[#0A2E6E] whitespace-nowrap"
          >
            <Plus className="w-4 h-4" />
            <span>Registar Gasto</span>
          </button>
        )}

        {tab === 'loans' && isTreasurer && (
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

        {tab === 'enterprises' && isTreasurer && (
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
          {showContribForm && (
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
                <input
                  type="text"
                  value={cMemberName}
                  onChange={(e) => setCMemberName(e.target.value)}
                  maxLength={FIELD_LIMITS.fullName}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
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

          {/* Filter Toggle */}
          <div className="flex items-center justify-between gap-2">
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
          </div>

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
                        {c.status === 'pending' && isTreasurer ? (
                          <button
                            type="button"
                            onClick={() => void handleConfirmContribution(c)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-emerald-50 text-emerald-700 text-xs font-semibold hover:bg-emerald-100"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Confirmar</span>
                          </button>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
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
        </div>
      )}

      {/* EXPENSES TAB */}
      {tab === 'expenses' && (
        <div className="space-y-4">
          {showExpenseForm && isTreasurer && (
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
                <input
                  type="text"
                  value={eBeneficiary}
                  onChange={(e) => setEBeneficiary(e.target.value)}
                  maxLength={140}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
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

          {/* Filter Toggle */}
          <div className="flex items-center justify-between gap-2">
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
          </div>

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
                        {ex.status !== 'paid' && isTreasurer ? (
                          <button
                            type="button"
                            onClick={() => void handleMarkExpensePaid(ex)}
                            className="px-2.5 py-1 rounded-md bg-blue-50 text-[#155EEF] text-xs font-semibold hover:bg-blue-100"
                          >
                            Marcar Pago
                          </button>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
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
          {showLoanForm && isTreasurer && (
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
                <input
                  type="text"
                  value={lPartyName}
                  onChange={(e) => setLPartyName(e.target.value)}
                  maxLength={140}
                  placeholder="Nome completo ou entidade"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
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
                      {isTreasurer && loan.status !== 'settled' && (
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
                              <div className="font-mono font-bold text-emerald-700 tabular-nums">
                                +{formatAOA(st.amountAOA)}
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
          {showEntForm && isTreasurer && (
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
                <input
                  type="text"
                  value={entManager}
                  onChange={(e) => setEntManager(e.target.value)}
                  maxLength={120}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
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
                  <span className="text-xs font-semibold text-emerald-700">
                    {ent.status === 'active'
                      ? 'Ativa'
                      : ent.status === 'planning'
                      ? 'Em Planeamento'
                      : 'Pausada'}
                  </span>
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
    </div>
  );
};
