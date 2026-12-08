import React, { useMemo, useRef, useState } from 'react';
import { AtSign } from 'lucide-react';
import { normalizeText } from '../lib/antiDuplication';
import { FamilyMember, MemberDirectoryEntry } from '../types/family';
import { FamilyImage } from './FamilyImage';

const ROLE_DISPLAY: Record<string, string> = {
  super_admin: 'Administrador Geral',
  elder: 'Mais Velho da Família',
  secretary: 'Secretário / Registo',
  treasurer: 'Tesoureiro',
  member: 'Membro',
  friend: 'Visitante / Amigo',
};

export interface MentionCandidateItem {
  key: string;
  displayName: string;
  normalizedName: string;
  memberId?: string;
  uid?: string;
  subtitle: string;
  photoUrl?: string;
  isDeceased?: boolean;
}

export function buildMentionCatalog(
  members: FamilyMember[],
  directory: MemberDirectoryEntry[] = []
): MentionCandidateItem[] {
  const byNorm = new Map<string, MentionCandidateItem>();

  for (const m of members) {
    const norm = normalizeText(m.fullName);
    if (!norm) continue;
    byNorm.set(norm, {
      key: `mem_${m.id}`,
      displayName: m.fullName,
      normalizedName: norm,
      memberId: m.id,
      ...(m.linkedUid ? { uid: m.linkedUid } : {}),
      subtitle: `${m.memberCode} · ${
        m.vitalStatus === 'deceased' ? 'Em Memória' : `Aldeia ${m.originVillage}`
      }`,
      ...(m.photoUrl ? { photoUrl: m.photoUrl } : {}),
      isDeceased: m.vitalStatus === 'deceased',
    });
  }

  for (const d of directory) {
    const norm = normalizeText(d.displayName);
    if (!norm) continue;
    const existing = byNorm.get(norm);
    if (existing) {
      if (!existing.uid) existing.uid = d.uid;
      if (!existing.photoUrl && d.photoUrl) existing.photoUrl = d.photoUrl;
    } else {
      byNorm.set(norm, {
        key: `usr_${d.uid}`,
        displayName: d.displayName,
        normalizedName: norm,
        uid: d.uid,
        subtitle: `${ROLE_DISPLAY[d.role] || 'Membro'} · ${d.provinceOrCity || d.village}`,
        ...(d.photoUrl ? { photoUrl: d.photoUrl } : {}),
      });
    }
  }

  return Array.from(byNorm.values()).sort((a, b) =>
    a.displayName.localeCompare(b.displayName)
  );
}

export function extractMentionedMembersFromText(
  text: string,
  members: FamilyMember[],
  directory: MemberDirectoryEntry[] = []
): {
  mentionedNames: string[];
  mentionedMemberIds: string[];
  mentionedUids: string[];
} {
  if (!text || !text.includes('@')) {
    return { mentionedNames: [], mentionedMemberIds: [], mentionedUids: [] };
  }
  const catalog = buildMentionCatalog(members, directory);
  const normContent = normalizeText(text);
  const mentionedNames: string[] = [];
  const mentionedMemberIds: string[] = [];
  const mentionedUids: string[] = [];
  const seenNames = new Set<string>();

  for (const cand of catalog) {
    if (normContent.includes(`@${cand.normalizedName}`)) {
      if (!seenNames.has(cand.displayName) && mentionedNames.length < 25) {
        seenNames.add(cand.displayName);
        mentionedNames.push(cand.displayName.slice(0, 140));
      }
      if (cand.memberId && !mentionedMemberIds.includes(cand.memberId) && mentionedMemberIds.length < 25) {
        mentionedMemberIds.push(cand.memberId);
      }
      if (cand.uid && !mentionedUids.includes(cand.uid) && mentionedUids.length < 25) {
        mentionedUids.push(cand.uid);
      }
    }
  }

  return { mentionedNames, mentionedMemberIds, mentionedUids };
}

interface MentionTextareaProps {
  value: string;
  onValueChange: (nextValue: string) => void;
  members: FamilyMember[];
  directory?: MemberDirectoryEntry[];
  onMentionSelected?: (candidate: MentionCandidateItem) => void;
  rows?: number;
  singleLine?: boolean;
  maxLength?: number;
  placeholder?: string;
  required?: boolean;
  className?: string;
  showMentionButton?: boolean;
  dropdownPlacement?: 'below' | 'above';
  id?: string;
}

