import {
  Contribution,
  EventAttendance,
  Expense,
  FamilyEnterprise,
  FamilyEvent,
  FamilyLoan,
  FamilyMember,
} from '../types/family';
import { normalizeText } from './antiDuplication';
import {
  computeTreasuryLedger,
  isLoanContributionCategory,
  isLoanExpenseCategory,
  isMeetingEvent,
} from './treasuryUtils';

export interface WaveSeriesConfig {
  key: string;
  label: string;
  color: string;
  dashed?: boolean;
}

export interface WaveDataPoint {
  periodKey: string; // e.g. '2026-03'
  label: string; // e.g. 'Mar/26'
  values: Record<string, number>;
}

const MONTH_LABELS_PT = [
  'Jan',
  'Fev',
  'Mar',
  'Abr',
  'Mai',
  'Jun',
  'Jul',
  'Ago',
  'Set',
  'Out',
  'Nov',
  'Dez',
];

export function formatPeriodMonthLabel(ym: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(ym.trim());
  if (!match) return ym;
  const yearShort = match[1].slice(2);
  const monthIdx = Number(match[2]) - 1;
  const mLabel = MONTH_LABELS_PT[monthIdx] || match[2];
  return `${mLabel}/${yearShort}`;
}

function toMonthKey(dateStr?: string): string | null {
  if (!dateStr) return null;
  const clean = dateStr.trim();
  const match = /^(\d{4})-(\d{2})/.exec(clean);
  if (!match) return null;
  return `${match[1]}-${match[2]}`;
}

function expandContinuousMonths(keys: string[], maxMonths = 18): string[] {
  if (keys.length === 0) return [];
  const sorted = [...new Set(keys)].sort();
  if (sorted.length === 1) {
    // Pad with previous month so a wave curve renders cleanly instead of a single dot
    const [yStr, mStr] = sorted[0].split('-');
    let y = Number(yStr);
    let m = Number(mStr) - 1;
    if (m < 1) {
      m = 12;
      y -= 1;
    }
    return [`${y}-${String(m).padStart(2, '0')}`, sorted[0]];
  }
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const [fy, fm] = first.split('-').map(Number);
  const [ly, lm] = last.split('-').map(Number);
  const totalSpan = (ly - fy) * 12 + (lm - fm) + 1;
  if (totalSpan > maxMonths) {
    return sorted.slice(-maxMonths);
  }
  const out: string[] = [];
  let y = fy;
  let m = fm;
  while (y < ly || (y === ly && m <= lm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) {
      m = 1;
      y += 1;
    }
  }
  return out;
}

export const COMPARISON_WAVE_SERIES: WaveSeriesConfig[] = [
  { key: 'receitas', label: 'Receitas (Contribuições)', color: '#00F5A0' },
  { key: 'despesas', label: 'Despesas', color: '#FF3D71' },
  { key: 'emprestimos', label: 'Empréstimos Concedidos', color: '#00E5FF' },
  { key: 'outros', label: 'Dívidas & Empresas', color: '#C06CFF' },
];

