import { FamilyLoan, LoanInterestPeriod } from '../types/family';

export interface CalculatedLoanMetrics {
  ratePercent: number;
  period: LoanInterestPeriod;
  elapsedDays: number;
  elapsedPeriods: number;
  accumulatedInterestRatePct: number;
  accumulatedInterestAOA: number;
  totalDueWithInterestAOA: number;
  remainingWithInterestAOA: number;
  settlementProgressPct: number;
  effectiveEndDate: string;
}

function parseIsoDateMs(dateStr?: string): number {
  if (!dateStr) return Date.now();
  const parsed = Date.parse(`${dateStr.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(parsed) ? Date.now() : parsed;
}

export function calculateLoanMetrics(
  loan: Pick<
    FamilyLoan,
    | 'principalAOA'
    | 'paidAmountAOA'
    | 'remainingAmountAOA'
    | 'interestRatePercent'
    | 'interestPeriod'
    | 'date'
    | 'settledDate'
    | 'status'
  >,
  defaultRatePercent = 0,
  defaultPeriod: LoanInterestPeriod = 'monthly',
  referenceDate?: string
): CalculatedLoanMetrics {
  const ratePercent =
    typeof loan.interestRatePercent === 'number' && !Number.isNaN(loan.interestRatePercent)
      ? Math.max(0, loan.interestRatePercent)
      : Math.max(0, defaultRatePercent || 0);

  const period: LoanInterestPeriod = loan.interestPeriod || defaultPeriod || 'monthly';
  const todayIso = new Date().toISOString().slice(0, 10);
  const effectiveEndDate =
    loan.status === 'settled' && loan.settledDate
      ? loan.settledDate
      : referenceDate || todayIso;

  const startMs = parseIsoDateMs(loan.date);
  const endMs = parseIsoDateMs(effectiveEndDate);
  const elapsedDays = Math.max(0, Math.floor((endMs - startMs) / 86400000));

  const rawPeriods = period === 'annual' ? elapsedDays / 365 : elapsedDays / 30;
  const elapsedPeriods = Number(rawPeriods.toFixed(2));
  const accumulatedInterestRatePct = Number((ratePercent * elapsedPeriods).toFixed(2));
  const accumulatedInterestAOA = Math.round(
    loan.principalAOA * (accumulatedInterestRatePct / 100)
  );
  const totalDueWithInterestAOA = Math.round(loan.principalAOA + accumulatedInterestAOA);
  const remainingWithInterestAOA =
    loan.status === 'settled'
      ? 0
      : Math.max(0, Math.round(totalDueWithInterestAOA - (loan.paidAmountAOA || 0)));

  const settlementProgressPct =
    loan.status === 'settled'
      ? 100
      : totalDueWithInterestAOA > 0
      ? Math.min(100, Math.round(((loan.paidAmountAOA || 0) / totalDueWithInterestAOA) * 100))
      : 100;

  return {
    ratePercent,
    period,
    elapsedDays,
    elapsedPeriods,
    accumulatedInterestRatePct,
    accumulatedInterestAOA,
    totalDueWithInterestAOA,
    remainingWithInterestAOA,
    settlementProgressPct,
    effectiveEndDate,
  };
}

export function formatInterestRateLabel(
  ratePercent: number,
  period: LoanInterestPeriod
): string {
  return `${ratePercent.toFixed(ratePercent % 1 === 0 ? 0 : 1)}%/${
    period === 'annual' ? 'ano' : 'mês'
  }`;
}