export const MentionTextarea: React.FC<MentionTextareaProps> = ({
  value,
  onValueChange,
  members,
  directory = [],
  onMentionSelected,
  rows = 3,
  singleLine = false,
  maxLength,
  placeholder,
  required,
  className = 'w-full px-3 py-2 text-sm border border-slate-300 rounded-lg',
  showMentionButton = true,
  dropdownPlacement = 'below',
  id,
}) => {
  const inputRef = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  const [caretPos, setCaretPos] = useState<number>(value.length);
  const [focused, setFocused] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);

  const catalog = useMemo(() => buildMentionCatalog(members, directory), [members, directory]);

  const activeTrigger = useMemo(() => {
    if (!focused) return null;
    const pos = Math.min(caretPos, value.length);
    const before = value.slice(0, pos);
    const match = before.match(/(^|\s)@([^\n@]*)$/);
    if (!match) return null;
    const prefixLen = match[1].length;
    const startIndex = before.length - (match[0].length - prefixLen);
    return {
      query: match[2],
      startIndex,
      endIndex: pos,
    };
  }, [value, caretPos, focused]);

  const suggestions = useMemo(() => {
    if (!activeTrigger) return [];
    const q = normalizeText(activeTrigger.query);
    const filtered = q
      ? catalog.filter(
          (c) =>
            c.normalizedName.includes(q) || normalizeText(c.subtitle).includes(q)
        )
      : catalog;
    return filtered.slice(0, 8);
  }, [activeTrigger, catalog]);

  const insertMention = (cand: MentionCandidateItem) => {
    const start = activeTrigger ? activeTrigger.startIndex : value.length;
    const end = activeTrigger ? activeTrigger.endIndex : value.length;
    const prefix = value.slice(0, start);
    const suffix = value.slice(end);
    const inserted = `@${cand.displayName} `;
    let next = `${prefix}${inserted}${suffix.startsWith(' ') ? suffix.slice(1) : suffix}`;
    if (typeof maxLength === 'number' && next.length > maxLength) {
      next = next.slice(0, maxLength);
    }
    onValueChange(next);
    const nextCaret = Math.min(next.length, prefix.length + inserted.length);
    setCaretPos(nextCaret);
    setHighlightedIndex(0);
    onMentionSelected?.(cand);
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextCaret, nextCaret);
      }
    });
  };

  const triggerAtSymbol = () => {
    const el = inputRef.current;
    const pos = el && typeof el.selectionStart === 'number' ? el.selectionStart : value.length;
    const before = value.slice(0, pos);
    const after = value.slice(pos);
    const needsSpace = before.length > 0 && !/\s$/.test(before);
    const token = needsSpace ? ' @' : '@';
    let next = `${before}${token}${after}`;
    if (typeof maxLength === 'number' && next.length > maxLength) {
      next = next.slice(0, maxLength);
    }
    const nextCaret = Math.min(next.length, before.length + token.length);
    onValueChange(next);
    setFocused(true);
    setCaretPos(nextCaret);
    setHighlightedIndex(0);
    requestAnimationFrame(() => {
      if (inputRef.current) {
        inputRef.current.focus();
        inputRef.current.setSelectionRange(nextCaret, nextCaret);
      }
    });
  };

  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    onValueChange(e.target.value);
    setCaretPos(e.target.selectionStart ?? e.target.value.length);
    setHighlightedIndex(0);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    if (!activeTrigger || suggestions.length === 0) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev + 1) % suggestions.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex((prev) => (prev - 1 + suggestions.length) % suggestions.length);
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      const chosen = suggestions[highlightedIndex] || suggestions[0];
      if (chosen) insertMention(chosen);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setFocused(false);
    }
  };

  const syncCaret = (e: React.SyntheticEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    const target = e.currentTarget;
    if (typeof target.selectionStart === 'number') {
      setCaretPos(target.selectionStart);
    }
  };

  return (
    <div className="relative space-y-1.5">
      {singleLine ? (
        <input
          id={id}
          ref={inputRef}
          type="text"
          value={value}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onClick={syncCaret}
          onKeyUp={syncCaret}
          onFocus={() => setFocused(true)}
          onBlur={() => setTimeout(() => setFocused(false), 160)}
          maxLength={maxLength}
          placeholder={placeholder}
          required={required}
          className={className}
        />
      ) : (
        <textarea
          id={id}
          ref={inputRef}
          rows={rows}
          value={value}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onClick={syncCaret}
          onKeyUp={syncCaret}
          onFocus={() => setFocused(true)}
          onBlur={() => setTimeout(() => setFocused(false), 160)}
          maxLength={maxLength}
          placeholder={placeholder}
          required={required}
          className={className}
        />
      )}

      {showMentionButton && catalog.length > 0 && (
        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-500">
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              triggerAtSymbol();
            }}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[#DCE6F5] bg-[#F2F6FC] text-[#0A2E6E] font-semibold hover:bg-blue-50"
          >
            <AtSign className="w-3 h-3 text-[#155EEF]" />
            <span>Identificar membro (@)</span>
          </button>
          <span className="truncate">
            Escreva <strong className="text-[#0A2E6E]">@nome</strong> para marcar membros com sugestões
          </span>
        </div>
      )}

      {activeTrigger && suggestions.length > 0 && (
        <div
          className={`absolute left-0 right-0 z-40 bg-white border border-[#DCE6F5] rounded-xl shadow-xl max-h-56 overflow-y-auto divide-y divide-slate-100 ${
            dropdownPlacement === 'above' ? 'bottom-full mb-1' : 'top-full mt-1'
          }`}
        >
          <div className="px-3 py-1.5 bg-[#F2F6FC] text-[11px] font-bold text-[#0A2E6E] flex items-center justify-between">
            <span>Sugestões de Membros (@)</span>
            <span className="text-[10px] font-normal text-slate-500">
              Clique ou prima Enter
            </span>
          </div>
          {suggestions.map((cand, idx) => (
            <button
              key={cand.key}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                insertMention(cand);
              }}
              className={`w-full text-left px-3 py-2 flex items-center gap-2.5 text-xs transition-colors ${
                idx === highlightedIndex ? 'bg-blue-50' : 'hover:bg-slate-50'
              }`}
            >
              {cand.photoUrl ? (
                <FamilyImage
                  src={cand.photoUrl}
                  alt={cand.displayName}
                  className="w-7 h-7 rounded-full object-cover border border-slate-200 shrink-0"
                />
              ) : (
                <div className="w-7 h-7 rounded-full bg-[#DCE6F5] text-[#0A2E6E] font-bold flex items-center justify-center text-[10px] shrink-0">
                  {cand.displayName.slice(0, 2).toUpperCase()}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <p className="font-bold text-[#0A2E6E] truncate">@{cand.displayName}</p>
                <p className="text-[11px] text-slate-500 truncate">{cand.subtitle}</p>
              </div>
              {cand.isDeceased && (
                <span className="text-[10px] font-semibold text-amber-800 bg-amber-50 px-1.5 py-0.5 rounded border border-amber-200 shrink-0">
                  Memória
                </span>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
