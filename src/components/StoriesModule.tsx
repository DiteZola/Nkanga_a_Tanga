import React, { useMemo, useState } from 'react';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  Award,
  BookOpen,
  Calendar,
  Camera,
  CheckCircle2,
  Download,
  Edit3,
  MapPin,
  Plus,
  Search,
  Sparkles,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import { normalizeText, sanitizeField } from '../lib/antiDuplication';
import { recordAuditLog } from '../lib/auditLogger';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { cloneFileListToMemory, uploadFamilyImage } from '../lib/mediaUpload';
import { fastCommit } from '../lib/offlineSyncQueue';
import { PdfPreviewSourcePayload } from '../lib/pdfPreviewTypes';
import { DocumentPreviewModal } from './DocumentPreviewModal';
import { MentionTextarea, extractMentionedMembersFromText } from './MentionTextarea';
import { PhotoGalleryGrid } from './PhotoGalleryGrid';
import {
  FAMILY_ID,
  FamilyMember,
  FamilySettings,
  FamilyStory,
  FIELD_LIMITS,
  MAX_IMAGE_UPLOAD_BYTES,
  MAX_POST_IMAGES,
  StoryCategory,
  StoryPhotoItem,
  UserRole,
} from '../types/family';

interface StoriesModuleProps {
  stories: FamilyStory[];
  members: FamilyMember[];
  settings: FamilySettings;
  currentUid: string;
  authorName: string;
  userRole: UserRole;
  isCoreFamilyMember: boolean;
}

const STORY_CATEGORIES: { value: StoryCategory; label: string }[] = [
  { value: 'Origem & Aldeia', label: 'Origem & Aldeia' },
  { value: 'Linhagem & Ancestrais', label: 'Linhagem & Ancestrais' },
  { value: 'Tradicao & Cultura', label: 'Tradição & Cultura' },
  { value: 'Biografia Coletiva', label: 'Biografia Coletiva' },
  { value: 'Diaspora & Superacao', label: 'Diáspora & Superação' },
  { value: 'Outro', label: 'Outro' },
];

interface DraftPhotoEntry {
  key: string;
  existingUrl?: string;
  file?: File;
  previewUrl: string;
  caption: string;
}

