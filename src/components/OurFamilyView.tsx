import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { AnimatePresence, motion } from 'motion/react';
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  GitBranch,
  Globe,
  ImagePlus,
  Loader2,
  MapPin,
  Maximize2,
  Pause,
  Play,
  RotateCcw,
  Search,
  Trash2,
  User,
  Users,
  X,
} from 'lucide-react';
import { FamilyImage } from './FamilyImage';
import { recordAuditLog } from '../lib/auditLogger';
import { defaultTangaVistaImg } from '../lib/defaultAssets';
import { db } from '../lib/firebase';
import {
  cloneFileListToMemory,
  cloneFileToMemory,
  uploadFamilyImage,
} from '../lib/mediaUpload';
import {
  formatMemberAgeLabel,
  formatMemberBirthDateDisplay,
  getMemberInitials,
  sortMembersOldestFirst,
} from '../lib/memberAge';
import { writeOfflineSnapshot } from '../lib/offlineCache';
import { fastCommit } from '../lib/offlineSyncQueue';
import {
  FAMILY_ID,
  FamilyMember,
  FamilySettings,
  HeroPhotoSlide,
  MAX_IMAGE_UPLOAD_BYTES,
  NavSection,
  UserRole,
} from '../types/family';

const MAX_VILLAGE_GALLERY_PHOTOS = 24;
const SHOWCASE_INTERVAL_MS = 5200;

interface OurFamilyViewProps {
  members: FamilyMember[];
  settings: FamilySettings;
  onNavigate: (section: NavSection) => void;
  userRole?: UserRole;
  currentUid?: string;
  currentUserName?: string;
  onSettingsUpdated?: (next: FamilySettings) => void;
  onOpenMemberProfile?: (memberId: string) => void;
}

interface PendingVillageUpload {
  id: string;
  file: File;
  previewUrl: string;
  caption: string;
}

interface LightboxItem {
  id: string;
  imageUrl: string;
  fallbackSrc?: string;
  caption: string;
}

