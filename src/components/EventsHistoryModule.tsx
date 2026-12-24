import React, { useEffect, useMemo, useState } from 'react';
import {
  collection,
  doc,
  getDocs,
  increment,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  deleteDoc,
} from 'firebase/firestore';
import {
  Calendar,
  Camera,
  CheckCircle2,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FileText,
  History,
  Image as ImageIcon,
  Lock,
  MapPin,
  MessageCircle,
  Plus,
  Search,
  Send,
  Trash2,
  TrendingDown,
  TrendingUp,
  Upload,
  UserCheck,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { normalizeText, sanitizeField } from '../lib/antiDuplication';
import { recordAuditLog } from '../lib/auditLogger';
import { parseChronologicalSlices } from '../lib/chronology';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import { getLineageShortLabel } from '../lib/lineage';
import {
  cloneFileListToMemory,
  cloneFileToMemory,
  uploadFamilyImage,
} from '../lib/mediaUpload';
import { readOfflineSnapshot, writeOfflineSnapshot } from '../lib/offlineCache';
import {
  applyOptimisticCollectionCache,
  enqueueOfflineReplay,
  fastCommit,
} from '../lib/offlineSyncQueue';
import {
  isEventVisibleToViewer,
  resolveEventParticipantsLabel,
} from '../lib/privacyFilter';
import { formatAOA } from '../lib/pdfGenerator';
import { PdfPreviewSourcePayload } from '../lib/pdfPreviewTypes';
import { ChronologicalMarkerBar, ChronologicalTextView } from './ChronologicalTextView';
import { DocumentPreviewModal } from './DocumentPreviewModal';
import { AnimatedCommentTicker } from './AnimatedCommentTicker';
import { FamilyImage } from './FamilyImage';
import { extractMentionedMembersFromText, MentionTextarea } from './MentionTextarea';
import {
  buildUnifiedNameSuggestions,
  extractUniqueFamilyNames,
  extractUniqueVillages,
} from '../lib/familyIntelligence';
import { PhotoGalleryGrid } from './PhotoGalleryGrid';
import { SmartSuggestInput, SmartSuggestOption } from './SmartSuggestInput';
import {
  Contribution,
  ContributionCategory,
  CurrencyCode,
  EventAttendance,
  EventComment,
  EventStatus,
  EventType,
  Expense,
  ExpenseCategory,
  FAMILY_ID,
  FamilyDocument,
  FamilyEvent,
  FamilyMember,
  FamilySettings,
  FamilyStory,
  FIELD_LIMITS,
  KinshipAssertion,
  MAX_IMAGE_UPLOAD_BYTES,
  MAX_POST_IMAGES,
  MemberDirectoryEntry,
  MemberUploadedDocument,
  SocialPost,
  UserRole,
} from '../types/family';

interface EventsHistoryModuleProps {
  events: FamilyEvent[];
  documents: FamilyDocument[];
  posts?: SocialPost[];
  stories?: FamilyStory[];
  members?: FamilyMember[];
  directory?: MemberDirectoryEntry[];
  contributions?: Contribution[];
  expenses?: Expense[];
  memberDocuments?: MemberUploadedDocument[];
  kinshipAssertions?: KinshipAssertion[];
  authorName?: string;
  settings: FamilySettings;
  currentUid: string;
  userRole: UserRole;
  canDownloadProtectedFiles: boolean;
  isCoreFamilyMember?: boolean;
  onRequestFileAccess: () => void;
  openPlanMode?: boolean;
  onClearOpenPlanMode?: () => void;
}

const EVENT_RATES_TO_AOA: Record<CurrencyCode, number> = {
  AOA: 1,
  EUR: 1000,
  USD: 920,
};

interface QuickAttendeeOption {
  key: string;
  memberId?: string;
  uid?: string;
  fullName: string;
  familyName: string;
  photoUrl?: string;
  village?: string;
  lineageLabel?: string;
}

export const EventsHistoryModule: React.FC<EventsHistoryModuleProps> = ({
  events,
  documents,
  posts = [],
  stories = [],
  members = [],
  directory = [],
  contributions = [],
  expenses = [],
  memberDocuments = [],
  kinshipAssertions = [],
  authorName = 'Familiar',
  settings,
  currentUid,
  userRole,
  canDownloadProtectedFiles,
  isCoreFamilyMember = true,
  onRequestFileAccess,
  openPlanMode = false,
  onClearOpenPlanMode,
}) => {
  const [filter, setFilter] = useState<'all' | 'planned' | 'history' | 'upcoming'>('all');
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState('');
  const [eventType, setEventType] = useState<EventType>('Assembleia');
  const [eventStatus, setEventStatus] = useState<EventStatus>('completed');
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [plannedTime, setPlannedTime] = useState('');
  const [location, setLocation] = useState('Aldeia Tanga, Zaire');
  const [isHistorical, setIsHistorical] = useState(false);
  const [summary, setSummary] = useState('');
  const [eventVisibility, setEventVisibility] = useState<'family' | 'private_mentions'>('family');
  const [eventRelatedMemberIds, setEventRelatedMemberIds] = useState<string[]>([]);
  const [eventTagSearch, setEventTagSearch] = useState('');
  const [newEventFiles, setNewEventFiles] = useState<File[]>([]);
  const [newEventPreviews, setNewEventPreviews] = useState<string[]>([]);
  const [newEventCaptions, setNewEventCaptions] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Event comments drawer & animated comment previews (planned + historical/completed)
  const [commentsEvent, setCommentsEvent] = useState<FamilyEvent | null>(null);
  const [eventComments, setEventComments] = useState<EventComment[]>([]);
  const [previewCommentsByEvent, setPreviewCommentsByEvent] = useState<
    Record<string, EventComment[]>
  >({});
  const [eventCommentInput, setEventCommentInput] = useState('');
  const [savingEventComment, setSavingEventComment] = useState(false);
  const [pdfPreviewPayload, setPdfPreviewPayload] =
    useState<PdfPreviewSourcePayload | null>(null);

  // Edit event details modal
  const [editingEvent, setEditingEvent] = useState<FamilyEvent | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editType, setEditType] = useState<EventType>('Assembleia');
  const [editStatus, setEditStatus] = useState<EventStatus>('completed');
  const [editDate, setEditDate] = useState('');
  const [editPlannedTime, setEditPlannedTime] = useState('');
  const [editLocation, setEditLocation] = useState('');
  const [editHistorical, setEditHistorical] = useState(false);
  const [editSummary, setEditSummary] = useState('');
  const [editVisibility, setEditVisibility] = useState<'family' | 'private_mentions'>('family');
  const [editRelatedMemberIds, setEditRelatedMemberIds] = useState<string[]>([]);
  const [editTagSearch, setEditTagSearch] = useState('');
  const [editSaving, setEditSaving] = useState(false);

  useEffect(() => {
    if (!openPlanMode) return;
    const tomorrowIso = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    setShowForm(true);
    setEventStatus('planned');
    setIsHistorical(false);
    setDate(tomorrowIso);
    setPlannedTime('10:00');
    setFilter('planned');
    if (onClearOpenPlanMode) onClearOpenPlanMode();
  }, [openPlanMode, onClearOpenPlanMode]);

  // Add photos state per event card
  const [uploadingPhotosEventId, setUploadingPhotosEventId] = useState<string | null>(null);
  const [eventActionError, setEventActionError] = useState<string | null>(null);

  // Lightbox
  const [lightboxImages, setLightboxImages] = useState<string[] | null>(null);
  const [lightboxIdx, setLightboxIdx] = useState(0);

  // Attendance modal state
  const [attendanceEvent, setAttendanceEvent] = useState<FamilyEvent | null>(null);
  const [attendances, setAttendances] = useState<EventAttendance[]>([]);
  const [attSearch, setAttSearch] = useState('');
  const [manualFullName, setManualFullName] = useState('');
  const [manualFamilyName, setManualFamilyName] = useState(settings.familyName || 'Ne Nkanga');
  const [manualVillage, setManualVillage] = useState('Tanga');
  const [manualNotes, setManualNotes] = useState('');
  const [manualPhotoFile, setManualPhotoFile] = useState<File | null>(null);
  const [manualPhotoPreview, setManualPhotoPreview] = useState<string | null>(null);
  const [savingAttendance, setSavingAttendance] = useState(false);
  const [attError, setAttError] = useState<string | null>(null);

  // Event Finances Drawer state (integrated into Caixa da Família)
  const [financeEvent, setFinanceEvent] = useState<FamilyEvent | null>(null);
  const [evContribMemberId, setEvContribMemberId] = useState('');
  const [evContribMemberName, setEvContribMemberName] = useState(authorName);
  const [evContribRegion, setEvContribRegion] = useState<'Angola' | 'Diaspora'>('Angola');
  const [evContribCountry, setEvContribCountry] = useState('Angola');
  const [evContribCategory, setEvContribCategory] =
    useState<ContributionCategory>('Receita de Evento');
  const [evContribAmount, setEvContribAmount] = useState('');
  const [evContribCurrency, setEvContribCurrency] = useState<CurrencyCode>('AOA');
  const [evContribDate, setEvContribDate] = useState(new Date().toISOString().slice(0, 10));
  const [evContribFundOrigin, setEvContribFundOrigin] = useState('Receita de Evento Familiar');
  const [evContribNotes, setEvContribNotes] = useState('');
  const [evExpTitle, setEvExpTitle] = useState('');
  const [evExpCategory, setEvExpCategory] = useState<ExpenseCategory>('Eventos Familiares');
  const [evExpAmount, setEvExpAmount] = useState('');
  const [evExpBeneficiary, setEvExpBeneficiary] = useState('');
  const [evExpDate, setEvExpDate] = useState(new Date().toISOString().slice(0, 10));
  const [evExpNotes, setEvExpNotes] = useState('');
  const [savingFinance, setSavingFinance] = useState(false);
  const [financeError, setFinanceError] = useState<string | null>(null);

  // PDF generation loading state
  const [generatingPdfEventId, setGeneratingPdfEventId] = useState<string | null>(null);

  const canModerate =
    userRole === 'super_admin' || userRole === 'elder' || userRole === 'secretary';
  const canManageTreasury = userRole === 'super_admin' || userRole === 'elder';

  const eventFinancesMap = useMemo(() => {
    const map = new Map<
      string,
      {
        contribs: Contribution[];
        exps: Expense[];
        revenueAOA: number;
        pendingRevenueAOA: number;
        expenseAOA: number;
        netAOA: number;
      }
    >();
    const ensure = (eventId: string) => {
      let item = map.get(eventId);
      if (!item) {
        item = {
          contribs: [],
          exps: [],
          revenueAOA: 0,
          pendingRevenueAOA: 0,
          expenseAOA: 0,
          netAOA: 0,
        };
        map.set(eventId, item);
      }
      return item;
    };

    for (const c of contributions) {
      if (!c.eventId) continue;
      const item = ensure(c.eventId);
      item.contribs.push(c);
      if (c.status === 'confirmed') item.revenueAOA += c.amountAOA;
      else item.pendingRevenueAOA += c.amountAOA;
    }

    for (const ex of expenses) {
      if (!ex.eventId) continue;
      const item = ensure(ex.eventId);
      item.exps.push(ex);
      if (ex.status === 'paid' || ex.status === 'approved') {
        item.expenseAOA += ex.amountAOA;
      }
    }

    for (const item of map.values()) {
      item.netAOA = item.revenueAOA - item.expenseAOA;
    }
    return map;
  }, [contributions, expenses]);

  const viewerLinkedMemberId = useMemo(
    () =>
      members.find(
        (m) => m.linkedUid === currentUid || (authorName && m.normalizedName === normalizeText(authorName))
      )?.id,
    [members, currentUid, authorName]
  );

  const privacyViewer = useMemo(
    () => ({
      uid: currentUid,
      linkedMemberId: viewerLinkedMemberId,
      displayName: authorName,
      isElderOrAdmin: userRole === 'super_admin' || userRole === 'elder',
    }),
    [currentUid, viewerLinkedMemberId, authorName, userRole]
  );

  const visibleEvents = useMemo(
    () => events.filter((ev) => isEventVisibleToViewer(ev, privacyViewer)),
    [events, privacyViewer]
  );

  const filtered = useMemo(() => {
    const todayIso = new Date().toISOString().slice(0, 10);
    const list = [...visibleEvents].filter((ev) => {
      const isPlanned =
        ev.eventStatus === 'planned' ||
        (!ev.isHistorical && ev.date >= todayIso && ev.eventStatus !== 'cancelled');
      if (filter === 'planned') return isPlanned;
      if (filter === 'history') return ev.isHistorical;
      if (filter === 'upcoming') return !ev.isHistorical;
      return true;
    });
    return list.sort((a, b) => a.date.localeCompare(b.date));
  }, [visibleEvents, filter]);

  const directoryByUid = useMemo(() => {
    const map = new Map<string, { photoUrl?: string }>();
    for (const d of directory) {
      if (d.photoUrl) map.set(d.uid, { photoUrl: d.photoUrl });
    }
    return map;
  }, [directory]);

  // Preload comments for events that have comments (planned or historical) for animated rotation & offline PDF
  useEffect(() => {
    const withComments = events
      .filter((ev) => (ev.commentsCount || 0) > 0)
      .slice(0, 25);
    if (withComments.length === 0) return;

    let cancelled = false;
    void Promise.all(
      withComments.map(async (ev) => {
        try {
          const snap = await getDocs(
            query(
              collection(db, 'events', ev.id, 'comments'),
              where('familyId', '==', FAMILY_ID),
              limit(100)
            )
          );
          if (cancelled) return;
          const list = snap.docs
            .map((d) => ({
              id: d.id,
              ...(d.data() as Omit<EventComment, 'id'>),
            }))
            .sort((a, b) => {
              const ta = (a.createdAt as { seconds?: number })?.seconds || 0;
              const tb = (b.createdAt as { seconds?: number })?.seconds || 0;
              return ta - tb;
            });
          writeOfflineSnapshot(`eventComments_${ev.id}`, list);
          setPreviewCommentsByEvent((prev) => ({ ...prev, [ev.id]: list }));
        } catch {
          // Ignore offline transient read errors
        }
      })
    );
    return () => {
      cancelled = true;
    };
  }, [events]);

  // Live comments stream for currently open event comments drawer
  useEffect(() => {
    if (!commentsEvent) {
      setEventComments([]);
      return;
    }
    const q = query(
      collection(db, 'events', commentsEvent.id, 'comments'),
      where('familyId', '==', FAMILY_ID),
      limit(100)
    );
    const unsub = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs
          .map((d) => ({
            id: d.id,
            ...(d.data() as Omit<EventComment, 'id'>),
          }))
          .sort((a, b) => {
            const ta = (a.createdAt as { seconds?: number })?.seconds || 0;
            const tb = (b.createdAt as { seconds?: number })?.seconds || 0;
            return ta - tb;
          });
        writeOfflineSnapshot(`eventComments_${commentsEvent.id}`, list);
        setEventComments(list);
        setPreviewCommentsByEvent((prev) => ({ ...prev, [commentsEvent.id]: list }));
      },
      () => {
        // Ignore transient offline error
      }
    );
    return unsub;
  }, [commentsEvent]);

  // Unified member catalog for quick attendance marking
  const quickMemberOptions = useMemo<QuickAttendeeOption[]>(() => {
    const byNorm = new Map<string, QuickAttendeeOption>();

    for (const m of members) {
      const norm = normalizeText(m.fullName);
      if (!norm) continue;
      byNorm.set(norm, {
        key: `mem_${m.id}`,
        memberId: m.id,
        ...(m.linkedUid ? { uid: m.linkedUid } : {}),
        fullName: m.fullName,
        familyName: m.familyName || settings.familyName || 'Ne Nkanga',
        ...(m.photoUrl ? { photoUrl: m.photoUrl } : {}),
        village: m.originVillage,
        lineageLabel: getLineageShortLabel(m.lineageType),
      });
    }

    for (const d of directory) {
      const norm = normalizeText(d.displayName);
      if (!norm) continue;
      const existing = byNorm.get(norm);
      if (existing) {
        if (!existing.uid) existing.uid = d.uid;
        if (!existing.photoUrl && d.photoUrl) existing.photoUrl = d.photoUrl;
      } else {
        byNorm.set(norm, {
          key: `usr_${d.uid}`,
          uid: d.uid,
          fullName: d.displayName,
          familyName: d.familyName || settings.familyName || 'Ne Nkanga',
          ...(d.photoUrl ? { photoUrl: d.photoUrl } : {}),
          village: d.village,
          lineageLabel: getLineageShortLabel(d.lineageType, d.profileCategory),
        });
      }
    }

    return Array.from(byNorm.values()).sort((a, b) =>
      a.fullName.localeCompare(b.fullName)
    );
  }, [members, directory, settings.familyName]);

  // Live subscription to attendances when modal is open
  useEffect(() => {
    if (!attendanceEvent) {
      setAttendances([]);
      return;
    }

    const q = query(
      collection(db, 'events', attendanceEvent.id, 'attendances'),
      where('familyId', '==', FAMILY_ID),
      limit(250)
    );

    const unsub = onSnapshot(
      q,
      (snap) => {
        const list = snap.docs
          .map((d) => ({
            id: d.id,
            ...(d.data() as Omit<EventAttendance, 'id'>),
          }))
          .sort((a, b) => {
            const ta = (a.createdAt as { seconds?: number })?.seconds || 0;
            const tb = (b.createdAt as { seconds?: number })?.seconds || 0;
            return ta - tb;
          });
        setAttendances(list);
        try {
          const prevMap =
            readOfflineSnapshot<Record<string, EventAttendance[]>>('meetingAttendancesByEvent') ||
            {};
          const nextMap = { ...prevMap, [attendanceEvent.id]: list };
          writeOfflineSnapshot('meetingAttendancesByEvent', nextMap);
          window.dispatchEvent(
            new CustomEvent('nkanga-offline-cache-updated', {
              detail: { key: 'meetingAttendancesByEvent' },
            })
          );
        } catch {
          // Non-critical offline cache mirror
        }
      },
      (err) => {
        console.warn(`events/${attendanceEvent.id}/attendances snapshot warning:`, err.message);
      }
    );
    return unsub;
  }, [attendanceEvent]);

  const markedKeys = useMemo(() => {
    const memberIds = new Set<string>();
    const uids = new Set<string>();
    const normNames = new Set<string>();
    for (const att of attendances) {
      if (att.memberId) memberIds.add(att.memberId);
      if (att.uid) uids.add(att.uid);
      normNames.add(normalizeText(att.fullName));
    }
    return { memberIds, uids, normNames };
  }, [attendances]);

  const filteredQuickOptions = useMemo(() => {
    const q = normalizeText(attSearch);
    return quickMemberOptions
      .filter((opt) => {
        const already =
          (opt.memberId && markedKeys.memberIds.has(opt.memberId)) ||
          (opt.uid && markedKeys.uids.has(opt.uid)) ||
          markedKeys.normNames.has(normalizeText(opt.fullName));
        if (already) return false;
        if (!q) return true;
        return (
          normalizeText(opt.fullName).includes(q) ||
          normalizeText(opt.familyName).includes(q) ||
          normalizeText(opt.village || '').includes(q)
        );
      })
      .slice(0, 12);
  }, [quickMemberOptions, markedKeys, attSearch]);

  const handleNewEventFilesChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setFormError(null);
    const rawChosen = Array.from(e.target.files || []);
    if (rawChosen.length === 0) return;

    for (const f of rawChosen) {
      if (f.size > MAX_IMAGE_UPLOAD_BYTES) {
        setFormError(`A imagem "${f.name}" excede o limite de 15 MB por fotografia.`);
        e.target.value = '';
        return;
      }
    }

    try {
      const buffered = await cloneFileListToMemory(rawChosen);
      const combined = [...newEventFiles, ...buffered].slice(0, MAX_POST_IMAGES);
      if (newEventFiles.length + buffered.length > MAX_POST_IMAGES) {
        setFormError(`Máximo de ${MAX_POST_IMAGES} fotografias por evento.`);
      }
      setNewEventFiles(combined);
      setNewEventPreviews(combined.map((f) => URL.createObjectURL(f)));
      setNewEventCaptions((prev) => combined.map((_, idx) => prev[idx] || ''));
    } catch {
      setFormError('Não foi possível ler os dados da fotografia selecionada.');
    } finally {
      e.target.value = '';
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const cleanTitle = sanitizeField(title, 160);
    const cleanLocation = sanitizeField(location, 120);
    const cleanSummary = sanitizeField(summary, FIELD_LIMITS.eventSummary);
    if (cleanTitle.length < 3) {
      setFormError('Indique um título com pelo menos 3 caracteres.');
      return;
    }
    if (cleanLocation.length < 2) {
      setFormError('Indique o local do evento (mínimo 2 caracteres).');
      return;
    }
    if (cleanSummary.length < 5) {
      setFormError('Escreva um resumo do evento (mínimo 5 caracteres).');
      return;
    }
    const isLiveOnline = Boolean(navigator.onLine && auth.currentUser);
    const effectiveActorUid = auth.currentUser?.uid || currentUid;
    setSaving(true);
    try {
      const uploadedUrls: string[] = [];
      if (newEventFiles.length > 0) {
        for (const f of newEventFiles) {
          const r = await uploadFamilyImage(f);
          uploadedUrls.push(r.url.slice(0, 400));
        }
      }

      const cleanCaptions = uploadedUrls.map((_, idx) =>
        sanitizeField(newEventCaptions[idx] || '', FIELD_LIMITS.photoCaption)
      );
      const hasAnyCaption = cleanCaptions.some((c) => c.length > 0);
      const cleanTime = plannedTime.trim().slice(0, 16);
      const cleanDate = date.trim().slice(0, 20);
      const safeDate = cleanDate.length >= 4 ? cleanDate : new Date().toISOString().slice(0, 10);

      const textMentions = extractMentionedMembersFromText(cleanSummary, members, directory);
      const mergedMemberIds = Array.from(
        new Set([...eventRelatedMemberIds, ...textMentions.mentionedMemberIds])
      ).slice(0, 25);
      const membersById = new Map(members.map((m) => [m.id, m]));
      const mergedRelatedNames = mergedMemberIds
        .map((id) => membersById.get(id)?.fullName || '')
        .filter(Boolean)
        .map((n) => sanitizeField(n, 140))
        .slice(0, 25);
      const scopeResolved = resolveEventParticipantsLabel(mergedMemberIds, members);
      const visibleToUids =
        eventVisibility === 'private_mentions'
          ? Array.from(
              new Set([effectiveActorUid, ...textMentions.mentionedUids, ...scopeResolved.visibleToUids])
            ).slice(0, 30)
          : [];
      const visibleToMemberIds =
        eventVisibility === 'private_mentions'
          ? Array.from(
              new Set([
                ...(viewerLinkedMemberId ? [viewerLinkedMemberId] : []),
                ...scopeResolved.visibleToMemberIds,
              ])
            ).slice(0, 30)
          : [];

      const eventId = `ev_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const newPlain: Record<string, unknown> = {
        familyId: FAMILY_ID,
        title: cleanTitle,
        eventType,
        date: safeDate,
        ...(cleanTime ? { plannedTime: cleanTime } : {}),
        eventStatus,
        location: cleanLocation,
        isHistorical,
        approvedForPublic: false,
        approvedForOfficialDoc: eventVisibility === 'private_mentions' ? false : canModerate,
        summary: cleanSummary,
        ...(textMentions.mentionedNames.length > 0 ? { mentionedNames: textMentions.mentionedNames } : {}),
        ...(textMentions.mentionedMemberIds.length > 0 ? { mentionedMemberIds: textMentions.mentionedMemberIds } : {}),
        ...(textMentions.mentionedUids.length > 0 ? { mentionedUids: textMentions.mentionedUids } : {}),
        ...(mergedMemberIds.length > 0 ? { relatedMemberIds: mergedMemberIds } : {}),
        ...(mergedRelatedNames.length > 0 ? { relatedMemberNames: mergedRelatedNames } : {}),
        visibility: eventVisibility,
        ...(eventVisibility === 'private_mentions'
          ? { visibleToUids, visibleToMemberIds }
          : {}),
        ...(uploadedUrls.length > 0 ? { imageUrls: uploadedUrls } : {}),
        ...(uploadedUrls.length > 0 && hasAnyCaption ? { photoCaptions: cleanCaptions } : {}),
        attendeesCount: 0,
        commentsCount: 0,
        createdBy: effectiveActorUid,
      };

      if (!isLiveOnline) {
        enqueueOfflineReplay({
          label: `Novo evento "${cleanTitle}"`,
          collectionName: 'events',
          docId: eventId,
          opType: 'set',
          payload: newPlain,
          timestampFields: ['createdAt', 'updatedAt'],
        });
      } else {
        const now = serverTimestamp();
        await fastCommit(
          `Registo do evento "${cleanTitle}"`,
          `events/${eventId}`,
          setDoc(doc(db, 'events', eventId), {
            ...newPlain,
            createdAt: now,
            updatedAt: now,
          }),
          {
            toastOnSuccess: true,
            fallbackReplay: {
              label: `Novo evento "${cleanTitle}"`,
              collectionName: 'events',
              docId: eventId,
              opType: 'set',
              payload: newPlain,
              timestampFields: ['createdAt', 'updatedAt'],
            },
          }
        );
      }

      applyOptimisticCollectionCache<FamilyEvent>('events', (prev) => [
        {
          id: eventId,
          ...(newPlain as Omit<FamilyEvent, 'id'>),
          createdAt: { seconds: Math.floor(Date.now() / 1000) },
        },
        ...prev.filter((ev) => ev.id !== eventId),
      ]);

      void recordAuditLog(
        { uid: effectiveActorUid, displayName: authorName.trim().length >= 2 ? authorName : 'Membro', role: userRole },
        'CRIAR_EVENTO',
        `Novo evento (${eventStatus} · ${eventVisibility === 'private_mentions' ? 'Privado' : 'Família'}): "${cleanTitle.slice(0, 120)}" em ${safeDate}`,
        eventId
      );
      setShowForm(false);
      setTitle('');
      setSummary('');
      setPlannedTime('');
      setEventVisibility('family');
      setEventRelatedMemberIds([]);
      setEventTagSearch('');
      setNewEventFiles([]);
      setNewEventPreviews([]);
      setNewEventCaptions([]);
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      setFormError(
        /permission|insufficient/i.test(errMsg)
          ? 'Permissão recusada ao gravar o evento. Verifique a sua sessão e os campos obrigatórios.'
          : errMsg
      );
      console.error('Erro ao criar evento:', error);
    } finally {
      setSaving(false);
    }
  };

  const openEditEvent = (ev: FamilyEvent) => {
    setEventActionError(null);
    setEditingEvent(ev);
    setEditTitle(ev.title);
    setEditType(ev.eventType);
    setEditStatus(ev.eventStatus || 'completed');
    setEditDate(ev.date);
    setEditPlannedTime(ev.plannedTime || '');
    setEditLocation(ev.location);
    setEditHistorical(ev.isHistorical);
    setEditSummary(ev.summary);
    setEditVisibility(ev.visibility || 'family');
    setEditRelatedMemberIds(ev.relatedMemberIds || []);
    setEditTagSearch('');
  };

  const handleSaveEditEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingEvent) return;
    const cleanTitle = sanitizeField(editTitle, 160);
    const cleanLocation = sanitizeField(editLocation, 120);
    const cleanSummary = sanitizeField(editSummary, FIELD_LIMITS.eventSummary);
    if (cleanTitle.length < 3 || cleanLocation.length < 2 || cleanSummary.length < 5) {
      setEventActionError('Título (mín. 3), local (mín. 2) e resumo (mín. 5) são obrigatórios.');
      return;
    }
    const isLiveOnline = Boolean(navigator.onLine && auth.currentUser);
    setEditSaving(true);
    try {
      const cleanTime = editPlannedTime.trim().slice(0, 16);
      const cleanDate = editDate.trim().slice(0, 20);
      const textMentions = extractMentionedMembersFromText(cleanSummary, members, directory);
      const mergedMemberIds = Array.from(
        new Set([...editRelatedMemberIds, ...textMentions.mentionedMemberIds])
      ).slice(0, 25);
      const membersById = new Map(members.map((m) => [m.id, m]));
      const mergedRelatedNames = mergedMemberIds
        .map((id) => membersById.get(id)?.fullName || '')
        .filter(Boolean)
        .map((n) => sanitizeField(n, 140))
        .slice(0, 25);
      const scopeResolved = resolveEventParticipantsLabel(mergedMemberIds, members);
      const visibleToUids =
        editVisibility === 'private_mentions'
          ? Array.from(
              new Set([
                editingEvent.createdBy,
                currentUid,
                ...textMentions.mentionedUids,
                ...scopeResolved.visibleToUids,
              ])
            ).slice(0, 30)
          : [];
      const visibleToMemberIds =
        editVisibility === 'private_mentions'
          ? Array.from(
              new Set([
                ...(viewerLinkedMemberId ? [viewerLinkedMemberId] : []),
                ...scopeResolved.visibleToMemberIds,
              ])
            ).slice(0, 30)
          : [];

      const updatePlain: Record<string, unknown> = {
        title: cleanTitle,
        eventType: editType,
        eventStatus: editStatus,
        date: cleanDate.length >= 4 ? cleanDate : editingEvent.date,
        ...(cleanTime ? { plannedTime: cleanTime } : {}),
        location: cleanLocation,
        isHistorical: editHistorical,
        summary: cleanSummary,
        mentionedNames: textMentions.mentionedNames,
        mentionedMemberIds: textMentions.mentionedMemberIds,
        mentionedUids: textMentions.mentionedUids,
        relatedMemberIds: mergedMemberIds,
        relatedMemberNames: mergedRelatedNames,
        visibility: editVisibility,
        visibleToUids,
        visibleToMemberIds,
      };

      if (!isLiveOnline) {
        enqueueOfflineReplay({
          label: `Edição do evento "${cleanTitle}"`,
          collectionName: 'events',
          docId: editingEvent.id,
          opType: 'update',
          payload: updatePlain,
          timestampFields: ['updatedAt'],
        });
      } else {
        await fastCommit(
          `Atualização do evento "${cleanTitle}"`,
          `events/${editingEvent.id}`,
          updateDoc(doc(db, 'events', editingEvent.id), {
            ...updatePlain,
            updatedAt: serverTimestamp(),
          }),
          {
            toastOnSuccess: true,
            fallbackReplay: {
              label: `Edição do evento "${cleanTitle}"`,
              collectionName: 'events',
              docId: editingEvent.id,
              opType: 'update',
              payload: updatePlain,
              timestampFields: ['updatedAt'],
            },
          }
        );
      }

      applyOptimisticCollectionCache<FamilyEvent>('events', (prev) =>
        prev.map((ev) =>
          ev.id === editingEvent.id ? ({ ...ev, ...updatePlain } as FamilyEvent) : ev
        )
      );

      void recordAuditLog(
        { uid: currentUid, displayName: authorName.trim().length >= 2 ? authorName : 'Membro', role: userRole },
        'EDITAR_EVENTO',
        `Evento editado: "${cleanTitle.slice(0, 120)}" (${cleanDate})`,
        editingEvent.id
      );
      setEditingEvent(null);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `events/${editingEvent.id}`);
    } finally {
      setEditSaving(false);
    }
  };

  const handleAddPhotosToExistingEvent = async (
    ev: FamilyEvent,
    chosen: File[]
  ) => {
    setEventActionError(null);
    if (chosen.length === 0) return;

    const existingUrls = ev.imageUrls || [];
    const remainingSlots = MAX_POST_IMAGES - existingUrls.length;
    if (remainingSlots <= 0) {
      setEventActionError(`Este evento já atingiu o limite máximo de ${MAX_POST_IMAGES} fotografias.`);
      return;
    }

    const toUpload = chosen.slice(0, remainingSlots);
    setUploadingPhotosEventId(ev.id);
    try {
      const uploadedUrls: string[] = [];
      for (const f of toUpload) {
        const r = await uploadFamilyImage(f);
        uploadedUrls.push(r.url);
      }
      const nextUrls = [...existingUrls, ...uploadedUrls].slice(
        0,
        MAX_POST_IMAGES
      );
      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        enqueueOfflineReplay({
          label: `Fotos no evento (${ev.title})`,
          collectionName: 'events',
          docId: ev.id,
          opType: 'update',
          payload: { imageUrls: nextUrls },
          timestampFields: ['updatedAt'],
        });
      } else {
        await fastCommit(
          `Fotos no evento (${ev.title})`,
          `events/${ev.id}`,
          updateDoc(doc(db, 'events', ev.id), {
            imageUrls: nextUrls,
            updatedAt: serverTimestamp(),
          })
        );
      }
      applyOptimisticCollectionCache<FamilyEvent>('events', (prev) =>
        prev.map((item) => (item.id === ev.id ? { ...item, imageUrls: nextUrls } : item))
      );
    } catch (error) {
      if (error instanceof Error && !error.message.includes('Firestore')) {
        setEventActionError(error.message);
      } else {
        handleFirestoreError(error, OperationType.UPDATE, `events/${ev.id}`);
      }
    } finally {
      setUploadingPhotosEventId(null);
    }
  };

  const handleRemoveEventPhoto = async (ev: FamilyEvent, idx: number) => {
    const existingUrls = ev.imageUrls || [];
    const nextUrls = existingUrls.filter((_, i) => i !== idx);
    const nextCaptions = (ev.photoCaptions || []).filter((_, i) => i !== idx);
    const patchPayload = {
      imageUrls: nextUrls,
      ...(ev.photoCaptions ? { photoCaptions: nextCaptions } : {}),
    };
    try {
      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        enqueueOfflineReplay({
          label: `Remover foto do evento (${ev.title})`,
          collectionName: 'events',
          docId: ev.id,
          opType: 'update',
          payload: patchPayload,
          timestampFields: ['updatedAt'],
        });
      } else {
        await fastCommit(
          `Remover foto do evento (${ev.title})`,
          `events/${ev.id}`,
          updateDoc(doc(db, 'events', ev.id), {
            ...patchPayload,
            updatedAt: serverTimestamp(),
          })
        );
      }
      applyOptimisticCollectionCache<FamilyEvent>('events', (prev) =>
        prev.map((item) => (item.id === ev.id ? { ...item, ...patchPayload } : item))
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `events/${ev.id}`);
    }
  };

  const handleAddEventComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!commentsEvent) return;
    const cleanText = sanitizeField(eventCommentInput, FIELD_LIMITS.commentText);
    if (!cleanText) return;
    setSavingEventComment(true);
    try {
      const commentId = `ecmt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const safeAuthor = sanitizeField(authorName || 'Familiar', 120) || 'Familiar';
      const commentPayload = {
        familyId: FAMILY_ID,
        eventId: commentsEvent.id,
        authorUid: currentUid,
        authorName: safeAuthor,
        authorRole: userRole,
        text: cleanText,
      };
      const nextCount = (commentsEvent.commentsCount || 0) + 1;
      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        enqueueOfflineReplay({
          label: 'Comentário no evento',
          collectionName: `events/${commentsEvent.id}/comments`,
          docId: commentId,
          opType: 'set',
          payload: commentPayload,
          timestampFields: ['createdAt'],
        });
        enqueueOfflineReplay(
          {
            label: 'Atualizar contador de comentários',
            collectionName: 'events',
            docId: commentsEvent.id,
            opType: 'update',
            payload: { commentsCount: nextCount },
            timestampFields: ['updatedAt'],
          },
          { silentToast: true }
        );
      } else {
        const batch = writeBatch(db);
        batch.set(doc(db, 'events', commentsEvent.id, 'comments', commentId), {
          ...commentPayload,
          createdAt: serverTimestamp(),
        });
        batch.update(doc(db, 'events', commentsEvent.id), {
          commentsCount: increment(1),
          updatedAt: serverTimestamp(),
        });
        await fastCommit(
          'Comentário no evento',
          `events/${commentsEvent.id}/comments/${commentId}`,
          batch.commit()
        );
      }
      const optimisticComment: EventComment = {
        id: commentId,
        ...commentPayload,
        createdAt: { seconds: Math.floor(Date.now() / 1000) },
      };
      setPreviewCommentsByEvent((prev) => ({
        ...prev,
        [commentsEvent.id]: [...(prev[commentsEvent.id] || []), optimisticComment],
      }));
      applyOptimisticCollectionCache<FamilyEvent>('events', (prev) =>
        prev.map((item) =>
          item.id === commentsEvent.id ? { ...item, commentsCount: nextCount } : item
        )
      );
      setEventCommentInput('');
    } catch (error) {
      handleFirestoreError(
        error,
        OperationType.CREATE,
        `events/${commentsEvent.id}/comments`
      );
    } finally {
      setSavingEventComment(false);
    }
  };

  const handleDeleteEventComment = async (evId: string, commentId: string) => {
    try {
      const targetEv = events.find((item) => item.id === evId);
      const nextCount = Math.max(0, (targetEv?.commentsCount || 1) - 1);
      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        enqueueOfflineReplay({
          label: 'Remoção de comentário no evento',
          collectionName: `events/${evId}/comments`,
          docId: commentId,
          opType: 'delete',
        });
        enqueueOfflineReplay(
          {
            label: 'Atualizar contador de comentários',
            collectionName: 'events',
            docId: evId,
            opType: 'update',
            payload: { commentsCount: nextCount },
            timestampFields: ['updatedAt'],
          },
          { silentToast: true }
        );
      } else {
        const batch = writeBatch(db);
        batch.delete(doc(db, 'events', evId, 'comments', commentId));
        batch.update(doc(db, 'events', evId), {
          commentsCount: increment(-1),
          updatedAt: serverTimestamp(),
        });
        await fastCommit(
          'Remoção de comentário no evento',
          `events/${evId}/comments/${commentId}`,
          batch.commit(),
          { silentToast: true }
        );
      }
      setPreviewCommentsByEvent((prev) => ({
        ...prev,
        [evId]: (prev[evId] || []).filter((c) => c.id !== commentId),
      }));
      applyOptimisticCollectionCache<FamilyEvent>('events', (prev) =>
        prev.map((item) =>
          item.id === evId ? { ...item, commentsCount: nextCount } : item
        )
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `events/${evId}/comments/${commentId}`);
    }
  };

  const handleMarkQuickAttendance = async (opt: QuickAttendeeOption) => {
    if (!attendanceEvent) return;
    setAttError(null);
    setSavingAttendance(true);
    try {
      const attId = `att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const attPayload = {
        familyId: FAMILY_ID,
        eventId: attendanceEvent.id,
        ...(opt.memberId ? { memberId: opt.memberId } : {}),
        ...(opt.uid ? { uid: opt.uid } : {}),
        fullName: sanitizeField(opt.fullName, 140),
        familyName: sanitizeField(opt.familyName || settings.familyName || 'Ne Nkanga', 80),
        ...(opt.photoUrl ? { photoUrl: opt.photoUrl.slice(0, 400) } : {}),
        ...(opt.village ? { village: sanitizeField(opt.village, 80) } : {}),
        ...(opt.lineageLabel ? { lineageLabel: sanitizeField(opt.lineageLabel, 80) } : {}),
        markedByUid: currentUid,
      };
      const nextCount = (attendanceEvent.attendeesCount || 0) + 1;
      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        enqueueOfflineReplay({
          label: `Presença: ${attPayload.fullName}`,
          collectionName: `events/${attendanceEvent.id}/attendances`,
          docId: attId,
          opType: 'set',
          payload: attPayload,
          timestampFields: ['createdAt'],
        });
        enqueueOfflineReplay(
          {
            label: 'Atualizar contador de presenças',
            collectionName: 'events',
            docId: attendanceEvent.id,
            opType: 'update',
            payload: { attendeesCount: nextCount },
            timestampFields: ['updatedAt'],
          },
          { silentToast: true }
        );
      } else {
        const batch = writeBatch(db);
        batch.set(doc(db, 'events', attendanceEvent.id, 'attendances', attId), {
          ...attPayload,
          createdAt: serverTimestamp(),
        });
        batch.update(doc(db, 'events', attendanceEvent.id), {
          attendeesCount: increment(1),
          updatedAt: serverTimestamp(),
        });
        await fastCommit(
          `Presença: ${attPayload.fullName}`,
          `events/${attendanceEvent.id}/attendances/${attId}`,
          batch.commit()
        );
      }
      const optimisticAtt: EventAttendance = {
        id: attId,
        ...attPayload,
        createdAt: { seconds: Math.floor(Date.now() / 1000) },
      };
      setAttendances((prev) => [...prev.filter((a) => a.id !== attId), optimisticAtt]);
      setAttendanceEvent((prev) => (prev ? { ...prev, attendeesCount: nextCount } : prev));
      applyOptimisticCollectionCache<FamilyEvent>('events', (prev) =>
        prev.map((item) =>
          item.id === attendanceEvent.id ? { ...item, attendeesCount: nextCount } : item
        )
      );
    } catch (error) {
      handleFirestoreError(
        error,
        OperationType.WRITE,
        `events/${attendanceEvent.id}/attendances`
      );
    } finally {
      setSavingAttendance(false);
    }
  };

  const handleMarkManualAttendance = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!attendanceEvent) return;
    setAttError(null);

    const cleanName = sanitizeField(manualFullName, 140);
    const cleanFamily = sanitizeField(
      manualFamilyName.trim() || settings.familyName || 'Ne Nkanga',
      80
    );
    if (cleanName.length < 2) {
      setAttError('Indique o nome completo da pessoa presente.');
      return;
    }
    if (markedKeys.normNames.has(normalizeText(cleanName))) {
      setAttError(`"${cleanName}" já está registado(a) na lista de presenças deste evento.`);
      return;
    }

    setSavingAttendance(true);
    try {
      let uploadedPhotoUrl: string | undefined;
      if (manualPhotoFile) {
        const uploaded = await uploadFamilyImage(manualPhotoFile);
        uploadedPhotoUrl = uploaded.url;
      }

      const attId = `att_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const attPayload = {
        familyId: FAMILY_ID,
        eventId: attendanceEvent.id,
        fullName: cleanName,
        familyName: cleanFamily,
        ...(uploadedPhotoUrl ? { photoUrl: uploadedPhotoUrl } : {}),
        ...(manualVillage.trim()
          ? { village: sanitizeField(manualVillage, 80) }
          : {}),
        ...(manualNotes.trim() ? { notes: sanitizeField(manualNotes, 300) } : {}),
        markedByUid: currentUid,
      };
      const nextCount = (attendanceEvent.attendeesCount || 0) + 1;
      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        enqueueOfflineReplay({
          label: `Presença manual: ${cleanName}`,
          collectionName: `events/${attendanceEvent.id}/attendances`,
          docId: attId,
          opType: 'set',
          payload: attPayload,
          timestampFields: ['createdAt'],
        });
        enqueueOfflineReplay(
          {
            label: 'Atualizar contador de presenças',
            collectionName: 'events',
            docId: attendanceEvent.id,
            opType: 'update',
            payload: { attendeesCount: nextCount },
            timestampFields: ['updatedAt'],
          },
          { silentToast: true }
        );
      } else {
        const batch = writeBatch(db);
        batch.set(doc(db, 'events', attendanceEvent.id, 'attendances', attId), {
          ...attPayload,
          createdAt: serverTimestamp(),
        });
        batch.update(doc(db, 'events', attendanceEvent.id), {
          attendeesCount: increment(1),
          updatedAt: serverTimestamp(),
        });
        await fastCommit(
          `Presença manual: ${cleanName}`,
          `events/${attendanceEvent.id}/attendances/${attId}`,
          batch.commit()
        );
      }
      const optimisticAtt: EventAttendance = {
        id: attId,
        ...attPayload,
        createdAt: { seconds: Math.floor(Date.now() / 1000) },
      };
      setAttendances((prev) => [...prev.filter((a) => a.id !== attId), optimisticAtt]);
      setAttendanceEvent((prev) => (prev ? { ...prev, attendeesCount: nextCount } : prev));
      applyOptimisticCollectionCache<FamilyEvent>('events', (prev) =>
        prev.map((item) =>
          item.id === attendanceEvent.id ? { ...item, attendeesCount: nextCount } : item
        )
      );

      setManualFullName('');
      setManualNotes('');
      setManualPhotoFile(null);
      setManualPhotoPreview(null);
    } catch (error) {
      if (error instanceof Error && !error.message.includes('Firestore')) {
        setAttError(error.message);
      } else {
        handleFirestoreError(
          error,
          OperationType.WRITE,
          `events/${attendanceEvent.id}/attendances`
        );
      }
    } finally {
      setSavingAttendance(false);
    }
  };

  const handleRemoveAttendance = async (att: EventAttendance) => {
    if (!attendanceEvent) return;
    if (!canModerate && att.markedByUid !== currentUid) return;
    try {
      const nextCount = Math.max(0, (attendanceEvent.attendeesCount || 1) - 1);
      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        enqueueOfflineReplay({
          label: `Remover presença (${att.fullName})`,
          collectionName: `events/${attendanceEvent.id}/attendances`,
          docId: att.id,
          opType: 'delete',
        });
        enqueueOfflineReplay(
          {
            label: 'Atualizar contador de presenças',
            collectionName: 'events',
            docId: attendanceEvent.id,
            opType: 'update',
            payload: { attendeesCount: nextCount },
            timestampFields: ['updatedAt'],
          },
          { silentToast: true }
        );
      } else {
        const batch = writeBatch(db);
        batch.delete(doc(db, 'events', attendanceEvent.id, 'attendances', att.id));
        batch.update(doc(db, 'events', attendanceEvent.id), {
          attendeesCount: increment(-1),
          updatedAt: serverTimestamp(),
        });
        await fastCommit(
          `Remover presença (${att.fullName})`,
          `events/${attendanceEvent.id}/attendances/${att.id}`,
          batch.commit()
        );
      }
      setAttendances((prev) => prev.filter((item) => item.id !== att.id));
      setAttendanceEvent((prev) => (prev ? { ...prev, attendeesCount: nextCount } : prev));
      applyOptimisticCollectionCache<FamilyEvent>('events', (prev) =>
        prev.map((item) =>
          item.id === attendanceEvent.id ? { ...item, attendeesCount: nextCount } : item
        )
      );
    } catch (error) {
      handleFirestoreError(
        error,
        OperationType.DELETE,
        `events/${attendanceEvent.id}/attendances/${att.id}`
      );
    }
  };

  const openFinanceModal = (ev: FamilyEvent) => {
    setFinanceError(null);
    setEvContribMemberId('');
    setEvContribMemberName(authorName || 'Familiar');
    setEvContribAmount('');
    setEvContribFundOrigin('Receita de Evento Familiar');
    setEvContribNotes('');
    setEvContribDate(ev.date || new Date().toISOString().slice(0, 10));
    setEvExpTitle('');
    setEvExpAmount('');
    setEvExpBeneficiary('');
    setEvExpNotes('');
    setEvExpDate(ev.date || new Date().toISOString().slice(0, 10));
    setFinanceEvent(ev);
  };

  const handleAddEventContribution = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!financeEvent || !canManageTreasury) return;
    setFinanceError(null);
    const numeric = Number(evContribAmount);
    const cleanOrigin = sanitizeField(
      evContribFundOrigin || 'Receita de Evento Familiar',
      FIELD_LIMITS.fundOrigin
    );
    if (!evContribMemberName.trim() || Number.isNaN(numeric) || numeric <= 0) {
      setFinanceError('Indique o nome do contribuinte e um valor positivo.');
      return;
    }
    if (cleanOrigin.length < 2) {
      setFinanceError('Indique a origem do valor arrecadado.');
      return;
    }
    setSavingFinance(true);
    try {
      const amountAOA = Math.round(numeric * EVENT_RATES_TO_AOA[evContribCurrency]);
      const contribId = `cnt_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const safeName = sanitizeField(evContribMemberName, FIELD_LIMITS.fullName);
      const contribPayload = {
        familyId: FAMILY_ID,
        ...(evContribMemberId ? { memberId: evContribMemberId } : {}),
        memberName: safeName,
        originRegion: evContribRegion,
        country: sanitizeField(evContribCountry, FIELD_LIMITS.country) || 'Angola',
        category: evContribCategory,
        amount: numeric,
        currency: evContribCurrency,
        amountAOA,
        date: evContribDate,
        fundOrigin: cleanOrigin,
        ...(evContribNotes.trim() ? { notes: sanitizeField(evContribNotes, 300) } : {}),
        status: 'confirmed' as 'confirmed' | 'pending',
        eventId: financeEvent.id,
        eventTitle: sanitizeField(financeEvent.title, 160),
        recordedBy: currentUid,
      };
      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        enqueueOfflineReplay({
          label: `Receita do evento (${safeName})`,
          collectionName: 'contributions',
          docId: contribId,
          opType: 'set',
          payload: contribPayload,
          timestampFields: ['createdAt', 'updatedAt'],
        });
      } else {
        const now = serverTimestamp();
        await fastCommit(
          `Receita do evento (${safeName})`,
          `contributions/${contribId}`,
          setDoc(doc(db, 'contributions', contribId), {
            ...contribPayload,
            createdAt: now,
            updatedAt: now,
          })
        );
      }
      const nowSec = Math.floor(Date.now() / 1000);
      applyOptimisticCollectionCache<Contribution>('contributions', (prev) => [
        {
          id: contribId,
          ...contribPayload,
          createdAt: { seconds: nowSec },
          updatedAt: { seconds: nowSec },
        },
        ...prev.filter((c) => c.id !== contribId),
      ]);
      setEvContribAmount('');
      setEvContribNotes('');
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'contributions');
    } finally {
      setSavingFinance(false);
    }
  };

  const handleAddEventExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!financeEvent || !canManageTreasury) return;
    setFinanceError(null);
    const numeric = Number(evExpAmount);
    if (!evExpTitle.trim() || !evExpBeneficiary.trim() || Number.isNaN(numeric) || numeric <= 0) {
      setFinanceError('Indique a descrição, beneficiário e valor positivo da despesa.');
      return;
    }
    setSavingFinance(true);
    try {
      const expenseId = `exp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const cleanExpTitle = sanitizeField(evExpTitle, 140);
      const expensePayload = {
        familyId: FAMILY_ID,
        title: cleanExpTitle,
        category: evExpCategory,
        amountAOA: numeric,
        date: evExpDate,
        beneficiary: sanitizeField(evExpBeneficiary, 140),
        status: 'paid' as const,
        ...(evExpNotes.trim() ? { notes: sanitizeField(evExpNotes, FIELD_LIMITS.notes) } : {}),
        eventId: financeEvent.id,
        eventTitle: sanitizeField(financeEvent.title, 160),
        recordedBy: currentUid,
      };
      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        enqueueOfflineReplay({
          label: `Despesa do evento (${cleanExpTitle})`,
          collectionName: 'expenses',
          docId: expenseId,
          opType: 'set',
          payload: expensePayload,
          timestampFields: ['createdAt', 'updatedAt'],
        });
      } else {
        const now = serverTimestamp();
        await fastCommit(
          `Despesa do evento (${cleanExpTitle})`,
          `expenses/${expenseId}`,
          setDoc(doc(db, 'expenses', expenseId), {
            ...expensePayload,
            createdAt: now,
            updatedAt: now,
          })
        );
      }
      const nowSec = Math.floor(Date.now() / 1000);
      applyOptimisticCollectionCache<Expense>('expenses', (prev) => [
        {
          id: expenseId,
          ...expensePayload,
          createdAt: { seconds: nowSec },
          updatedAt: { seconds: nowSec },
        },
        ...prev.filter((ex) => ex.id !== expenseId),
      ]);
      setEvExpTitle('');
      setEvExpAmount('');
      setEvExpBeneficiary('');
      setEvExpNotes('');
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'expenses');
    } finally {
      setSavingFinance(false);
    }
  };

  const handleDownloadSingleEventPDF = async (ev: FamilyEvent) => {
    if (!canDownloadProtectedFiles) {
      onRequestFileAccess();
      return;
    }

    setGeneratingPdfEventId(ev.id);
    setEventActionError(null);
    try {
      let list: EventAttendance[] = [];
      if (attendanceEvent?.id === ev.id) {
        list = attendances;
      } else {
        const snap = await getDocs(
          query(
            collection(db, 'events', ev.id, 'attendances'),
            where('familyId', '==', FAMILY_ID),
            limit(250)
          )
        );
        list = snap.docs
          .map((d) => ({
            id: d.id,
            ...(d.data() as Omit<EventAttendance, 'id'>),
          }))
          .sort((a, b) => {
            const ta = (a.createdAt as { seconds?: number })?.seconds || 0;
            const tb = (b.createdAt as { seconds?: number })?.seconds || 0;
            return ta - tb;
          });
      }
      const evContribs = contributions.filter((c) => c.eventId === ev.id);
      const evExpenses = expenses.filter((ex) => ex.eventId === ev.id);
      setPdfPreviewPayload({
        kind: 'event',
        event: ev,
        attendances: list,
        settings,
        contributions: evContribs,
        expenses: evExpenses,
        eventCommentsByEvent: previewCommentsByEvent,
      });
    } catch (error) {
      setEventActionError(
        error instanceof Error ? error.message : 'Erro ao gerar relatório PDF do evento.'
      );
    } finally {
      setGeneratingPdfEventId(null);
    }
  };

  const handleTogglePublic = async (ev: FamilyEvent) => {
    if (!canModerate) return;
    try {
      const next = !ev.approvedForPublic;
      const publicPayload = {
        familyId: FAMILY_ID,
        sourceEventId: ev.id,
        title: ev.title,
        eventType: ev.eventType,
        date: ev.date,
        ...(ev.plannedTime ? { plannedTime: ev.plannedTime } : {}),
        ...(ev.eventStatus ? { eventStatus: ev.eventStatus } : {}),
        location: ev.location,
        summary: ev.summary.slice(0, 580),
        approvedForPublic: true,
        approvedByUid: currentUid,
      };
      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        enqueueOfflineReplay({
          label: `${next ? 'Publicar' : 'Remover'} evento público (${ev.title})`,
          collectionName: 'events',
          docId: ev.id,
          opType: 'update',
          payload: { approvedForPublic: next },
          timestampFields: ['updatedAt'],
        });
        enqueueOfflineReplay(
          next
            ? {
                label: `Destaque público (${ev.title})`,
                collectionName: 'publicEvents',
                docId: ev.id,
                opType: 'set',
                payload: publicPayload,
                timestampFields: ['publishedAt'],
              }
            : {
                label: `Remover destaque público (${ev.title})`,
                collectionName: 'publicEvents',
                docId: ev.id,
                opType: 'delete',
              },
          { silentToast: true }
        );
      } else {
        const batch = writeBatch(db);
        batch.update(doc(db, 'events', ev.id), {
          approvedForPublic: next,
          updatedAt: serverTimestamp(),
        });
        if (next) {
          batch.set(doc(db, 'publicEvents', ev.id), {
            ...publicPayload,
            publishedAt: serverTimestamp(),
          });
        } else {
          batch.delete(doc(db, 'publicEvents', ev.id));
        }
        await fastCommit(
          `${next ? 'Publicar' : 'Remover'} evento público (${ev.title})`,
          `events/${ev.id}`,
          batch.commit()
        );
      }
      applyOptimisticCollectionCache<FamilyEvent>('events', (prev) =>
        prev.map((item) =>
          item.id === ev.id ? { ...item, approvedForPublic: next } : item
        )
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `publicEvents/${ev.id}`);
    }
  };

  const handleDelete = async (ev: FamilyEvent) => {
    if (!canModerate) return;
    try {
      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        enqueueOfflineReplay({
          label: `Remover evento (${ev.title})`,
          collectionName: 'events',
          docId: ev.id,
          opType: 'delete',
        });
        if (ev.approvedForPublic) {
          enqueueOfflineReplay(
            {
              label: `Remover evento público (${ev.title})`,
              collectionName: 'publicEvents',
              docId: ev.id,
              opType: 'delete',
            },
            { silentToast: true }
          );
        }
      } else {
        await fastCommit(
          `Remover evento (${ev.title})`,
          `events/${ev.id}`,
          deleteDoc(doc(db, 'events', ev.id))
        );
        if (ev.approvedForPublic) {
          await deleteDoc(doc(db, 'publicEvents', ev.id)).catch(() => undefined);
        }
      }
      applyOptimisticCollectionCache<FamilyEvent>('events', (prev) =>
        prev.filter((item) => item.id !== ev.id)
      );
      void recordAuditLog(
        { uid: currentUid, displayName: authorName || 'Membro', role: userRole },
        'ELIMINAR_EVENTO',
        `Evento removido: "${ev.title}" (${ev.date})`,
        ev.id
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `events/${ev.id}`);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#0A2E6E]">
            Histórico Familiar, Eventos & Presenças
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Registe acontecimentos, adicione fotografias (até 15 MB), marque presenças e descarregue relatórios completos em PDF.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isCoreFamilyMember && (
            <button
              type="button"
              onClick={() => {
                if (canDownloadProtectedFiles) {
                  setPdfPreviewPayload({
                    kind: 'history',
                    events,
                    documents,
                    settings,
                    members,
                    posts,
                    stories,
                    memberDocuments,
                    kinshipAssertions,
                    contributions,
                    expenses,
                    eventCommentsByEvent: previewCommentsByEvent,
                  });
                } else {
                  onRequestFileAccess();
                }
              }}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-extrabold whitespace-nowrap ${
                canDownloadProtectedFiles
                  ? 'bg-[#F4B400] text-[#0A2E6E] hover:bg-[#E0A300]'
                  : 'bg-slate-100 text-[#0A2E6E] border border-[#DCE6F5] hover:bg-blue-50'
              }`}
            >
              {canDownloadProtectedFiles ? (
                <Download className="w-3.5 h-3.5" />
              ) : (
                <Lock className="w-3.5 h-3.5 text-[#F4B400]" />
              )}
              <span>
                {canDownloadProtectedFiles
                  ? 'Dossiê Histórico em PDF'
                  : 'Solicitar Dossiê PDF'}
              </span>
            </button>
          )}
          {isCoreFamilyMember && (
            <>
              <button
                type="button"
                onClick={() => {
                  const tomorrowIso = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
                  setShowForm(true);
                  setEventStatus('planned');
                  setIsHistorical(false);
                  if (date <= new Date().toISOString().slice(0, 10)) {
                    setDate(tomorrowIso);
                  }
                  if (!plannedTime) setPlannedTime('10:00');
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 whitespace-nowrap"
              >
                <Calendar className="w-4 h-4" />
                <span>Planear Evento Futuro</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setEventStatus('completed');
                  setShowForm(!showForm);
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-bold hover:bg-[#0A2E6E] whitespace-nowrap"
              >
                <Plus className="w-4 h-4" />
                <span>Registar Acontecimento</span>
              </button>
            </>
          )}
        </div>
      </div>

      {eventActionError && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 flex items-center justify-between gap-2">
          <span>{eventActionError}</span>
          <button
            type="button"
            onClick={() => setEventActionError(null)}
            className="text-red-700 hover:underline font-semibold"
          >
            Fechar
          </button>
        </div>
      )}

      {/* Filter Segmented Control */}
      <div className="flex flex-wrap items-center p-1 bg-white rounded-lg border border-[#DCE6F5] w-fit">
        <button
          type="button"
          onClick={() => setFilter('all')}
          className={`px-3.5 py-1.5 text-xs font-semibold rounded-md ${
            filter === 'all' ? 'bg-[#155EEF] text-white' : 'text-slate-600'
          }`}
        >
          Todos ({visibleEvents.length})
        </button>
        <button
          type="button"
          onClick={() => setFilter('planned')}
          className={`px-3.5 py-1.5 text-xs font-semibold rounded-md ${
            filter === 'planned' ? 'bg-emerald-600 text-white' : 'text-slate-600'
          }`}
        >
          Planeados / Futuros
        </button>
        <button
          type="button"
          onClick={() => setFilter('history')}
          className={`px-3.5 py-1.5 text-xs font-semibold rounded-md ${
            filter === 'history' ? 'bg-[#155EEF] text-white' : 'text-slate-600'
          }`}
        >
          Marcos Históricos
        </button>
        <button
          type="button"
          onClick={() => setFilter('upcoming')}
          className={`px-3.5 py-1.5 text-xs font-semibold rounded-md ${
            filter === 'upcoming' ? 'bg-[#155EEF] text-white' : 'text-slate-600'
          }`}
        >
          Eventos & Agenda
        </button>
      </div>

      {showForm && (
        <form
          onSubmit={handleCreate}
          className="bg-white border border-[#DCE6F5] rounded-2xl p-5 grid grid-cols-1 sm:grid-cols-2 gap-4"
        >
          {formError && (
            <div className="sm:col-span-2 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
              {formError}
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Título do Acontecimento *
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={160}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Categoria
            </label>
            <select
              value={eventType}
              onChange={(e) => setEventType(e.target.value as EventType)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="Historia">História Ancestral</option>
              <option value="Assembleia">Assembleia Familiar</option>
              <option value="Casamento">Casamento / Alambamento</option>
              <option value="Nascimento">Nascimento</option>
              <option value="Homenagem">Homenagem</option>
              <option value="Encontro Diaspora">Encontro na Diáspora</option>
            </select>
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Data *
              </label>
              <input
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                required
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Hora (Opcional)
              </label>
              <input
                type="time"
                value={plannedTime}
                onChange={(e) => setPlannedTime(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Estado do Evento
            </label>
            <select
              value={eventStatus}
              onChange={(e) => {
                const st = e.target.value as EventStatus;
                setEventStatus(st);
                if (st === 'planned') setIsHistorical(false);
              }}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="planned">Evento Planeado (Futuro)</option>
              <option value="completed">Realizado / Histórico</option>
              <option value="cancelled">Cancelado</option>
            </select>
          </div>
          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Local *
            </label>
            <input
              type="text"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              maxLength={120}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              required
            />
          </div>
          <div className="sm:col-span-2">
            <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={isHistorical}
                onChange={(e) => setIsHistorical(e.target.checked)}
                className="rounded border-slate-300"
              />
              <span>Classificar como marco do Histórico Familiar (memória das gerações)</span>
            </label>
          </div>
          <div className="sm:col-span-2 space-y-1.5">
            <label className="block text-xs font-semibold text-slate-700">
              Descrição / Informações do Evento * (use @nome para identificar membros e @1980 ou @12/04/2001 para datas)
            </label>
            <ChronologicalMarkerBar value={summary} onChange={setSummary} />
            <MentionTextarea
              rows={4}
              value={summary}
              onValueChange={setSummary}
              members={members}
              directory={directory}
              maxLength={FIELD_LIMITS.eventSummary}
              placeholder="Descreva o evento e escreva @nome para identificar membros..."
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              required
            />
          </div>

          {/* Participantes / Visibilidade do Evento */}
          <div className="sm:col-span-2 p-3.5 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5] space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setEventVisibility('family')}
                className={`px-3 py-2 rounded-lg text-left text-xs border transition-colors ${
                  eventVisibility === 'family'
                    ? 'bg-[#0A2E6E] text-white border-[#0A2E6E] font-bold'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-blue-50'
                }`}
              >
                Toda a Família (Visível para todos)
              </button>
              <button
                type="button"
                onClick={() => setEventVisibility('private_mentions')}
                className={`px-3 py-2 rounded-lg text-left text-xs border transition-colors ${
                  eventVisibility === 'private_mentions'
                    ? 'bg-amber-600 text-white border-amber-600 font-bold'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-amber-50'
                }`}
              >
                Privado · Apenas Membros Mencionados (@)
              </button>
            </div>
            {eventVisibility === 'private_mentions' && (
              <p className="text-[11px] text-amber-800">
                Apenas o criador e os membros mencionados (@nome ou associados abaixo) vêem este evento e o recebem nos respetivos dossiês pessoais.
              </p>
            )}
            {members.length > 0 && (
              <div className="space-y-1.5">
                <input
                  type="text"
                  value={eventTagSearch}
                  onChange={(e) => setEventTagSearch(e.target.value)}
                  placeholder="Associar membro participante ao evento..."
                  className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                />
                {eventRelatedMemberIds.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {eventRelatedMemberIds.map((id) => {
                      const m = members.find((item) => item.id === id);
                      if (!m) return null;
                      return (
                        <span
                          key={id}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-[#DCE6F5] text-[11px] font-semibold text-[#0A2E6E]"
                        >
                          <span>{m.fullName}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setEventRelatedMemberIds((prev) => prev.filter((x) => x !== id))
                            }
                            className="text-slate-400 hover:text-red-600"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      );
                    })}
                  </div>
                )}
                {eventTagSearch.trim().length > 0 && (
                  <div className="bg-white border border-slate-200 rounded-lg max-h-32 overflow-y-auto divide-y divide-slate-100">
                    {members
                      .filter((m) =>
                        normalizeText(m.fullName).includes(normalizeText(eventTagSearch))
                      )
                      .filter((m) => !eventRelatedMemberIds.includes(m.id))
                      .slice(0, 6)
                      .map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => {
                            setEventRelatedMemberIds((prev) =>
                              prev.length < 25 ? [...prev, m.id] : prev
                            );
                            setEventTagSearch('');
                          }}
                          className="w-full text-left px-3 py-1.5 text-xs hover:bg-blue-50 flex items-center justify-between"
                        >
                          <span className="font-semibold text-[#0A2E6E]">{m.fullName}</span>
                          <span className="text-[10px] text-slate-500">{m.memberCode}</span>
                        </button>
                      ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-slate-700 mb-1.5">
              Fotografias do Evento (Até {MAX_POST_IMAGES} fotos · máx. 15 MB cada)
            </label>
            <label className="flex items-center justify-center gap-2 px-4 py-3 rounded-xl border border-dashed border-[#155EEF]/50 bg-[#F2F6FC] text-xs font-semibold text-[#0A2E6E] cursor-pointer hover:bg-blue-50">
              <Upload className="w-4 h-4 text-[#155EEF]" />
              <span>
                {newEventFiles.length > 0
                  ? `${newEventFiles.length} foto(s) selecionada(s) — adicionar mais`
                  : 'Selecionar fotografias tiradas no evento'}
              </span>
              <input
                type="file"
                multiple
                accept="image/jpeg,image/png,image/webp,image/gif"
                onChange={handleNewEventFilesChange}
                className="hidden"
              />
            </label>

            {newEventPreviews.length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 mt-3">
                {newEventPreviews.map((url, idx) => (
                  <div
                    key={url + idx}
                    className="rounded-lg overflow-hidden border border-slate-200 bg-slate-50 flex flex-col"
                  >
                    <div className="relative aspect-square bg-slate-100">
                      <img
                        src={url}
                        alt={`Pré-visualização ${idx + 1}`}
                        className="w-full h-full object-cover"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const next = newEventFiles.filter((_, i) => i !== idx);
                          setNewEventFiles(next);
                          setNewEventPreviews(next.map((f) => URL.createObjectURL(f)));
                          setNewEventCaptions((prev) => prev.filter((_, i) => i !== idx));
                        }}
                        className="absolute top-1 right-1 p-1 rounded-full bg-slate-900/75 text-white"
                        aria-label="Remover foto"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                    <input
                      type="text"
                      value={newEventCaptions[idx] || ''}
                      onChange={(e) => {
                        const val = e.target.value;
                        setNewEventCaptions((prev) => {
                          const next = [...prev];
                          next[idx] = val;
                          return next;
                        });
                      }}
                      maxLength={FIELD_LIMITS.photoCaption}
                      placeholder={`Descrição foto ${idx + 1} (opcional)`}
                      className="w-full px-2 py-1 text-[11px] bg-white border-t border-slate-200 focus:outline-none"
                    />
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="sm:col-span-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="px-4 py-2 text-xs font-medium text-slate-600 rounded-lg hover:bg-slate-100"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 text-xs font-bold bg-[#155EEF] text-white rounded-lg hover:bg-[#0A2E6E]"
            >
              {saving ? 'A guardar...' : 'Guardar Registo'}
            </button>
          </div>
        </form>
      )}

      {/* Timeline List */}
      <div className="space-y-4">
        {filtered.map((ev) => {
          const canEditInfo = canModerate || ev.createdBy === currentUid;
          const photos = ev.imageUrls || [];
          const count = ev.attendeesCount || 0;
          const evFin = eventFinancesMap.get(ev.id);
          const finMovCount = (evFin?.contribs.length || 0) + (evFin?.exps.length || 0);

          return (
            <div
              key={ev.id}
              className="bg-white border border-[#DCE6F5] rounded-2xl p-5 space-y-4"
            >
              <div className="flex flex-col lg:flex-row lg:items-start justify-between gap-4">
                <div className="space-y-1.5 flex-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                    <span className="inline-flex items-center gap-1 font-semibold text-[#155EEF]">
                      {ev.isHistorical ? (
                        <History className="w-3.5 h-3.5" />
                      ) : (
                        <Calendar className="w-3.5 h-3.5" />
                      )}
                      {ev.isHistorical ? `História · ${ev.eventType}` : ev.eventType}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      {ev.date}
                      {ev.plannedTime ? ` · ${ev.plannedTime}` : ''}
                    </span>
                    {ev.eventStatus === 'planned' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 font-bold text-emerald-700">
                          Evento Planeado
                        </span>
                      </>
                    )}
                    {ev.eventStatus === 'cancelled' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="px-2 py-0.5 rounded bg-red-50 border border-red-200 font-bold text-red-700">
                          Cancelado
                        </span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="w-3 h-3" />
                      {ev.location}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-1 font-semibold text-[#0A2E6E] tabular-nums">
                      <Users className="w-3.5 h-3.5 text-[#155EEF]" />
                      {count} {count === 1 ? 'presente' : 'presentes'}
                    </span>
                    {isCoreFamilyMember && evFin && finMovCount > 0 && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 font-semibold text-emerald-700 tabular-nums">
                          <Wallet className="w-3.5 h-3.5" />
                          Caixa: {formatAOA(evFin.netAOA)}
                        </span>
                      </>
                    )}
                    {ev.visibility === 'private_mentions' && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 border border-amber-200 font-bold text-amber-800">
                          <Lock className="w-3 h-3" />
                          Privado · Mencionados
                        </span>
                      </>
                    )}
                    {ev.approvedForPublic && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-semibold text-emerald-700">
                          Público na Página Principal
                        </span>
                      </>
                    )}
                  </div>
                  <h3 className="text-lg font-bold text-[#0A2E6E]">{ev.title}</h3>
                  {parseChronologicalSlices(ev.summary).some((s) => s.hasExplicitDate) ? (
                    <ChronologicalTextView text={ev.summary} compact />
                  ) : (
                    <p className="text-sm text-slate-600 leading-relaxed whitespace-pre-line">
                      {ev.summary}
                    </p>
                  )}
                </div>

                {/* Action Buttons */}
                <div className="flex flex-wrap items-center gap-2 shrink-0 self-start">
                  <button
                    type="button"
                    onClick={() => {
                      setAttError(null);
                      setAttSearch('');
                      setManualFamilyName(settings.familyName || 'Ne Nkanga');
                      setAttendanceEvent(ev);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#155EEF] text-white text-xs font-bold hover:bg-[#0A2E6E] whitespace-nowrap"
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    <span>Presenças ({count})</span>
                  </button>

                  {isCoreFamilyMember && (
                    <button
                      type="button"
                      onClick={() => openFinanceModal(ev)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-800 text-xs font-bold hover:bg-emerald-100 whitespace-nowrap"
                    >
                      <Wallet className="w-3.5 h-3.5" />
                      <span>Finanças{finMovCount > 0 ? ` (${finMovCount})` : ''}</span>
                    </button>
                  )}

                  {isCoreFamilyMember && photos.length < MAX_POST_IMAGES && (
                    <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#DCE6F5] bg-[#F2F6FC] text-xs font-bold text-[#0A2E6E] hover:bg-blue-50 cursor-pointer whitespace-nowrap">
                      <Camera className="w-3.5 h-3.5 text-[#155EEF]" />
                      <span>
                        {uploadingPhotosEventId === ev.id
                          ? 'A enviar fotos...'
                          : '+ Fotos'}
                      </span>
                      <input
                        type="file"
                        multiple
                        accept="image/jpeg,image/png,image/webp,image/gif"
                        disabled={uploadingPhotosEventId === ev.id}
                        onChange={async (e) => {
                          setEventActionError(null);
                          const raw = Array.from(e.target.files || []);
                          if (raw.length === 0) return;
                          for (const f of raw) {
                            if (f.size > MAX_IMAGE_UPLOAD_BYTES) {
                              setEventActionError(`A fotografia "${f.name}" excede 15 MB.`);
                              e.target.value = '';
                              return;
                            }
                          }
                          try {
                            const buffered = await cloneFileListToMemory(raw);
                            e.target.value = '';
                            void handleAddPhotosToExistingEvent(ev, buffered);
                          } catch {
                            setEventActionError('Não foi possível ler os dados da fotografia.');
                            e.target.value = '';
                          }
                        }}
                        className="hidden"
                      />
                    </label>
                  )}

                  {isCoreFamilyMember && (
                    <button
                      type="button"
                      disabled={generatingPdfEventId === ev.id}
                      onClick={() => void handleDownloadSingleEventPDF(ev)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-extrabold whitespace-nowrap ${
                        canDownloadProtectedFiles
                          ? 'bg-[#F4B400] text-[#0A2E6E] hover:bg-[#E0A300]'
                          : 'bg-slate-100 text-[#0A2E6E] border border-[#DCE6F5] hover:bg-blue-50'
                      }`}
                    >
                      {canDownloadProtectedFiles ? (
                        <FileText className="w-3.5 h-3.5" />
                      ) : (
                        <Lock className="w-3.5 h-3.5 text-[#F4B400]" />
                      )}
                      <span>
                        {generatingPdfEventId === ev.id
                          ? 'A gerar...'
                          : canDownloadProtectedFiles
                          ? 'Relatório PDF'
                          : 'Solicitar PDF'}
                      </span>
                    </button>
                  )}

                  {canEditInfo && (
                    <button
                      type="button"
                      onClick={() => openEditEvent(ev)}
                      title="Editar informações do evento"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs font-semibold text-slate-700 hover:border-[#155EEF] hover:text-[#155EEF]"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>Editar</span>
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setEventCommentInput('');
                      setCommentsEvent(ev);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#DCE6F5] bg-[#F2F6FC] text-[#0A2E6E] text-xs font-bold hover:bg-blue-100 whitespace-nowrap"
                  >
                    <MessageCircle className="w-3.5 h-3.5 text-[#155EEF]" />
                    <span>
                      Comentários ({ev.commentsCount ?? previewCommentsByEvent[ev.id]?.length ?? 0})
                    </span>
                  </button>

                  {canModerate && ev.visibility !== 'private_mentions' && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleTogglePublic(ev)}
                        className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold border ${
                          ev.approvedForPublic
                            ? 'bg-red-50 border-red-200 text-red-700 hover:bg-red-100'
                            : 'bg-white border-[#DCE6F5] text-[#0A2E6E] hover:bg-blue-50'
                        }`}
                      >
                        {ev.approvedForPublic ? (
                          <>
                            <EyeOff className="w-3.5 h-3.5" />
                            <span>Ocultar da Home</span>
                          </>
                        ) : (
                          <>
                            <Eye className="w-3.5 h-3.5 text-emerald-600" />
                            <span>Publicar na Home</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(ev)}
                        aria-label="Remover acontecimento"
                        className="p-2 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </>
                  )}
                </div>
              </div>

              {/* Event Photos Animated Carousel Gallery */}
              {photos.length > 0 && (
                <div className="pt-3 border-t border-slate-100 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-[#0A2E6E]">
                      <ImageIcon className="w-3.5 h-3.5 text-[#155EEF]" />
                      <span>Fotografias do Evento ({photos.length})</span>
                    </div>
                    {canEditInfo && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        {photos.map((_, idx) => (
                          <button
                            key={`rm_${ev.id}_${idx}`}
                            type="button"
                            onClick={() => void handleRemoveEventPhoto(ev, idx)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-100 hover:bg-red-50 text-[10px] font-semibold text-slate-600 hover:text-red-700"
                          >
                            <X className="w-2.5 h-2.5" />
                            <span>Remover foto {idx + 1}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <PhotoGalleryGrid
                    photos={photos}
                    captions={ev.photoCaptions}
                    altPrefix={ev.title}
                    onPhotoClick={(idx) => {
                      setLightboxImages(photos);
                      setLightboxIdx(idx);
                    }}
                  />
                </div>
              )}

              {/* Animated Event Comments Preview (works on BOTH planned & completed/historical events) */}
              {(previewCommentsByEvent[ev.id]?.length || 0) > 0 && (
                <AnimatedCommentTicker
                  label="Comentários do Evento"
                  comments={(previewCommentsByEvent[ev.id] || []).map((c) => ({
                    id: c.id,
                    authorName: c.authorName,
                    authorPhotoUrl: directoryByUid.get(c.authorUid)?.photoUrl,
                    text: c.text,
                  }))}
                  onOpenComments={() => {
                    setEventCommentInput('');
                    setCommentsEvent(ev);
                  }}
                />
              )}
            </div>
          );
        })}

        {filtered.length === 0 && (
          <div className="bg-white border border-[#DCE6F5] rounded-2xl p-10 text-center text-sm text-slate-500">
            Nenhum evento ou marco histórico registado nesta vista.
          </div>
        )}
      </div>

      {/* EDIT EVENT DETAILS MODAL */}
      {editingEvent && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
          <form
            onSubmit={handleSaveEditEvent}
            className="bg-white border border-[#DCE6F5] rounded-2xl max-w-xl w-full p-6 space-y-4 shadow-xl"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-base font-bold text-[#0A2E6E]">
                Atualizar Informações do Evento
              </h2>
              <button
                type="button"
                onClick={() => setEditingEvent(null)}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Título *
                </label>
                <input
                  type="text"
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  maxLength={160}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Categoria
                </label>
                <select
                  value={editType}
                  onChange={(e) => setEditType(e.target.value as EventType)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="Historia">História Ancestral</option>
                  <option value="Assembleia">Assembleia Familiar</option>
                  <option value="Casamento">Casamento / Alambamento</option>
                  <option value="Nascimento">Nascimento</option>
                  <option value="Homenagem">Homenagem</option>
                  <option value="Encontro Diaspora">Encontro na Diáspora</option>
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Data *
                  </label>
                  <input
                    type="date"
                    value={editDate}
                    onChange={(e) => setEditDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Hora (Opcional)
                  </label>
                  <input
                    type="time"
                    value={editPlannedTime}
                    onChange={(e) => setEditPlannedTime(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Estado
                </label>
                <select
                  value={editStatus}
                  onChange={(e) => setEditStatus(e.target.value as EventStatus)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="planned">Evento Planeado</option>
                  <option value="completed">Realizado / Histórico</option>
                  <option value="cancelled">Cancelado</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Local *
                </label>
                <input
                  type="text"
                  value={editLocation}
                  onChange={(e) => setEditLocation(e.target.value)}
                  maxLength={120}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  required
                />
              </div>
              <div className="sm:col-span-2">
                <label className="inline-flex items-center gap-2 text-xs font-semibold text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={editHistorical}
                    onChange={(e) => setEditHistorical(e.target.checked)}
                    className="rounded border-slate-300"
                  />
                  <span>Marco do Histórico Familiar</span>
                </label>
              </div>
              <div className="sm:col-span-2 space-y-1.5">
                <label className="block text-xs font-semibold text-slate-700">
                  Descrição / Informações *
                </label>
                <ChronologicalMarkerBar value={editSummary} onChange={setEditSummary} />
                <MentionTextarea
                  rows={4}
                  value={editSummary}
                  onValueChange={setEditSummary}
                  members={members}
                  directory={directory}
                  maxLength={FIELD_LIMITS.eventSummary}
                  placeholder="Descrição do evento (escreva @nome para identificar membros)..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  required
                />
              </div>

              <div className="sm:col-span-2 p-3 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5] space-y-2">
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setEditVisibility('family')}
                    className={`px-3 py-1.5 rounded-lg text-xs border ${
                      editVisibility === 'family'
                        ? 'bg-[#0A2E6E] text-white border-[#0A2E6E] font-bold'
                        : 'bg-white text-slate-700 border-slate-200'
                    }`}
                  >
                    Toda a Família
                  </button>
                  <button
                    type="button"
                    onClick={() => setEditVisibility('private_mentions')}
                    className={`px-3 py-1.5 rounded-lg text-xs border ${
                      editVisibility === 'private_mentions'
                        ? 'bg-amber-600 text-white border-amber-600 font-bold'
                        : 'bg-white text-slate-700 border-slate-200'
                    }`}
                  >
                    Privado · Apenas Mencionados (@)
                  </button>
                </div>
                {members.length > 0 && (
                  <div className="space-y-1.5">
                    <input
                      type="text"
                      value={editTagSearch}
                      onChange={(e) => setEditTagSearch(e.target.value)}
                      placeholder="Associar membro participante..."
                      className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                    />
                    {editRelatedMemberIds.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {editRelatedMemberIds.map((id) => {
                          const m = members.find((item) => item.id === id);
                          if (!m) return null;
                          return (
                            <span
                              key={id}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-[#DCE6F5] text-[11px] font-semibold text-[#0A2E6E]"
                            >
                              <span>{m.fullName}</span>
                              <button
                                type="button"
                                onClick={() =>
                                  setEditRelatedMemberIds((prev) => prev.filter((x) => x !== id))
                                }
                                className="text-slate-400 hover:text-red-600"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </span>
                          );
                        })}
                      </div>
                    )}
                    {editTagSearch.trim().length > 0 && (
                      <div className="bg-white border border-slate-200 rounded-lg max-h-28 overflow-y-auto divide-y divide-slate-100">
                        {members
                          .filter((m) =>
                            normalizeText(m.fullName).includes(normalizeText(editTagSearch))
                          )
                          .filter((m) => !editRelatedMemberIds.includes(m.id))
                          .slice(0, 5)
                          .map((m) => (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => {
                                setEditRelatedMemberIds((prev) =>
                                  prev.length < 25 ? [...prev, m.id] : prev
                                );
                                setEditTagSearch('');
                              }}
                              className="w-full text-left px-2.5 py-1.5 text-xs hover:bg-blue-50 flex items-center justify-between"
                            >
                              <span className="font-semibold text-[#0A2E6E]">{m.fullName}</span>
                              <span className="text-[10px] text-slate-500">{m.memberCode}</span>
                            </button>
                          ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingEvent(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 rounded-lg hover:bg-slate-100"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={editSaving}
                className="px-5 py-2 text-xs font-bold bg-[#155EEF] text-white rounded-lg hover:bg-[#0A2E6E]"
              >
                {editSaving ? 'A atualizar...' : 'Guardar Alterações'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* EVENT ATTENDANCES DRAWER / MODAL */}
      {attendanceEvent && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-end">
          <div className="bg-white w-full max-w-2xl h-full overflow-y-auto p-6 border-l border-[#DCE6F5] shadow-2xl flex flex-col justify-between gap-6">
            <div className="space-y-5">
              {/* Modal Header */}
              <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <span className="text-xs font-bold text-[#155EEF]">
                    Lista de Presenças · {attendanceEvent.date}
                  </span>
                  <h2 className="text-xl font-bold text-[#0A2E6E] mt-0.5">
                    {attendanceEvent.title}
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {attendanceEvent.location} · {attendances.length} presente(s) registado(s)
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  {isCoreFamilyMember && (
                    <button
                      type="button"
                      disabled={generatingPdfEventId === attendanceEvent.id}
                      onClick={() => void handleDownloadSingleEventPDF(attendanceEvent)}
                      className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-extrabold ${
                        canDownloadProtectedFiles
                          ? 'bg-[#F4B400] text-[#0A2E6E] hover:bg-[#E0A300]'
                          : 'bg-slate-100 text-[#0A2E6E] border border-[#DCE6F5]'
                      }`}
                    >
                      {canDownloadProtectedFiles ? (
                        <Download className="w-3.5 h-3.5" />
                      ) : (
                        <Lock className="w-3.5 h-3.5 text-[#F4B400]" />
                      )}
                      <span>
                        {canDownloadProtectedFiles ? 'Baixar PDF Presenças' : 'Solicitar PDF'}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setAttendanceEvent(null)}
                    aria-label="Fechar lista de presenças"
                    className="p-2 rounded-lg text-slate-500 hover:bg-slate-100"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>

              {attError && (
                <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                  {attError}
                </div>
              )}

              {/* Quick Mark from Registered Members */}
              <div className="bg-[#F2F6FC] border border-[#DCE6F5] rounded-xl p-4 space-y-3">
                <h3 className="text-xs font-bold text-[#0A2E6E]">
                  Marcar Membro Cadastrado (com foto e família automáticas)
                </h3>
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={attSearch}
                    onChange={(e) => setAttSearch(e.target.value)}
                    placeholder="Procurar membro para marcar presença..."
                    className="w-full pl-8 pr-3 py-2 text-xs bg-white border border-slate-300 rounded-lg"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-48 overflow-y-auto">
                  {filteredQuickOptions.map((opt) => (
                    <div
                      key={opt.key}
                      className="bg-white border border-[#DCE6F5] rounded-lg p-2.5 flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <div className="w-8 h-8 rounded-full bg-[#DCEEFF] text-[#0A2E6E] font-bold text-[11px] flex items-center justify-center overflow-hidden shrink-0">
                          {opt.photoUrl ? (
                            <FamilyImage
                              src={opt.photoUrl}
                              alt={opt.fullName}
                              referrerPolicy="no-referrer"
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            opt.fullName.slice(0, 2).toUpperCase()
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="text-xs font-bold text-[#0A2E6E] truncate">
                            {opt.fullName}
                          </p>
                          <p className="text-[11px] text-slate-500 truncate">
                            Fam. {opt.familyName}
                            {opt.village ? ` · ${opt.village}` : ''}
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={savingAttendance}
                        onClick={() => void handleMarkQuickAttendance(opt)}
                        className="px-2.5 py-1 rounded-md bg-[#155EEF] text-white text-[11px] font-bold hover:bg-[#0A2E6E] shrink-0"
                      >
                        Presente
                      </button>
                    </div>
                  ))}
                  {filteredQuickOptions.length === 0 && (
                    <p className="text-xs text-slate-500 col-span-full">
                      Todos os membros correspondentes já têm presença marcada.
                    </p>
                  )}
                </div>
              </div>

              {/* Manual Attendance Entry */}
              <form
                onSubmit={handleMarkManualAttendance}
                className="bg-white border border-slate-200 rounded-xl p-4 space-y-3"
              >
                <h3 className="text-xs font-bold text-[#0A2E6E]">
                  Registar Outro Familiar / Convidado Presente
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Nome Completo *
                    </label>
                    <SmartSuggestInput
                      value={manualFullName}
                      onChange={setManualFullName}
                      options={buildUnifiedNameSuggestions({
                        members,
                        directory,
                        extraNames: [
                          ...contributions.map((c) => ({
                            name: c.memberName,
                            source: 'contribution' as const,
                            subtitle: 'Contribuinte registado',
                          })),
                          ...expenses.map((ex) => ({
                            name: ex.beneficiary,
                            source: 'expense' as const,
                            subtitle: 'Beneficiário / Fornecedor',
                          })),
                          ...attendances.map((a) => ({
                            name: a.fullName,
                            source: 'attendance' as const,
                            subtitle: a.familyName || 'Presença anterior',
                          })),
                        ],
                      }).map(
                        (item): SmartSuggestOption => ({
                          value: item.name,
                          subtitle: item.subtitle,
                          badge: item.badge,
                          photoUrl: item.photoUrl,
                          data: item,
                        })
                      )}
                      onSelectOption={(opt) => {
                        const info = opt.data as { familyName?: string; village?: string } | undefined;
                        if (info?.familyName && !manualFamilyName.trim()) {
                          setManualFamilyName(info.familyName);
                        }
                        if (info?.village && !manualVillage.trim()) {
                          setManualVillage(info.village);
                        }
                      }}
                      headerLabel="Membros e nomes registados"
                      maxLength={140}
                      placeholder="Ex: Maria Kiala"
                      className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Nome da Família *
                    </label>
                    <SmartSuggestInput
                      value={manualFamilyName}
                      onChange={setManualFamilyName}
                      options={extractUniqueFamilyNames(members, directory, settings).map((f) => ({
                        value: f,
                        subtitle: 'Família registada',
                      }))}
                      headerLabel="Famílias registadas"
                      maxLength={80}
                      className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                      required
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Aldeia / Origem
                    </label>
                    <SmartSuggestInput
                      value={manualVillage}
                      onChange={setManualVillage}
                      options={extractUniqueVillages(members, directory, settings).map((v) => ({
                        value: v,
                        subtitle: 'Aldeia / Localidade registada',
                      }))}
                      headerLabel="Aldeias registadas"
                      maxLength={80}
                      className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Foto de Perfil (Opcional)
                    </label>
                    <div className="flex items-center gap-2">
                      {manualPhotoPreview && (
                        <img
                          src={manualPhotoPreview}
                          alt="Foto"
                          className="w-8 h-8 rounded-full object-cover border border-slate-200 shrink-0"
                        />
                      )}
                      <label className="flex-1 px-2.5 py-1.5 rounded-lg border border-dashed border-slate-300 text-[11px] font-semibold text-[#0A2E6E] cursor-pointer hover:bg-slate-50 truncate">
                        {manualPhotoFile ? manualPhotoFile.name : 'Escolher fotografia'}
                        <input
                          type="file"
                          accept="image/jpeg,image/png,image/webp,image/gif"
                          onChange={async (e) => {
                            const raw = e.target.files?.[0];
                            if (!raw) return;
                            if (raw.size > MAX_IMAGE_UPLOAD_BYTES) {
                              setAttError('A fotografia excede o limite de 15 MB.');
                              e.target.value = '';
                              return;
                            }
                            try {
                              const buffered = await cloneFileToMemory(raw);
                              setManualPhotoFile(buffered);
                              setManualPhotoPreview(URL.createObjectURL(buffered));
                            } catch {
                              setAttError('Não foi possível ler os dados da fotografia.');
                            } finally {
                              e.target.value = '';
                            }
                          }}
                          className="hidden"
                        />
                      </label>
                    </div>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                      Observação (Opcional)
                    </label>
                    <input
                      type="text"
                      value={manualNotes}
                      onChange={(e) => setManualNotes(e.target.value)}
                      maxLength={300}
                      placeholder="Ex: Representante da Diáspora, Convidado..."
                      className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingAttendance}
                    className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[#0A2E6E] text-white text-xs font-bold hover:bg-[#155EEF] disabled:opacity-60"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{savingAttendance ? 'A registar...' : 'Adicionar Presença'}</span>
                  </button>
                </div>
              </form>

              {/* Numbered Attendance List Table */}
              <div className="space-y-2">
                <h3 className="text-xs font-bold text-[#0A2E6E]">
                  Presentes Confirmados ({attendances.length})
                </h3>
                {attendances.length === 0 ? (
                  <p className="text-xs text-slate-500 p-4 rounded-xl bg-slate-50 border border-slate-200 text-center">
                    Ainda ninguém foi marcado como presente neste evento.
                  </p>
                ) : (
                  <div className="border border-[#DCE6F5] rounded-xl overflow-hidden">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead>
                        <tr className="bg-[#F2F6FC] border-b border-[#DCE6F5] text-[#0A2E6E] font-bold">
                          <th className="py-2 px-3 w-10">Nº</th>
                          <th className="py-2 px-3">Foto & Nome Completo</th>
                          <th className="py-2 px-3">Família</th>
                          <th className="py-2 px-3 text-right">Ação</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {attendances.map((att, idx) => (
                          <tr key={att.id} className="hover:bg-slate-50">
                            <td className="py-2.5 px-3 font-mono font-bold text-[#155EEF] tabular-nums">
                              {idx + 1}
                            </td>
                            <td className="py-2.5 px-3">
                              <div className="flex items-center gap-2.5">
                                <div className="w-8 h-8 rounded-full bg-[#DCEEFF] text-[#0A2E6E] font-bold text-[11px] flex items-center justify-center overflow-hidden shrink-0 border border-[#DCE6F5]">
                                  {att.photoUrl ? (
                                    <FamilyImage
                                      src={att.photoUrl}
                                      alt={att.fullName}
                                      referrerPolicy="no-referrer"
                                      className="w-full h-full object-cover"
                                    />
                                  ) : (
                                    att.fullName.slice(0, 2).toUpperCase()
                                  )}
                                </div>
                                <div className="min-w-0">
                                  <p className="font-bold text-slate-900">{att.fullName}</p>
                                  {(att.village || att.notes) && (
                                    <p className="text-[11px] text-slate-500 truncate">
                                      {[att.village ? `Aldeia ${att.village}` : null, att.notes]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </p>
                                  )}
                                </div>
                              </div>
                            </td>
                            <td className="py-2.5 px-3 font-semibold text-slate-700">
                              {att.familyName}
                            </td>
                            <td className="py-2.5 px-3 text-right">
                              {(canModerate || att.markedByUid === currentUid) && (
                                <button
                                  type="button"
                                  onClick={() => void handleRemoveAttendance(att)}
                                  aria-label="Remover presença"
                                  className="p-1 rounded text-slate-400 hover:text-red-600"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* EVENT FINANCES DRAWER (Linked to Caixa da Família) */}
      {financeEvent && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-end">
          <div className="bg-white w-full max-w-2xl h-full overflow-y-auto p-6 border-l border-[#DCE6F5] shadow-2xl space-y-5">
            {(() => {
              const fin = eventFinancesMap.get(financeEvent.id) || {
                contribs: [],
                exps: [],
                revenueAOA: 0,
                pendingRevenueAOA: 0,
                expenseAOA: 0,
                netAOA: 0,
              };
              return (
                <>
                  <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-4">
                    <div>
                      <span className="text-xs font-bold text-emerald-700">
                        Finanças Integradas na Caixa · {financeEvent.date}
                      </span>
                      <h2 className="text-xl font-bold text-[#0A2E6E] mt-0.5">
                        {financeEvent.title}
                      </h2>
                      <p className="text-xs text-slate-500 mt-0.5">
                        Todas as contribuições, receitas e despesas aqui registadas entram automaticamente na Caixa da Família.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => setFinanceEvent(null)}
                      aria-label="Fechar finanças do evento"
                      className="p-2 rounded-lg text-slate-500 hover:bg-slate-100"
                    >
                      <X className="w-5 h-5" />
                    </button>
                  </div>

                  {/* Event Financial KPIs */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3.5">
                      <div className="flex items-center justify-between text-xs text-emerald-800">
                        <span>Receitas / Contrib.</span>
                        <TrendingUp className="w-4 h-4" />
                      </div>
                      <p className="mt-1 text-lg font-bold text-emerald-900 tabular-nums">
                        {formatAOA(fin.revenueAOA)}
                      </p>
                      {fin.pendingRevenueAOA > 0 && (
                        <p className="text-[11px] text-amber-700">
                          +{formatAOA(fin.pendingRevenueAOA)} pendente
                        </p>
                      )}
                    </div>
                    <div className="bg-red-50 border border-red-200 rounded-xl p-3.5">
                      <div className="flex items-center justify-between text-xs text-red-800">
                        <span>Despesas do Evento</span>
                        <TrendingDown className="w-4 h-4" />
                      </div>
                      <p className="mt-1 text-lg font-bold text-red-900 tabular-nums">
                        {formatAOA(fin.expenseAOA)}
                      </p>
                    </div>
                    <div className="bg-[#0A2E6E] text-white rounded-xl p-3.5">
                      <div className="flex items-center justify-between text-xs text-blue-200">
                        <span>Saldo do Evento</span>
                        <Wallet className="w-4 h-4 text-[#F4B400]" />
                      </div>
                      <p className="mt-1 text-lg font-bold tabular-nums">
                        {formatAOA(fin.netAOA)}
                      </p>
                    </div>
                  </div>

                  {financeError && (
                    <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                      {financeError}
                    </div>
                  )}

                  {/* Add Event Revenue / Contribution (Admin & Elder Only) */}
                  {canManageTreasury && (
                  <form
                    onSubmit={handleAddEventContribution}
                    className="bg-[#F2F6FC] border border-[#DCE6F5] rounded-xl p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between">
                      <h3 className="text-xs font-bold text-[#0A2E6E]">
                        Registar Contribuição ou Receita do Evento (Caixa)
                      </h3>
                      <span className="text-[11px] text-slate-500">
                        Confirmado imediatamente
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <select
                        value={evContribMemberId}
                        onChange={(e) => {
                          const id = e.target.value;
                          setEvContribMemberId(id);
                          const m = members.find((item) => item.id === id);
                          if (m) {
                            setEvContribMemberName(m.fullName);
                            setEvContribRegion(m.residesInAngola ? 'Angola' : 'Diaspora');
                            setEvContribCountry(m.country);
                          }
                        }}
                        className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                      >
                        <option value="">Selecionar membro (Opcional)</option>
                        {members.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.fullName} ({m.country})
                          </option>
                        ))}
                      </select>
                      <SmartSuggestInput
                        value={evContribMemberName}
                        onChange={setEvContribMemberName}
                        options={buildUnifiedNameSuggestions({
                          members,
                          directory,
                          extraNames: [
                            ...contributions.map((c) => ({
                              name: c.memberName,
                              source: 'contribution' as const,
                              subtitle: `Contribuição · ${c.country || c.originRegion}`,
                            })),
                            ...attendances.map((a) => ({
                              name: a.fullName,
                              source: 'attendance' as const,
                              subtitle: 'Presente no evento',
                            })),
                          ],
                        }).map(
                          (item): SmartSuggestOption => ({
                            value: item.name,
                            subtitle: item.subtitle,
                            badge: item.badge,
                            photoUrl: item.photoUrl,
                            data: item,
                          })
                        )}
                        onSelectOption={(opt) => {
                          const info = opt.data as {
                            memberId?: string;
                            residesInAngola?: boolean;
                            country?: string;
                          } | undefined;
                          if (info?.memberId) {
                            setEvContribMemberId(info.memberId);
                            if (typeof info.residesInAngola === 'boolean') {
                              setEvContribRegion(info.residesInAngola ? 'Angola' : 'Diaspora');
                            }
                            if (info.country) setEvContribCountry(info.country);
                          }
                        }}
                        headerLabel="Membros e contribuintes registados"
                        maxLength={FIELD_LIMITS.fullName}
                        placeholder="Nome do Contribuinte *"
                        className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                        required
                      />
                      <select
                        value={evContribCategory}
                        onChange={(e) =>
                          setEvContribCategory(e.target.value as ContributionCategory)
                        }
                        className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                      >
                        <option value="Receita de Evento">Receita de Evento</option>
                        <option value="Doacao Especial">Doação Especial</option>
                        <option value="Quota Mensal">Quota Mensal</option>
                        <option value="Fundo Aldeia Tanga">Fundo Aldeia Tanga</option>
                        <option value="Fundo Solidario">Fundo Solidário</option>
                      </select>
                      <div className="grid grid-cols-2 gap-2">
                        <input
                          type="number"
                          min="1"
                          step="any"
                          value={evContribAmount}
                          onChange={(e) => setEvContribAmount(e.target.value)}
                          placeholder="Valor *"
                          className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg tabular-nums"
                          required
                        />
                        <select
                          value={evContribCurrency}
                          onChange={(e) =>
                            setEvContribCurrency(e.target.value as CurrencyCode)
                          }
                          className="px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                        >
                          <option value="AOA">AOA</option>
                          <option value="EUR">EUR</option>
                          <option value="USD">USD</option>
                        </select>
                      </div>
                      <input
                        type="date"
                        value={evContribDate}
                        onChange={(e) => setEvContribDate(e.target.value)}
                        className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                        required
                      />
                      <input
                        type="text"
                        value={evContribFundOrigin}
                        onChange={(e) => setEvContribFundOrigin(e.target.value)}
                        maxLength={FIELD_LIMITS.fundOrigin}
                        placeholder="Origem do valor arrecadado (ex: Ofertas, Cantina) *"
                        className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                        required
                      />
                      <input
                        type="text"
                        value={evContribNotes}
                        onChange={(e) => setEvContribNotes(e.target.value)}
                        maxLength={300}
                        placeholder="Observação / Comprovativo"
                        className="sm:col-span-2 px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={savingFinance}
                        className="px-4 py-1.5 rounded-lg bg-[#155EEF] text-white text-xs font-bold hover:bg-[#0A2E6E] disabled:opacity-60"
                      >
                        {savingFinance ? 'A gravar...' : 'Adicionar Receita/Contribuição'}
                      </button>
                    </div>
                  </form>
                  )}

                  {/* Add Event Expense (Admin & Elder Only) */}
                  {canManageTreasury && (
                    <form
                      onSubmit={handleAddEventExpense}
                      className="bg-white border border-slate-200 rounded-xl p-4 space-y-3"
                    >
                      <h3 className="text-xs font-bold text-[#0A2E6E]">
                        Registar Despesa do Evento (Tesouraria)
                      </h3>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <input
                          type="text"
                          value={evExpTitle}
                          onChange={(e) => setEvExpTitle(e.target.value)}
                          maxLength={140}
                          placeholder="Descrição da despesa (ex: Alimentação, Som) *"
                          className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                          required
                        />
                        <select
                          value={evExpCategory}
                          onChange={(e) =>
                            setEvExpCategory(e.target.value as ExpenseCategory)
                          }
                          className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                        >
                          <option value="Eventos Familiares">Eventos Familiares</option>
                          <option value="Apoio Social">Apoio Social</option>
                          <option value="Infraestrutura Tanga">Infraestrutura Tanga</option>
                          <option value="Administrativo">Administrativo</option>
                        </select>
                        <input
                          type="number"
                          min="1"
                          value={evExpAmount}
                          onChange={(e) => setEvExpAmount(e.target.value)}
                          placeholder="Valor em Kz (AOA) *"
                          className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg tabular-nums"
                          required
                        />
                        <SmartSuggestInput
                          value={evExpBeneficiary}
                          onChange={setEvExpBeneficiary}
                          options={buildUnifiedNameSuggestions({
                            members,
                            directory,
                            extraNames: [
                              ...expenses.map((ex) => ({
                                name: ex.beneficiary,
                                source: 'expense' as const,
                                subtitle: `Beneficiário anterior · ${ex.category}`,
                              })),
                              ...contributions.map((c) => ({
                                name: c.memberName,
                                source: 'contribution' as const,
                                subtitle: 'Nome registado na caixa',
                              })),
                            ],
                          }).map(
                            (item): SmartSuggestOption => ({
                              value: item.name,
                              subtitle: item.subtitle,
                              badge: item.badge,
                              photoUrl: item.photoUrl,
                            })
                          )}
                          headerLabel="Membros, fornecedores e beneficiários"
                          maxLength={140}
                          placeholder="Fornecedor / Beneficiário *"
                          className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                          required
                        />
                        <input
                          type="date"
                          value={evExpDate}
                          onChange={(e) => setEvExpDate(e.target.value)}
                          className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                          required
                        />
                        <input
                          type="text"
                          value={evExpNotes}
                          onChange={(e) => setEvExpNotes(e.target.value)}
                          maxLength={FIELD_LIMITS.notes}
                          placeholder="Observações"
                          className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                        />
                      </div>
                      <div className="flex justify-end">
                        <button
                          type="submit"
                          disabled={savingFinance}
                          className="px-4 py-1.5 rounded-lg bg-[#0A2E6E] text-white text-xs font-bold hover:bg-[#155EEF] disabled:opacity-60"
                        >
                          {savingFinance ? 'A gravar...' : 'Registar Despesa do Evento'}
                        </button>
                      </div>
                    </form>
                  )}

                  {/* Event Financial History List */}
                  <div className="space-y-3">
                    <h3 className="text-xs font-bold text-[#0A2E6E]">
                      Movimentos Ligados a Este Evento ({fin.contribs.length + fin.exps.length})
                    </h3>
                    {fin.contribs.length === 0 && fin.exps.length === 0 ? (
                      <p className="text-xs text-slate-500 p-4 rounded-xl bg-slate-50 border border-slate-200 text-center">
                        Ainda não existem receitas ou despesas ligadas a este evento.
                      </p>
                    ) : (
                      <div className="border border-[#DCE6F5] rounded-xl overflow-hidden divide-y divide-slate-100 text-xs">
                        {fin.contribs.map((c) => (
                          <div
                            key={c.id}
                            className="p-3 flex items-center justify-between gap-2 bg-white"
                          >
                            <div>
                              <p className="font-bold text-slate-900">
                                {c.memberName} ·{' '}
                                <span className="text-emerald-700">{c.category}</span>
                              </p>
                              <p className="text-[11px] text-slate-500">
                                {c.date} · {c.status === 'confirmed' ? 'Confirmado' : 'Pendente'}
                                {c.fundOrigin ? ` · Origem: ${c.fundOrigin}` : ''}
                                {c.notes ? ` · ${c.notes}` : ''}
                              </p>
                            </div>
                            <span className="font-mono font-bold text-emerald-700 whitespace-nowrap">
                              +{formatAOA(c.amountAOA)}
                            </span>
                          </div>
                        ))}
                        {fin.exps.map((ex) => (
                          <div
                            key={ex.id}
                            className="p-3 flex items-center justify-between gap-2 bg-white"
                          >
                            <div>
                              <p className="font-bold text-slate-900">
                                {ex.title} ·{' '}
                                <span className="text-red-700">{ex.category}</span>
                              </p>
                              <p className="text-[11px] text-slate-500">
                                {ex.date} · Beneficiário: {ex.beneficiary} ·{' '}
                                {ex.status === 'paid' ? 'Pago' : 'Aprovado'}
                              </p>
                            </div>
                            <span className="font-mono font-bold text-red-700 whitespace-nowrap">
                              -{formatAOA(ex.amountAOA)}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {/* EVENT COMMENTS DRAWER (PLANNED & COMPLETED EVENTS) */}
      {commentsEvent && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-end">
          <div className="bg-white w-full max-w-xl h-full overflow-y-auto p-6 border-l border-[#DCE6F5] shadow-2xl flex flex-col justify-between gap-4">
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <span className="text-xs font-bold text-[#155EEF]">
                    {commentsEvent.eventStatus === 'planned' ? 'Evento Planeado' : 'Evento / Histórico'} · {commentsEvent.date}
                  </span>
                  <h2 className="text-lg font-bold text-[#0A2E6E] mt-0.5">
                    Comentários: {commentsEvent.title}
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    {commentsEvent.location} · {eventComments.length} comentário(s)
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setCommentsEvent(null)}
                  aria-label="Fechar comentários do evento"
                  className="p-2 rounded-lg text-slate-500 hover:bg-slate-100"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="space-y-2.5">
                {eventComments.length === 0 ? (
                  <p className="text-xs text-slate-500 p-4 rounded-xl bg-slate-50 border border-slate-200 text-center">
                    Ainda não há comentários neste evento. Partilhe sugestões, preparativos ou recordações abaixo.
                  </p>
                ) : (
                  eventComments.map((c) => {
                    const avatar = directoryByUid.get(c.authorUid)?.photoUrl;
                    return (
                      <div
                        key={c.id}
                        className="p-3 rounded-xl bg-[#FAFCFF] border border-[#DCE6F5] text-xs flex items-start justify-between gap-2.5"
                      >
                        <div className="flex items-start gap-2.5 min-w-0 flex-1">
                          <div className="w-7 h-7 rounded-full bg-[#DCEEFF] text-[#0A2E6E] font-bold text-[10px] flex items-center justify-center overflow-hidden shrink-0">
                            {avatar ? (
                              <FamilyImage
                                src={avatar}
                                alt={c.authorName}
                                referrerPolicy="no-referrer"
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              c.authorName.slice(0, 2).toUpperCase()
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="font-bold text-[#0A2E6E]">{c.authorName}</p>
                            <p className="text-slate-700 mt-1 leading-relaxed break-words">
                              {c.text}
                            </p>
                          </div>
                        </div>
                        {(canModerate || c.authorUid === currentUid) && (
                          <button
                            type="button"
                            onClick={() => void handleDeleteEventComment(commentsEvent.id, c.id)}
                            aria-label="Remover comentário"
                            className="p-1 rounded text-slate-400 hover:text-red-600 shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            <form
              onSubmit={(e) => void handleAddEventComment(e)}
              className="pt-3 border-t border-slate-200 flex items-start gap-2 bg-white sticky bottom-0"
            >
              <div className="flex-1 min-w-0">
                <MentionTextarea
                  singleLine
                  dropdownPlacement="above"
                  showMentionButton={false}
                  value={eventCommentInput}
                  onValueChange={setEventCommentInput}
                  members={members}
                  directory={directory}
                  maxLength={FIELD_LIMITS.commentText}
                  placeholder="Escrever comentário (@nome para identificar)..."
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  required
                />
              </div>
              <button
                type="submit"
                disabled={savingEventComment || !eventCommentInput.trim()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-bold hover:bg-[#0A2E6E] disabled:opacity-50 shrink-0"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{savingEventComment ? 'A enviar...' : 'Enviar'}</span>
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Multi-photo Lightbox */}
      {lightboxImages && lightboxImages.length > 0 && (
        <div className="fixed inset-0 z-50 bg-slate-950/90 flex items-center justify-center p-4">
          <button
            type="button"
            onClick={() => setLightboxImages(null)}
            aria-label="Fechar galeria"
            className="absolute top-4 right-4 p-2 rounded-full bg-white/15 text-white hover:bg-white/25"
          >
            <X className="w-5 h-5" />
          </button>
          <div className="max-w-4xl w-full space-y-3">
            <FamilyImage
              src={lightboxImages[lightboxIdx]}
              alt="Fotografia ampliada do evento"
              referrerPolicy="no-referrer"
              className="w-full max-h-[75vh] object-contain rounded-xl bg-black/40"
            />
            {lightboxImages.length > 1 && (
              <div className="flex items-center justify-center gap-2 overflow-x-auto py-1">
                {lightboxImages.map((url, idx) => (
                  <button
                    key={url + idx}
                    type="button"
                    onClick={() => setLightboxIdx(idx)}
                    className={`w-16 h-12 rounded-lg overflow-hidden border-2 shrink-0 ${
                      idx === lightboxIdx ? 'border-[#F4B400]' : 'border-transparent opacity-60'
                    }`}
                  >
                    <FamilyImage
                      src={url}
                      alt={`Miniatura ${idx + 1}`}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover"
                    />
                  </button>
                ))}
              </div>
            )}
          </div>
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
