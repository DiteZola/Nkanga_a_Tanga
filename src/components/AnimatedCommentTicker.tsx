import React, { useEffect, useState } from 'react';
import { MessageCircle } from 'lucide-react';
import { FamilyImage } from './FamilyImage';

export interface TickerCommentItem {
  id: string;
  authorName: string;
  authorPhotoUrl?: string;
  text: string;
  dateLabel?: string;
}

interface AnimatedCommentTickerProps {
  comments: TickerCommentItem[];
  onOpenComments: () => void;
  intervalMs?: number;
  label?: string;
}

export const AnimatedCommentTicker: React.FC<AnimatedCommentTickerProps> = ({
  comments,
  onOpenComments,
  intervalMs = 4500,
  label = 'Comentários',
}) => {
  const [activeIdx, setActiveIdx] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    setActiveIdx((prev) => (comments.length > 0 ? prev % comments.length : 0));
  }, [comments.length]);

  useEffect(() => {
    if (comments.length <= 1 || paused) return;
    if (
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      setActiveIdx((prev) => (prev + 1) % comments.length);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [comments.length, paused, intervalMs]);

  if (!comments || comments.length === 0) return null;

  const safeIdx = activeIdx % comments.length;
  const active = comments[safeIdx];

  return (
    <div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className="rounded-xl bg-[#F4F8FF] border border-[#DCE6F5] px-3 py-2.5 transition-all"
    >
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <span className="inline-flex items-center gap-1.5 text-[11px] font-bold text-[#0A2E6E]">
          <MessageCircle className="w-3.5 h-3.5 text-[#155EEF]" />
          <span>
            {comments.length > 1
              ? `${label} (${safeIdx + 1}/${comments.length})`
              : label}
          </span>
        </span>
        <button
          type="button"
          onClick={onOpenComments}
          className="text-[11px] font-bold text-[#155EEF] hover:underline whitespace-nowrap"
        >
          Ver / Comentar
        </button>
      </div>

      <div className="relative min-h-[38px] overflow-hidden">
        {comments.map((item, idx) => {
          const isCurrent = idx === safeIdx;
          return (
            <button
              key={item.id}
              type="button"
              onClick={onOpenComments}
              aria-hidden={!isCurrent}
              tabIndex={isCurrent ? 0 : -1}
              className={`w-full text-left flex items-start gap-2 transition-all duration-500 ease-out ${
                isCurrent
                  ? 'relative opacity-100 translate-y-0'
                  : 'absolute inset-0 opacity-0 translate-y-2 pointer-events-none'
              }`}
            >
              <div className="w-6 h-6 rounded-full bg-[#DCEEFF] border border-[#DCE6F5] text-[#0A2E6E] font-bold text-[10px] flex items-center justify-center overflow-hidden shrink-0 mt-0.5">
                {item.authorPhotoUrl ? (
                  <FamilyImage
                    src={item.authorPhotoUrl}
                    alt={item.authorName}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  (item.authorName || 'MF').slice(0, 2).toUpperCase()
                )}
              </div>
              <div className="min-w-0 flex-1 text-xs">
                <p className="text-slate-700 line-clamp-2 leading-snug">
                  <span className="font-bold text-[#0A2E6E] mr-1">{item.authorName}:</span>
                  <span>{item.text}</span>
                </p>
              </div>
            </button>
          );
        })}
      </div>

      {comments.length > 1 && (
        <div className="flex items-center gap-1 mt-1.5 justify-end">
          {comments.slice(0, 8).map((c, idx) => (
            <button
              key={c.id}
              type="button"
              onClick={() => setActiveIdx(idx)}
              aria-label={`Comentário ${idx + 1}`}
              className={`h-1.5 rounded-full transition-all ${
                idx === safeIdx ? 'w-4 bg-[#155EEF]' : 'w-1.5 bg-slate-300 hover:bg-slate-400'
              }`}
            />
          ))}
        </div>
      )}
    </div>
  );
};