export const OurFamilyView: React.FC<OurFamilyViewProps> = ({
  members,
  settings,
  onNavigate,
  userRole,
  currentUid,
  currentUserName,
  onSettingsUpdated,
  onOpenMemberProfile,
}) => {
  const canEditVillage = Boolean(
    userRole && ['super_admin', 'elder', 'secretary'].includes(userRole)
  );

  // Refs for file inputs and showcase scroll target
  const heroPhotoInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);
  const showcaseRef = useRef<HTMLElement>(null);

  // Village photo editing state
  const [updatingHeroPhoto, setUpdatingHeroPhoto] = useState(false);
  const [uploadingGallery, setUploadingGallery] = useState(false);
  const [showAddGalleryForm, setShowAddGalleryForm] = useState(false);
  const [pendingUploads, setPendingUploads] = useState<PendingVillageUpload[]>([]);
  const [removingSlideId, setRemovingSlideId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // Lightbox state
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

  // Showcase & list state
  const [showcaseMode, setShowcaseMode] = useState<'photos' | 'all'>('photos');
  const [activeShowcaseId, setActiveShowcaseId] = useState<string | null>(null);
  const [isAutoPlaying, setIsAutoPlaying] = useState(true);
  const [isShowcaseHovered, setIsShowcaseHovered] = useState(false);
  const [memberSearch, setMemberSearch] = useState('');

  // Auto-dismiss transient notices after 6s
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  // Revoke preview object URLs on unmount
  const pendingUploadsRef = useRef<PendingVillageUpload[]>([]);
  useEffect(() => {
    pendingUploadsRef.current = pendingUploads;
  }, [pendingUploads]);
  useEffect(() => {
    return () => {
      pendingUploadsRef.current.forEach((item) => URL.revokeObjectURL(item.previewUrl));
    };
  }, []);

  const villageGallery = useMemo<HeroPhotoSlide[]>(
    () => (Array.isArray(settings.villageGallery) ? settings.villageGallery : []),
    [settings.villageGallery]
  );

  const hasCustomVillageHero = Boolean(settings.villageImageUrl?.trim());
  const effectiveVillageHeroUrl = settings.villageImageUrl?.trim() || defaultTangaVistaImg;

  const lightboxItems = useMemo<LightboxItem[]>(() => {
    const heroItem: LightboxItem = {
      id: '__village_hero__',
      imageUrl: effectiveVillageHeroUrl,
      fallbackSrc: defaultTangaVistaImg,
      caption: `Aldeia ${settings.village}, Província do ${settings.region}, ${settings.country}`,
    };
    const galleryItems: LightboxItem[] = villageGallery.map((slide) => ({
      id: slide.id,
      imageUrl: slide.imageUrl,
      caption: slide.caption || `Aldeia ${settings.village}`,
    }));
    return [heroItem, ...galleryItems];
  }, [effectiveVillageHeroUrl, settings.country, settings.region, settings.village, villageGallery]);

  // Lightbox keyboard navigation
  useEffect(() => {
    if (lightboxIndex === null) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxIndex(null);
      } else if (e.key === 'ArrowRight') {
        setLightboxIndex((prev) =>
          prev === null ? null : (prev + 1) % Math.max(lightboxItems.length, 1)
        );
      } else if (e.key === 'ArrowLeft') {
        setLightboxIndex((prev) =>
          prev === null
            ? null
            : (prev - 1 + Math.max(lightboxItems.length, 1)) % Math.max(lightboxItems.length, 1)
        );
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [lightboxIndex, lightboxItems.length]);

  // Strictly sorted members from oldest to youngest
  const membersOldestFirst = useMemo(() => sortMembersOldestFirst(members), [members]);

  const membersWithPhotoCount = useMemo(
    () => membersOldestFirst.filter((m) => Boolean(m.photoUrl?.trim())).length,
    [membersOldestFirst]
  );

  // If no member has a photo yet, default cleanly to showing all members in the spotlight
  const effectiveShowcaseMode: 'photos' | 'all' =
    showcaseMode === 'photos' && membersWithPhotoCount > 0 ? 'photos' : 'all';

  const showcaseMembers = useMemo(() => {
    if (effectiveShowcaseMode === 'photos') {
      return membersOldestFirst.filter((m) => Boolean(m.photoUrl?.trim()));
    }
    return membersOldestFirst;
  }, [effectiveShowcaseMode, membersOldestFirst]);

  const activeShowcaseIndex = useMemo(() => {
    if (showcaseMembers.length === 0) return -1;
    if (!activeShowcaseId) return 0;
    const idx = showcaseMembers.findIndex((m) => m.id === activeShowcaseId);
    return idx >= 0 ? idx : 0;
  }, [activeShowcaseId, showcaseMembers]);

  const activeMember =
    activeShowcaseIndex >= 0 ? showcaseMembers[activeShowcaseIndex] : null;

  // Auto-advance spotlight carousel smoothly from member to member
  useEffect(() => {
    if (!isAutoPlaying || isShowcaseHovered || showcaseMembers.length <= 1) return;
    if (typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    const timer = window.setInterval(() => {
      setActiveShowcaseId((currentId) => {
        const currentIdx = currentId
          ? showcaseMembers.findIndex((m) => m.id === currentId)
          : 0;
        const safeIdx = currentIdx >= 0 ? currentIdx : 0;
        const nextIdx = (safeIdx + 1) % showcaseMembers.length;
        return showcaseMembers[nextIdx]?.id || null;
      });
    }, SHOWCASE_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [isAutoPlaying, isShowcaseHovered, showcaseMembers]);

  const stepShowcase = useCallback(
    (delta: number) => {
      if (showcaseMembers.length === 0) return;
      const safeIdx = activeShowcaseIndex >= 0 ? activeShowcaseIndex : 0;
      const nextIdx = (safeIdx + delta + showcaseMembers.length) % showcaseMembers.length;
      setActiveShowcaseId(showcaseMembers[nextIdx].id);
    },
    [activeShowcaseIndex, showcaseMembers]
  );

  const handleFocusMemberInShowcase = useCallback(
    (member: FamilyMember) => {
      if (!member.photoUrl?.trim() && showcaseMode === 'photos') {
        setShowcaseMode('all');
      }
      setActiveShowcaseId(member.id);
      showcaseRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    },
    [showcaseMode]
  );

  // Filtered member list (maintaining oldest -> youngest order)
  const filteredMembers = useMemo(() => {
    const q = memberSearch.trim().toLowerCase();
    if (!q) return membersOldestFirst;
    return membersOldestFirst.filter((m) =>
      [m.fullName, m.branchName, m.country, m.provinceOrCity, m.originVillage]
        .filter(Boolean)
        .some((val) => String(val).toLowerCase().includes(q))
    );
  }, [memberSearch, membersOldestFirst]);

  // Regional and branch breakdowns
  const byCountry = useMemo(() => {
    const map = new Map<string, number>();
    for (const m of members) {
      const key = m.country || 'Não definido';
      map.set(key, (map.get(key) || 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [members]);

  const byBranch = useMemo(() => {
    const map = new Map<string, number>();
    for (const m of members) {
      const key = m.branchName || 'Sem ramo';
      map.set(key, (map.get(key) || 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [members]);

  // Offline-first persistence for village media fields on familySettings/main
  const persistVillagePatch = useCallback(
    async (
      patch: Partial<Pick<FamilySettings, 'villageImageUrl' | 'villageGallery'>>,
      auditAction: string,
      auditDetails: string,
      commitLabel: string
    ) => {
      const updatedBy = currentUid || settings.updatedBy || 'system';
      const nextSettings: FamilySettings = {
        ...settings,
        ...patch,
        familyId: FAMILY_ID,
        updatedBy,
      };

      // Instant optimistic update + durable offline snapshot
      onSettingsUpdated?.(nextSettings);
      writeOfflineSnapshot('familySettings', nextSettings);

      const firestorePayload: Record<string, unknown> = {
        familyId: FAMILY_ID,
        ...patch,
        updatedBy,
      };

      await fastCommit(
        commitLabel,
        'familySettings/main',
        setDoc(
          doc(db, 'familySettings', 'main'),
          {
            ...firestorePayload,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        ),
        {
          timeoutMs: 800,
          silentToast: true,
          fallbackReplay: {
            label: commitLabel,
            collectionName: 'familySettings',
            docId: 'main',
            opType: 'set',
            merge: true,
            payload: firestorePayload,
            timestampFields: ['updatedAt'],
          },
        }
      );

      if (currentUid && userRole) {
        void recordAuditLog(
          {
            uid: currentUid,
            displayName: currentUserName || 'Responsável',
            role: userRole,
          },
          auditAction,
          auditDetails,
          'main',
          {
            category: 'administracao',
            targetType: 'configuracao',
            targetName: `Aldeia ${settings.village}`,
          }
        );
      }
    },
    [currentUid, currentUserName, onSettingsUpdated, settings, userRole]
  );

  // Replace the main system/village hero photo
  const handleReplaceVillageHero = async (rawFile: File | undefined) => {
    if (!canEditVillage || !rawFile) return;
    if (rawFile.size > MAX_IMAGE_UPLOAD_BYTES) {
      setNotice({ type: 'error', text: 'A fotografia excede o limite máximo de 15 MB.' });
      return;
    }

    setUpdatingHeroPhoto(true);
    setNotice(null);
    try {
      const file = await cloneFileToMemory(rawFile);
      const uploaded = await uploadFamilyImage(file, { isPublic: true });
      await persistVillagePatch(
        { villageImageUrl: uploaded.url },
        'UPDATE_VILLAGE_HERO_PHOTO',
        `Foto principal da Aldeia ${settings.village} atualizada.`,
        'Atualizar foto principal da aldeia'
      );
      setNotice({
        type: 'success',
        text: 'Foto principal da aldeia atualizada com sucesso.',
      });
    } catch (error) {
      setNotice({
        type: 'error',
        text:
          error instanceof Error
            ? error.message
            : 'Não foi possível atualizar a foto principal da aldeia.',
      });
    } finally {
      setUpdatingHeroPhoto(false);
    }
  };

  const handleResetVillageHero = async () => {
    if (!canEditVillage || !hasCustomVillageHero) return;
    setUpdatingHeroPhoto(true);
    setNotice(null);
    try {
      await persistVillagePatch(
        { villageImageUrl: '' },
        'RESET_VILLAGE_HERO_PHOTO',
        `Foto principal da Aldeia ${settings.village} reposta para a imagem padrão.`,
        'Repor foto padrão da aldeia'
      );
      setNotice({
        type: 'success',
        text: 'Imagem padrão da aldeia reposta.',
      });
    } catch (error) {
      setNotice({
        type: 'error',
        text:
          error instanceof Error
            ? error.message
            : 'Não foi possível repor a foto padrão da aldeia.',
      });
    } finally {
      setUpdatingHeroPhoto(false);
    }
  };

  // Prepare selected village gallery files
  const handleSelectGalleryFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    const remainingSlots = Math.max(
      0,
      MAX_VILLAGE_GALLERY_PHOTOS - villageGallery.length - pendingUploads.length
    );
    if (remainingSlots <= 0) {
      setNotice({
        type: 'error',
        text: `A galeria da aldeia atingiu o limite de ${MAX_VILLAGE_GALLERY_PHOTOS} fotografias.`,
      });
      return;
    }

    try {
      const cloned = await cloneFileListToMemory(Array.from(fileList).slice(0, remainingSlots));
      const oversized = cloned.find((f) => f.size > MAX_IMAGE_UPLOAD_BYTES);
      if (oversized) {
        setNotice({
          type: 'error',
          text: `A fotografia "${oversized.name}" excede o limite de 15 MB.`,
        });
        return;
      }

      const items: PendingVillageUpload[] = cloned.map((file, idx) => ({
        id: `pv_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
        file,
        previewUrl: URL.createObjectURL(file),
        caption: '',
      }));
      setPendingUploads((prev) => [...prev, ...items]);
      setShowAddGalleryForm(true);
    } catch {
      setNotice({
        type: 'error',
        text: 'Não foi possível ler as fotografias selecionadas. Tente novamente.',
      });
    }
  };

  const clearPendingUploads = () => {
    setPendingUploads((prev) => {
      prev.forEach((item) => URL.revokeObjectURL(item.previewUrl));
      return [];
    });
  };

  const handleSaveVillageGalleryUploads = async () => {
    if (!canEditVillage || pendingUploads.length === 0) return;
    setUploadingGallery(true);
    setNotice(null);
    try {
      const newSlides: HeroPhotoSlide[] = [];
      for (const item of pendingUploads) {
        const uploaded = await uploadFamilyImage(item.file, { isPublic: true });
        newSlides.push({
          id: `vlg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          imageUrl: uploaded.url,
          caption: (item.caption.trim() || `Aldeia ${settings.village}`).slice(0, 220),
        });
      }
      const nextGallery = [...newSlides, ...villageGallery];
      await persistVillagePatch(
        { villageGallery: nextGallery },
        'ADD_VILLAGE_GALLERY_PHOTOS',
        `${newSlides.length} fotografia(s) adicionada(s) à galeria da Aldeia ${settings.village}.`,
        'Adicionar fotos da aldeia'
      );
      clearPendingUploads();
      setShowAddGalleryForm(false);
      setNotice({
        type: 'success',
        text:
          newSlides.length === 1
            ? '1 fotografia adicionada à galeria da aldeia.'
            : `${newSlides.length} fotografias adicionadas à galeria da aldeia.`,
      });
    } catch (error) {
      setNotice({
        type: 'error',
        text:
          error instanceof Error
            ? error.message
            : 'Não foi possível guardar as fotografias da aldeia.',
      });
    } finally {
      setUploadingGallery(false);
    }
  };

  const handleRemoveVillagePhoto = async (slideId: string) => {
    if (!canEditVillage) return;
    setRemovingSlideId(slideId);
    setNotice(null);
    try {
      const nextGallery = villageGallery.filter((s) => s.id !== slideId);
      await persistVillagePatch(
        { villageGallery: nextGallery },
        'REMOVE_VILLAGE_GALLERY_PHOTO',
        `Fotografia removida da galeria da Aldeia ${settings.village}.`,
        'Remover foto da aldeia'
      );
      setNotice({
        type: 'success',
        text: 'Fotografia removida da galeria da aldeia.',
      });
    } catch (error) {
      setNotice({
        type: 'error',
        text:
          error instanceof Error
            ? error.message
            : 'Não foi possível remover a fotografia da aldeia.',
      });
    } finally {
      setRemovingSlideId(null);
    }
  };

  const livingCount = useMemo(
    () => members.filter((m) => m.vitalStatus !== 'deceased').length,
    [members]
  );

  const angolaCount = useMemo(
    () => members.filter((m) => m.residesInAngola).length,
    [members]
  );

  const diasporaCount = members.length - angolaCount;

  const activeLightboxItem =
    lightboxIndex !== null ? lightboxItems[lightboxIndex] || null : null;

  return (
    <div className="space-y-8">
      {/* Page Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#0A2E6E] [text-wrap:balance]">
            Nossa Família — Raízes e Presença Global
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Origem na Aldeia {settings.village}, Província do {settings.region}, {settings.country}.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('membros')}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#155EEF] text-white text-xs font-semibold hover:bg-[#0A2E6E] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          <GitBranch className="w-4 h-4 text-[#F4B400]" />
          <span>Abrir Árvore Genealógica</span>
        </button>
      </div>

      {/* Transient Feedback Notice */}
      {notice && (
        <div
          role="status"
          className={`flex items-center justify-between gap-3 px-4 py-3 rounded-xl text-sm border ${
            notice.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-red-50 border-red-200 text-red-900'
          }`}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="p-1 rounded-md hover:bg-black/5 transition-colors cursor-pointer"
            aria-label="Fechar aviso"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Heritage Banner with Replaceable Village System Photo */}
      <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch">
        <div className="lg:col-span-5 relative min-h-[260px] lg:min-h-[340px] bg-slate-900 group">
          <button
            type="button"
            onClick={() => setLightboxIndex(0)}
            className="block w-full h-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#155EEF] focus-visible:ring-inset"
            aria-label="Ampliar foto principal da aldeia"
          >
            <FamilyImage
              src={effectiveVillageHeroUrl}
              fallbackSrc={defaultTangaVistaImg}
              alt={`Vista da Aldeia ${settings.village}, Província do ${settings.region}, ${settings.country}`}
              className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.02]"
            />
          </button>

          {/* Subtle scrim & action controls */}
          <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/35 to-transparent p-4 flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-white/95 truncate">
              Aldeia {settings.village} · {settings.region}
            </span>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => setLightboxIndex(0)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-medium backdrop-blur-sm transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                title="Ampliar fotografia"
              >
                <Maximize2 className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Ver</span>
              </button>

              {canEditVillage && (
                <>
                  <input
                    ref={heroPhotoInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif"
                    className="sr-only"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      void handleReplaceVillageHero(file);
                    }}
                  />
                  <button
                    type="button"
                    disabled={updatingHeroPhoto}
                    onClick={() => heroPhotoInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#F4B400] hover:bg-amber-400 text-[#0A2E6E] text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
                  >
                    {updatingHeroPhoto ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Camera className="w-3.5 h-3.5" />
                    )}
                    <span>{updatingHeroPhoto ? 'A guardar...' : 'Alterar Foto'}</span>
                  </button>
                  {hasCustomVillageHero && (
                    <button
                      type="button"
                      disabled={updatingHeroPhoto}
                      onClick={() => void handleResetVillageHero()}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-medium backdrop-blur-sm transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
                      title="Repor imagem original do sistema"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Repor</span>
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        </div>

        <div className="lg:col-span-7 p-6 sm:p-8 flex flex-col justify-center space-y-5">
          <div className="space-y-2.5">
            <h2 className="text-xl sm:text-2xl font-bold text-[#0A2E6E] [text-wrap:balance]">
              Raízes na Aldeia {settings.village} ({settings.region}, {settings.country})
            </h2>
            <p className="text-sm sm:text-[15px] text-slate-600 leading-relaxed max-w-2xl">
              A Família {settings.familyName} mantém vivos os laços entre os anciãos que preservam as terras e tradições na Aldeia {settings.village} e os filhos e netos que vivem noutras províncias de Angola ou na Diáspora.
            </p>
            <p className="text-sm font-medium italic text-[#155EEF]">
              “{settings.motto}”
            </p>
          </div>

          <div className="pt-4 border-t border-slate-100 grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs text-slate-600">
            <div>
              <span className="block font-bold text-xl text-[#0A2E6E] tabular-nums">
                {members.length}
              </span>
              <span>Membros registados</span>
            </div>
            <div>
              <span className="block font-bold text-xl text-slate-900 tabular-nums">
                {angolaCount}
              </span>
              <span>Em Angola</span>
            </div>
            <div>
              <span className="block font-bold text-xl text-slate-900 tabular-nums">
                {diasporaCount}
              </span>
              <span>Na Diáspora</span>
            </div>
            <div>
              <span className="block font-bold text-xl text-slate-900 tabular-nums">
                {byBranch.length}
              </span>
              <span>Ramos familiares</span>
            </div>
          </div>
        </div>
      </section>

      {/* Grand Full-Bleed Alternating Member Profile Photo Showcase */}
      <section
        ref={showcaseRef}
        onMouseEnter={() => setIsShowcaseHovered(true)}
        onMouseLeave={() => setIsShowcaseHovered(false)}
        className={`relative rounded-2xl overflow-hidden bg-gradient-to-br from-[#06183A] via-[#0A2E6E] to-[#123D8B] text-white border border-[#164292] ${
          activeMember ? 'h-[460px] sm:h-[540px] lg:h-[620px]' : 'min-h-[240px]'
        }`}
      >
        {/* Full-Bleed Photo Background */}
        {activeMember && (
          <div className="absolute inset-0">
            <AnimatePresence mode="sync">
              <motion.div
                key={activeMember.id}
                initial={{ opacity: 0, scale: 1.03 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.55, ease: [0.16, 1, 0.3, 1] }}
                className="absolute inset-0"
              >
                {activeMember.photoUrl?.trim() ? (
                  <FamilyImage
                    src={activeMember.photoUrl}
                    alt={`Foto de perfil de ${activeMember.fullName}`}
                    className="w-full h-full object-cover object-[50%_20%]"
                  />
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center bg-gradient-to-br from-[#081F4A] via-[#0A2E6E] to-[#155EEF]/70 text-white/90 select-none px-6 pb-16">
                    <span className="text-7xl sm:text-8xl font-bold tracking-tight text-[#F4B400]/95">
                      {getMemberInitials(activeMember.fullName)}
                    </span>
                    <span className="mt-3 text-xs sm:text-sm text-blue-100/80">
                      Sem foto de perfil registada
                    </span>
                  </div>
                )}
              </motion.div>
            </AnimatePresence>

            {/* Measured Edge Scrims — keep center of portrait completely unobstructed */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-0 h-28 bg-gradient-to-b from-black/70 via-black/30 to-transparent"
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-52 sm:h-56 bg-gradient-to-t from-black/88 via-black/48 to-transparent"
            />
          </div>
        )}

        {/* Top Overlay Bar */}
        <div className="relative z-10 px-4 sm:px-6 pt-4 sm:pt-5 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 drop-shadow-sm">
            <h2 className="text-base sm:text-lg font-bold tracking-tight text-white">
              Galeria de Membros em Destaque
            </h2>
            <p className="text-[11px] sm:text-xs text-white/80 mt-0.5">
              Ordem automática do mais velho ao mais novo
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {membersWithPhotoCount > 0 && membersWithPhotoCount < membersOldestFirst.length && (
              <div className="inline-flex items-center p-0.5 rounded-lg bg-black/35 backdrop-blur-md border border-white/15">
                <button
                  type="button"
                  onClick={() => {
                    setShowcaseMode('photos');
                    setActiveShowcaseId(null);
                  }}
                  className={`px-2.5 sm:px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    effectiveShowcaseMode === 'photos'
                      ? 'bg-white text-[#0A2E6E]'
                      : 'text-white/85 hover:text-white'
                  }`}
                >
                  Com foto ({membersWithPhotoCount})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowcaseMode('all');
                    setActiveShowcaseId(null);
                  }}
                  className={`px-2.5 sm:px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    effectiveShowcaseMode === 'all'
                      ? 'bg-white text-[#0A2E6E]'
                      : 'text-white/85 hover:text-white'
                  }`}
                >
                  Todos ({membersOldestFirst.length})
                </button>
              </div>
            )}

            {showcaseMembers.length > 1 && (
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => stepShowcase(-1)}
                  className="p-2 rounded-lg bg-black/35 hover:bg-black/55 backdrop-blur-md border border-white/15 text-white transition-colors cursor-pointer"
                  aria-label="Membro anterior"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => setIsAutoPlaying((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-black/35 hover:bg-black/55 backdrop-blur-md border border-white/15 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  aria-label={isAutoPlaying ? 'Pausar rotação' : 'Retomar rotação'}
                >
                  {isAutoPlaying ? (
                    <>
                      <Pause className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Pausar</span>
                    </>
                  ) : (
                    <>
                      <Play className="w-3.5 h-3.5" />
                      <span className="hidden sm:inline">Alternar</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => stepShowcase(1)}
                  className="p-2 rounded-lg bg-black/35 hover:bg-black/55 backdrop-blur-md border border-white/15 text-white transition-colors cursor-pointer"
                  aria-label="Próximo membro"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Bottom Overlay Member Information */}
        {activeMember ? (
          <>
            <div className="absolute inset-x-0 bottom-0 z-10 px-4 sm:px-8 pb-5 sm:pb-7">
              <AnimatePresence mode="wait">
                <motion.div
                  key={activeMember.id}
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -8 }}
                  transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
                  className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 sm:gap-6"
                >
                  <div className="min-w-0 space-y-1.5">
                    <div className="h-1 w-12 rounded-full bg-[#F4B400]" aria-hidden="true" />
                    <h3 className="text-2xl sm:text-4xl font-bold tracking-tight text-white [text-wrap:balance] drop-shadow-sm">
                      {activeMember.fullName}
                    </h3>
                    <p className="text-xs sm:text-sm text-white/90 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      <span className="font-semibold text-[#F4B400] tabular-nums">
                        {formatMemberAgeLabel(activeMember)}
                      </span>
                      {activeMember.branchName && (
                        <>
                          <span aria-hidden="true" className="text-white/45">·</span>
                          <span>{activeMember.branchName}</span>
                        </>
                      )}
                      {(activeMember.provinceOrCity || activeMember.country) && (
                        <>
                          <span aria-hidden="true" className="text-white/45">·</span>
                          <span>
                            {[activeMember.provinceOrCity, activeMember.country]
                              .filter(Boolean)
                              .join(', ')}
                          </span>
                        </>
                      )}
                    </p>
                  </div>

                  <div className="flex items-center gap-3 shrink-0">
                    {showcaseMembers.length > 1 && (
                      <span className="text-xs font-medium text-white/85 tabular-nums whitespace-nowrap">
                        {activeShowcaseIndex + 1} / {showcaseMembers.length}
                      </span>
                    )}
                    {onOpenMemberProfile && (
                      <button
                        type="button"
                        onClick={() => onOpenMemberProfile(activeMember.id)}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white/15 hover:bg-white/25 backdrop-blur-md border border-white/20 text-white text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <User className="w-3.5 h-3.5 text-[#F4B400]" />
                        <span>Ver Ficha Completa</span>
                      </button>
                    )}
                  </div>
                </motion.div>
              </AnimatePresence>
            </div>

            {/* Flush Bottom Rotation Progress Bar */}
            {showcaseMembers.length > 1 && (
              <div className="absolute inset-x-0 bottom-0 z-20 h-1 bg-white/20 overflow-hidden">
                {isAutoPlaying && !isShowcaseHovered ? (
                  <motion.div
                    key={`${activeMember.id}-progress`}
                    initial={{ scaleX: 0 }}
                    animate={{ scaleX: 1 }}
                    transition={{ duration: SHOWCASE_INTERVAL_MS / 1000, ease: 'linear' }}
                    style={{ transformOrigin: 'left center' }}
                    className="h-full w-full bg-[#F4B400]"
                  />
                ) : (
                  <div
                    className="h-full bg-[#F4B400]/80 transition-transform duration-300"
                    style={{
                      transform: `scaleX(${(activeShowcaseIndex + 1) / showcaseMembers.length})`,
                      transformOrigin: 'left center',
                    }}
                  />
                )}
              </div>
            )}
          </>
        ) : (
          <div className="px-6 py-16 text-center text-sm text-blue-100/80">
            Ainda não existem membros registados para apresentar em destaque.
          </div>
        )}
      </section>

      {/* Village Photo Gallery */}
      <section className="bg-white border border-slate-200 rounded-2xl p-6 sm:p-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-[#0A2E6E]">
              Fotos da Aldeia {settings.village}
            </h2>
            <p className="text-sm text-slate-600 mt-1">
              {villageGallery.length === 0
                ? `Registos fotográficos das paisagens, casas e encontros na Aldeia ${settings.village}.`
                : `${villageGallery.length} ${
                    villageGallery.length === 1 ? 'fotografia partilhada' : 'fotografias partilhadas'
                  } da nossa aldeia · clique para ampliar.`}
            </p>
          </div>

          {canEditVillage && (
            <div className="flex items-center gap-2 shrink-0">
              <input
                ref={galleryInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                multiple
                className="sr-only"
                onChange={(e) => {
                  const files = e.target.files;
                  void handleSelectGalleryFiles(files);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                disabled={uploadingGallery || villageGallery.length >= MAX_VILLAGE_GALLERY_PHOTOS}
                onClick={() => galleryInputRef.current?.click()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#155EEF] hover:bg-[#0A2E6E] text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0 disabled:opacity-60 cursor-pointer"
              >
                <ImagePlus className="w-4 h-4" />
                <span>Adicionar Foto da Aldeia</span>
              </button>
            </div>
          )}
        </div>

        {/* Inline Upload Staging Area */}
        {canEditVillage && showAddGalleryForm && pendingUploads.length > 0 && (
          <div className="p-4 sm:p-5 rounded-xl bg-slate-50 border border-slate-200 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm font-semibold text-[#0A2E6E]">
                {pendingUploads.length}{' '}
                {pendingUploads.length === 1
                  ? 'fotografia selecionada'
                  : 'fotografias selecionadas'}
              </p>
              <button
                type="button"
                onClick={() => {
                  clearPendingUploads();
                  setShowAddGalleryForm(false);
                }}
                className="text-xs text-slate-600 hover:text-slate-900 font-medium cursor-pointer"
              >
                Cancelar
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {pendingUploads.map((item) => (
                <div key={item.id} className="space-y-2">
                  <div className="relative aspect-[4/3] rounded-xl overflow-hidden bg-slate-200">
                    <img
                      src={item.previewUrl}
                      alt="Pré-visualização da foto da aldeia"
                      className="w-full h-full object-cover"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        URL.revokeObjectURL(item.previewUrl);
                        setPendingUploads((prev) => prev.filter((p) => p.id !== item.id));
                      }}
                      className="absolute top-2 right-2 p-1.5 rounded-lg bg-black/65 hover:bg-black/85 text-white transition-colors cursor-pointer"
                      aria-label="Remover seleção"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <input
                    type="text"
                    value={item.caption}
                    maxLength={220}
                    placeholder={`Legenda (ex.: Estrada de ${settings.village})`}
                    onChange={(e) => {
                      const val = e.target.value;
                      setPendingUploads((prev) =>
                        prev.map((p) => (p.id === item.id ? { ...p, caption: val } : p))
                      );
                    }}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#155EEF]"
                  />
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-200">
              <button
                type="button"
                disabled={uploadingGallery}
                onClick={() => galleryInputRef.current?.click()}
                className="px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer"
              >
                Escolher Mais
              </button>
              <button
                type="button"
                disabled={uploadingGallery}
                onClick={() => void handleSaveVillageGalleryUploads()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#0A2E6E] hover:bg-[#155EEF] text-white text-xs font-semibold transition-colors whitespace-nowrap disabled:opacity-60 cursor-pointer"
              >
                {uploadingGallery ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>A guardar...</span>
                  </>
                ) : (
                  <span>Guardar na Galeria</span>
                )}
              </button>
            </div>
          </div>
        )}

        {/* Gallery Grid */}
        {villageGallery.length > 0 ? (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {villageGallery.map((slide, idx) => (
              <div
                key={slide.id}
                className="group relative aspect-[4/3] rounded-xl overflow-hidden bg-slate-100 border border-slate-200"
              >
                <button
                  type="button"
                  onClick={() => setLightboxIndex(idx + 1)}
                  className="block w-full h-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#155EEF] focus-visible:ring-inset"
                  aria-label={`Ampliar foto: ${slide.caption || `Aldeia ${settings.village}`}`}
                >
                  <FamilyImage
                    src={slide.imageUrl}
                    alt={slide.caption || `Foto da Aldeia ${settings.village}`}
                    className="w-full h-full object-cover transition-transform duration-500 group-hover:scale-[1.03]"
                  />
                </button>

                <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/30 to-transparent p-3.5">
                  <p className="text-xs sm:text-sm font-medium text-white line-clamp-2">
                    {slide.caption || `Aldeia ${settings.village}`}
                  </p>
                </div>

                {canEditVillage && (
                  <button
                    type="button"
                    disabled={removingSlideId === slide.id}
                    onClick={() => void handleRemoveVillagePhoto(slide.id)}
                    className="absolute top-2.5 right-2.5 p-2 rounded-lg bg-black/60 hover:bg-red-600 text-white transition-colors disabled:opacity-60 cursor-pointer"
                    title="Remover fotografia"
                    aria-label="Remover fotografia da aldeia"
                  >
                    {removingSlideId === slide.id ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="w-3.5 h-3.5" />
                    )}
                  </button>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="py-10 px-4 text-center rounded-xl border border-dashed border-slate-300 bg-slate-50/70 space-y-2">
            <Camera className="w-7 h-7 text-slate-400 mx-auto" />
            <p className="text-sm font-medium text-slate-700">
              Ainda não foram adicionadas fotos extras da Aldeia {settings.village}.
            </p>
            {canEditVillage ? (
              <p className="text-xs text-slate-500">
                Clique em “Adicionar Foto da Aldeia” para partilhar imagens com toda a família.
              </p>
            ) : (
              <p className="text-xs text-slate-500">
                A administração e os anciãos podem adicionar novas fotografias da aldeia aqui.
              </p>
            )}
          </div>
        )}
      </section>

      {/* Members List Ordered Oldest to Youngest */}
      <section className="bg-white border border-slate-200 rounded-2xl overflow-hidden">
        <div className="p-6 border-b border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-[#0A2E6E]">
              Lista de Membros — Do Mais Velho ao Mais Novo
            </h2>
            <p className="text-xs sm:text-sm text-slate-600 mt-1 tabular-nums">
              {filteredMembers.length} {filteredMembers.length === 1 ? 'membro' : 'membros'} · {livingCount} vivos · selecione um membro para destacá-lo acima.
            </p>
          </div>

          <div className="relative w-full md:w-72 shrink-0">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="search"
              value={memberSearch}
              onChange={(e) => setMemberSearch(e.target.value)}
              placeholder="Pesquisar nome, ramo ou país..."
              className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 bg-white text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#155EEF]"
            />
          </div>
        </div>

        {filteredMembers.length > 0 ? (
          <div className="divide-y divide-slate-100">
            {filteredMembers.map((member, idx) => {
              const isSelected = activeMember?.id === member.id;
              const ageLabel = formatMemberAgeLabel(member);
              const birthDisplay = formatMemberBirthDateDisplay(member.birthDate);
              const location = [member.provinceOrCity, member.country]
                .filter(Boolean)
                .join(', ');

              return (
                <div
                  key={member.id}
                  onClick={() => handleFocusMemberInShowcase(member)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleFocusMemberInShowcase(member);
                    }
                  }}
                  className={`px-4 sm:px-6 py-3.5 flex items-center gap-3 sm:gap-4 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#155EEF] focus-visible:ring-inset ${
                    isSelected ? 'bg-[#EEF4FF]' : 'hover:bg-slate-50'
                  }`}
                >
                  {/* Rank number (oldest = 1) */}
                  <span className="w-7 text-right text-xs font-semibold text-slate-400 tabular-nums shrink-0">
                    {idx + 1}.
                  </span>

                  {/* Member Photo Beside Name */}
                  <div className="w-12 h-12 sm:w-14 sm:h-14 rounded-xl overflow-hidden bg-slate-100 border border-slate-200 shrink-0">
                    {member.photoUrl?.trim() ? (
                      <FamilyImage
                        src={member.photoUrl}
                        alt={member.fullName}
                        className="w-full h-full object-cover object-top"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center bg-gradient-to-br from-[#0A2E6E] to-[#155EEF] text-white text-sm font-bold select-none">
                        {getMemberInitials(member.fullName)}
                      </div>
                    )}
                  </div>

                  {/* Name & Quiet Unboxed Metadata */}
                  <div className="min-w-0 flex-1">
                    <p
                      className={`text-sm sm:text-base font-semibold truncate ${
                        isSelected ? 'text-[#155EEF]' : 'text-[#0A2E6E]'
                      }`}
                    >
                      {member.fullName}
                    </p>
                    <p className="text-xs text-slate-600 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                      {member.branchName && <span>{member.branchName}</span>}
                      {location && (
                        <>
                          {member.branchName && (
                            <span aria-hidden="true" className="text-slate-300">·</span>
                          )}
                          <span>{location}</span>
                        </>
                      )}
                      {birthDisplay && (
                        <>
                          {(member.branchName || location) && (
                            <span aria-hidden="true" className="text-slate-300">·</span>
                          )}
                          <span className="tabular-nums">n. {birthDisplay}</span>
                        </>
                      )}
                    </p>
                  </div>

                  {/* Right-Aligned Age & Optional Profile Action */}
                  <div className="flex items-center gap-3 shrink-0">
                    <span
                      className={`text-xs sm:text-sm font-semibold tabular-nums whitespace-nowrap ${
                        member.vitalStatus === 'deceased'
                          ? 'text-slate-500'
                          : ageLabel === 'Sem data'
                          ? 'text-slate-400 font-normal'
                          : 'text-[#0A2E6E]'
                      }`}
                    >
                      {ageLabel}
                    </span>

                    {onOpenMemberProfile && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenMemberProfile(member.id);
                        }}
                        className="hidden sm:inline-flex items-center px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-medium text-slate-700 transition-colors whitespace-nowrap cursor-pointer"
                      >
                        Ficha
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="p-10 text-center text-sm text-slate-500">
            {memberSearch.trim()
              ? 'Nenhum membro encontrado para a pesquisa efetuada.'
              : 'Sem membros registados.'}
          </div>
        )}
      </section>

      {/* Breakdown by Country & Branch */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2 text-[#0A2E6E]">
            <Globe className="w-5 h-5" />
            <h3 className="text-base font-bold">Presença em Angola e na Diáspora</h3>
          </div>
          <div className="divide-y divide-slate-100 text-sm">
            {byCountry.map(([countryName, count]) => (
              <div key={countryName} className="py-2.5 flex items-center justify-between">
                <span className="inline-flex items-center gap-2 text-slate-800 font-medium">
                  <MapPin className="w-3.5 h-3.5 text-[#155EEF]" />
                  {countryName}
                </span>
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {count} {count === 1 ? 'membro' : 'membros'}
                </span>
              </div>
            ))}
            {byCountry.length === 0 && (
              <p className="py-4 text-xs text-slate-500">Sem dados geográficos registados.</p>
            )}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2 text-[#0A2E6E]">
            <Users className="w-5 h-5" />
            <h3 className="text-base font-bold">Ramos da Família {settings.familyName}</h3>
          </div>
          <div className="divide-y divide-slate-100 text-sm">
            {byBranch.map(([branch, count]) => (
              <div key={branch} className="py-2.5 flex items-center justify-between">
                <span className="text-slate-800 font-medium">{branch}</span>
                <span className="font-mono font-semibold text-[#155EEF] tabular-nums">
                  {count} {count === 1 ? 'membro' : 'membros'}
                </span>
              </div>
            ))}
            {byBranch.length === 0 && (
              <p className="py-4 text-xs text-slate-500">Sem ramos familiares registados.</p>
            )}
          </div>
        </div>
      </div>

      {/* Fullscreen Lightbox for Village Photos */}
      <AnimatePresence>
        {activeLightboxItem && lightboxIndex !== null && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            className="fixed inset-0 z-50 bg-black/92 backdrop-blur-sm flex items-center justify-center p-4"
            onClick={() => setLightboxIndex(null)}
            role="dialog"
            aria-modal="true"
            aria-label="Visualizador de fotos da aldeia"
          >
            <button
              type="button"
              onClick={() => setLightboxIndex(null)}
              className="absolute top-4 right-4 p-2.5 rounded-full bg-white/15 hover:bg-white/25 text-white transition-colors cursor-pointer z-10"
              aria-label="Fechar visualizador"
            >
              <X className="w-5 h-5" />
            </button>

            {lightboxItems.length > 1 && (
              <>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setLightboxIndex(
                      (lightboxIndex - 1 + lightboxItems.length) % lightboxItems.length
                    );
                  }}
                  className="absolute left-3 sm:left-6 top-1/2 -translate-y-1/2 p-3 rounded-full bg-white/15 hover:bg-white/25 text-white transition-colors cursor-pointer z-10"
                  aria-label="Fotografia anterior"
                >
                  <ChevronLeft className="w-6 h-6" />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setLightboxIndex((lightboxIndex + 1) % lightboxItems.length);
                  }}
                  className="absolute right-3 sm:right-6 top-1/2 -translate-y-1/2 p-3 rounded-full bg-white/15 hover:bg-white/25 text-white transition-colors cursor-pointer z-10"
                  aria-label="Próxima fotografia"
                >
                  <ChevronRight className="w-6 h-6" />
                </button>
              </>
            )}

            <div
              className="max-w-5xl w-full flex flex-col items-center gap-4"
              onClick={(e) => e.stopPropagation()}
            >
              <FamilyImage
                src={activeLightboxItem.imageUrl}
                fallbackSrc={activeLightboxItem.fallbackSrc}
                alt={activeLightboxItem.caption}
                className="max-h-[78vh] w-auto max-w-full object-contain rounded-xl"
              />
              <div className="text-center space-y-1 px-4">
                <p className="text-sm sm:text-base font-medium text-white">
                  {activeLightboxItem.caption}
                </p>
                {lightboxItems.length > 1 && (
                  <p className="text-xs text-white/70 tabular-nums">
                    {lightboxIndex + 1} / {lightboxItems.length}
                  </p>
                )}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
