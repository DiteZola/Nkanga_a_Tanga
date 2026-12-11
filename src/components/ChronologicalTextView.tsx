import React, { useMemo } from 'react';
import { Calendar } from 'lucide-react';
import { hasChronologicalMarkers, parseChronologicalSlices } from '../lib/chronology';

interface ChronologicalTextViewProps {
  text?: string;
  fallbackDateLabel?: string;
  renderText?: (sliceText: string) => React.ReactNode;
  className?: string;
  compact?: boolean;
  title?: string;
}

/**
 * Displays a single unified text field parsed into chronologically ordered segments (`@1980`, `@12/04/2001`).
 * When no `@data` markers exist, falls back cleanly to standard paragraph rendering.
 */
export const ChronologicalTextView: React.FC<ChronologicalTextViewProps> = ({
  text,
  fallbackDateLabel,
  renderText,
  className = '',
  compact = false,
  title,
}) => {
  const hasMarkers = useMemo(() => hasChronologicalMarkers(text), [text]);
  const slices = useMemo(
    () => parseChronologicalSlices(text, fallbackDateLabel),
    [text, fallbackDateLabel]
  );

  if (!text?.trim()) return null;

  const titleEl = title ? (
    <p className="text-[11px] font-bold text-[#0A2E6E] mb-2 uppercase tracking-wide">
      {title}
    </p>
  ) : null;

  if (!hasMarkers) {
    return (
      <div className={className}>
        {titleEl}
        {renderText ? renderText(text) : <span className="whitespace-pre-line">{text}</span>}
      </div>
    );
  }

  return (
    <div className={className}>
      {titleEl}
      <div className="space-y-2.5">
        {slices.map((slice) => (
          <div
            key={slice.id}
            className={`relative pl-3.5 border-l-2 border-[#0A2E6E]/25 ${
              compact ? 'py-1' : 'py-1.5 bg-slate-50/70 rounded-r-lg pr-3'
            }`}
          >
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#0A2E6E]/10 text-[#0A2E6E] text-[11px] font-bold mb-1">
              <Calendar className="w-3 h-3" />
              {slice.displayDate}
            </span>
            <div className="text-sm text-slate-700 leading-relaxed whitespace-pre-line">
              {renderText ? renderText(slice.text) : slice.text}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

interface ChronologicalMarkerBarProps {
  onInsertMarker?: (marker: string) => void;
  value?: string;
  onChange?: (nextValue: string) => void;
  className?: string;
}

export const ChronologicalMarkerBar: React.FC<ChronologicalMarkerBarProps> = ({
  onInsertMarker,
  value = '',
  onChange,
  className = '',
}) => {
  const emitMarker = (marker: string) => {
    if (onInsertMarker) {
      onInsertMarker(marker);
      return;
    }
    if (onChange) {
      const trimmedEnd = value.trimEnd();
      const next = trimmedEnd ? `${trimmedEnd}\n${marker}` : marker;
      onChange(next);
    }
  };

  return (
    <div className={`flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 mt-1 ${className}`}>
      <span>
        Dica cronológica: use <code className="px-1 py-0.5 bg-slate-100 rounded text-[#0A2E6E] font-semibold">@1980</code> ou{' '}
        <code className="px-1 py-0.5 bg-slate-100 rounded text-[#0A2E6E] font-semibold">@12/04/2001</code> no mesmo texto para fatiar e ordenar do mais antigo para o mais novo.
      </span>
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => emitMarker(`@${new Date().getFullYear()} `)}
          className="px-2 py-0.5 rounded bg-[#0A2E6E]/10 text-[#0A2E6E] font-semibold hover:bg-[#0A2E6E]/20 transition-colors"
        >
          + @Ano
        </button>
        <button
          type="button"
          onClick={() => {
            const d = new Date();
            const label = `${String(d.getDate()).padStart(2, '0')}/${String(
              d.getMonth() + 1
            ).padStart(2, '0')}/${d.getFullYear()}`;
            emitMarker(`@${label} `);
          }}
          className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 font-semibold hover:bg-slate-200 transition-colors"
        >
          + @Dia/Mês/Ano
        </button>
      </div>
    </div>
  );
};
