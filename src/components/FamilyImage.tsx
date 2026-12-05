import React, { useEffect, useState } from 'react';
import { getCachedMediaUrl, isFsMediaUrl, resolveFamilyMediaUrl } from '../lib/mediaResolver';

interface FamilyImageProps extends Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'src'> {
  src?: string | null;
  fallbackSrc?: string;
}

function isSafeImageSrc(url?: string | null): boolean {
  if (!url) return false;
  if (url.startsWith('/')) return true;
  if (url.startsWith('blob:')) return true;
  if (url.startsWith('https://') || url.startsWith('http://')) return true;
  if (url.startsWith('fsmedia://')) return true;
  if (/^data:image\/(jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(url)) return true;
  return false;
}

export const FamilyImage: React.FC<FamilyImageProps> = ({
  src,
  fallbackSrc,
  alt = '',
  referrerPolicy = 'no-referrer',
  ...rest
}) => {
  const safeInput = isSafeImageSrc(src) ? src! : fallbackSrc || '';
  const initial = safeInput ? getCachedMediaUrl(safeInput) || (isFsMediaUrl(safeInput) ? '' : safeInput) : '';
  const [resolvedSrc, setResolvedSrc] = useState<string>(initial);

  useEffect(() => {
    let active = true;
    const candidate = isSafeImageSrc(src) ? src! : fallbackSrc || '';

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
      setResolvedSrc(dataUrl || fallbackSrc || '');
    });

    return () => {
      active = false;
    };
  }, [src, fallbackSrc]);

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