export function buildMonthlyComparisonWaveSeries(
  contributions: readonly Contribution[],
  expenses: readonly Expense[],
  loans: readonly FamilyLoan[],
  enterprises: readonly FamilyEnterprise[] = []
): WaveDataPoint[] {
  const buckets = new Map<
    string,
    { receitas: number; despesas: number; emprestimos: number; outros: number }
  >();

  const ensure = (ym: string) => {
    let entry = buckets.get(ym);
    if (!entry) {
      entry = { receitas: 0, despesas: 0, emprestimos: 0, outros: 0 };
      buckets.set(ym, entry);
    }
    return entry;
  };

  const loanById = new Map(loans.map((l) => [l.id, l]));

  for (const c of contributions) {
    if (c.status !== 'confirmed') continue;
    const ym = toMonthKey(c.date);
    if (!ym) continue;
    if (isLoanContributionCategory(c.category)) {
      if (c.category === 'Liquidacao Emprestimo') {
        const interest =
          typeof c.interestPortionAOA === 'number'
            ? Math.max(0, Math.min(c.amountAOA, c.interestPortionAOA))
            : c.loanId && loanById.has(c.loanId)
            ? Math.max(0, c.amountAOA - (loanById.get(c.loanId)?.principalAOA || 0))
            : 0;
        if (interest > 0) {
          ensure(ym).receitas += interest;
        }
      }
      continue;
    }
    ensure(ym).receitas += Number(c.amountAOA) || 0;
  }

  for (const e of expenses) {
    if (e.status !== 'paid' && e.status !== 'approved') continue;
    const ym = toMonthKey(e.date);
    if (!ym) continue;
    if (isLoanExpenseCategory(e.category)) {
      if (e.category === 'Liquidacao Divida' && typeof e.interestPortionAOA === 'number') {
        const interest = Math.max(0, Math.min(e.amountAOA, e.interestPortionAOA));
        if (interest > 0) {
          ensure(ym).despesas += interest;
        }
      }
      continue;
    }
    ensure(ym).despesas += Number(e.amountAOA) || 0;
  }

  for (const l of loans) {
    const ym = toMonthKey(l.date);
    if (!ym) continue;
    if (l.loanType === 'emprestimo_concedido') {
      ensure(ym).emprestimos += Number(l.principalAOA) || 0;
    } else {
      ensure(ym).outros += Number(l.principalAOA) || 0;
    }
  }

  const allMonths = expandContinuousMonths(Array.from(buckets.keys()));
  if (allMonths.length === 0) return [];

  // Distribute recurring annual enterprise revenue smoothly per month when active
  const monthlyEnterpriseAvg = Math.round(
    enterprises
      .filter((ent) => ent.status === 'active' && (ent.annualContributionAOA || 0) > 0)
      .reduce((acc, ent) => acc + (ent.annualContributionAOA || 0), 0) / 12
  );

  return allMonths.map((ym) => {
    const b = buckets.get(ym) || { receitas: 0, despesas: 0, emprestimos: 0, outros: 0 };
    return {
      periodKey: ym,
      label: formatPeriodMonthLabel(ym),
      values: {
        receitas: Math.round(b.receitas),
        despesas: Math.round(b.despesas),
        emprestimos: Math.round(b.emprestimos),
        outros: Math.round(b.outros + monthlyEnterpriseAvg),
      },
    };
  });
}

export const MEMBER_WAVE_SERIES: WaveSeriesConfig[] = [
  { key: 'membro', label: 'Contribuições do Membro', color: '#00E5FF' },
  { key: 'mediaFamilia', label: 'Média por Contribuinte', color: '#00F5A0', dashed: true },
  { key: 'emprestimos', label: 'Empréstimos / Dívidas', color: '#FFD000' },
];

export interface MemberTreasuryTimelineStats {
  displayName: string;
  points: WaveDataPoint[];
  totalContributedAOA: number;
  confirmedAOA: number;
  pendingAOA: number;
  contributionCount: number;
  openLoansAOA: number;
  loansCount: number;
  meetingsAttended: number;
  totalMeetings: number;
  attendancePct: number;
}

export function matchesMemberTreasuryRecord(
  record: { memberId?: string; memberName?: string; partyName?: string; debtorUid?: string },
  target: { memberId?: string; linkedUid?: string; fullName: string }
): boolean {
  if (target.memberId && record.memberId && record.memberId === target.memberId) {
    return true;
  }
  if (target.linkedUid && record.debtorUid && record.debtorUid === target.linkedUid) {
    return true;
  }
  const normTarget = normalizeText(target.fullName);
  if (!normTarget) return false;
  const recName = normalizeText(record.memberName || record.partyName || '');
  return Boolean(recName && recName === normTarget);
}

