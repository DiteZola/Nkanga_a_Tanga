import React, { useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { defaultHeroImg } from '../lib/defaultAssets';
import { FamilySettings, HeroPhotoSlide } from '../types/family';
import { FamilyImage } from './FamilyImage';

interface HeroCarouselProps {
  settings: FamilySettings;
  variant: 'public' | 'dashboard';
  className?: string;
  children?: React.ReactNode;
}

export function buildHeroSlides(settings: FamilySettings): HeroPhotoSlide[] {
  if (Array.isArray(settings.heroGallery) && settings.heroGallery.length > 0) {
    const valid = settings.heroGallery.filter((s) => s && s.imageUrl);
    if (valid.length > 0) return valid;
  }

  return [
    {
      id: 'default-hero',
      imageUrl: settings.heroImageUrl || defaultHeroImg,
      caption: `Família ${settings.familyName} — Aldeia ${settings.village}, ${settings.region}, ${settings.country}`,
    },
  ];
}

export const HeroCarousel: React.FC<HeroCarouselProps> = ({
  settings,
  variant,
  className = '',
  children,
}) => {
  const slides = useMemo(() => buildHeroSlides(settings), [settings]);
  const [activeIdx, setActiveIdx] = useState(0);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    setActiveIdx((prev) => (prev >= slides.length ? 0 : prev));
  }, [slides.length]);

  useEffect(() => {
    if (slides.length <= 1 || paused) return;
    const timer = window.setInterval(() => {
      setActiveIdx((prev) => (prev + 1) % slides.length);
    }, 5200);
    return () => window.clearInterval(timer);
  }, [slides.length, paused]);

  const currentSlide = slides[activeIdx % slides.length] || slides[0];
  const goPrev = () => setActiveIdx((prev) => (prev - 1 + slides.length) % slides.length);
  const goNext = () => setActiveIdx((prev) => (prev + 1) % slides.length);

  if (variant === 'public') {
    return (
      <div
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        className={`relative rounded-2xl overflow-hidden border-2 border-[#F4B400]/60 shadow-sm bg-[#0A2E6E] h-[320px] sm:h-[390px] group ${className}`}
      >
        {slides.map((slide, idx) => {
          const isActive = idx === activeIdx % slides.length;
          return (
            <div
              key={slide.id}
              aria-hidden={!isActive}
              className={`absolute inset-0 transition-all duration-700 ease-out ${
                isActive ? 'opacity-100 scale-100 z-10' : 'opacity-0 scale-[1.03] z-0 pointer-events-none'
              }`}
            >
              <FamilyImage
                src={slide.imageUrl}
                fallbackSrc={defaultHeroImg}
                alt={
                  slide.caption ||
                  `Família ${settings.familyName} — Aldeia ${settings.village}`
                }
                className="w-full h-full object-cover object-center"
              />
            </div>
          );
        })}

        {/* Bottom Caption & Controls */}
        <div className="absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-[#061A40]/92 via-[#0A2E6E]/65 to-transparent pt-10 pb-4 px-4 sm:px-5 flex items-end justify-between gap-3">
          <p
            key={currentSlide.id}
            className="animate-family-swap text-xs sm:text-sm font-semibold text-white leading-snug drop-shadow-sm line-clamp-2"
          >
            {currentSlide.caption ||
              `Família ${settings.familyName} — Aldeia ${settings.village}`}
          </p>

          {slides.length > 1 && (
            <div className="flex items-center gap-1.5 shrink-0">
              {slides.map((s, idx) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setActiveIdx(idx)}
                  aria-label={`Ver fotografia ${idx + 1}`}
                  className={`h-2 rounded-full transition-all ${
                    idx === activeIdx % slides.length
                      ? 'w-5 bg-[#F4B400]'
                      : 'w-2 bg-white/50 hover:bg-white/80'
                  }`}
                />
              ))}
            </div>
          )}
        </div>

        {slides.length > 1 && (
          <>
            <button
              type="button"
              onClick={goPrev}
              aria-label="Fotografia anterior"
              className="absolute left-3 top-1/2 -translate-y-1/2 z-20 p-2 rounded-full bg-[#061A40]/55 text-white hover:bg-[#061A40]/80 opacity-85 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={goNext}
              aria-label="Próxima fotografia"
              className="absolute right-3 top-1/2 -translate-y-1/2 z-20 p-2 rounded-full bg-[#061A40]/55 text-white hover:bg-[#061A40]/80 opacity-85 sm:opacity-0 sm:group-hover:opacity-100 transition-opacity"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </>
        )}

        <div className="absolute inset-x-0 bottom-0 z-30 h-1.5 bg-gradient-to-r from-[#0A2E6E] via-[#F4B400] to-[#155EEF]" />
      </div>
    );
  }

  return (
    <div
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className={`relative rounded-2xl overflow-hidden border border-[#DCE6F5] bg-[#0A2E6E] min-h-[300px] sm:min-h-[330px] flex flex-col justify-between group ${className}`}
    >
      {slides.map((slide, idx) => {
        const isActive = idx === activeIdx % slides.length;
        return (
          <div
            key={slide.id}
            aria-hidden={!isActive}
            className={`absolute inset-0 transition-all duration-700 ease-out ${
              isActive ? 'opacity-100 scale-100' : 'opacity-0 scale-[1.03] pointer-events-none'
            }`}
          >
            <FamilyImage
              src={slide.imageUrl}
              fallbackSrc={defaultHeroImg}
              alt={
                slide.caption ||
                `Família ${settings.familyName} reunida na Aldeia ${settings.village}`
              }
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover object-center"
            />
          </div>
        );
      })}

      <div className="absolute inset-0 bg-gradient-to-r from-[#0A2E6E]/95 via-[#0A2E6E]/75 to-[#155EEF]/20 pointer-events-none" />

      <div className="relative z-10 p-6 sm:p-9 max-w-xl my-auto">{children}</div>

      {/* Bottom Short Description & Carousel Controls */}
      <div className="relative z-10 bg-gradient-to-t from-[#061A40]/90 via-[#0A2E6E]/55 to-transparent px-6 sm:px-9 py-3 flex items-center justify-between gap-3">
        <p
          key={currentSlide.id}
          className="animate-family-swap text-xs font-medium text-blue-50/95 truncate"
        >
          {currentSlide.caption ||
            `Família ${settings.familyName} — Aldeia ${settings.village}`}
        </p>

        {slides.length > 1 && (
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={goPrev}
              aria-label="Foto anterior"
              className="p-1 rounded-full bg-white/15 text-white hover:bg-white/30 transition-colors"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>
            <div className="flex items-center gap-1">
              {slides.map((s, idx) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setActiveIdx(idx)}
                  aria-label={`Ver foto ${idx + 1}`}
                  className={`h-1.5 rounded-full transition-all ${
                    idx === activeIdx % slides.length
                      ? 'w-4 bg-[#F4B400]'
                      : 'w-1.5 bg-white/50 hover:bg-white/80'
                  }`}
                />
              ))}
            </div>
            <button
              type="button"
              onClick={goNext}
              aria-label="Próxima foto"
              className="p-1 rounded-full bg-white/15 text-white hover:bg-white/30 transition-colors"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
