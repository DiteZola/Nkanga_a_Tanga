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
import { isMeetingEvent } from './treasuryUtils';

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
  { key: 'receitas', label: 'Receitas (Contribuições)', color: '#059669' },
  { key: 'despesas', label: 'Despesas', color: '#DC2626' },
  { key: 'emprestimos', label: 'Empréstimos Concedidos', color: '#D97706' },
  { key: 'outros', label: 'Dívidas & Empresas', color: '#7C3AED' },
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

  for (const c of contributions) {
    const ym = toMonthKey(c.date);
    if (!ym) continue;
    ensure(ym).receitas += Number(c.amountAOA) || 0;
  }

  for (const e of expenses) {
    const ym = toMonthKey(e.date);
    if (!ym) continue;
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
  { key: 'membro', label: 'Contribuições do Membro', color: '#155EEF' },
  { key: 'mediaFamilia', label: 'Média por Contribuinte', color: '#059669', dashed: true },
  { key: 'emprestimos', label: 'Empréstimos / Dívidas', color: '#D97706' },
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
  const memberContribs = contributions.filter((c) =>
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

  // Family average per active contributor per month
  const familyMonthly = new Map<string, { total: number; contributors: Set<string> }>();
  for (const c of contributions) {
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