export function buildMemberTreasuryWaveTimeline(
  target: { memberId?: string; linkedUid?: string; displayName: string },
  contributions: readonly Contribution[],
  loans: readonly FamilyLoan[],
  events: readonly Pick<FamilyEvent, 'id' | 'eventType' | 'title' | 'eventStatus'>[] = [],
  attendancesByEvent: Record<string, readonly Pick<EventAttendance, 'memberId' | 'uid' | 'fullName'>[]> = {},
  allMembers: readonly Pick<FamilyMember, 'id' | 'fullName' | 'linkedUid'>[] = []
): MemberTreasuryTimelineStats {
  const memberContribs = contributions.filter(
    (c) =>
      !isLoanContributionCategory(c.category) &&
      matchesMemberTreasuryRecord(c, {
        memberId: target.memberId,
        linkedUid: target.linkedUid,
        fullName: target.displayName,
      })
  );
  const memberLoans = loans.filter((l) =>
    matchesMemberTreasuryRecord(l, {
      memberId: target.memberId,
      linkedUid: target.linkedUid,
      fullName: target.displayName,
    })
  );

  const confirmedAOA = memberContribs
    .filter((c) => c.status === 'confirmed')
    .reduce((acc, c) => acc + (c.amountAOA || 0), 0);
  const pendingAOA = memberContribs
    .filter((c) => c.status === 'pending')
    .reduce((acc, c) => acc + (c.amountAOA || 0), 0);
  const openLoansAOA = memberLoans
    .filter((l) => l.status !== 'settled')
    .reduce((acc, l) => acc + (l.remainingAmountAOA || 0), 0);

  // Family average per active contributor per month (excluding loan transfers)
  const familyMonthly = new Map<string, { total: number; contributors: Set<string> }>();
  for (const c of contributions) {
    if (isLoanContributionCategory(c.category)) continue;
    const ym = toMonthKey(c.date);
    if (!ym) continue;
    let entry = familyMonthly.get(ym);
    if (!entry) {
      entry = { total: 0, contributors: new Set<string>() };
      familyMonthly.set(ym, entry);
    }
    entry.total += c.amountAOA || 0;
    entry.contributors.add(normalizeText(c.memberName) || c.memberId || 'anon');
  }

  const memberMonthlyContrib = new Map<string, number>();
  const memberMonthlyLoan = new Map<string, number>();
  const monthKeys: string[] = [];

  for (const c of memberContribs) {
    const ym = toMonthKey(c.date);
    if (!ym) continue;
    monthKeys.push(ym);
    memberMonthlyContrib.set(ym, (memberMonthlyContrib.get(ym) || 0) + (c.amountAOA || 0));
  }
  for (const l of memberLoans) {
    const ym = toMonthKey(l.date);
    if (!ym) continue;
    monthKeys.push(ym);
    memberMonthlyLoan.set(ym, (memberMonthlyLoan.get(ym) || 0) + (l.principalAOA || 0));
  }

  // If member has no dated entries, show up to last 6 family months for baseline comparison
  const sourceMonths =
    monthKeys.length > 0 ? monthKeys : Array.from(familyMonthly.keys()).sort().slice(-6);
  const allMonths = expandContinuousMonths(sourceMonths, 18);

  const points: WaveDataPoint[] = allMonths.map((ym) => {
    const fam = familyMonthly.get(ym);
    const avg = fam && fam.contributors.size > 0 ? Math.round(fam.total / fam.contributors.size) : 0;
    return {
      periodKey: ym,
      label: formatPeriodMonthLabel(ym),
      values: {
        membro: Math.round(memberMonthlyContrib.get(ym) || 0),
        mediaFamilia: avg,
        emprestimos: Math.round(memberMonthlyLoan.get(ym) || 0),
      },
    };
  });

  // Meeting attendance calculation
  const meetingEvents = events.filter((ev) => ev.eventStatus !== 'cancelled' && isMeetingEvent(ev));
  const normName = normalizeText(target.displayName);
  const matchedMemberIds = new Set<string>();
  if (target.memberId) matchedMemberIds.add(target.memberId);
  for (const m of allMembers) {
    if (normalizeText(m.fullName) === normName) matchedMemberIds.add(m.id);
  }
  let meetingsAttended = 0;
  for (const ev of meetingEvents) {
    const attList = attendancesByEvent[ev.id] || [];
    const present = attList.some(
      (a) =>
        (a.memberId && matchedMemberIds.has(a.memberId)) ||
        (target.linkedUid && a.uid && a.uid === target.linkedUid) ||
        (normName && normalizeText(a.fullName) === normName)
    );
    if (present) meetingsAttended += 1;
  }
  const totalMeetings = meetingEvents.length;
  const attendancePct = totalMeetings > 0 ? Math.round((meetingsAttended / totalMeetings) * 100) : 0;

  return {
    displayName: target.displayName,
    points,
    totalContributedAOA: confirmedAOA + pendingAOA,
    confirmedAOA,
    pendingAOA,
    contributionCount: memberContribs.length,
    openLoansAOA,
    loansCount: memberLoans.length,
    meetingsAttended,
    totalMeetings,
    attendancePct,
  };
}

