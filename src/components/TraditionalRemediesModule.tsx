import React, { useMemo, useState } from 'react';
import {
  deleteDoc,
  deleteField,
  doc,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  AlertCircle,
  BookOpen,
  Camera,
  CheckCircle2,
  Download,
  Edit3,
  Eye,
  Filter,
  Leaf,
  Lock,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { normalizeText, sanitizeField } from '../lib/antiDuplication';
import { recordAuditLog } from '../lib/auditLogger';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import { cloneFileToMemory, uploadFamilyImage } from '../lib/mediaUpload';
import {
  applyOptimisticCollectionCache,
  enqueueOfflineReplay,
  fastCommit,
} from '../lib/offlineSyncQueue';
import { PdfPreviewSourcePayload } from '../lib/pdfPreviewTypes';
import { DocumentPreviewModal } from './DocumentPreviewModal';
import { buildUnifiedNameSuggestions } from '../lib/familyIntelligence';
import { FamilyImage } from './FamilyImage';
import { SmartSuggestInput, SmartSuggestOption } from './SmartSuggestInput';
import {
  FAMILY_ID,
  FamilySettings,
  FIELD_LIMITS,
  TraditionalDisease,
  TraditionalRemedy,
  UserRole,
} from '../types/family';

interface TraditionalRemediesModuleProps {
  diseases: TraditionalDisease[];
  remedies: TraditionalRemedy[];
  settings: FamilySettings;
  currentUid: string;
  authorName: string;
  userRole: UserRole;
  isCoreFamilyMember?: boolean;
}

export const TraditionalRemediesModule: React.FC<TraditionalRemediesModuleProps> = ({
  diseases,
  remedies,
  settings,
  currentUid,
  authorName,
  userRole,
  isCoreFamilyMember = true,
}) => {
  const isElderOrAdmin = userRole === 'super_admin' || userRole === 'elder';

  const [searchTerm, setSearchTerm] = useState('');
  const [selectedDiseaseFilter, setSelectedDiseaseFilter] = useState<string>('all');
  const [viewingRemedy, setViewingRemedy] = useState<TraditionalRemedy | null>(null);
  const [zoomPhotoUrl, setZoomPhotoUrl] = useState<string | null>(null);
  const [pdfPreviewPayload, setPdfPreviewPayload] =
    useState<PdfPreviewSourcePayload | null>(null);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Composer / Edit Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingRemedy, setEditingRemedy] = useState<TraditionalRemedy | null>(null);
  const [rTitle, setRTitle] = useState('');
  const [rDiseaseId, setRDiseaseId] = useState('');
  const [rDiseaseName, setRDiseaseName] = useState('');
  const [rIngredients, setRIngredients] = useState('');
  const [rPreparation, setRPreparation] = useState('');
  const [rDosage, setRDosage] = useState('');
  const [rOriginOrSource, setROriginOrSource] = useState('');
  const [rNotes, setRNotes] = useState('');
  const [rExistingPhotoUrl, setRExistingPhotoUrl] = useState('');
  const [rPhotoFile, setRPhotoFile] = useState<File | null>(null);
  const [rRemovePhoto, setRRemovePhoto] = useState(false);
  const [saving, setSaving] = useState(false);

  // Inline new disease creation inside modal (or standalone quick add)
  const [showInlineDisease, setShowInlineDisease] = useState(false);
  const [newDiseaseName, setNewDiseaseName] = useState('');
  const [newDiseaseDesc, setNewDiseaseDesc] = useState('');
  const [savingDisease, setSavingDisease] = useState(false);

  const sortedDiseases = useMemo(
    () =>
      [...diseases].sort((a, b) =>
        (a.name || '').localeCompare(b.name || '', 'pt', { sensitivity: 'base' })
      ),
    [diseases]
  );

  const diseaseCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const r of remedies) {
      const key = (r.diseaseId || r.diseaseName || '').trim().toLowerCase();
      if (key) counts.set(key, (counts.get(key) || 0) + 1);
    }
    return counts;
  }, [remedies]);

  const filteredRemedies = useMemo(() => {
    const q = normalizeText(searchTerm);
    return [...remedies]
      .filter((r) => {
        if (selectedDiseaseFilter !== 'all') {
          const matchesId = r.diseaseId && r.diseaseId === selectedDiseaseFilter;
          const matchesName =
            normalizeText(r.diseaseName) === normalizeText(selectedDiseaseFilter);
          if (!matchesId && !matchesName) return false;
        }
        if (!q) return true;
        const haystack = normalizeText(
          `${r.title} ${r.diseaseName} ${r.ingredients} ${r.preparation} ${r.dosage} ${r.originOrSource || ''} ${r.notes || ''} ${r.authorName}`
        );
        return haystack.includes(q);
      })
      .sort((a, b) =>
        (a.diseaseName || '').localeCompare(b.diseaseName || '', 'pt', { sensitivity: 'base' }) ||
        (a.title || '').localeCompare(b.title || '', 'pt', { sensitivity: 'base' })
      );
  }, [remedies, selectedDiseaseFilter, searchTerm]);

  const openCreateModal = () => {
    setEditingRemedy(null);
    setRTitle('');
    const preselectedDisease =
      selectedDiseaseFilter !== 'all'
        ? sortedDiseases.find(
            (d) =>
              d.id === selectedDiseaseFilter ||
              normalizeText(d.name) === normalizeText(selectedDiseaseFilter)
          )
        : undefined;
    setRDiseaseId(preselectedDisease?.id || '');
    setRDiseaseName(preselectedDisease?.name || '');
    setRIngredients('');
    setRPreparation('');
    setRDosage('');
    setROriginOrSource('Sabedoria Tradicional da Aldeia Tanga');
    setRNotes('');
    setRExistingPhotoUrl('');
    setRPhotoFile(null);
    setRRemovePhoto(false);
    setShowInlineDisease(sortedDiseases.length === 0);
    setNewDiseaseName('');
    setNewDiseaseDesc('');
    setErrorMsg(null);
    setModalOpen(true);
  };

  const openEditModal = (remedy: TraditionalRemedy) => {
    setEditingRemedy(remedy);
    setRTitle(remedy.title);
    setRDiseaseId(remedy.diseaseId || '');
    setRDiseaseName(remedy.diseaseName);
    setRIngredients(remedy.ingredients);
    setRPreparation(remedy.preparation);
    setRDosage(remedy.dosage);
    setROriginOrSource(remedy.originOrSource || '');
    setRNotes(remedy.notes || '');
    setRExistingPhotoUrl(remedy.photoUrl || '');
    setRPhotoFile(null);
    setRRemovePhoto(false);
    setShowInlineDisease(false);
    setNewDiseaseName('');
    setNewDiseaseDesc('');
    setErrorMsg(null);
    setModalOpen(true);
  };

  const handleSaveInlineDisease = async () => {
    const cleanName = sanitizeField(newDiseaseName, FIELD_LIMITS.diseaseName);
    const cleanDesc = sanitizeField(newDiseaseDesc, 600);
    if (cleanName.length < 2) {
      setErrorMsg('Indique o nome da doença ou sintoma (mínimo 2 caracteres).');
      return;
    }

    const normalized = normalizeText(cleanName);
    const existing = diseases.find(
      (d) => normalizeText(d.name) === normalized || d.normalizedName === normalized
    );
    if (existing) {
      setRDiseaseId(existing.id);
      setRDiseaseName(existing.name);
      setShowInlineDisease(false);
      setNewDiseaseName('');
      setNewDiseaseDesc('');
      setSuccessMsg(`Doença "${existing.name}" já existente selecionada.`);
      return;
    }

    setSavingDisease(true);
    setErrorMsg(null);
    try {
      const diseaseId = `dis_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const safeAuthor = sanitizeField(authorName || 'Membro', 120) || 'Membro';
      const plainPayload: Record<string, unknown> = {
        familyId: FAMILY_ID,
        name: cleanName,
        normalizedName: normalized.slice(0, 120),
        ...(cleanDesc ? { description: cleanDesc } : {}),
        createdBy: currentUid,
        createdByName: safeAuthor,
      };

      applyOptimisticCollectionCache<TraditionalDisease>('traditionalDiseases', (prev) => [
        {
          id: diseaseId,
          familyId: FAMILY_ID,
          name: cleanName,
          normalizedName: normalized.slice(0, 120),
          ...(cleanDesc ? { description: cleanDesc } : {}),
          createdBy: currentUid,
          createdByName: safeAuthor,
          createdAt: { seconds: Math.floor(Date.now() / 1000) },
          updatedAt: { seconds: Math.floor(Date.now() / 1000) },
        },
        ...prev.filter((d) => d.id !== diseaseId),
      ]);

      const diseaseReplay = {
        label: `Nova doença "${cleanName}"`,
        collectionName: 'traditionalDiseases' as const,
        docId: diseaseId,
        opType: 'set' as const,
        payload: plainPayload,
        timestampFields: ['createdAt', 'updatedAt'],
      };

      const isLiveOnline =
        typeof navigator !== 'undefined' && navigator.onLine && Boolean(auth.currentUser);
      if (!isLiveOnline) {
        enqueueOfflineReplay(diseaseReplay);
      } else {
        const now = serverTimestamp();
        await fastCommit(
          `Registo da doença "${cleanName}"`,
          `traditionalDiseases/${diseaseId}`,
          setDoc(doc(db, 'traditionalDiseases', diseaseId), {
            ...plainPayload,
            createdAt: now,
            updatedAt: now,
          }),
          { fallbackReplay: diseaseReplay }
        );
      }

      void recordAuditLog(
        { uid: currentUid, displayName: safeAuthor, role: userRole },
        'CRIAR_DOENCA_TRADICIONAL',
        `Nova doença tradicional registada: "${cleanName}"`,
        diseaseId
      );

      setRDiseaseId(diseaseId);
      setRDiseaseName(cleanName);
      setShowInlineDisease(false);
      setNewDiseaseName('');
      setNewDiseaseDesc('');
      setSuccessMsg(`Doença "${cleanName}" adicionada e selecionada.`);
    } catch (err) {
      console.error('Erro ao registar doença:', err);
      const errMsg = err instanceof Error ? err.message : String(err);
      setErrorMsg(
        /permission|insufficient/i.test(errMsg)
          ? 'Permissão recusada ao registar a doença.'
          : 'Não foi possível registar a doença.'
      );
    } finally {
      setSavingDisease(false);
    }
  };

  const handleSaveRemedy = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);

    const cleanTitle = sanitizeField(rTitle, 160);
    const selectedDiseaseObj = rDiseaseId
      ? diseases.find((d) => d.id === rDiseaseId)
      : undefined;
    const resolvedDiseaseName = sanitizeField(
      selectedDiseaseObj?.name || rDiseaseName,
      FIELD_LIMITS.diseaseName
    );
    const cleanIngredients = sanitizeField(rIngredients, FIELD_LIMITS.remedyIngredients);
    const cleanPreparation = sanitizeField(rPreparation, FIELD_LIMITS.remedyPreparation);
    const cleanDosage = sanitizeField(rDosage, FIELD_LIMITS.remedyDosage);
    const cleanOrigin = sanitizeField(rOriginOrSource, 160);
    const cleanNotes = sanitizeField(rNotes, 2000);

    if (cleanTitle.length < 2) {
      setErrorMsg('Indique o nome da receita tradicional (mínimo 2 caracteres).');
      return;
    }
    if (resolvedDiseaseName.length < 2) {
      setErrorMsg('Selecione ou cadastre a doença / condição tratada.');
      return;
    }
    if (cleanIngredients.length < 3) {
      setErrorMsg('Indique os ingredientes ou ervas necessárias.');
      return;
    }
    if (cleanPreparation.length < 3) {
      setErrorMsg('Indique o modo de preparação da receita.');
      return;
    }
    if (cleanDosage.length < 2) {
      setErrorMsg('Indique a dosagem e frequência de toma.');
      return;
    }

    setSaving(true);
    try {
      let finalPhotoUrl = rRemovePhoto ? '' : rExistingPhotoUrl;
      if (rPhotoFile) {
        const up = await uploadFamilyImage(rPhotoFile, { isPublic: false });
        finalPhotoUrl = up.url;
      }

      const safeAuthor = sanitizeField(authorName || 'Membro', 120) || 'Membro';
      const isLiveOnline =
        typeof navigator !== 'undefined' && navigator.onLine && Boolean(auth.currentUser);

      if (editingRemedy) {
        const plainUpdate: Record<string, unknown> = {
          title: cleanTitle,
          diseaseId: rDiseaseId || '',
          diseaseName: resolvedDiseaseName,
          ingredients: cleanIngredients,
          preparation: cleanPreparation,
          dosage: cleanDosage,
          originOrSource: cleanOrigin || '',
          notes: cleanNotes || '',
          photoUrl: finalPhotoUrl || '',
        };

        applyOptimisticCollectionCache<TraditionalRemedy>('traditionalRemedies', (prev) =>
          prev.map((item) =>
            item.id === editingRemedy.id
              ? {
                  ...item,
                  title: cleanTitle,
                  diseaseId: rDiseaseId || undefined,
                  diseaseName: resolvedDiseaseName,
                  ingredients: cleanIngredients,
                  preparation: cleanPreparation,
                  dosage: cleanDosage,
                  originOrSource: cleanOrigin || undefined,
                  notes: cleanNotes || undefined,
                  photoUrl: finalPhotoUrl || undefined,
                  updatedAt: { seconds: Math.floor(Date.now() / 1000) },
                }
              : item
          )
        );

        const remedyUpdateReplay = {
          label: `Edição da receita "${cleanTitle}"`,
          collectionName: 'traditionalRemedies' as const,
          docId: editingRemedy.id,
          opType: 'update' as const,
          payload: {
            ...plainUpdate,
            diseaseId: rDiseaseId ? rDiseaseId : '__deleteField__',
            originOrSource: cleanOrigin ? cleanOrigin : '__deleteField__',
            notes: cleanNotes ? cleanNotes : '__deleteField__',
            photoUrl: finalPhotoUrl ? finalPhotoUrl : '__deleteField__',
          },
          timestampFields: ['updatedAt'],
        };

        if (!isLiveOnline) {
          enqueueOfflineReplay(remedyUpdateReplay);
        } else {
          await fastCommit(
            `Atualização da receita "${cleanTitle}"`,
            `traditionalRemedies/${editingRemedy.id}`,
            updateDoc(doc(db, 'traditionalRemedies', editingRemedy.id), {
              title: cleanTitle,
              diseaseId: rDiseaseId ? rDiseaseId : deleteField(),
              diseaseName: resolvedDiseaseName,
              ingredients: cleanIngredients,
              preparation: cleanPreparation,
              dosage: cleanDosage,
              originOrSource: cleanOrigin ? cleanOrigin : deleteField(),
              notes: cleanNotes ? cleanNotes : deleteField(),
              photoUrl: finalPhotoUrl ? finalPhotoUrl : deleteField(),
              updatedAt: serverTimestamp(),
            }),
            { fallbackReplay: remedyUpdateReplay }
          );
        }

        if (viewingRemedy?.id === editingRemedy.id) {
          setViewingRemedy({
            ...editingRemedy,
            title: cleanTitle,
            diseaseId: rDiseaseId || undefined,
            diseaseName: resolvedDiseaseName,
            ingredients: cleanIngredients,
            preparation: cleanPreparation,
            dosage: cleanDosage,
            originOrSource: cleanOrigin || undefined,
            notes: cleanNotes || undefined,
            photoUrl: finalPhotoUrl || undefined,
          });
        }

        void recordAuditLog(
          { uid: currentUid, displayName: safeAuthor, role: userRole },
          'EDITAR_RECEITA_TRADICIONAL',
          `Receita tradicional editada: "${cleanTitle}" (${resolvedDiseaseName})`,
          editingRemedy.id
        );
        setSuccessMsg('Receita tradicional atualizada com sucesso.');
      } else {
        const remedyId = `rem_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const createPayload: Record<string, unknown> = {
          familyId: FAMILY_ID,
          title: cleanTitle,
          ...(rDiseaseId ? { diseaseId: rDiseaseId } : {}),
          diseaseName: resolvedDiseaseName,
          ingredients: cleanIngredients,
          preparation: cleanPreparation,
          dosage: cleanDosage,
          ...(cleanOrigin ? { originOrSource: cleanOrigin } : {}),
          ...(cleanNotes ? { notes: cleanNotes } : {}),
          ...(finalPhotoUrl ? { photoUrl: finalPhotoUrl } : {}),
          createdBy: currentUid,
          authorName: safeAuthor,
        };

        applyOptimisticCollectionCache<TraditionalRemedy>('traditionalRemedies', (prev) => [
          {
            id: remedyId,
            familyId: FAMILY_ID,
            title: cleanTitle,
            ...(rDiseaseId ? { diseaseId: rDiseaseId } : {}),
            diseaseName: resolvedDiseaseName,
            ingredients: cleanIngredients,
            preparation: cleanPreparation,
            dosage: cleanDosage,
            ...(cleanOrigin ? { originOrSource: cleanOrigin } : {}),
            ...(cleanNotes ? { notes: cleanNotes } : {}),
            ...(finalPhotoUrl ? { photoUrl: finalPhotoUrl } : {}),
            createdBy: currentUid,
            authorName: safeAuthor,
            createdAt: { seconds: Math.floor(Date.now() / 1000) },
            updatedAt: { seconds: Math.floor(Date.now() / 1000) },
          },
          ...prev.filter((item) => item.id !== remedyId),
        ]);

        const remedyCreateReplay = {
          label: `Nova receita "${cleanTitle}"`,
          collectionName: 'traditionalRemedies' as const,
          docId: remedyId,
          opType: 'set' as const,
          payload: createPayload,
          timestampFields: ['createdAt', 'updatedAt'],
        };

        if (!isLiveOnline) {
          enqueueOfflineReplay(remedyCreateReplay);
        } else {
          const now = serverTimestamp();
          await fastCommit(
            `Registo da receita "${cleanTitle}"`,
            `traditionalRemedies/${remedyId}`,
            setDoc(doc(db, 'traditionalRemedies', remedyId), {
              ...createPayload,
              createdAt: now,
              updatedAt: now,
            }),
            { fallbackReplay: remedyCreateReplay }
          );
        }

        void recordAuditLog(
          { uid: currentUid, displayName: safeAuthor, role: userRole },
          'CRIAR_RECEITA_TRADICIONAL',
          `Nova receita tradicional registada: "${cleanTitle}" para "${resolvedDiseaseName}"`,
          remedyId
        );
        setSuccessMsg('Receita tradicional registada com sucesso na biblioteca da família.');
      }

      setModalOpen(false);
    } catch (err) {
      console.error('Erro ao guardar receita:', err);
      const errMsg = err instanceof Error ? err.message : String(err);
      setErrorMsg(
        /permission|insufficient/i.test(errMsg)
          ? 'Permissão recusada ao guardar a receita.'
          : 'Não foi possível guardar a receita.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteRemedy = async (remedy: TraditionalRemedy) => {
    const canDelete = isElderOrAdmin || remedy.createdBy === currentUid;
    if (!canDelete) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      applyOptimisticCollectionCache<TraditionalRemedy>('traditionalRemedies', (prev) =>
        prev.filter((item) => item.id !== remedy.id)
      );
      const delReplay = {
        label: `Remoção da receita "${remedy.title}"`,
        collectionName: 'traditionalRemedies' as const,
        docId: remedy.id,
        opType: 'delete' as const,
        payload: {},
      };
      const isLiveOnline =
        typeof navigator !== 'undefined' && navigator.onLine && Boolean(auth.currentUser);
      if (!isLiveOnline) {
        enqueueOfflineReplay(delReplay);
      } else {
        await fastCommit(
          `Remoção da receita "${remedy.title}"`,
          `traditionalRemedies/${remedy.id}`,
          deleteDoc(doc(db, 'traditionalRemedies', remedy.id)),
          { fallbackReplay: delReplay }
        );
      }
      if (viewingRemedy?.id === remedy.id) {
        setViewingRemedy(null);
      }
      void recordAuditLog(
        { uid: currentUid, displayName: authorName || 'Membro', role: userRole },
        'ELIMINAR_RECEITA_TRADICIONAL',
        `Receita tradicional removida: "${remedy.title}" (${remedy.diseaseName})`,
        remedy.id
      );
      setSuccessMsg(`Receita "${remedy.title}" removida.`);
    } catch (err) {
      console.error('Erro ao remover receita:', err);
      setErrorMsg('Não foi possível remover esta receita tradicional.');
    }
  };

  if (!isCoreFamilyMember) {
    return (
      <div className="bg-white border border-[#DCE6F5] rounded-2xl p-8 text-center space-y-3 max-w-xl mx-auto">
        <div className="w-12 h-12 rounded-full bg-[#DCEEFF] text-[#0A2E6E] flex items-center justify-center mx-auto">
          <Lock className="w-6 h-6" />
        </div>
        <h2 className="text-lg font-bold text-[#0A2E6E]">
          Arquivo Medicinal Reservado à Família
        </h2>
        <p className="text-sm text-slate-600 leading-relaxed">
          O arquivo de Receitas Tradicionais da Família Ne Nkanga é reservado aos membros da linhagem familiar.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#0A2E6E] flex items-center gap-2.5">
            <Leaf className="w-6 h-6 text-emerald-700" />
            <span>Receitas Tradicionais da Família</span>
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Saberes ancestrais de cura, plantas medicinais da Aldeia Tanga, preparação passo-a-passo e dosagem.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() =>
              setPdfPreviewPayload({
                kind: 'remedies',
                settings,
                remedies: filteredRemedies,
                diseases: sortedDiseases,
                filterLabel:
                  selectedDiseaseFilter === 'all'
                    ? 'Todas as Doenças e Receitas'
                    : sortedDiseases.find((d) => d.id === selectedDiseaseFilter)?.name ||
                      selectedDiseaseFilter,
              })
            }
            disabled={filteredRemedies.length === 0}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-[#F4B400] text-slate-950 text-xs font-bold hover:bg-[#c58a10] disabled:opacity-50"
          >
            <Download className="w-4 h-4" />
            <span>Exportar PDF ({filteredRemedies.length})</span>
          </button>

          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-[#155EEF] text-white text-xs font-semibold hover:bg-[#0A2E6E]"
          >
            <Plus className="w-4 h-4" />
            <span>Nova Receita</span>
          </button>
        </div>
      </div>

      {/* Feedback Banners */}
      {errorMsg && (
        <div className="flex items-center justify-between gap-3 bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-xl text-xs font-medium">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
          <button type="button" onClick={() => setErrorMsg(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {successMsg && (
        <div className="flex items-center justify-between gap-3 bg-emerald-50 border border-emerald-200 text-emerald-800 px-4 py-3 rounded-xl text-xs font-medium">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{successMsg}</span>
          </div>
          <button type="button" onClick={() => setSuccessMsg(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Search & Disease Filter Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row gap-3 items-stretch sm:items-center justify-between">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Pesquisar receita, doença, planta ou ingrediente..."
            className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#155EEF]/20 focus:border-[#155EEF]"
          />
        </div>

        <div className="flex items-center gap-2 sm:w-72">
          <Filter className="w-4 h-4 text-slate-400 shrink-0" />
          <select
            value={selectedDiseaseFilter}
            onChange={(e) => setSelectedDiseaseFilter(e.target.value)}
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
          >
            <option value="all">Todas as Doenças ({remedies.length})</option>
            {sortedDiseases.map((d) => {
              const count = diseaseCounts.get(d.id.toLowerCase()) || diseaseCounts.get(d.name.toLowerCase()) || 0;
              return (
                <option key={d.id} value={d.id}>
                  {d.name} ({count})
                </option>
              );
            })}
          </select>
        </div>
      </div>

      {/* Disease Chips Strip */}
      {sortedDiseases.length > 0 && (
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          <button
            type="button"
            onClick={() => setSelectedDiseaseFilter('all')}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap border transition-colors ${
              selectedDiseaseFilter === 'all'
                ? 'bg-[#0A2E6E] text-white border-[#0A2E6E]'
                : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
            }`}
          >
            Todas ({remedies.length})
          </button>
          {sortedDiseases.map((d) => {
            const isSelected = selectedDiseaseFilter === d.id;
            return (
              <button
                key={d.id}
                type="button"
                onClick={() => setSelectedDiseaseFilter(isSelected ? 'all' : d.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap border transition-colors ${
                  isSelected
                    ? 'bg-emerald-700 text-white border-emerald-700'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-emerald-50'
                }`}
              >
                {d.name}
              </button>
            );
          })}
        </div>
      )}

      {/* Remedies Grid */}
      {filteredRemedies.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-2xl p-10 text-center space-y-3">
          <div className="w-12 h-12 rounded-full bg-emerald-50 text-emerald-700 flex items-center justify-center mx-auto">
            <Leaf className="w-6 h-6" />
          </div>
          <h3 className="text-base font-bold text-[#0A2E6E]">
            {remedies.length === 0
              ? 'Ainda não existem receitas tradicionais registadas'
              : 'Nenhuma receita encontrada com este filtro'}
          </h3>
          <p className="text-xs text-slate-500 max-w-md mx-auto">
            Preserva os remédios caseiros e plantas medicinais da Aldeia Tanga indicando a doença tratada, ingredientes, preparação e dosagem.
          </p>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-semibold hover:bg-[#0A2E6E]"
          >
            <Plus className="w-4 h-4" />
            <span>Registar Primeira Receita</span>
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filteredRemedies.map((remedy) => {
            const canEdit = isElderOrAdmin || remedy.createdBy === currentUid;
            return (
              <article
                key={remedy.id}
                className="bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col hover:border-[#155EEF]/50 transition-colors"
              >
                {remedy.photoUrl && (
                  <button
                    type="button"
                    onClick={() => setZoomPhotoUrl(remedy.photoUrl || null)}
                    className="w-full aspect-[16/10] bg-slate-100 overflow-hidden text-left"
                    title="Ampliar fotografia da receita"
                  >
                    <FamilyImage
                      src={remedy.photoUrl}
                      alt={remedy.title}
                      className="w-full h-full object-cover"
                    />
                  </button>
                )}

                <div className="p-5 flex-1 flex flex-col justify-between gap-4">
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-2">
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-bold">
                        <Leaf className="w-3 h-3" />
                        <span>{remedy.diseaseName}</span>
                      </span>
                      {canEdit && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => openEditModal(remedy)}
                            title="Editar receita"
                            className="p-1.5 rounded-lg text-slate-500 hover:text-[#155EEF] hover:bg-blue-50"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteRemedy(remedy)}
                            title="Remover receita"
                            className="p-1.5 rounded-lg text-slate-500 hover:text-red-600 hover:bg-red-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}
                    </div>

                    <h3 className="text-base font-bold text-[#0A2E6E] leading-snug">
                      {remedy.title}
                    </h3>

                    <div className="text-xs text-slate-600 space-y-1.5">
                      <p>
                        <strong className="text-slate-800">Ingredientes:</strong>{' '}
                        <span className="line-clamp-2">{remedy.ingredients}</span>
                      </p>
                      <p>
                        <strong className="text-slate-800">Dosagem:</strong>{' '}
                        <span className="line-clamp-2">{remedy.dosage}</span>
                      </p>
                    </div>
                  </div>

                  <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                    <span className="text-[11px] text-slate-500 truncate">
                      Por {remedy.authorName}
                    </span>
                    <button
                      type="button"
                      onClick={() => setViewingRemedy(remedy)}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#F2F6FC] text-[#0A2E6E] text-xs font-semibold hover:bg-[#DCEEFF] shrink-0"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>Ver Receita</span>
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Detail Modal */}
      {viewingRemedy && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-2xl w-full max-h-[90vh] overflow-y-auto shadow-2xl my-6">
            {viewingRemedy.photoUrl && (
              <div
                onClick={() => setZoomPhotoUrl(viewingRemedy.photoUrl || null)}
                className="w-full max-h-72 bg-slate-100 overflow-hidden cursor-zoom-in"
              >
                <FamilyImage
                  src={viewingRemedy.photoUrl}
                  alt={viewingRemedy.title}
                  className="w-full h-full object-cover"
                />
              </div>
            )}

            <div className="p-6 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200 text-xs font-bold">
                    <Leaf className="w-3.5 h-3.5" />
                    <span>Trata: {viewingRemedy.diseaseName}</span>
                  </span>
                  <h2 className="text-xl font-bold text-[#0A2E6E] mt-2">
                    {viewingRemedy.title}
                  </h2>
                  <p className="text-xs text-slate-500 mt-1">
                    Registado por {viewingRemedy.authorName}
                    {viewingRemedy.originOrSource ? ` · Origem: ${viewingRemedy.originOrSource}` : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setViewingRemedy(null)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="space-y-3 text-sm text-slate-700">
                <div className="bg-[#F8FAFF] border border-[#DCE6F5] rounded-xl p-4">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-[#0A2E6E] mb-1.5">
                    Ingredientes & Plantas
                  </h4>
                  <p className="whitespace-pre-line leading-relaxed">{viewingRemedy.ingredients}</p>
                </div>

                <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-[#0A2E6E] mb-1.5 flex items-center gap-1.5">
                    <BookOpen className="w-3.5 h-3.5" />
                    <span>Modo de Preparação</span>
                  </h4>
                  <p className="whitespace-pre-line leading-relaxed">{viewingRemedy.preparation}</p>
                </div>

                <div className="bg-amber-50/70 border border-amber-200 rounded-xl p-4">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-amber-900 mb-1.5 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>Dosagem & Administração</span>
                  </h4>
                  <p className="whitespace-pre-line leading-relaxed text-amber-950">
                    {viewingRemedy.dosage}
                  </p>
                </div>

                {viewingRemedy.notes && (
                  <div className="bg-white border border-slate-200 rounded-xl p-4">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">
                      Cuidados & Observações Tradicionais
                    </h4>
                    <p className="whitespace-pre-line text-xs text-slate-600 leading-relaxed">
                      {viewingRemedy.notes}
                    </p>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100">
                {(isElderOrAdmin || viewingRemedy.createdBy === currentUid) && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = viewingRemedy;
                      setViewingRemedy(null);
                      openEditModal(target);
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg border border-slate-200 text-xs font-semibold text-[#0A2E6E] hover:bg-slate-50"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Editar</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setViewingRemedy(null)}
                  className="px-4 py-2 rounded-lg bg-[#0A2E6E] text-white text-xs font-semibold hover:bg-[#155EEF]"
                >
                  Fechar
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Create / Edit Remedy Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-2xl border border-slate-200 max-w-2xl w-full p-6 space-y-4 shadow-2xl my-6 max-h-[92vh] overflow-y-auto">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-[#0A2E6E]">
                  {editingRemedy ? 'Editar Receita Tradicional' : 'Registar Receita Tradicional'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Indique a doença tratada, os ingredientes naturais, a preparação e as doses recomendadas.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 hover:bg-slate-100"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {errorMsg && (
              <div className="bg-red-50 border border-red-200 text-red-700 text-xs px-3 py-2 rounded-lg">
                {errorMsg}
              </div>
            )}

            <form onSubmit={handleSaveRemedy} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Nome da Receita / Remédio *
                </label>
                <input
                  type="text"
                  value={rTitle}
                  onChange={(e) => setRTitle(e.target.value)}
                  maxLength={160}
                  placeholder="Ex: Infusão de Folhas de Mulemba e Gengibre"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  required
                />
              </div>

              {/* Disease Selector + Inline Disease Creator */}
              <div className="bg-[#F8FAFF] border border-[#DCE6F5] rounded-xl p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-xs font-bold text-[#0A2E6E]">
                    Doença / Condição Tratada *
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowInlineDisease((prev) => !prev)}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#155EEF] hover:underline"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>{showInlineDisease ? 'Fechar criação de doença' : 'Nova Doença'}</span>
                  </button>
                </div>

                <select
                  value={rDiseaseId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setRDiseaseId(id);
                    const found = diseases.find((d) => d.id === id);
                    if (found) setRDiseaseName(found.name);
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="">Selecionar doença já registada...</option>
                  {sortedDiseases.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>

                {!rDiseaseId && (
                  <SmartSuggestInput
                    value={rDiseaseName}
                    onChange={setRDiseaseName}
                    options={sortedDiseases.map((d) => ({
                      value: d.name,
                      subtitle: d.description || 'Doença registada',
                      badge: 'Doença',
                    }))}
                    headerLabel="Doenças já registadas"
                    maxLength={FIELD_LIMITS.diseaseName}
                    placeholder="Ou escreva o nome da doença aqui..."
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  />
                )}

                {showInlineDisease && (
                  <div className="bg-white border border-blue-200 rounded-lg p-3 space-y-2">
                    <div className="text-[11px] font-bold text-[#0A2E6E]">
                      Cadastrar Nova Doença na Lista da Família
                    </div>
                    <input
                      type="text"
                      value={newDiseaseName}
                      onChange={(e) => setNewDiseaseName(e.target.value)}
                      maxLength={FIELD_LIMITS.diseaseName}
                      placeholder="Nome da doença (ex: Paludismo, Dor de Estômago, Tosse)"
                      className="w-full px-3 py-1.5 text-sm border border-slate-300 rounded-lg"
                    />
                    <input
                      type="text"
                      value={newDiseaseDesc}
                      onChange={(e) => setNewDiseaseDesc(e.target.value)}
                      maxLength={600}
                      placeholder="Breve descrição ou sintomas (opcional)"
                      className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                    />
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => void handleSaveInlineDisease()}
                        disabled={savingDisease}
                        className="px-3.5 py-1.5 rounded-lg bg-emerald-700 text-white text-xs font-semibold hover:bg-emerald-800 disabled:opacity-50"
                      >
                        {savingDisease ? 'A guardar...' : 'Guardar e Selecionar Doença'}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Ingredientes / Plantas / Ervas *
                </label>
                <textarea
                  rows={3}
                  value={rIngredients}
                  onChange={(e) => setRIngredients(e.target.value)}
                  maxLength={FIELD_LIMITS.remedyIngredients}
                  placeholder="Liste todos os ingredientes e quantidades..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Modo de Preparação *
                </label>
                <textarea
                  rows={4}
                  value={rPreparation}
                  onChange={(e) => setRPreparation(e.target.value)}
                  maxLength={FIELD_LIMITS.remedyPreparation}
                  placeholder="Descreva passo a passo como preparar..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  required
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Doses a Tomar / Posologia *
                  </label>
                  <textarea
                    rows={2}
                    value={rDosage}
                    onChange={(e) => setRDosage(e.target.value)}
                    maxLength={FIELD_LIMITS.remedyDosage}
                    placeholder="Ex: 1 chávena de manhã e outra à noite durante 5 dias"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Origem / Mestre da Receita
                  </label>
                  <SmartSuggestInput
                    value={rOriginOrSource}
                    onChange={setROriginOrSource}
                    options={buildUnifiedNameSuggestions({
                      extraNames: remedies.map((rem) => ({
                        name: rem.originOrSource,
                        source: 'remedy' as const,
                        subtitle: 'Fonte de receita tradicional',
                      })),
                    }).map(
                      (item): SmartSuggestOption => ({
                        value: item.name,
                        subtitle: item.subtitle,
                        badge: item.badge,
                        photoUrl: item.photoUrl,
                      })
                    )}
                    headerLabel="Membros e fontes registadas"
                    maxLength={160}
                    placeholder="Ex: Avó Maria · Aldeia Tanga"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Cuidados / Contraindicações / Notas
                </label>
                <textarea
                  rows={2}
                  value={rNotes}
                  onChange={(e) => setRNotes(e.target.value)}
                  maxLength={2000}
                  placeholder="Ex: Não indicado para crianças menores de 3 anos ou grávidas..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              {/* Photo Attachment */}
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-slate-700">
                  Fotografia da Planta ou Preparação (Opcional)
                </label>
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-slate-50 text-xs font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer">
                    <Camera className="w-4 h-4 text-[#155EEF]" />
                    <span>{rPhotoFile ? rPhotoFile.name : 'Escolher Fotografia'}</span>
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={async (e) => {
                        const raw = e.target.files?.[0];
                        e.target.value = '';
                        if (!raw) return;
                        try {
                          const cloned = await cloneFileToMemory(raw);
                          setRPhotoFile(cloned);
                          setRRemovePhoto(false);
                        } catch {
                          setErrorMsg('Não foi possível ler a imagem selecionada.');
                        }
                      }}
                    />
                  </label>
                  {(rExistingPhotoUrl || rPhotoFile) && !rRemovePhoto && (
                    <button
                      type="button"
                      onClick={() => {
                        setRPhotoFile(null);
                        setRRemovePhoto(true);
                      }}
                      className="text-xs font-semibold text-red-600 hover:underline"
                    >
                      Remover fotografia
                    </button>
                  )}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setModalOpen(false)}
                  className="px-4 py-2 text-xs font-medium text-slate-600 rounded-lg hover:bg-slate-100"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-5 py-2 text-xs font-semibold bg-[#155EEF] text-white rounded-lg hover:bg-[#0A2E6E] disabled:opacity-50"
                >
                  {saving ? 'A guardar...' : editingRemedy ? 'Guardar Alterações' : 'Registar Receita'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Photo Lightbox */}
      {zoomPhotoUrl && (
        <div
          onClick={() => setZoomPhotoUrl(null)}
          className="fixed inset-0 z-50 bg-slate-950/90 flex items-center justify-center p-4"
        >
          <button
            type="button"
            onClick={() => setZoomPhotoUrl(null)}
            className="absolute top-4 right-4 p-2 rounded-full bg-white/10 text-white hover:bg-white/20"
          >
            <X className="w-6 h-6" />
          </button>
          <FamilyImage
            src={zoomPhotoUrl}
            alt="Fotografia da receita"
            className="max-w-full max-h-[88vh] object-contain rounded-xl"
          />
        </div>
      )}

      <DocumentPreviewModal
        payload={pdfPreviewPayload}
        actor={{
          uid: currentUid,
          displayName: authorName || 'Membro',
          role: userRole,
        }}
        onClose={() => setPdfPreviewPayload(null)}
      />
    </div>
  );
};
