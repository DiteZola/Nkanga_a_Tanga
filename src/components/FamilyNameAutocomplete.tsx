import React, { useMemo, useState } from 'react';
import { normalizeText } from '../lib/antiDuplication';

interface FamilyNameAutocompleteProps {
  value: string;
  onChange: (value: string) => void;
  suggestions: string[];
  placeholder?: string;
  maxLength?: number;
  className?: string;
  required?: boolean;
  disabled?: boolean;
  id?: string;
}

export const FamilyNameAutocomplete: React.FC<FamilyNameAutocompleteProps> = ({
  value,
  onChange,
  suggestions,
  placeholder = 'Ex: Ne Nkanga',
  maxLength = 80,
  className = 'w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white',
  required,
  disabled,
  id,
}) => {
  const [open, setOpen] = useState(false);

  const filtered = useMemo(() => {
    const cleanList = Array.from(
      new Set(
        suggestions
          .map((s) => s.trim())
          .filter((s) => s.length >= 2)
      )
    );
    const q = normalizeText(value);
    if (!q) return cleanList.slice(0, 10);

    const matched = cleanList.filter((item) => normalizeText(item).includes(q));
    return matched
      .sort((a, b) => {
        const aStarts = normalizeText(a).startsWith(q) ? 0 : 1;
        const bStarts = normalizeText(b).startsWith(q) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
        return a.localeCompare(b);
      })
      .slice(0, 10);
  }, [suggestions, value]);

  return (
    <div className="relative">
      <input
        id={id}
        type="text"
        value={value}
        required={required}
        disabled={disabled}
        maxLength={maxLength}
        autoComplete="off"
        placeholder={placeholder}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 180)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false);
        }}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        className={className}
      />

      {open && !disabled && filtered.length > 0 && (
        <div className="absolute left-0 right-0 top-full mt-1 z-30 bg-white border border-[#DCE6F5] rounded-xl shadow-lg max-h-48 overflow-y-auto divide-y divide-slate-100">
          <div className="px-3 py-1 bg-[#F2F6FC] text-[10px] font-bold uppercase tracking-wide text-[#0A2E6E]">
            Famílias já cadastradas
          </div>
          {filtered.map((fname) => (
            <button
              key={fname}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                onChange(fname);
                setOpen(false);
              }}
              className="w-full text-left px-3 py-2 text-xs hover:bg-blue-50 flex items-center justify-between gap-2"
            >
              <span className="font-semibold text-[#0A2E6E] truncate">{fname}</span>
              {normalizeText(fname).includes('nkanga') && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-[#DCEEFF] text-[#0A2E6E] font-bold shrink-0">
                  Principal
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
