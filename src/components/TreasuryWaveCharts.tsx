import React, { useId, useMemo, useState } from 'react';
import { Activity, TrendingUp, Users } from 'lucide-react';
import {
  buildMemberTreasuryWaveTimeline,
  buildMonthlyComparisonWaveSeries,
  buildSmoothWavePath,
  COMPARISON_WAVE_SERIES,
  formatCompactAOA,
  MEMBER_WAVE_SERIES,
  WaveDataPoint,
  WaveSeriesConfig,
} from '../lib/treasuryChartUtils';
import { formatAOA } from '../lib/pdfGenerator';
import {
  Contribution,
  EventAttendance,
  Expense,
  FamilyEnterprise,
  FamilyEvent,
  FamilyLoan,
  FamilyMember,
} from '../types/family';

interface TreasuryWaveChartProps {
  points: WaveDataPoint[];
  series: WaveSeriesConfig[];
  height?: number;
  emptyMessage?: string;
}

export const TreasuryWaveChart: React.FC<TreasuryWaveChartProps> = ({
  points,
  series,
  height = 240,
  emptyMessage = 'Sem dados financeiros suficientes para desenhar o gráfico ondulado.',
}) => {
  const gradPrefix = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [hiddenKeys, setHiddenKeys] = useState<Record<string, boolean>>({});
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const activeSeries = useMemo(
    () => series.filter((s) => !hiddenKeys[s.key]),
    [series, hiddenKeys]
  );

  const viewW = 720;
  const viewH = Math.max(180, height);
  const padL = 52;
  const padR = 20;
  const padT = 18;
  const padB = 34;
  const innerW = viewW - padL - padR;
  const innerH = viewH - padT - padB;
  const baselineY = padT + innerH;

  const maxValue = useMemo(() => {
    let m = 0;
    for (const pt of points) {
      for (const s of activeSeries) {
        const v = Number(pt.values[s.key] || 0);
        if (v > m) m = v;
      }
    }
    if (m <= 0) return 1000;
    // Nice ceiling rounded cleanly
    const magnitude = Math.pow(10, Math.floor(Math.log10(m)));
    const normalized = m / magnitude;
    const nice =
      normalized <= 1.2 ? 1.2 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
    return Math.ceil(nice * magnitude);
  }, [points, activeSeries]);

  const xAt = (idx: number) => {
    if (points.length <= 1) return padL + innerW / 2;
    return padL + (idx / (points.length - 1)) * innerW;
  };
  const yAt = (val: number) => {
    const clamped = Math.max(0, Math.min(maxValue, val));
    return baselineY - (clamped / maxValue) * innerH;
  };

  const toggleSeries = (key: string) => {
    setHiddenKeys((prev) => {
      const next = { ...prev, [key]: !prev[key] };
      // Prevent hiding every single series at once
      if (series.every((s) => next[s.key])) return prev;
      return next;
    });
  };

  if (points.length === 0) {
    return (
      <div className="h-36 flex items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/70 text-xs text-slate-500 px-4 text-center">
        {emptyMessage}
      </div>
    );
  }

  const gridTicks = [0, 0.25, 0.5, 0.75, 1];
  const labelStride = Math.max(1, Math.ceil(points.length / 8));
  const hoveredPoint = hoverIdx !== null && points[hoverIdx] ? points[hoverIdx] : null;
  const hoverX = hoverIdx !== null ? xAt(hoverIdx) : 0;

  return (
    <div className="space-y-3">
      {/* Interactive legend */}
      <div className="flex flex-wrap items-center gap-2">
        {series.map((s) => {
          const isHidden = Boolean(hiddenKeys[s.key]);
          return (
            <button
              key={s.key}
              type="button"
              onClick={() => toggleSeries(s.key)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-all ${
                isHidden
                  ? 'border-slate-200 bg-slate-50 text-slate-400 line-through'
                  : 'border-[#DCE6F5] bg-white text-slate-700 hover:bg-slate-50 shadow-2xs'
              }`}
            >
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0"
                style={{
                  backgroundColor: isHidden ? '#CBD5E1' : s.color,
                  opacity: s.dashed ? 0.85 : 1,
                }}
              />
              <span>{s.label}</span>
            </button>
          );
        })}
      </div>

      {/* Smooth Wave SVG Canvas */}
      <div className="relative w-full overflow-x-auto">
        <svg
          viewBox={`0 0 ${viewW} ${viewH}`}
          className="w-full h-auto min-w-[340px] select-none"
          role="img"
          aria-label="Gráfico ondulado comparativo da Caixa da Família"
          onMouseLeave={() => setHoverIdx(null)}
        >
          <defs>
            {series.map((s) => (
              <linearGradient
                key={s.key}
                id={`${gradPrefix}_${s.key}`}
                x1="0"
                y1="0"
                x2="0"
                y2="1"
              >
                <stop offset="0%" stopColor={s.color} stopOpacity={s.dashed ? 0.14 : 0.28} />
                <stop offset="100%" stopColor={s.color} stopOpacity={0.01} />
              </linearGradient>
            ))}
          </defs>

          {/* Subtle horizontal gridlines + Y labels */}
          {gridTicks.map((ratio) => {
            const val = maxValue * ratio;
            const y = yAt(val);
            return (
              <g key={ratio}>
                <line
                  x1={padL}
                  x2={viewW - padR}
                  y1={y}
                  y2={y}
                  stroke={ratio === 0 ? '#CBD5E1' : '#E2E8F0'}
                  strokeDasharray={ratio === 0 ? undefined : '4 4'}
                  strokeWidth={1}
                />
                <text
                  x={padL - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  className="fill-slate-400 text-[10px] font-mono"
                >
                  {formatCompactAOA(val)}
                </text>
              </g>
            );
          })}

          {/* Area + Wave curves */}
          {activeSeries.map((s) => {
            const coords = points.map((pt, idx) => ({
              x: xAt(idx),
              y: yAt(Number(pt.values[s.key] || 0)),
            }));
            const linePath = buildSmoothWavePath(coords);
            const first = coords[0];
            const last = coords[coords.length - 1];
            const areaPath = `${linePath} L ${last.x.toFixed(1)} ${baselineY.toFixed(1)} L ${first.x.toFixed(1)} ${baselineY.toFixed(1)} Z`;

            return (
              <g key={s.key}>
                <path d={areaPath} fill={`url(#${gradPrefix}_${s.key})`} />
                <path
                  d={linePath}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={s.dashed ? 2 : 2.6}
                  strokeDasharray={s.dashed ? '6 4' : undefined}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {coords.map((pt, idx) => (
                  <circle
                    key={`${s.key}-${idx}`}
                    cx={pt.x}
                    cy={pt.y}
                    r={hoverIdx === idx ? 4.8 : points.length <= 8 ? 3 : 0}
                    fill="#FFFFFF"
                    stroke={s.color}
                    strokeWidth={2}
                    className="transition-all duration-150"
                  />
                ))}
              </g>
            );
          })}

          {/* Hover vertical guideline */}
          {hoveredPoint && (
            <line
              x1={hoverX}
              x2={hoverX}
              y1={padT}
              y2={baselineY}
              stroke="#94A3B8"
              strokeDasharray="3 3"
              strokeWidth={1.2}
            />
          )}

          {/* X-axis month labels */}
          {points.map((pt, idx) => {
            if (idx % labelStride !== 0 && idx !== points.length - 1) return null;
            return (
              <text
                key={pt.periodKey}
                x={xAt(idx)}
                y={viewH - 10}
                textAnchor="middle"
                className={`text-[10px] font-medium ${
                  hoverIdx === idx ? 'fill-[#0A2E6E] font-bold' : 'fill-slate-500'
                }`}
              >
                {pt.label}
              </text>
            );
          })}

          {/* Invisible hit columns for crisp hover/touch feedback */}
          {points.map((pt, idx) => {
            const x = xAt(idx);
            const colW = points.length > 1 ? innerW / (points.length - 1) : innerW;
            return (
              <rect
                key={`hit-${pt.periodKey}`}
                x={Math.max(padL, x - colW / 2)}
                y={padT}
                width={colW}
                height={innerH}
                fill="transparent"
                className="cursor-crosshair"
                onMouseEnter={() => setHoverIdx(idx)}
                onClick={() => setHoverIdx(idx === hoverIdx ? null : idx)}
              />
            );
          })}
        </svg>

        {/* Tooltip summary bar */}
        {hoveredPoint && (
          <div className="mt-1 px-3 py-2 rounded-lg bg-[#0A2E6E] text-white text-[11px] flex flex-wrap items-center justify-between gap-2 shadow-sm">
            <span className="font-bold text-[#F4B400]">{hoveredPoint.label}</span>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              {activeSeries.map((s) => (
                <span key={s.key} className="inline-flex items-center gap-1.5 tabular-nums">
                  <span
                    className="w-2 h-2 rounded-full"
                    style={{ backgroundColor: s.color }}
                  />
                  <span className="text-blue-100">{s.label}:</span>
                  <strong className="font-mono">
                    {formatAOA(Number(hoveredPoint.values[s.key] || 0))}
                  </strong>
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

interface TreasuryComparisonWaveCardProps {
  contributions: Contribution[];
  expenses: Expense[];
  loans: FamilyLoan[];
  enterprises: FamilyEnterprise[];
  title?: string;
  subtitle?: string;
  height?: number;
}

export const TreasuryComparisonWaveCard: React.FC<TreasuryComparisonWaveCardProps> = ({
  contributions,
  expenses,
  loans,
  enterprises,
  title = 'Comparação Ondulada da Caixa',
  subtitle = 'Evolução mensal de receitas (contribuições), despesas, empréstimos concedidos e dívidas/empresas.',
  height = 240,
}) => {
  const points = useMemo(
    () => buildMonthlyComparisonWaveSeries(contributions, expenses, loans, enterprises),
    [contributions, expenses, loans, enterprises]
  );

  return (
    <div className="bg-white border border-[#DCE6F5] rounded-xl p-4 sm:p-5 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5">
          <div className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-bold text-[#0A2E6E]">
            <Activity className="w-4 h-4 text-[#155EEF]" />
            <span>{title}</span>
          </div>
          <p className="text-[11px] text-slate-500">{subtitle}</p>
        </div>
        {points.length > 0 && (
          <span className="text-[11px] font-semibold text-slate-500 bg-slate-100 px-2.5 py-1 rounded-md">
            {points.length} mês(es)
          </span>
        )}
      </div>
      <TreasuryWaveChart
        points={points}
        series={COMPARISON_WAVE_SERIES}
        height={height}
        emptyMessage="Registe contribuições, gastos ou empréstimos datados para visualizar as ondas comparativas."
      />
    </div>
  );
};

interface MemberTreasuryWaveCardProps {
  target: { memberId?: string; linkedUid?: string; displayName: string };
  contributions: Contribution[];
  loans: FamilyLoan[];
  events?: FamilyEvent[];
  attendancesByEvent?: Record<string, EventAttendance[]>;
  allMembers?: FamilyMember[];
  compact?: boolean;
  onClearSelection?: () => void;
}

export const MemberTreasuryWaveCard: React.FC<MemberTreasuryWaveCardProps> = ({
  target,
  contributions,
  loans,
  events = [],
  attendancesByEvent = {},
  allMembers = [],
  compact = false,
  onClearSelection,
}) => {
  const timeline = useMemo(
    () =>
      buildMemberTreasuryWaveTimeline(
        target,
        contributions,
        loans,
        events,
        attendancesByEvent,
        allMembers
      ),
    [target, contributions, loans, events, attendancesByEvent, allMembers]
  );

  return (
    <div className="bg-gradient-to-br from-[#F8FAFF] to-white border border-[#BFD3F5] rounded-xl p-4 sm:p-5 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5">
          <div className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-bold text-[#0A2E6E]">
            <TrendingUp className="w-4 h-4 text-[#155EEF]" />
            <span>Evolução Individual na Caixa — {timeline.displayName}</span>
          </div>
          <p className="text-[11px] text-slate-500">
            Comparação mensal das contribuições individuais face à média dos contribuintes e empréstimos/dívidas.
          </p>
        </div>
        {onClearSelection && (
          <button
            type="button"
            onClick={onClearSelection}
            className="text-xs font-semibold text-[#155EEF] hover:underline"
          >
            Limpar seleção
          </button>
        )}
      </div>

      {/* Individual KPI Strip */}
      <div className={`grid grid-cols-2 ${compact ? 'sm:grid-cols-4' : 'lg:grid-cols-4'} gap-2`}>
        <div className="bg-white border border-blue-100 rounded-lg px-3 py-2">
          <div className="text-[10px] font-semibold text-slate-500">Total Contribuído</div>
          <div className="text-xs sm:text-sm font-extrabold text-[#0A2E6E] tabular-nums">
            {formatAOA(timeline.totalContributedAOA)}
          </div>
          <div className="text-[10px] text-emerald-700 tabular-nums">
            Confirmado: {formatAOA(timeline.confirmedAOA)}
          </div>
        </div>
        <div className="bg-white border border-emerald-100 rounded-lg px-3 py-2">
          <div className="text-[10px] font-semibold text-slate-500">Nº Contribuições</div>
          <div className="text-xs sm:text-sm font-extrabold text-emerald-700 tabular-nums">
            {timeline.contributionCount}
          </div>
          <div className="text-[10px] text-slate-500">
            {timeline.pendingAOA > 0
              ? `Pendente: ${formatAOA(timeline.pendingAOA)}`
              : 'Sem pendências'}
          </div>
        </div>
        <div className="bg-white border border-amber-100 rounded-lg px-3 py-2">
          <div className="text-[10px] font-semibold text-slate-500">Empréstimos / Dívidas</div>
          <div className="text-xs sm:text-sm font-extrabold text-amber-700 tabular-nums">
            {formatAOA(timeline.openLoansAOA)}
          </div>
          <div className="text-[10px] text-slate-500">{timeline.loansCount} registo(s)</div>
        </div>
        <div className="bg-white border border-indigo-100 rounded-lg px-3 py-2">
          <div className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-500">
            <Users className="w-3 h-3 text-[#155EEF]" />
            <span>Assiduidade</span>
          </div>
          <div className="text-xs sm:text-sm font-extrabold text-[#0A2E6E] tabular-nums">
            {timeline.totalMeetings > 0 ? `${timeline.attendancePct}%` : '—'}
          </div>
          <div className="text-[10px] text-slate-500">
            {timeline.totalMeetings > 0
              ? `${timeline.meetingsAttended}/${timeline.totalMeetings} reuniões`
              : 'Sem reuniões'}
          </div>
        </div>
      </div>

      <TreasuryWaveChart
        points={timeline.points}
        series={MEMBER_WAVE_SERIES}
        height={compact ? 195 : 225}
        emptyMessage="Ainda não existem movimentos financeiros datados para este membro."
      />
    </div>
  );
};
