import aldeiaTangaVistaImg from '../assets/images/aldeia_tanga_vista_1796459161390.jpg';
import avatarMatriarchImg from '../assets/images/avatar_matriarch_1796459162979.jpg';
import avatarPatriarchImg from '../assets/images/avatar_patriarch_1796459161751.jpg';
import heroNkangaFamilyImg from '../assets/images/hero_nkanga_family_1796459162147.jpg';
import emblemNkangaImg from '../assets/images/nkanga_family_emblem_1796459159872.jpg';

export const defaultEmblemImg = emblemNkangaImg;
export const defaultHeroImg = heroNkangaFamilyImg;
export const defaultTangaVistaImg = aldeiaTangaVistaImg;
export const defaultPatriarchImg = avatarPatriarchImg;
export const defaultMatriarchImg = avatarMatriarchImg;

const BUNDLED_IMAGE_MAP: Record<string, string> = {
  'aldeia_tanga_vista_1796459161390.jpg': aldeiaTangaVistaImg,
  'avatar_matriarch_1796459162979.jpg': avatarMatriarchImg,
  'avatar_patriarch_1796459161751.jpg': avatarPatriarchImg,
  'hero_nkanga_family_1796459162147.jpg': heroNkangaFamilyImg,
  'nkanga_family_emblem_1796459159872.jpg': emblemNkangaImg,
};

export function resolveBundledAssetPath(url?: string | null): string {
  if (!url) return '';
  const clean = url.trim();
  for (const [filename, resolved] of Object.entries(BUNDLED_IMAGE_MAP)) {
    if (
      clean === `/src/assets/images/${filename}` ||
      clean === `./src/assets/images/${filename}` ||
      clean === `src/assets/images/${filename}`
    ) {
      return resolved;
    }
  }
  return clean;
}
