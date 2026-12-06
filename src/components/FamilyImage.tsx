import React, { useEffect, useState } from 'react';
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
  if (/^data:image\/(jpeg|png|webp|gif|svg\+xml);base64,[A-Za-z0-9+/=]+$/i.test(url)) return true;
  return false;
}

export const FamilyImage: React.FC<FamilyImageProps> = ({
  src,
  fallbackSrc,
  alt = '',
  referrerPolicy = 'no-referrer',
  ...rest
}) => {
  const normalizedSrc = resolveBundledAssetPath(src);
  const normalizedFallback = resolveBundledAssetPath(fallbackSrc);
  const safeInput = isSafeImageSrc(normalizedSrc) ? normalizedSrc : normalizedFallback || '';
  const initial = safeInput ? getCachedMediaUrl(safeInput) || (isFsMediaUrl(safeInput) ? '' : safeInput) : '';
  const [resolvedSrc, setResolvedSrc] = useState<string>(initial);

  useEffect(() => {
    let active = true;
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
      setResolvedSrc(dataUrl || normalizedFallback || '');
    });

    return () => {
      active = false;
    };
  }, [normalizedSrc, normalizedFallback]);

  if (!resolvedSrc) {
    return <div className={rest.className} aria-label={alt} />;
  }

  return (
    <img
      {...rest}
      src={resolvedSrc}
      alt={alt}
      referrerPolicy={referrerPolicy}
      onError={(e) => {
        if (fallbackSrc && e.currentTarget.src !== fallbackSrc) {
          e.currentTarget.src = fallbackSrc;
        }
        rest.onError?.(e);
      }}
    />
  );
};
