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

export interface ComparativeSparklineSeries {
  label: string;
  values: readonly number[];
  color: string;
  dashed?: boolean;
}

export interface ComparativeWaveSparklineProps {
  series: readonly ComparativeSparklineSeries[];
  height?: number;
  tone?: 'light' | 'dark';
  className?: string;
  showLegend?: boolean;
  fillContainer?: boolean;
  ariaLabel?: string;
}

/**
 * Remaps neon colors slightly deeper on transparent light backgrounds so curves
 * stay super sharp, radiant, and readable without needing a dark box behind them.
 */
function adaptColorForTone(hex: string, tone: 'light' | 'dark'): string {
  if (tone === 'dark') return hex;
  const lightMap: Record<string, string> = {
    '#00F5A0': '#00B871',
    '#00E5FF': '#0099EE',
    '#FF3D71': '#F0245E',
    '#FFD000': '#E59A00',
    '#C06CFF': '#8B3DFF',
  };
  return lightMap[hex.toUpperCase()] || hex;
}

/**
 * Transparent multi-series comparative animated neon wave chart that stretches
 * generously across the full width and height of its parent card area.
 */
export const ComparativeWaveSparkline: React.FC<ComparativeWaveSparklineProps> = ({
  series,
  height = 68,
  tone = 'light',
  className = '',
  showLegend = true,
  fillContainer = false,
  ariaLabel = 'Gráfico ondulado comparativo em néon',
}) => {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');

  const normalized = useMemo(() => {
    const maxLen = Math.max(
      2,
      ...series.map((s) => (s.values.length === 1 ? 2 : s.values.length))
    );
    const prepared = series.map((s, sIdx) => {
      const displayColor = adaptColorForTone(s.color, tone);
      const clean = s.values.map((v) => (Number.isFinite(v) ? v : 0));
      let arr: number[];
      if (clean.length === 0) {
        arr = Array.from({ length: 6 }, (_, i) => {
          const base = 18 + sIdx * 10;
          return base + Math.round(Math.sin(i * 1.15 + sIdx * 1.65) * 8 + i * 2.5);
        });
      } else if (clean.length === 1) {
        arr = [clean[0] * 0.58, clean[0]];
      } else {
        arr = clean;
      }
      while (arr.length < maxLen) {
        arr = [arr[0], ...arr];
      }
      return { ...s, color: displayColor, arr };
    });

    const allVals = prepared.flatMap((s) => s.arr);
    const rawMin = Math.min(...allVals);
    const rawMax = Math.max(...allVals);
    // Anchor at 0 when curves span wide range; otherwise zoom smoothly so curves separate clearly
    const minVal = rawMin > 0 && rawMax > 0 && rawMin / rawMax > 0.45 ? rawMin * 0.85 : Math.min(rawMin, 0);
    const maxVal = rawMax;
    const span = maxVal - minVal;

    return { prepared, minVal, maxVal, span };
  }, [series, tone]);

  const w = 320;
  const h = Math.max(48, height);
  const padT = 6;
  const padB = 3;
  const innerH = h - padT - padB;
  const isDark = tone === 'dark';

  return (
    <div
      className={`relative w-full bg-transparent overflow-hidden ${
        fillContainer ? 'h-full' : ''
      } ${className}`}
    >
      {showLegend && normalized.prepared.length > 0 && (
        <div className="px-3.5 pb-1 flex flex-wrap items-center gap-x-3 gap-y-0.5">
          {normalized.prepared.map((s) => (
            <span
              key={s.label}
              className={`inline-flex items-center gap-1 text-[10px] font-semibold tracking-tight leading-none ${
                isDark ? 'text-blue-100/95' : 'text-slate-600'
              }`}
            >
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={{
                  backgroundColor: s.color,
                  boxShadow: isDark ? `0 0 7px ${s.color}` : `0 0 5px ${s.color}99`,
                }}
              />
              <span>{s.label}</span>
            </span>
          ))}
        </div>
      )}

      <svg
        viewBox={`0 0 ${w} ${h}`}
        preserveAspectRatio="none"
        className={`w-full block select-none ${fillContainer ? 'h-full' : ''}`}
        style={fillContainer ? undefined : { height: `${h}px` }}
        role="img"
        aria-label={ariaLabel}
      >
        <defs>
          <filter id={`glow_${uid}`} x="-10%" y="-30%" width="120%" height="160%">
            <feGaussianBlur stdDeviation={isDark ? '2.1' : '1.4'} result="coloredBlur" />
            <feMerge>
              <feMergeNode in="coloredBlur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
          {normalized.prepared.map((s, idx) => (
            <linearGradient
              key={s.label}
              id={`sp_${uid}_${idx}`}
              x1="0"
              y1="0"
              x2="0"
              y2="1"
            >
              <stop
                offset="0%"
                stopColor={s.color}
                stopOpacity={isDark ? (s.dashed ? 0.22 : 0.34) : s.dashed ? 0.14 : 0.26}
              />
              <stop offset="100%" stopColor={s.color} stopOpacity={0.01} />
            </linearGradient>
          ))}
        </defs>

        {/* Faint horizontal reference lines to aid visual interpretation */}
        {[0.3, 0.65].map((ratio) => (
          <line
            key={ratio}
            x1={0}
            x2={w}
            y1={h * ratio}
            y2={h * ratio}
            stroke={isDark ? 'rgba(148,163,184,0.16)' : 'rgba(148,163,184,0.22)'}
            strokeDasharray="4 5"
            strokeWidth={0.8}
          />
        ))}

        {normalized.prepared.map((s, sIdx) => {
          const coords = s.arr.map((val, idx) => {
            const x = s.arr.length <= 1 ? w / 2 : (idx / (s.arr.length - 1)) * w;
            const ratio =
              normalized.span > 0
                ? (val - normalized.minVal) / normalized.span
                : 0.25 + sIdx * 0.2;
            const y = h - padB - Math.max(0.05, Math.min(0.95, ratio)) * innerH;
            return { x, y };
          });
          const linePath = buildSmoothWavePath(coords);
          const first = coords[0];
          const last = coords[coords.length - 1];
          const areaPath = `${linePath} L ${last.x.toFixed(1)} ${h.toFixed(1)} L ${first.x.toFixed(1)} ${h.toFixed(1)} Z`;

          return (
            <g
              key={s.label}
              className={sIdx % 2 === 0 ? 'wave-area-breath' : 'wave-area-breath-slow'}
            >
              <path d={areaPath} fill={`url(#sp_${uid}_${sIdx})`} />
              <path
                d={linePath}
                pathLength={100}
                fill="none"
                stroke={s.color}
                strokeWidth={s.dashed ? 1.85 : 2.55}
                strokeDasharray={s.dashed ? '5 4' : undefined}
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
                filter={`url(#glow_${uid})`}
                className={s.dashed ? undefined : 'wave-draw'}
              />
            </g>
          );
        })}
      </svg>
    </div>
  );
};