export const StoriesModule: React.FC<StoriesModuleProps> = ({
  stories,
  members,
  settings,
  currentUid,
  authorName,
  userRole,
  isCoreFamilyMember,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [onlyOfficialFilter, setOnlyOfficialFilter] = useState(false);

  // Composer / Editor modal state
  const [showComposer, setShowComposer] = useState(false);
  const [editingStory, setEditingStory] = useState<FamilyStory | null>(null);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<StoryCategory>('Origem & Aldeia');
  const [eraOrDate, setEraOrDate] = useState(new Date().getFullYear().toString());
  const [location, setLocation] = useState(settings.region || 'Zaire, Angola');
  const [village, setVillage] = useState(settings.village || 'Tanga');
  const [narrator, setNarrator] = useState('');
  const [body, setBody] = useState('');
  const [approvedForOfficialDoc, setApprovedForOfficialDoc] = useState(false);

  // Tagged members
  const [relatedMemberIds, setRelatedMemberIds] = useState<string[]>([]);
  const [memberSearchInput, setMemberSearchInput] = useState('');

  // Multi-photo with captions
  const [photoEntries, setPhotoEntries] = useState<DraftPhotoEntry[]>([]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [zoomGallery, setZoomGallery] = useState<{
    urls: string[];
    captions: string[];
    index: number;
  } | null>(null);
  const [pdfPreviewPayload, setPdfPreviewPayload] =
    useState<PdfPreviewSourcePayload | null>(null);

  const isElderOrAdmin = userRole === 'super_admin' || userRole === 'elder';
  const isSecretaryOrAbove = isElderOrAdmin || userRole === 'secretary';

  const membersById = useMemo(() => {
    const map = new Map<string, FamilyMember>();
    for (const m of members) map.set(m.id, m);
    return map;
  }, [members]);

  const memberSuggestions = useMemo(() => {
    const q = normalizeText(memberSearchInput);
    if (q.length < 1) return [];
    return members
      .filter((m) => !relatedMemberIds.includes(m.id) && m.normalizedName.includes(q))
      .slice(0, 7);
  }, [members, relatedMemberIds, memberSearchInput]);

  const sortedAndFilteredStories = useMemo(() => {
    const q = normalizeText(searchQuery);
    const list = stories.filter((s) => {
      if (categoryFilter !== 'all' && s.category !== categoryFilter) return false;
      if (onlyOfficialFilter && !s.approvedForOfficialDoc) return false;
      if (!q) return true;
      const hay = normalizeText(
        `${s.title} ${s.category} ${s.eraOrDate} ${s.location || ''} ${s.village || ''} ${
          s.narrator || ''
        } ${s.body} ${(s.relatedMemberNames || []).join(' ')} ${s.authorName}`
      );
      return hay.includes(q);
    });

    return [...list].sort((a, b) => {
      const da = a.eraOrDate || '';
      const dbStr = b.eraOrDate || '';
      const cmp = da.localeCompare(dbStr);
      if (cmp !== 0) return cmp;
      return a.title.localeCompare(b.title);
    });
  }, [stories, searchQuery, categoryFilter, onlyOfficialFilter]);

  const resetComposer = () => {
    setEditingStory(null);
    setTitle('');
    setCategory('Origem & Aldeia');
    setEraOrDate(new Date().getFullYear().toString());
    setLocation(`${settings.region || 'Zaire'}, ${settings.country || 'Angola'}`);
    setVillage(settings.village || 'Tanga');
    setNarrator('');
    setBody('');
    setApprovedForOfficialDoc(isElderOrAdmin);
    setRelatedMemberIds([]);
    setMemberSearchInput('');
    setPhotoEntries([]);
    setFormError(null);
  };

  const openCreateComposer = () => {
    resetComposer();
    setShowComposer(true);
  };

  const openEditComposer = (story: FamilyStory) => {
    setEditingStory(story);
    setTitle(story.title);
    setCategory(story.category);
    setEraOrDate(story.eraOrDate);
    setLocation(story.location || '');
    setVillage(story.village || settings.village || 'Tanga');
    setNarrator(story.narrator || '');
    setBody(story.body);
    setApprovedForOfficialDoc(Boolean(story.approvedForOfficialDoc));
    setRelatedMemberIds(story.relatedMemberIds || []);
    setMemberSearchInput('');
    setPhotoEntries(
      (story.photos || []).map((p, idx) => ({
        key: `existing_${idx}_${p.url.slice(0, 12)}`,
        existingUrl: p.url,
        previewUrl: p.url,
        caption: p.caption || '',
      }))
    );
    setFormError(null);
    setShowComposer(true);
  };

  const handleSelectPhotos = async (rawList: FileList | null) => {
    setFormError(null);
    if (!rawList || rawList.length === 0) return;
    const remaining = Math.max(0, MAX_POST_IMAGES - photoEntries.length);
    if (remaining === 0) {
      setFormError(`Máximo de ${MAX_POST_IMAGES} fotografias por história.`);
      return;
    }

    const picked = (await cloneFileListToMemory(rawList)).slice(0, remaining);
    const valid: DraftPhotoEntry[] = [];
    for (const f of picked) {
      if (f.size > MAX_IMAGE_UPLOAD_BYTES) {
        setFormError(`A foto "${f.name}" excede 15 MB e foi ignorada.`);
        continue;
      }
      valid.push({
        key: `new_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        file: f,
        previewUrl: URL.createObjectURL(f),
        caption: '',
      });
    }
    if (valid.length > 0) {
      setPhotoEntries((prev) => [...prev, ...valid].slice(0, MAX_POST_IMAGES));
    }
  };

  const handleSaveStory = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFeedback(null);

    const cleanTitle = sanitizeField(title, FIELD_LIMITS.title);
    const cleanEra = sanitizeField(eraOrDate, 60);
    const cleanBody = sanitizeField(body, FIELD_LIMITS.storyBody);

    if (cleanTitle.length < 3) {
      setFormError('Indique um título com pelo menos 3 caracteres.');
      return;
    }
    if (cleanEra.length < 2) {
      setFormError('Indique a época ou data da história (ex: 1948 ou 1975-06-12).');
      return;
    }
    if (cleanBody.length < 15) {
      setFormError('Escreva o relato da história (mínimo 15 caracteres).');
      return;
    }

    setSaving(true);
    try {
      const resolvedPhotos: StoryPhotoItem[] = [];
      for (const entry of photoEntries.slice(0, MAX_POST_IMAGES)) {
        let url = entry.existingUrl || '';
        if (entry.file) {
          const uploaded = await uploadFamilyImage(entry.file);
          url = uploaded.url;
        }
        if (!url) continue;
        const cleanCaption = sanitizeField(entry.caption, FIELD_LIMITS.photoCaption);
        resolvedPhotos.push({
          url,
          caption: cleanCaption || '',
        });
      }

      const cleanLocation = sanitizeField(location, 140);
      const cleanVillage = sanitizeField(village, FIELD_LIMITS.originVillage);
      const cleanNarrator = sanitizeField(narrator, FIELD_LIMITS.fullName);
      const textMentions = extractMentionedMembersFromText(cleanBody, members);
      const mergedMemberIds = Array.from(
        new Set([...relatedMemberIds, ...textMentions.mentionedMemberIds])
      ).slice(0, 30);
      const relatedNames = mergedMemberIds
        .map((id) => membersById.get(id)?.fullName || '')
        .filter(Boolean);

      const now = serverTimestamp();

      if (editingStory) {
        const updatePayload: Record<string, unknown> = {
          title: cleanTitle,
          category,
          eraOrDate: cleanEra,
          ...(cleanLocation ? { location: cleanLocation } : { location: '' }),
          ...(cleanVillage ? { village: cleanVillage } : { village: '' }),
          ...(cleanNarrator ? { narrator: cleanNarrator } : { narrator: '' }),
          body: cleanBody,
          photos: resolvedPhotos,
          relatedMemberIds: mergedMemberIds,
          relatedMemberNames: relatedNames.slice(0, 30),
          approvedForOfficialDoc: isElderOrAdmin
            ? approvedForOfficialDoc
            : Boolean(editingStory.approvedForOfficialDoc),
          updatedAt: now,
        };

        await fastCommit(
          `Atualização da história "${cleanTitle}"`,
          `stories/${editingStory.id}`,
          updateDoc(doc(db, 'stories', editingStory.id), updatePayload),
          { toastOnSuccess: true }
        );
        void recordAuditLog(
          { uid: currentUid, displayName: authorName, role: userRole },
          'EDITAR_HISTORIA',
          `História atualizada: "${cleanTitle}" (${cleanEra})`,
          editingStory.id
        );
        setFeedback('História familiar atualizada com sucesso!');
      } else {
        const storyId = `story_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const newPayload = {
          familyId: FAMILY_ID,
          title: cleanTitle,
          category,
          eraOrDate: cleanEra,
          ...(cleanLocation ? { location: cleanLocation } : {}),
          ...(cleanVillage ? { village: cleanVillage } : {}),
          ...(cleanNarrator ? { narrator: cleanNarrator } : {}),
          body: cleanBody,
          photos: resolvedPhotos,
          relatedMemberIds: mergedMemberIds,
          relatedMemberNames: relatedNames.slice(0, 30),
          approvedForOfficialDoc: isElderOrAdmin ? approvedForOfficialDoc : false,
          authorName: sanitizeField(authorName, 120),
          createdBy: currentUid,
          createdAt: now,
          updatedAt: now,
        };

        await fastCommit(
          `Nova história "${cleanTitle}"`,
          `stories/${storyId}`,
          setDoc(doc(db, 'stories', storyId), newPayload),
          { toastOnSuccess: true }
        );

        void recordAuditLog(
          { uid: currentUid, displayName: authorName, role: userRole },
          'CRIAR_HISTORIA',
          `Nova história registada: "${cleanTitle}" (${cleanEra})`,
          storyId
        );
        // Log audit if approved immediately
        if (isElderOrAdmin && approvedForOfficialDoc) {
          void recordAuditLog(
            { uid: currentUid, displayName: authorName, role: userRole },
            'APROVAR_HISTORIA_OFICIAL',
            `História "${cleanTitle}" incluída no Dossiê Oficial.`,
            storyId
          );
        }
        setFeedback('História familiar registada e incluída no arquivo histórico!');
      }

      setShowComposer(false);
      resetComposer();
    } catch (error) {
      if (error instanceof Error && !error.message.includes('Firestore')) {
        setFormError(error.message);
      } else {
        handleFirestoreError(
          error,
          editingStory ? OperationType.UPDATE : OperationType.CREATE,
          'stories'
        );
      }
    } finally {
      setSaving(false);
    }
  };

  const handleToggleOfficialDoc = async (story: FamilyStory) => {
    if (!isElderOrAdmin) return;
    try {
      const next = !story.approvedForOfficialDoc;
      await fastCommit(
        'Aprovação de história no Dossiê Oficial',
        `stories/${story.id}`,
        updateDoc(doc(db, 'stories', story.id), {
          approvedForOfficialDoc: next,
          updatedAt: serverTimestamp(),
        })
      );
      void recordAuditLog(
        { uid: currentUid, displayName: authorName, role: userRole },
        next ? 'APROVAR_HISTORIA_OFICIAL' : 'REMOVER_HISTORIA_OFICIAL',
        `História "${story.title}" ${next ? 'incluída no' : 'removida do'} Dossiê Oficial.`,
        story.id
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `stories/${story.id}`);
    }
  };

  const handleDeleteStory = async (story: FamilyStory) => {
    if (!isElderOrAdmin && story.createdBy !== currentUid) return;
    try {
      await fastCommit(
        'Remoção de história',
        `stories/${story.id}`,
        deleteDoc(doc(db, 'stories', story.id))
      );
      void recordAuditLog(
        { uid: currentUid, displayName: authorName, role: userRole },
        'ELIMINAR_HISTORIA',
        `História "${story.title}" removida do arquivo.`,
        story.id
      );
      setFeedback('História removida do arquivo.');
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `stories/${story.id}`);
    }
  };

  if (!isCoreFamilyMember) {
    return (
      <div className="bg-white border border-[#DCE6F5] rounded-2xl p-8 text-center space-y-3 max-w-xl mx-auto">
        <BookOpen className="w-8 h-8 text-[#0A2E6E] mx-auto" />
        <h2 className="text-lg font-bold text-[#0A2E6E]">
          Arquivo de Histórias & Memórias da Linhagem
        </h2>
        <p className="text-sm text-slate-600">
          O acervo de histórias internas e crónicas ancestrais destina-se aos membros familiares.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#0A2E6E]">
            Histórias & Crónicas da Família {settings.familyName}
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Memórias orais, relatos históricos, crónicas da Aldeia {settings.village} e registos integrados diretamente no Dossiê Geral e nos PDFs individuais.
          </p>
        </div>
        <button
          type="button"
          onClick={openCreateComposer}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-[#155EEF] text-white text-xs sm:text-sm font-bold hover:bg-[#0A2E6E] whitespace-nowrap shrink-0 shadow-sm"
        >
          <Plus className="w-4 h-4 text-[#F4B400]" />
          <span>Escrever Nova História</span>
        </button>
      </div>

      {/* Filters */}
      <div className="bg-white border border-[#DCE6F5] rounded-2xl p-4 flex flex-col md:flex-row md:items-center gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Pesquisar título, narrador, aldeia, membro citado ou conteúdo..."
            className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm bg-[#F2F6FC] border border-[#DCE6F5] rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#155EEF]/30"
          />
        </div>
        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          aria-label="Filtrar categoria de história"
          className="px-3 py-2 text-xs sm:text-sm border border-[#DCE6F5] rounded-xl bg-white text-[#0A2E6E] font-medium"
        >
          <option value="all">Todas as categorias ({stories.length})</option>
          {STORY_CATEGORIES.map((cat) => (
            <option key={cat.value} value={cat.value}>
              {cat.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          onClick={() => setOnlyOfficialFilter(!onlyOfficialFilter)}
          className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border transition-colors whitespace-nowrap ${
            onlyOfficialFilter
              ? 'bg-[#0A2E6E] text-white border-[#0A2E6E]'
              : 'bg-white text-[#0A2E6E] border-[#DCE6F5] hover:bg-blue-50'
          }`}
        >
          <Award className="w-3.5 h-3.5 text-[#F4B400]" />
          <span>Aprovadas p/ Dossiê</span>
        </button>
      </div>

      {feedback && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 font-semibold">
          {feedback}
        </div>
      )}

      {/* Create / Edit Composer */}
      {showComposer && (
        <form
          onSubmit={handleSaveStory}
          className="bg-white border-2 border-[#155EEF]/30 rounded-2xl p-5 sm:p-6 space-y-4 shadow-sm"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div className="flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-[#F4B400]" />
              <h2 className="text-base font-bold text-[#0A2E6E]">
                {editingStory ? `Editar História: ${editingStory.title}` : 'Registar Nova História da Família'}
              </h2>
            </div>
            <button
              type="button"
              onClick={() => {
                setShowComposer(false);
                resetComposer();
              }}
              aria-label="Fechar editor de história"
              className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {formError && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 font-medium">
              {formError}
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="md:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Título da História *
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={FIELD_LIMITS.title}
                placeholder="Ex: A travessia dos antepassados na Aldeia Tanga"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Categoria *
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as StoryCategory)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                {STORY_CATEGORIES.map((cat) => (
                  <option key={cat.value} value={cat.value}>
                    {cat.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Época ou Data *
              </label>
              <input
                type="text"
                value={eraOrDate}
                onChange={(e) => setEraOrDate(e.target.value)}
                maxLength={60}
                placeholder="Ex: 1954 ou 1978-08-15 ou Década de 1960"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Aldeia de Referência
              </label>
              <input
                type="text"
                value={village}
                onChange={(e) => setVillage(e.target.value)}
                maxLength={FIELD_LIMITS.originVillage}
                placeholder="Ex: Tanga"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Local / Província / País
              </label>
              <input
                type="text"
                value={location}
                onChange={(e) => setLocation(e.target.value)}
                maxLength={140}
                placeholder="Ex: Mbanza Kongo, Zaire, Angola"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div className="md:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Narrador / Fonte Oral ou Documental (Opcional)
              </label>
              <input
                type="text"
                value={narrator}
                onChange={(e) => setNarrator(e.target.value)}
                maxLength={FIELD_LIMITS.fullName}
                placeholder="Ex: Tio Manuel Kiala / Avó Maria Ne Nkanga"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <div className="flex items-end">
              {isElderOrAdmin && (
                <label className="flex items-center gap-2 px-3 py-2 rounded-lg bg-[#FFF8E6] border border-[#F4B400]/60 text-xs font-bold text-[#0A2E6E] cursor-pointer w-full">
                  <input
                    type="checkbox"
                    checked={approvedForOfficialDoc}
                    onChange={(e) => setApprovedForOfficialDoc(e.target.checked)}
                    className="rounded border-slate-300 text-[#155EEF]"
                  />
                  <span>Aprovar para o Documento Oficial & Fotos Oficiais</span>
                </label>
              )}
            </div>

            <div className="md:col-span-3">
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Narrativa Completa da História *
              </label>
              <MentionTextarea
                rows={6}
                value={body}
                onValueChange={setBody}
                members={members}
                onMentionSelected={(cand) => {
                  if (cand.memberId) {
                    setRelatedMemberIds((prev) =>
                      prev.includes(cand.memberId!) || prev.length >= 30
                        ? prev
                        : [...prev, cand.memberId!]
                    );
                  }
                }}
                maxLength={FIELD_LIMITS.storyBody}
                placeholder="Descreva os acontecimentos, datas marcantes e escreva @nome para identificar membros da família..."
                className="w-full px-3 py-2.5 text-sm border border-slate-300 rounded-lg leading-relaxed"
                required
              />
              <p className="text-[11px] text-slate-400 mt-1 text-right">
                {body.length} / {FIELD_LIMITS.storyBody} caracteres
              </p>
            </div>

            {/* Member tagging */}
            <div className="md:col-span-3 p-3.5 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5] space-y-2.5">
              <label className="block text-xs font-bold text-[#0A2E6E]">
                Membros Citados / Relacionados (Aparece automaticamente na Ficha PDF do Membro)
              </label>
              <div className="relative">
                <input
                  type="text"
                  value={memberSearchInput}
                  onChange={(e) => setMemberSearchInput(e.target.value)}
                  placeholder="Escreva o nome do membro para associar..."
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                />
                {memberSuggestions.length > 0 && (
                  <div className="absolute left-0 right-0 top-full mt-1 z-20 bg-white border border-slate-200 rounded-lg shadow-lg max-h-40 overflow-y-auto divide-y divide-slate-100">
                    {memberSuggestions.map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          setRelatedMemberIds((prev) =>
                            prev.length < 30 ? [...prev, m.id] : prev
                          );
                          setMemberSearchInput('');
                        }}
                        className="w-full text-left px-3 py-2 text-xs hover:bg-blue-50 flex items-center justify-between"
                      >
                        <span className="font-semibold text-[#0A2E6E]">{m.fullName}</span>
                        <span className="text-[11px] text-slate-500">
                          {m.memberCode} · {m.vitalStatus === 'deceased' ? 'Em Memória' : m.originVillage}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {relatedMemberIds.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {relatedMemberIds.map((id) => {
                    const m = membersById.get(id);
                    if (!m) return null;
                    return (
                      <span
                        key={id}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-[#DCE6F5] text-xs font-semibold text-[#0A2E6E]"
                      >
                        <UserCheck className="w-3 h-3 text-[#155EEF]" />
                        <span>{m.fullName}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setRelatedMemberIds((prev) => prev.filter((x) => x !== id))
                          }
                          aria-label={`Remover ${m.fullName}`}
                          className="text-slate-400 hover:text-red-600 ml-0.5"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </span>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Photos + Captions */}
            <div className="md:col-span-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <p className="text-xs font-bold text-[#0A2E6E]">
                    Fotografias Históricas com Legendas ({photoEntries.length}/{MAX_POST_IMAGES})
                  </p>
                  <p className="text-[11px] text-slate-500">
                    As legendas acompanham cada fotografia no carrossel animado e nos documentos PDF oficiais.
                  </p>
                </div>
                <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#155EEF] text-white text-xs font-bold cursor-pointer hover:bg-[#0A2E6E]">
                  <Camera className="w-3.5 h-3.5" />
                  <span>Adicionar Fotos</span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      void handleSelectPhotos(e.target.files);
                      e.target.value = '';
                    }}
                  />
                </label>
              </div>

              {photoEntries.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {photoEntries.map((entry, idx) => (
                    <div
                      key={entry.key}
                      className="flex items-start gap-2.5 p-2.5 rounded-xl bg-white border border-slate-200"
                    >
                      <img
                        src={entry.previewUrl}
                        alt={`Foto ${idx + 1}`}
                        className="w-16 h-16 rounded-lg object-cover shrink-0 border border-slate-200"
                      />
                      <div className="flex-1 min-w-0 space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-[11px] font-bold text-[#0A2E6E]">
                            Foto #{idx + 1}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setPhotoEntries((prev) => prev.filter((_, i) => i !== idx))
                            }
                            aria-label={`Remover foto ${idx + 1}`}
                            className="text-slate-400 hover:text-red-600"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <input
                          type="text"
                          value={entry.caption}
                          onChange={(e) =>
                            setPhotoEntries((prev) =>
                              prev.map((item, i) =>
                                i === idx ? { ...item, caption: e.target.value } : item
                              )
                            )
                          }
                          maxLength={FIELD_LIMITS.photoCaption}
                          placeholder="Descrição desta foto (ex: Família reunida em Tanga, 1982)"
                          className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
                        />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => {
                setShowComposer(false);
                resetComposer();
              }}
              className="px-4 py-2 text-xs font-semibold text-slate-600 rounded-lg hover:bg-slate-100"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 text-xs font-bold bg-[#155EEF] text-white rounded-lg hover:bg-[#0A2E6E] disabled:opacity-60"
            >
              {saving
                ? 'A guardar...'
                : editingStory
                ? 'Guardar Alterações'
                : 'Publicar História'}
            </button>
          </div>
        </form>
      )}

      {/* Stories List */}
      <div className="space-y-5">
        {sortedAndFilteredStories.map((story) => {
          const canEditThis = isSecretaryOrAbove || story.createdBy === currentUid;
          const canDeleteThis = isElderOrAdmin || story.createdBy === currentUid;
          const photoUrls = (story.photos || []).map((p) => p.url).filter(Boolean);
          const photoCaptions = (story.photos || []).map((p) => p.caption || '');

          return (
            <article
              key={story.id}
              className="bg-white border border-[#DCE6F5] rounded-2xl overflow-hidden shadow-xs"
            >
              <div className="p-5 sm:p-6 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="px-2.5 py-0.5 rounded-md bg-[#DCEEFF] text-[#0A2E6E] font-bold">
                        {story.category}
                      </span>
                      <span className="inline-flex items-center gap-1 font-mono text-slate-600 font-semibold">
                        <Calendar className="w-3.5 h-3.5 text-[#155EEF]" />
                        {story.eraOrDate}
                      </span>
                      {(story.village || story.location) && (
                        <span className="inline-flex items-center gap-1 text-slate-500">
                          <MapPin className="w-3.5 h-3.5 text-[#F4B400]" />
                          {[story.village ? `Aldeia ${story.village}` : '', story.location]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      )}
                      {story.approvedForOfficialDoc && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 font-bold text-[11px]">
                          <Award className="w-3 h-3 text-emerald-600" />
                          No Dossiê Oficial
                        </span>
                      )}
                    </div>
                    <h2 className="text-lg sm:text-xl font-extrabold text-[#0A2E6E] leading-snug">
                      {story.title}
                    </h2>
                    <p className="text-xs text-slate-500">
                      Registado por <strong>{story.authorName}</strong>
                      {story.narrator ? ` · Narrado por ${story.narrator}` : ''}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        setPdfPreviewPayload({
                          kind: 'story',
                          story,
                          allMembers: members,
                          members,
                          settings,
                        })
                      }
                      title="Baixar História em PDF"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#F4B400] text-[#0A2E6E] text-xs font-extrabold hover:bg-[#e0a300]"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>Baixar PDF</span>
                    </button>
                    {isElderOrAdmin && (
                      <button
                        type="button"
                        onClick={() => void handleToggleOfficialDoc(story)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-semibold ${
                          story.approvedForOfficialDoc
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                            : 'bg-white border-[#DCE6F5] text-[#0A2E6E] hover:bg-blue-50'
                        }`}
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>
                          {story.approvedForOfficialDoc ? 'Oficial' : 'Aprovar Oficial'}
                        </span>
                      </button>
                    )}
                    {canEditThis && (
                      <button
                        type="button"
                        onClick={() => openEditComposer(story)}
                        title="Editar história"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#DCE6F5] text-xs font-semibold text-[#0A2E6E] hover:bg-blue-50"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>Editar</span>
                      </button>
                    )}
                    {canDeleteThis && (
                      <button
                        type="button"
                        onClick={() => void handleDeleteStory(story)}
                        aria-label="Eliminar história"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                {photoUrls.length > 0 && (
                  <PhotoGalleryGrid
                    photos={photoUrls}
                    captions={photoCaptions}
                    altPrefix={story.title}
                    onPhotoClick={(idx) =>
                      setZoomGallery({ urls: photoUrls, captions: photoCaptions, index: idx })
                    }
                  />
                )}

                <div className="text-sm text-slate-700 leading-relaxed whitespace-pre-line">
                  {story.body}
                </div>

                {story.relatedMemberNames && story.relatedMemberNames.length > 0 && (
                  <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-bold text-slate-500 mr-1">
                      Membros na história:
                    </span>
                    {story.relatedMemberNames.map((name, i) => (
                      <span
                        key={`${story.id}_rel_${i}`}
                        className="px-2 py-0.5 rounded bg-[#F2F6FC] border border-[#DCE6F5] text-[11px] font-semibold text-[#0A2E6E]"
                      >
                        {name}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </article>
          );
        })}

        {sortedAndFilteredStories.length === 0 && (
          <div className="bg-white border border-[#DCE6F5] rounded-2xl p-10 text-center space-y-3">
            <BookOpen className="w-9 h-9 text-[#155EEF] mx-auto" />
            <h3 className="text-base font-bold text-[#0A2E6E]">
              Ainda não há histórias correspondentes a este filtro
            </h3>
            <p className="text-xs sm:text-sm text-slate-500 max-w-md mx-auto">
              Registe crónicas ancestrais, memórias da Aldeia {settings.village}, episódios da diáspora e fotografias comentadas para preservar o legado familiar no Dossiê Geral.
            </p>
            <button
              type="button"
              onClick={openCreateComposer}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-bold hover:bg-[#0A2E6E]"
            >
              <Plus className="w-4 h-4" />
              <span>Escrever Primeira História</span>
            </button>
          </div>
        )}
      </div>

      {zoomGallery && (
        <div
          className="fixed inset-0 z-[70] bg-slate-900/85 flex items-center justify-center p-4"
          onClick={() => setZoomGallery(null)}
        >
          <div
            className="relative max-w-4xl w-full bg-white rounded-2xl overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setZoomGallery(null)}
              aria-label="Fechar imagem"
              className="absolute top-3 right-3 z-10 w-9 h-9 rounded-full bg-slate-900/75 text-white flex items-center justify-center hover:bg-slate-900"
            >
              <X className="w-5 h-5" />
            </button>
            <img
              src={zoomGallery.urls[zoomGallery.index]}
              alt={zoomGallery.captions[zoomGallery.index] || 'Fotografia da história'}
              className="w-full max-h-[75vh] object-contain bg-slate-950"
            />
            {zoomGallery.captions[zoomGallery.index] && (
              <div className="px-5 py-3 bg-white border-t border-slate-100 text-xs sm:text-sm font-medium text-[#0A2E6E]">
                {zoomGallery.captions[zoomGallery.index]}
              </div>
            )}
          </div>
        </div>
      )}

      <DocumentPreviewModal
        payload={pdfPreviewPayload}
        actor={{
          uid: currentUid,
          displayName: authorName,
          role: userRole,
        }}
        onClose={() => setPdfPreviewPayload(null)}
      />
    </div>
  );
};
