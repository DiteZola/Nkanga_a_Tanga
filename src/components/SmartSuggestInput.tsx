import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { normalizeText } from '../lib/antiDuplication';
import { FamilyImage } from './FamilyImage';

export interface SmartSuggestOption<T = unknown> {
  value: string;
  label?: string;
  subtitle?: string;
  badge?: string;
  photoUrl?: string;
  data?: T;
}

interface SmartSuggestInputProps<T = unknown> {
  value: string;
  onChange: (nextValue: string) => void;
  options: SmartSuggestOption<T>[];
  onSelectOption?: (option: SmartSuggestOption<T>) => void;
  placeholder?: string;
  className?: string;
  inputClassName?: string;
  headerLabel?: string;
  disabled?: boolean;
  required?: boolean;
  maxLength?: number;
  id?: string;
  autoComplete?: string;
  emptyShowLimit?: number;
  icon?: React.ReactNode;
}

export function SmartSuggestInput<T = unknown>({
  value,
  onChange,
  options,
  onSelectOption,
  placeholder,
  className = '',
  inputClassName = '',
  headerLabel,
  disabled = false,
  required = false,
  maxLength,
  id,
  autoComplete = 'off',
  emptyShowLimit = 8,
  icon,
}: SmartSuggestInputProps<T>) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const wrapperRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleOutside = (event: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, []);

  const filtered = useMemo(() => {
    const q = normalizeText(value);
    const dedup = new Map<string, SmartSuggestOption<T>>();
    for (const opt of options) {
      const valClean = (opt.value || '').trim();
      if (!valClean) continue;
      const key = `${normalizeText(valClean)}__${normalizeText(opt.subtitle || '')}`;
      if (!dedup.has(key)) dedup.set(key, opt);
    }
    const list = Array.from(dedup.values());
    if (!q) {
      return list.slice(0, emptyShowLimit);
    }
    const matched = list.filter((opt) => {
      const hay = normalizeText(
        `${opt.value} ${opt.label || ''} ${opt.subtitle || ''} ${opt.badge || ''}`
      );
      return hay.includes(q);
    });
    return matched
      .sort((a, b) => {
        const aPrefix = normalizeText(a.value).startsWith(q) ? 0 : 1;
        const bPrefix = normalizeText(b.value).startsWith(q) ? 0 : 1;
        if (aPrefix !== bPrefix) return aPrefix - bPrefix;
        return a.value.localeCompare(b.value);
      })
      .slice(0, 12);
  }, [options, value, emptyShowLimit]);

  useEffect(() => {
    setActiveIndex(0);
  }, [value, filtered.length]);

  const selectItem = (option: SmartSuggestOption<T>) => {
    onChange(option.value);
    onSelectOption?.(option);
    setOpen(false);
  };

  return (
    <div ref={wrapperRef} className="relative">
      <div className="relative flex items-center">
        {icon && (
          <span className="absolute left-3 text-slate-400 pointer-events-none">
            {icon}
          </span>
        )}
        <input
          id={id}
          type="text"
          value={value}
          disabled={disabled}
          required={required}
          maxLength={maxLength}
          autoComplete={autoComplete}
          placeholder={placeholder}
          onFocus={() => {
            if (!disabled) setOpen(true);
          }}
          onChange={(e) => {
            onChange(e.target.value);
            if (!disabled) setOpen(true);
          }}
          onKeyDown={(e) => {
            if (!open || filtered.length === 0) return;
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActiveIndex((prev) => (prev + 1) % filtered.length);
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActiveIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
            } else if (e.key === 'Enter' && open) {
              const target = filtered[activeIndex];
              if (target && normalizeText(target.value) !== normalizeText(value)) {
                e.preventDefault();
                selectItem(target);
              } else {
                setOpen(false);
              }
            } else if (e.key === 'Escape') {
              setOpen(false);
            }
          }}
          className={`${inputClassName || className} ${icon ? 'pl-9' : ''} pr-8`}
        />
        {options.length > 0 && !disabled && (
          <button
            type="button"
            tabIndex={-1}
            onClick={() => setOpen((v) => !v)}
            aria-label="Mostrar sugestões"
            className="absolute right-2 p-1 text-slate-400 hover:text-[#155EEF]"
          >
            <ChevronDown className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {open && !disabled && filtered.length > 0 && (
        <div
          role="listbox"
          className="absolute left-0 right-0 top-full mt-1 bg-white border border-[#DCE6F5] rounded-xl shadow-xl z-50 max-h-56 overflow-y-auto divide-y divide-slate-100"
        >
          {headerLabel && (
            <div className="px-3 py-1.5 bg-[#F2F6FC] text-[10px] font-bold uppercase tracking-wider text-[#0A2E6E] sticky top-0 z-10">
              {headerLabel}
            </div>
          )}
          {filtered.map((opt, idx) => {
            const isHighlighted = idx === activeIndex;
            const initials = opt.value.trim().slice(0, 2).toUpperCase();
            return (
              <button
                key={`${opt.value}-${opt.subtitle || idx}`}
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  selectItem(opt);
                }}
                className={`w-full px-3 py-2 text-left flex items-center gap-2.5 transition-colors ${
                  isHighlighted ? 'bg-[#F2F6FC]' : 'hover:bg-[#F8FAFF]'
                }`}
              >
                {opt.photoUrl ? (
                  <div className="w-7 h-7 rounded-full overflow-hidden border border-[#DCE6F5] shrink-0 bg-slate-100">
                    <FamilyImage
                      src={opt.photoUrl}
                      alt={opt.value}
                      className="w-full h-full object-cover"
                    />
                  </div>
                ) : opt.subtitle || opt.badge ? (
                  <div className="w-7 h-7 rounded-full bg-[#E8EFFD] text-[#0A2E6E] font-bold text-[10px] flex items-center justify-center shrink-0">
                    {initials}
                  </div>
                ) : null}

                <div className="min-w-0 flex-1">
                  <p className="text-xs font-bold text-[#0A2E6E] truncate">
                    {opt.label || opt.value}
                  </p>
                  {opt.subtitle && (
                    <p className="text-[11px] text-slate-500 truncate">{opt.subtitle}</p>
                  )}
                </div>

                {opt.badge && (
                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#FFF8E6] text-[#8A5A00] border border-[#F4B400]/40 shrink-0">
                    {opt.badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