interface TreasuryWaveChartProps {
  points: WaveDataPoint[];
  series: WaveSeriesConfig[];
  height?: number;
  tone?: 'light' | 'dark';
  emptyMessage?: string;
}

export const TreasuryWaveChart: React.FC<TreasuryWaveChartProps> = ({
  points,
  series,
  height = 290,
  tone = 'light',
  emptyMessage = 'Sem dados financeiros suficientes para desenhar o gráfico ondulado.',
}) => {
  const gradPrefix = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const [hiddenKeys, setHiddenKeys] = useState<Record<string, boolean>>({});
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const isDark = tone === 'dark';

  const themedSeries = useMemo(
    () =>
      series.map((s) => ({
        ...s,
        displayColor: adaptColorForTone(s.color, tone),
      })),
    [series, tone]
  );

  const activeSeries = useMemo(
    () => themedSeries.filter((s) => !hiddenKeys[s.key]),
    [themedSeries, hiddenKeys]
  );

  // Use generous full-width responsive viewBox with tight padding so curves occupy max space
  const viewW = 920;
  const viewH = Math.max(220, height);
  const padL = 44;
  const padR = 12;
  const padT = 10;
  const padB = 26;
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
      if (series.every((s) => next[s.key])) return prev;
      return next;
    });
  };

  if (points.length === 0) {
    return (
      <div
        className={`h-40 flex items-center justify-center rounded-xl border border-dashed text-xs px-4 text-center bg-transparent ${
          isDark
            ? 'border-blue-400/30 text-blue-100/80'
            : 'border-slate-300 text-slate-500'
        }`}
      >
        {emptyMessage}
      </div>
    );
  }

  const gridTicks = [0, 0.25, 0.5, 0.75, 1];
  const labelStride = Math.max(1, Math.ceil(points.length / 10));
  const hoveredPoint = hoverIdx !== null && points[hoverIdx] ? points[hoverIdx] : null;
  const hoverX = hoverIdx !== null ? xAt(hoverIdx) : 0;

  return (
    <div className="space-y-2.5 w-full bg-transparent">
      {/* Interactive Legend */}
      <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
        {themedSeries.map((s) => {
          const isHidden = Boolean(hiddenKeys[s.key]);
          return (
            <button
              key={s.key}
              type="button"
              onClick={() => toggleSeries(s.key)}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-all ${
                isHidden
                  ? isDark
                    ? 'border-white/10 bg-transparent text-slate-400 line-through'
                    : 'border-slate-200 bg-transparent text-slate-400 line-through'
                  : isDark
                  ? 'border-white/20 bg-white/5 text-white hover:bg-white/10'
                  : 'border-slate-300/80 bg-transparent text-slate-700 hover:bg-slate-100/60'
              }`}
            >
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0"
                style={{
                  backgroundColor: isHidden ? '#94A3B8' : s.displayColor,
                  boxShadow: isHidden ? undefined : `0 0 8px ${s.displayColor}CC`,
                }}
              />
              <span>{s.label}</span>
            </button>
          );
        })}
      </div>

      {/* Full-Width Transparent Animated Neon Wave SVG Canvas */}
      <div className="relative w-full overflow-x-auto bg-transparent">
        <svg
          viewBox={`0 0 ${viewW} ${viewH}`}
          preserveAspectRatio="xMidYMid meet"
          className="w-full block min-w-[320px] select-none bg-transparent"
          style={{ minHeight: `${Math.max(210, Math.round(height * 0.85))}px`, maxHeight: `${height + 40}px` }}
          role="img"
          aria-label="Gráfico ondulado comparativo em néon da Caixa da Família"
          onMouseLeave={() => setHoverIdx(null)}
        >
          <defs>
            <filter id={`nglow_${gradPrefix}`} x="-10%" y="-25%" width="120%" height="150%">
              <feGaussianBlur stdDeviation={isDark ? '2.6' : '1.7'} result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            {themedSeries.map((s) => (
              <linearGradient
                key={s.key}
                id={`${gradPrefix}_${s.key}`}
                x1="0"
                y1="0"
                x2="0"
                y2="1"
              >
                <stop
                  offset="0%"
                  stopColor={s.displayColor}
                  stopOpacity={isDark ? (s.dashed ? 0.16 : 0.3) : s.dashed ? 0.12 : 0.24}
                />
                <stop offset="100%" stopColor={s.displayColor} stopOpacity={0.01} />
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
                  stroke={
                    ratio === 0
                      ? isDark
                        ? 'rgba(148,163,184,0.45)'
                        : 'rgba(100,116,139,0.38)'
                      : isDark
                      ? 'rgba(148,163,184,0.16)'
                      : 'rgba(148,163,184,0.28)'
                  }
                  strokeDasharray={ratio === 0 ? undefined : '4 5'}
                  strokeWidth={1}
                />
                <text
                  x={padL - 8}
                  y={y + 3.5}
                  textAnchor="end"
                  className={`text-[11px] font-mono ${
                    isDark ? 'fill-blue-200/80' : 'fill-slate-500'
                  }`}
                >
                  {formatCompactAOA(val)}
                </text>
              </g>
            );
          })}

          {/* Animated Neon Area + Wave curves */}
          {activeSeries.map((s, sIdx) => {
            const coords = points.map((pt, idx) => ({
              x: xAt(idx),
              y: yAt(Number(pt.values[s.key] || 0)),
            }));
            const linePath = buildSmoothWavePath(coords);
            const first = coords[0];
            const last = coords[coords.length - 1];
            const areaPath = `${linePath} L ${last.x.toFixed(1)} ${baselineY.toFixed(1)} L ${first.x.toFixed(1)} ${baselineY.toFixed(1)} Z`;

            return (
              <g
                key={s.key}
                className={sIdx % 2 === 0 ? 'wave-area-breath' : 'wave-area-breath-slow'}
              >
                <path d={areaPath} fill={`url(#${gradPrefix}_${s.key})`} />
                <path
                  d={linePath}
                  pathLength={100}
                  fill="none"
                  stroke={s.displayColor}
                  strokeWidth={s.dashed ? 2.4 : 3.2}
                  strokeDasharray={s.dashed ? '7 5' : undefined}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  filter={`url(#nglow_${gradPrefix})`}
                  className={s.dashed ? undefined : 'wave-draw'}
                />
                {coords.map((pt, idx) => {
                  const showDot =
                    hoverIdx === idx || points.length <= 10 || idx === coords.length - 1;
                  if (!showDot) return null;
                  return (
                    <circle
                      key={`${s.key}-${idx}`}
                      cx={pt.x}
                      cy={pt.y}
                      r={hoverIdx === idx ? 5.8 : 3.6}
                      fill={isDark ? '#071A3E' : '#FFFFFF'}
                      stroke={s.displayColor}
                      strokeWidth={2.4}
                      filter={`url(#nglow_${gradPrefix})`}
                      className={
                        idx === coords.length - 1
                          ? 'wave-node-pulse'
                          : 'transition-all duration-150'
                      }
                    />
                  );
                })}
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
              stroke={isDark ? '#00E5FF' : '#0099EE'}
              strokeOpacity={0.55}
              strokeDasharray="3 3"
              strokeWidth={1.3}
            />
          )}

          {/* X-axis month labels */}
          {points.map((pt, idx) => {
            if (idx % labelStride !== 0 && idx !== points.length - 1) return null;
            return (
              <text
                key={pt.periodKey}
                x={xAt(idx)}
                y={viewH - 7}
                textAnchor="middle"
                className={`text-[11px] font-medium ${
                  hoverIdx === idx
                    ? isDark
                      ? 'fill-[#00E5FF] font-bold'
                      : 'fill-[#0A2E6E] font-bold'
                    : isDark
                    ? 'fill-blue-100/80'
                    : 'fill-slate-600'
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
          <div className="mt-1.5 px-3 py-2 rounded-lg bg-[#0A2E6E]/92 backdrop-blur-xs border border-cyan-400/35 text-white text-[11px] flex flex-wrap items-center justify-between gap-2 shadow-sm">
            <span className="font-bold text-[#FFD000]">{hoveredPoint.label}</span>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              {activeSeries.map((s) => (
                <span key={s.key} className="inline-flex items-center gap-1.5 tabular-nums">
                  <span
                    className="w-2 h-2 rounded-full"
                    style={{
                      backgroundColor: s.displayColor,
                      boxShadow: `0 0 6px ${s.displayColor}`,
                    }}
                  />
                  <span className="text-blue-200">{s.label}:</span>
                  <strong className="font-mono text-white">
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
  height = 290,
}) => {
  const points = useMemo(
    () => buildMonthlyComparisonWaveSeries(contributions, expenses, loans, enterprises),
    [contributions, expenses, loans, enterprises]
  );

  return (
    <div className="w-full bg-transparent border border-[#DCE6F5] rounded-2xl p-3 sm:p-4 space-y-2.5">
      <div className="flex flex-wrap items-start justify-between gap-2 px-0.5">
        <div className="space-y-0.5">
          <div className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-bold text-[#0A2E6E]">
            <Activity className="w-4 h-4 text-[#0099EE]" />
            <span>{title}</span>
          </div>
          <p className="text-[11px] text-slate-500">{subtitle}</p>
        </div>
        {points.length > 0 && (
          <span className="text-[11px] font-semibold text-[#0A2E6E] border border-[#DCE6F5] bg-transparent px-2.5 py-0.5 rounded-md">
            {points.length} mês(es)
          </span>
        )}
      </div>
      <TreasuryWaveChart
        points={points}
        series={COMPARISON_WAVE_SERIES}
        height={height}
        tone="light"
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
    <div className="w-full bg-transparent border border-[#BFD3F5] rounded-2xl p-3 sm:p-4 space-y-2.5">
      <div className="flex flex-wrap items-start justify-between gap-2 px-0.5">
        <div className="space-y-0.5">
          <div className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-bold text-[#0A2E6E]">
            <TrendingUp className="w-4 h-4 text-[#00B871]" />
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
            className="text-xs font-semibold text-[#0099EE] hover:underline"
          >
            Limpar seleção
          </button>
        )}
      </div>

      {/* Transparent Individual KPI Strip */}
      <div className={`grid grid-cols-2 ${compact ? 'sm:grid-cols-4' : 'lg:grid-cols-4'} gap-2`}>
        <div className="bg-transparent border border-[#DCE6F5] rounded-lg px-3 py-1.5">
          <div className="text-[10px] font-semibold text-slate-500">Total Contribuído</div>
          <div className="text-xs sm:text-sm font-extrabold text-[#0099EE] tabular-nums">
            {formatAOA(timeline.totalContributedAOA)}
          </div>
          <div className="text-[10px] text-[#00B871] tabular-nums">
            Confirmado: {formatAOA(timeline.confirmedAOA)}
          </div>
        </div>
        <div className="bg-transparent border border-[#DCE6F5] rounded-lg px-3 py-1.5">
          <div className="text-[10px] font-semibold text-slate-500">Nº Contribuições</div>
          <div className="text-xs sm:text-sm font-extrabold text-[#00B871] tabular-nums">
            {timeline.contributionCount}
          </div>
          <div className="text-[10px] text-slate-500">
            {timeline.pendingAOA > 0
              ? `Pendente: ${formatAOA(timeline.pendingAOA)}`
              : 'Sem pendências'}
          </div>
        </div>
        <div className="bg-transparent border border-[#DCE6F5] rounded-lg px-3 py-1.5">
          <div className="text-[10px] font-semibold text-slate-500">Empréstimos / Dívidas</div>
          <div className="text-xs sm:text-sm font-extrabold text-[#E59A00] tabular-nums">
            {formatAOA(timeline.openLoansAOA)}
          </div>
          <div className="text-[10px] text-slate-500">{timeline.loansCount} registo(s)</div>
        </div>
        <div className="bg-transparent border border-[#DCE6F5] rounded-lg px-3 py-1.5">
          <div className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-500">
            <Users className="w-3 h-3 text-[#8B3DFF]" />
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
        height={compact ? 235 : 275}
        tone="light"
        emptyMessage="Ainda não existem movimentos financeiros datados para este membro."
      />
    </div>
  );
};
