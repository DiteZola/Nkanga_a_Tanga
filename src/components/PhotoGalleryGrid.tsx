import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, Expand, Images } from 'lucide-react';
import { FamilyImage } from './FamilyImage';

interface PhotoGalleryGridProps {
  photos: string[];
  captions?: string[];
  altPrefix: string;
  onPhotoClick: (index: number) => void;
  compact?: boolean;
  autoRotate?: boolean;
  intervalMs?: number;
  className?: string;
}

export const PhotoGalleryGrid: React.FC<PhotoGalleryGridProps> = ({
  photos,
  captions = [],
  altPrefix,
  onPhotoClick,
  compact = false,
  autoRotate = true,
  intervalMs = 4500,
  className = '',
}) => {
  const [activeIdx, setActiveIdx] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    setActiveIdx((prev) => (photos.length > 0 ? prev % photos.length : 0));
  }, [photos.length]);

  useEffect(() => {
    if (!autoRotate || photos.length <= 1 || paused) return;
    if (
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      setActiveIdx((prev) => (prev + 1) % photos.length);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [autoRotate, photos.length, paused, intervalMs]);

  if (!photos || photos.length === 0) return null;

  if (photos.length === 1) {
    const singleCaption = captions[0]?.trim();
    return (
      <button
        type="button"
        onClick={() => onPhotoClick(0)}
        className={`relative block w-full overflow-hidden rounded-xl border border-[#DCE6F5] bg-slate-100 group text-left ${
          compact ? 'aspect-[16/10]' : 'max-h-[430px] aspect-[16/10]'
        } ${className}`}
      >
        <FamilyImage
          src={photos[0]}
          alt={singleCaption || altPrefix}
          referrerPolicy="no-referrer"
          className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-300"
        />
        {singleCaption && (
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-slate-950/85 via-slate-950/40 to-transparent px-3.5 py-2.5">
            <p className="text-xs text-white font-medium line-clamp-2">{singleCaption}</p>
          </div>
        )}
        <span className="absolute top-2.5 right-2.5 inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-900/70 text-white text-[11px] font-semibold opacity-0 group-hover:opacity-100 transition-opacity">
          <Expand className="w-3 h-3" />
          <span>Ampliar</span>
        </span>
      </button>
    );
  }

  const safeIdx = activeIdx % photos.length;
  const activeCaption = captions[safeIdx]?.trim();

  return (
    <div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className={`space-y-2 ${className}`}
    >
      <div
        className={`relative w-full overflow-hidden rounded-xl border border-[#DCE6F5] bg-slate-900 group ${
          compact ? 'aspect-[16/10]' : 'aspect-[16/10] max-h-[440px]'
        }`}
      >
        {photos.map((url, idx) => {
          const isCurrent = idx === safeIdx;
          return (
            <button
              key={`${url}_${idx}`}
              type="button"
              onClick={() => onPhotoClick(idx)}
              aria-hidden={!isCurrent}
              tabIndex={isCurrent ? 0 : -1}
              className={`absolute inset-0 w-full h-full block transition-all duration-700 ease-out ${
                isCurrent
                  ? 'opacity-100 scale-100 z-10'
                  : 'opacity-0 scale-[1.03] z-0 pointer-events-none'
              }`}
            >
              <FamilyImage
                src={url}
                alt={captions[idx] || `${altPrefix} (${idx + 1})`}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </button>
          );
        })}

        {/* Photo counter pill */}
        <span className="pointer-events-none absolute top-2.5 left-2.5 z-20 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-slate-950/75 text-white text-[11px] font-bold backdrop-blur-sm tabular-nums">
          <Images className="w-3 h-3 text-[#F4B400]" />
          <span>
            {safeIdx + 1} / {photos.length}
          </span>
        </span>

        {/* Expand button */}
        <button
          type="button"
          onClick={() => onPhotoClick(safeIdx)}
          aria-label="Ampliar fotografia"
          className="absolute top-2.5 right-2.5 z-20 inline-flex items-center gap-1 px-2 py-1 rounded-md bg-slate-950/70 text-white text-[11px] font-semibold opacity-90 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity hover:bg-slate-900"
        >
          <Expand className="w-3 h-3" />
          <span>Ampliar</span>
        </button>

        {/* Navigation Arrows */}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setActiveIdx((prev) => (prev - 1 + photos.length) % photos.length);
          }}
          aria-label="Fotografia anterior"
          className="absolute left-2.5 top-1/2 -translate-y-1/2 z-20 p-1.5 rounded-full bg-slate-950/60 text-white hover:bg-slate-950/85 opacity-85 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity"
        >
          <ChevronLeft className="w-4 h-4" />
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setActiveIdx((prev) => (prev + 1) % photos.length);
          }}
          aria-label="Próxima fotografia"
          className="absolute right-2.5 top-1/2 -translate-y-1/2 z-20 p-1.5 rounded-full bg-slate-950/60 text-white hover:bg-slate-950/85 opacity-85 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity"
        >
          <ChevronRight className="w-4 h-4" />
        </button>

        {/* Bottom Caption & Progress Dots */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-slate-950/85 via-slate-950/35 to-transparent px-3.5 pt-6 pb-2.5 flex items-end justify-between gap-3">
          <p className="text-xs text-white/95 font-medium line-clamp-2 min-h-[16px]">
            {activeCaption || ''}
          </p>
          <div className="pointer-events-auto flex items-center gap-1 shrink-0 pb-0.5">
            {photos.map((_, idx) => (
              <button
                key={`dot_${idx}`}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setActiveIdx(idx);
                }}
                aria-label={`Ver foto ${idx + 1}`}
                className={`h-1.5 rounded-full transition-all ${
                  idx === safeIdx
                    ? 'w-4 bg-[#F4B400]'
                    : 'w-1.5 bg-white/55 hover:bg-white/85'
                }`}
              />
            ))}
          </div>
        </div>
      </div>

      {/* Compact thumbnail selector strip */}
      {!compact && photos.length > 1 && (
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {photos.map((url, idx) => (
            <button
              key={`thumb_${url}_${idx}`}
              type="button"
              onClick={() => setActiveIdx(idx)}
              className={`relative w-14 h-10 rounded-lg overflow-hidden border-2 shrink-0 transition-all ${
                idx === safeIdx
                  ? 'border-[#155EEF] opacity-100 scale-[1.02]'
                  : 'border-transparent opacity-65 hover:opacity-95'
              }`}
            >
              <FamilyImage
                src={url}
                alt={captions[idx] || `Miniatura ${idx + 1}`}
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
