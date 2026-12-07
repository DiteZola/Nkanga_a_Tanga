import React, { useEffect, useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import { resolveBundledAssetPath } from '../lib/defaultAssets';
import { getCachedMediaUrl, isFsMediaUrl, resolveFamilyMediaUrl } from '../lib/mediaResolver';

interface FamilyImageProps extends Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'src'> {
  src?: string | null;
  fallbackSrc?: string;
}

function isSafeImageSrc(url?: string | null): boolean {
  if (!url) return false;
  if (url.startsWith('/') || url.startsWith('./') || url.startsWith('assets/')) return true;
  if (url.startsWith('blob:')) return true;
  if (url.startsWith('https://') || url.startsWith('http://')) return true;
  if (url.startsWith('fsmedia://')) return true;
  if (/^data:image\/(jpeg|jpg|png|webp|gif|svg\+xml)(?:;[^;,]+)?;base64,[A-Za-z0-9+/=\s]+$/i.test(url)) {
    return true;
  }
  return false;
}

export const FamilyImage: React.FC<FamilyImageProps> = ({
  src,
  fallbackSrc,
  alt = '',
  referrerPolicy = 'no-referrer',
  onError,
  className = '',
  ...rest
}) => {
  const normalizedSrc = resolveBundledAssetPath(src);
  const normalizedFallback = resolveBundledAssetPath(fallbackSrc);
  const safeInput = isSafeImageSrc(normalizedSrc) ? normalizedSrc : normalizedFallback || '';
  const initial = safeInput
    ? getCachedMediaUrl(safeInput) || (isFsMediaUrl(safeInput) ? '' : safeInput)
    : '';

  const [resolvedSrc, setResolvedSrc] = useState<string>(initial);
  const [primaryFailed, setPrimaryFailed] = useState(false);
  const [fallbackFailed, setFallbackFailed] = useState(false);

  useEffect(() => {
    let active = true;
    setPrimaryFailed(false);
    setFallbackFailed(false);

    const candidate = isSafeImageSrc(normalizedSrc) ? normalizedSrc : normalizedFallback || '';

    if (!candidate) {
      setResolvedSrc('');
      return;
    }

    if (!isFsMediaUrl(candidate)) {
      setResolvedSrc(candidate);
      return;
    }

    const cached = getCachedMediaUrl(candidate);
    if (cached) {
      setResolvedSrc(cached);
      return;
    }

    void resolveFamilyMediaUrl(candidate).then((dataUrl) => {
      if (!active) return;
      if (dataUrl) {
        setResolvedSrc(dataUrl);
      } else if (normalizedFallback && normalizedFallback !== candidate) {
        setPrimaryFailed(true);
        setResolvedSrc(normalizedFallback);
      } else {
        setResolvedSrc('');
      }
    });

    return () => {
      active = false;
    };
  }, [normalizedSrc, normalizedFallback]);

  const effectiveSrc = !primaryFailed
    ? resolvedSrc
    : !fallbackFailed && normalizedFallback
    ? normalizedFallback
    : '';

  if (!effectiveSrc) {
    return (
      <div
        className={`${className} bg-slate-100 text-slate-400 flex items-center justify-center`}
        role="img"
        aria-label={alt}
      >
        <ImageIcon className="w-5 h-5 opacity-60 shrink-0" />
      </div>
    );
  }

  return (
    <img
      {...rest}
      className={className}
      src={effectiveSrc}
      alt={alt}
      referrerPolicy={referrerPolicy}
      onError={(e) => {
        if (!primaryFailed && normalizedFallback && effectiveSrc !== normalizedFallback) {
          setPrimaryFailed(true);
        } else if (primaryFailed && !fallbackFailed) {
          setFallbackFailed(true);
        } else {
          setPrimaryFailed(true);
          setFallbackFailed(true);
        }
        onError?.(e);
      }}
    />
  );
};