/**
 * Generates a smooth monotone cubic-bezier SVG path string so wave curves
 * flow organically without overshooting below zero.
 */
export function buildSmoothWavePath(coords: ReadonlyArray<{ x: number; y: number }>): string {
  if (coords.length === 0) return '';
  if (coords.length === 1) return `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
  if (coords.length === 2) {
    const [p0, p1] = coords;
    const cx = (p0.x + p1.x) / 2;
    return `M ${p0.x.toFixed(1)} ${p0.y.toFixed(1)} C ${cx.toFixed(1)} ${p0.y.toFixed(1)}, ${cx.toFixed(1)} ${p1.y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }

  let d = `M ${coords[0].x.toFixed(1)} ${coords[0].y.toFixed(1)}`;
  for (let i = 0; i < coords.length - 1; i++) {
    const p0 = coords[i];
    const p1 = coords[i + 1];
    const dx = (p1.x - p0.x) * 0.45;
    const cp1x = p0.x + dx;
    const cp1y = p0.y;
    const cp2x = p1.x - dx;
    const cp2y = p1.y;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p1.x.toFixed(1)} ${p1.y.toFixed(1)}`;
  }
  return d;
}

export function formatCompactAOA(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `${Math.round(value / 1_000)}k`;
  return String(Math.round(value));
}

function extractIsoMonthFromUnknown(raw: unknown): string | null {
  if (!raw) return null;
  if (typeof raw === 'string') {
    const m = /^(\d{4})-(\d{2})/.exec(raw.trim());
    return m ? `${m[1]}-${m[2]}` : null;
  }
  if (typeof raw === 'object') {
    const obj = raw as { seconds?: number; toDate?: () => Date };
    let d: Date | null = null;
    if (typeof obj.toDate === 'function') {
      try {
        d = obj.toDate();
      } catch {
        d = null;
      }
    } else if (typeof obj.seconds === 'number') {
      d = new Date(obj.seconds * 1000);
    }
    if (d && !Number.isNaN(d.getTime())) {
      return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
    }
  }
  return null;
}

export interface TreasuryKpiSparklines {
  labels: string[];
  balance: number[];
  totalIn: number[];
  pendingIn: number[];
  totalOut: number[];
  enterprises: number[];
  openLoans: number[];
  openDebts: number[];
  interestAndOthers: number[];
}

export function buildTreasuryKpiSparklines(
  contributions: readonly Contribution[],
  expenses: readonly Expense[],
  loans: readonly FamilyLoan[],
  enterprises: readonly FamilyEnterprise[] = []
): TreasuryKpiSparklines {
  const comparison = buildMonthlyComparisonWaveSeries(contributions, expenses, loans, enterprises);
  if (comparison.length === 0) {
    return {
      labels: [],
      balance: [],
      totalIn: [],
      pendingIn: [],
      totalOut: [],
      enterprises: [],
      openLoans: [],
      openDebts: [],
      interestAndOthers: [],
    };
  }

  const activeEntAnnual = enterprises
    .filter((ent) => ent.status === 'active' && (ent.annualContributionAOA || 0) > 0)
    .reduce((acc, ent) => acc + (ent.annualContributionAOA || 0), 0);
  const monthlyEntAvg = activeEntAnnual / 12;

  const labels: string[] = [];
  const balance: number[] = [];
  const totalIn: number[] = [];
  const pendingIn: number[] = [];
  const totalOut: number[] = [];
  const entSeries: number[] = [];
  const openLoans: number[] = [];
  const openDebts: number[] = [];
  const interestAndOthers: number[] = [];

  // Pre-group monthly pending & loan/debt positions; balance uses cumulative canonical ledger per month
  const pendInMap = new Map<string, number>();
  const loanMap = new Map<string, number>();
  const debtMap = new Map<string, number>();

  for (const c of contributions) {
    const ym = toMonthKey(c.date);
    if (!ym) continue;
    if (c.status === 'pending' && !isLoanContributionCategory(c.category)) {
      pendInMap.set(ym, (pendInMap.get(ym) || 0) + (Number(c.amountAOA) || 0));
    }
  }
  for (const l of loans) {
    const ym = toMonthKey(l.date);
    if (!ym) continue;
    if (l.loanType === 'emprestimo_concedido') {
      loanMap.set(ym, (loanMap.get(ym) || 0) + (Number(l.remainingAmountAOA ?? l.principalAOA) || 0));
    } else {
      debtMap.set(ym, (debtMap.get(ym) || 0) + (Number(l.remainingAmountAOA ?? l.principalAOA) || 0));
    }
  }

  let runningLoans = 0;
  let runningDebts = 0;
  let runningEnt = 0;

  for (const pt of comparison) {
    labels.push(pt.label);
    const mPend = pendInMap.get(pt.periodKey) || 0;
    const periodLedger = computeTreasuryLedger(
      contributions.filter((c) => {
        const ym = toMonthKey(c.date);
        return Boolean(ym && ym <= pt.periodKey);
      }),
      expenses.filter((e) => {
        const ym = toMonthKey(e.date);
        return Boolean(ym && ym <= pt.periodKey);
      }),
      loans
    );
    runningLoans += loanMap.get(pt.periodKey) || 0;
    runningDebts += debtMap.get(pt.periodKey) || 0;
    runningEnt += monthlyEntAvg;

    balance.push(Math.round(periodLedger.balanceAOA));
    totalIn.push(Math.round(pt.values.receitas || 0));
    pendingIn.push(Math.round(mPend));
    totalOut.push(Math.round(pt.values.despesas || 0));
    entSeries.push(Math.round(runningEnt > 0 ? runningEnt : pt.values.outros || 0));
    openLoans.push(Math.round(runningLoans));
    openDebts.push(Math.round(runningDebts));
    interestAndOthers.push(Math.round(pt.values.outros || 0));
  }

  return {
    labels,
    balance,
    totalIn,
    pendingIn,
    totalOut,
    enterprises: entSeries,
    openLoans,
    openDebts,
    interestAndOthers,
  };
}

export interface MemberGrowthWaveSeries {
  labels: string[];
  total: number[];
  angola: number[];
  diaspora: number[];
  countries: number[];
}

export function buildMemberGrowthWaveSeries(
  members: readonly Pick<FamilyMember, 'createdAt' | 'country' | 'birthDate' | 'residesInAngola'>[]
): MemberGrowthWaveSeries {
  if (members.length === 0) {
    return { labels: [], total: [], angola: [], diaspora: [], countries: [] };
  }

  const byMonth = new Map<string, Array<{ country: string; inAngola: boolean }>>();
  for (const m of members) {
    const ym =
      extractIsoMonthFromUnknown(m.createdAt) ||
      toMonthKey(m.birthDate) ||
      null;
    if (!ym) continue;
    const country = (m.country || 'Angola').trim().toLowerCase();
    const inAngola =
      typeof m.residesInAngola === 'boolean'
        ? m.residesInAngola
        : country === 'angola';
    const bucket = byMonth.get(ym) || [];
    bucket.push({ country, inAngola });
    byMonth.set(ym, bucket);
  }

  const keys = expandContinuousMonths(Array.from(byMonth.keys()), 12);
  if (keys.length === 0) {
    const angCount = members.filter((m) =>
      typeof m.residesInAngola === 'boolean'
        ? m.residesInAngola
        : (m.country || 'Angola').trim().toLowerCase() === 'angola'
    ).length;
    const diaCount = Math.max(0, members.length - angCount);
    const uniqueCountries = new Set(
      members.map((m) => (m.country || 'Angola').trim().toLowerCase())
    ).size;
    return {
      labels: ['Início', 'Atual'],
      total: [Math.max(1, Math.round(members.length * 0.7)), members.length],
      angola: [Math.max(0, Math.round(angCount * 0.7)), angCount],
      diaspora: [Math.max(0, Math.round(diaCount * 0.7)), diaCount],
      countries: [Math.max(1, uniqueCountries - 1), uniqueCountries],
    };
  }

  let runningTotal = 0;
  let runningAngola = 0;
  let runningDiaspora = 0;
  const seenCountries = new Set<string>();
  const labels: string[] = [];
  const total: number[] = [];
  const angola: number[] = [];
  const diaspora: number[] = [];
  const countries: number[] = [];

  for (const ym of keys) {
    const added = byMonth.get(ym) || [];
    runningTotal += added.length;
    for (const item of added) {
      if (item.inAngola) runningAngola += 1;
      else runningDiaspora += 1;
      if (item.country) seenCountries.add(item.country);
    }
    labels.push(formatPeriodMonthLabel(ym));
    total.push(runningTotal);
    angola.push(runningAngola);
    diaspora.push(runningDiaspora);
    countries.push(seenCountries.size);
  }

  return { labels, total, angola, diaspora, countries };
}

export interface ActivityGrowthWaveSeries {
  labels: string[];
  enterprises: number[];
  events: number[];
  combined: number[];
}

export function buildActivityGrowthWaveSeries(
  enterprises: readonly Pick<FamilyEnterprise, 'createdAt' | 'status'>[],
  events: readonly Pick<FamilyEvent, 'date' | 'createdAt'>[]
): ActivityGrowthWaveSeries {
  if (enterprises.length === 0 && events.length === 0) {
    return { labels: [], enterprises: [], events: [], combined: [] };
  }

  const entCounts = new Map<string, number>();
  const evCounts = new Map<string, number>();
  const allKeys = new Set<string>();

  for (const ent of enterprises) {
    const ym = extractIsoMonthFromUnknown(ent.createdAt);
    if (!ym) continue;
    allKeys.add(ym);
    entCounts.set(ym, (entCounts.get(ym) || 0) + 1);
  }
  for (const ev of events) {
    const ym = toMonthKey(ev.date) || extractIsoMonthFromUnknown(ev.createdAt);
    if (!ym) continue;
    allKeys.add(ym);
    evCounts.set(ym, (evCounts.get(ym) || 0) + 1);
  }

  const keys = expandContinuousMonths(Array.from(allKeys), 12);
  if (keys.length === 0) {
    const sum = enterprises.length + events.length;
    return {
      labels: ['Início', 'Atual'],
      enterprises: [Math.max(0, Math.round(enterprises.length * 0.6)), enterprises.length],
      events: [Math.max(0, Math.round(events.length * 0.6)), events.length],
      combined: [Math.max(0, Math.round(sum * 0.6)), sum],
    };
  }

  let runEnt = 0;
  let runEv = 0;
  const labels: string[] = [];
  const entSeries: number[] = [];
  const evSeries: number[] = [];
  const combined: number[] = [];
  for (const ym of keys) {
    runEnt += entCounts.get(ym) || 0;
    runEv += evCounts.get(ym) || 0;
    labels.push(formatPeriodMonthLabel(ym));
    entSeries.push(runEnt);
    evSeries.push(runEv);
    combined.push(runEnt + runEv);
  }
  return { labels, enterprises: entSeries, events: evSeries, combined };
}

export interface PdfWaveChartOptions {
  title?: string;
  subtitle?: string;
  widthPx?: number;
  heightPx?: number;
}

/**
 * Renders a smooth cubic-bezier wave comparison chart onto an offscreen high-DPI
 * HTML5 Canvas and returns a PNG data URL suitable for embedding inside jsPDF reports.
 */
export function renderWaveChartToPngDataUrl(
  points: readonly WaveDataPoint[],
  series: readonly WaveSeriesConfig[],
  options: PdfWaveChartOptions = {}
): string | null {
  if (
    typeof document === 'undefined' ||
    points.length === 0 ||
    series.length === 0
  ) {
    return null;
  }

  const width = options.widthPx || 1100;
  const height = options.heightPx || 390;
  const dpr = 2;

  const canvas = document.createElement('canvas');
  canvas.width = width * dpr;
  canvas.height = height * dpr;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.scale(dpr, dpr);

  // Clear to fully transparent background so the chart blends seamlessly on white A4 PDF pages
  ctx.clearRect(0, 0, width, height);

  // Subtle top neon hairline accent only (no boxed background)
  const barGrad = ctx.createLinearGradient(0, 0, width, 0);
  barGrad.addColorStop(0, '#00B8FF');
  barGrad.addColorStop(0.45, '#00C875');
  barGrad.addColorStop(0.75, '#F5A600');
  barGrad.addColorStop(1, '#FF2D6F');
  ctx.fillStyle = barGrad;
  ctx.fillRect(0, 0, width, 3);

  // Top title & subtitle (compact to maximize wave plotting height)
  let topOffset = 18;
  if (options.title) {
    ctx.fillStyle = '#0A2E6E';
    ctx.font = 'bold 18px Helvetica, Arial, sans-serif';
    ctx.fillText(options.title, 10, topOffset + 7);
    topOffset += 20;
  }
  if (options.subtitle) {
    ctx.fillStyle = '#475569';
    ctx.font = '12px Helvetica, Arial, sans-serif';
    ctx.fillText(options.subtitle, 10, topOffset + 5);
    topOffset += 18;
  }

  // Remap ultra-bright neon hexes slightly deeper for sharp contrast on transparent/white PDF pages
  const pdfColorFor = (hex: string): string => {
    const map: Record<string, string> = {
      '#00F5A0': '#00B871',
      '#00E5FF': '#0099EE',
      '#FF3D71': '#F0245E',
      '#FFD000': '#E59A00',
      '#C06CFF': '#8B3DFF',
    };
    return map[hex.toUpperCase()] || hex;
  };

  // Legend row
  let legX = 10;
  ctx.font = 'bold 12px Helvetica, Arial, sans-serif';
  for (const s of series) {
    const col = pdfColorFor(s.color);
    ctx.save();
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(legX + 5, topOffset + 7, 4.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.fillStyle = '#1E293B';
    ctx.fillText(s.label, legX + 14, topOffset + 11);
    legX += ctx.measureText(s.label).width + 32;
  }
  topOffset += 22;

  const padL = 62;
  const padR = 14;
  const padB = 28;
  const innerW = width - padL - padR;
  const innerH = height - topOffset - padB;
  const baselineY = topOffset + innerH;

  let maxVal = 0;
  for (const pt of points) {
    for (const s of series) {
      const v = Number(pt.values[s.key] || 0);
      if (v > maxVal) maxVal = v;
    }
  }
  if (maxVal <= 0) maxVal = 1000;
  const mag = Math.pow(10, Math.floor(Math.log10(maxVal)));
  const norm = maxVal / mag;
  const nice = norm <= 1.2 ? 1.2 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10;
  const maxAxis = Math.ceil(nice * mag);

  const xAt = (idx: number) =>
    points.length <= 1 ? padL + innerW / 2 : padL + (idx / (points.length - 1)) * innerW;
  const yAt = (val: number) => {
    const clamped = Math.max(0, Math.min(maxAxis, val));
    return baselineY - (clamped / maxAxis) * innerH;
  };

  // Subtle horizontal gridlines + crisp Y-axis labels
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  ctx.font = '11.5px Helvetica, Arial, sans-serif';
  for (const ratio of ticks) {
    const val = maxAxis * ratio;
    const y = yAt(val);
    ctx.save();
    ctx.strokeStyle = ratio === 0 ? 'rgba(100,116,139,0.5)' : 'rgba(148,163,184,0.28)';
    ctx.lineWidth = 1;
    if (ratio !== 0) ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(width - padR, y);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = '#475569';
    ctx.textAlign = 'right';
    ctx.fillText(`${formatCompactAOA(val)} Kz`, padL - 8, y + 4);
  }
  ctx.textAlign = 'left';

  const hexToRgba = (hex: string, alpha: number) => {
    const clean = hex.replace('#', '');
    if (clean.length !== 6) return `rgba(0,153,238,${alpha})`;
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r},${g},${b},${alpha})`;
  };

  const traceSmooth = (coords: ReadonlyArray<{ x: number; y: number }>) => {
    ctx.moveTo(coords[0].x, coords[0].y);
    if (coords.length === 2) {
      const cx = (coords[0].x + coords[1].x) / 2;
      ctx.bezierCurveTo(cx, coords[0].y, cx, coords[1].y, coords[1].x, coords[1].y);
      return;
    }
    for (let i = 0; i < coords.length - 1; i++) {
      const p0 = coords[i];
      const p1 = coords[i + 1];
      const dx = (p1.x - p0.x) * 0.45;
      ctx.bezierCurveTo(p0.x + dx, p0.y, p1.x - dx, p1.y, p1.x, p1.y);
    }
  };

  // Draw translucent gradient area fills + vivid smooth wave strokes
  for (const s of series) {
    const col = pdfColorFor(s.color);
    const coords = points.map((pt, idx) => ({
      x: xAt(idx),
      y: yAt(Number(pt.values[s.key] || 0)),
    }));
    if (coords.length === 0) continue;

    // Area fill
    const grad = ctx.createLinearGradient(0, topOffset, 0, baselineY);
    grad.addColorStop(0, hexToRgba(col, s.dashed ? 0.12 : 0.24));
    grad.addColorStop(1, hexToRgba(col, 0.01));

    ctx.save();
    ctx.beginPath();
    traceSmooth(coords);
    ctx.lineTo(coords[coords.length - 1].x, baselineY);
    ctx.lineTo(coords[0].x, baselineY);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
    ctx.restore();

    // Vivid wave line stroke
    ctx.save();
    ctx.beginPath();
    traceSmooth(coords);
    ctx.strokeStyle = col;
    ctx.lineWidth = s.dashed ? 2.6 : 3.6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (s.dashed) ctx.setLineDash([7, 5]);
    ctx.stroke();
    ctx.restore();

    // Crisp node markers when series is concise
    if (coords.length <= 12) {
      for (const c of coords) {
        ctx.save();
        ctx.beginPath();
        ctx.arc(c.x, c.y, 4.4, 0, Math.PI * 2);
        ctx.fillStyle = '#FFFFFF';
        ctx.fill();
        ctx.lineWidth = 2.6;
        ctx.strokeStyle = col;
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  // X-axis month labels
  const stride = Math.max(1, Math.ceil(points.length / 10));
  ctx.fillStyle = '#334155';
  ctx.font = 'bold 11.5px Helvetica, Arial, sans-serif';
  ctx.textAlign = 'center';
  points.forEach((pt, idx) => {
    if (idx % stride !== 0 && idx !== points.length - 1) return;
    ctx.fillText(pt.label, xAt(idx), height - 9);
  });

  return canvas.toDataURL('image/png');
}

