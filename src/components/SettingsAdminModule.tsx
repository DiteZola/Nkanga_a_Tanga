import React, { useEffect, useMemo, useState } from 'react';
import { sendPasswordResetEmail } from 'firebase/auth';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  Activity,
  ArrowDown,
  ArrowUp,
  BarChart3,
  Camera,
  CheckCircle2,
  Clock,
  Database,
  Download,
  Eye,
  FileJson,
  FileLock2,
  FileSpreadsheet,
  Filter,
  KeyRound,
  Laptop,
  MailCheck,
  MapPin,
  Phone,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Shield,
  ShieldAlert,
  Trash2,
  Unlock,
  Upload,
  UserCheck,
  Users,
  WifiOff,
  X,
  XCircle,
} from 'lucide-react';
import {
  buildDocumentHash,
  buildIdentitySignature,
  normalizeText,
  sanitizeField,
} from '../lib/antiDuplication';
import {
  AuditLogOptions,
  inferAuditCategory,
  inferAuditSeverity,
  recordAuditLog,
} from '../lib/auditLogger';
import {
  exportAuditLogsExcel,
  exportAuditLogsJson,
  exportSystemBackupExcel,
  exportSystemBackupJson,
  parseBackupFile,
  ParsedBackupPreview,
  restoreBackupToFirestore,
} from '../lib/backupRestore';
import { defaultEmblemImg, defaultHeroImg } from '../lib/defaultAssets';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  getLineageBadgeClasses,
  getLineageShortLabel,
  LINEAGE_DEFINITIONS,
} from '../lib/lineage';
import { readOfflineSnapshot, writeOfflineSnapshot } from '../lib/offlineCache';
import { overlayPendingReplayOps, useSyncQueue } from '../lib/offlineSyncQueue';
import { FamilyImage } from './FamilyImage';
import { cloneFileListToMemory, cloneFileToMemory, uploadFamilyImage } from '../lib/mediaUpload';
import {
  AccountStatus,
  AuditCategory,
  AuditSeverity,
  FAMILY_ID,
  FamilyMember,
  FamilySettings,
  FileDownloadRequest,
  HeroPhotoSlide,
  LineageType,
  LoanInterestPeriod,
  MAX_IMAGE_UPLOAD_BYTES,
  PasswordSupportRequest,
  SecurityAuditLog,
  UserAccount,
  UserRole,
} from '../types/family';

interface SettingsAdminModuleProps {
  settings: FamilySettings;
  currentUserAccount: UserAccount;
  fileRequests?: FileDownloadRequest[];
  members?: FamilyMember[];
  membersCount?: number;
  passwordRequests?: PasswordSupportRequest[];
}

const ROLE_LABELS: Record<UserRole, string> = {
  super_admin: 'Administrador do Sistema',
  elder: 'Mais Velho(a) da Família',
  treasurer: 'Tesoureiro(a)',
  secretary: 'Secretário(a) / Cronista',
  member: 'Membro Familiar',
};

const AUDIT_CATEGORY_LABELS: Record<AuditCategory, string> = {
  autenticacao: 'Autenticação & Sessão',
  membros: 'Membros & Perfis',
  parentesco: 'Parentesco & Linhagem',
  rede_social: 'Rede Social & Chat',
  financas: 'Tesouraria & Finanças',
  documentos: 'Documentos & Ficheiros',
  historias: 'Histórias Familiares',
  eventos: 'Eventos & Presenças',
  remedios: 'Medicina Tradicional',
  administracao: 'Configurações Gerais',
  seguranca: 'Segurança, Cargos & Backup',
  sincronizacao: 'Sincronização Offline',
};

const AUDIT_SEVERITY_META: Record<
  AuditSeverity,
  { label: string; badgeClass: string }
> = {
  info: {
    label: 'Informativo',
    badgeClass: 'bg-blue-50 text-blue-800 border-blue-200',
  },
  warning: {
    label: 'Alteração / Atenção',
    badgeClass: 'bg-amber-50 text-amber-900 border-amber-200',
  },
  critical: {
    label: 'Crítico / Segurança',
    badgeClass: 'bg-red-50 text-red-800 border-red-200',
  },
};

function getAuditTimestampMs(log: SecurityAuditLog): number {
  const sec = (log.createdAt as { seconds?: number } | undefined)?.seconds;
  if (typeof sec === 'number' && Number.isFinite(sec)) return sec * 1000;
  if (typeof log.clientTimestampMs === 'number' && Number.isFinite(log.clientTimestampMs)) {
    return log.clientTimestampMs;
  }
  return 0;
}

function computeAgeYears(birthDate?: string): number | null {
  if (!birthDate) return null;
  const trimmed = birthDate.trim();
  const yearMatch = trimmed.match(/^(\d{4})/);
  if (!yearMatch) return null;
  const year = Number(yearMatch[1]);
  if (!Number.isFinite(year) || year < 1850 || year > new Date().getFullYear()) {
    return null;
  }
  const now = new Date();
  let age = now.getFullYear() - year;
  const fullMatch = trimmed.match(/^\d{4}-(\d{2})-(\d{2})/);
  if (fullMatch) {
    const month = Number(fullMatch[1]);
    const day = Number(fullMatch[2]);
    if (now.getMonth() + 1 < month || (now.getMonth() + 1 === month && now.getDate() < day)) {
      age -= 1;
    }
  }
  return Math.max(0, age);
}

export const SettingsAdminModule: React.FC<SettingsAdminModuleProps> = ({
  settings,
  currentUserAccount,
  fileRequests = [],
  members = [],
  membersCount = 0,
  passwordRequests = [],
}) => {
  const isSuperAdmin = currentUserAccount.role === 'super_admin';
  const isElderOrAdmin =
    currentUserAccount.role === 'super_admin' || currentUserAccount.role === 'elder';
  const canEditFamily =
    isElderOrAdmin || currentUserAccount.role === 'secretary';
  const totalMembersFallback = members.length || membersCount;
  const syncQueue = useSyncQueue();

  const [familyName, setFamilyName] = useState(settings.familyName);
  const [village, setVillage] = useState(settings.village);
  const [region, setRegion] = useState(settings.region);
  const [country, setCountry] = useState(settings.country);
  const [motto, setMotto] = useState(settings.motto);
  const [mission, setMission] = useState(settings.mission);
  const [currency, setCurrency] = useState<'AOA' | 'EUR' | 'USD'>(
    settings.currency || 'AOA'
  );
  const [heroImageUrl, setHeroImageUrl] = useState(settings.heroImageUrl || '');
  const [heroGallery, setHeroGallery] = useState<HeroPhotoSlide[]>(() =>
    Array.isArray(settings.heroGallery) && settings.heroGallery.length > 0
      ? settings.heroGallery
      : settings.heroImageUrl
      ? [
          {
            id: 'hero_legacy',
            imageUrl: settings.heroImageUrl,
            caption: `Família ${settings.familyName} — Aldeia ${settings.village}`,
          },
        ]
      : []
  );
  const [logoImageUrl, setLogoImageUrl] = useState(settings.logoImageUrl || '');
  const [defaultLoanInterestRate, setDefaultLoanInterestRate] = useState(
    String(settings.defaultLoanInterestRate ?? 0)
  );
  const [defaultLoanInterestPeriod, setDefaultLoanInterestPeriod] =
    useState<LoanInterestPeriod>(settings.defaultLoanInterestPeriod || 'monthly');
  const [uploadingHero, setUploadingHero] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  const [usersList, setUsersList] = useState<UserAccount[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [lineageOverrides, setLineageOverrides] = useState<Record<string, LineageType>>({});
  const [auditLogs, setAuditLogs] = useState<SecurityAuditLog[]>(
    () => readOfflineSnapshot<SecurityAuditLog[]>('securityAuditLogs') ?? []
  );
  const [auditSearch, setAuditSearch] = useState('');
  const [auditActionFilter, setAuditActionFilter] = useState<string>('all');
  const [auditRoleFilter, setAuditRoleFilter] = useState<string>('all');
  const [auditCategoryFilter, setAuditCategoryFilter] = useState<string>('all');
  const [auditSeverityFilter, setAuditSeverityFilter] = useState<string>('all');
  const [auditConnectivityFilter, setAuditConnectivityFilter] = useState<string>('all');
  const [auditDateFrom, setAuditDateFrom] = useState('');
  const [auditDateTo, setAuditDateTo] = useState('');
  const [selectedAuditLog, setSelectedAuditLog] = useState<SecurityAuditLog | null>(null);
  const [refreshingAudit, setRefreshingAudit] = useState(false);

  const [exportingBackup, setExportingBackup] = useState<'excel' | 'json' | null>(null);
  const [backupPreview, setBackupPreview] = useState<ParsedBackupPreview | null>(null);
  const [restoringBackup, setRestoringBackup] = useState(false);
  const [backupNotice, setBackupNotice] = useState<string | null>(null);
  const [backupError, setBackupError] = useState<string | null>(null);

  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [confirmDeleteUid, setConfirmDeleteUid] = useState<string | null>(null);
  const [deletingUid, setDeletingUid] = useState<string | null>(null);
  const [resolvingReqId, setResolvingReqId] = useState<string | null>(null);

  useEffect(() => {
    setFamilyName(settings.familyName);
    setVillage(settings.village);
    setRegion(settings.region);
    setCountry(settings.country);
    setMotto(settings.motto);
    setMission(settings.mission);
    setCurrency(settings.currency || 'AOA');
    setHeroImageUrl(settings.heroImageUrl || '');
    setHeroGallery(
      Array.isArray(settings.heroGallery) && settings.heroGallery.length > 0
        ? settings.heroGallery
        : settings.heroImageUrl
        ? [
            {
              id: 'hero_legacy',
              imageUrl: settings.heroImageUrl,
              caption: `Família ${settings.familyName} — Aldeia ${settings.village}`,
            },
          ]
        : []
    );
    setLogoImageUrl(settings.logoImageUrl || '');
    setDefaultLoanInterestRate(String(settings.defaultLoanInterestRate ?? 0));
    setDefaultLoanInterestPeriod(settings.defaultLoanInterestPeriod || 'monthly');
  }, [settings]);

  const mergeAuditLogs = (remoteLogs: SecurityAuditLog[]) => {
    const localCached = readOfflineSnapshot<SecurityAuditLog[]>('securityAuditLogs') ?? [];
    const byId = new Map<string, SecurityAuditLog>();
    for (const item of localCached) {
      byId.set(item.id, item);
    }
    for (const item of remoteLogs) {
      byId.set(item.id, item);
    }
    const overlaid = overlayPendingReplayOps<SecurityAuditLog>(
      'securityAuditLogs',
      Array.from(byId.values())
    );
    const merged = overlaid
      .sort((a, b) => getAuditTimestampMs(b) - getAuditTimestampMs(a))
      .slice(0, 500);
    setAuditLogs(merged);
    writeOfflineSnapshot('securityAuditLogs', merged);
  };

  useEffect(() => {
    if (!isElderOrAdmin) return;
    const onCacheUpdate = (ev: Event) => {
      const key = (ev as CustomEvent<{ key?: string }>).detail?.key;
      if (key === 'securityAuditLogs') {
        const next = readOfflineSnapshot<SecurityAuditLog[]>('securityAuditLogs');
        if (next) {
          const overlaid = overlayPendingReplayOps<SecurityAuditLog>('securityAuditLogs', next);
          setAuditLogs(
            [...overlaid].sort((a, b) => getAuditTimestampMs(b) - getAuditTimestampMs(a))
          );
        }
      }
    };
    window.addEventListener('nkanga-offline-cache-updated', onCacheUpdate);
    return () => window.removeEventListener('nkanga-offline-cache-updated', onCacheUpdate);
  }, [isElderOrAdmin]);

  const fetchLatestAuditLogs = async () => {
    setRefreshingAudit(true);
    try {
      const auditSnap = await getDocs(
        query(
          collection(db, 'securityAuditLogs'),
          where('familyId', '==', FAMILY_ID),
          orderBy('createdAt', 'desc'),
          limit(500)
        )
      ).catch(() =>
        getDocs(
          query(
            collection(db, 'securityAuditLogs'),
            where('familyId', '==', FAMILY_ID),
            limit(500)
          )
        )
      );
      const list = auditSnap.docs.map((d) => ({
        id: d.id,
        ...(d.data() as Omit<SecurityAuditLog, 'id'>),
      }));
      mergeAuditLogs(list);
    } catch {
      // Non-blocking: keep local offline snapshot
    } finally {
      setRefreshingAudit(false);
    }
  };

  useEffect(() => {
    if (!isElderOrAdmin) return;
    let cancelled = false;
    async function loadGovernanceData() {
      setLoadingUsers(true);
      try {
        const [usersSnap, auditSnap] = await Promise.all([
          getDocs(collection(db, 'users')),
          getDocs(
            query(
              collection(db, 'securityAuditLogs'),
              where('familyId', '==', FAMILY_ID),
              orderBy('createdAt', 'desc'),
              limit(500)
            )
          ).catch(() =>
            getDocs(
              query(
                collection(db, 'securityAuditLogs'),
                where('familyId', '==', FAMILY_ID),
                limit(500)
              )
            )
          ),
        ]);
        if (!cancelled) {
          setUsersList(usersSnap.docs.slice(0, 150).map((d) => d.data() as UserAccount));
          const list = auditSnap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<SecurityAuditLog, 'id'>),
          }));
          mergeAuditLogs(list);
        }
      } catch (error) {
        console.warn('governance users load warning:', error instanceof Error ? error.message : String(error));
      } finally {
        if (!cancelled) setLoadingUsers(false);
      }
    }
    void loadGovernanceData();
    return () => {
      cancelled = true;
    };
  }, [isElderOrAdmin]);

  const appendAuditLog = async (
    action: string,
    details: string,
    targetId?: string,
    options?: AuditLogOptions
  ) => {
    await recordAuditLog(
      {
        uid: currentUserAccount.uid,
        displayName: currentUserAccount.displayName,
        role: currentUserAccount.role,
      },
      action,
      details,
      targetId,
      options
    );
  };

  const handleExportBackup = async (format: 'excel' | 'json') => {
    if (!isElderOrAdmin) return;
    setExportingBackup(format);
    setBackupError(null);
    setBackupNotice(null);
    try {
      const actor = {
        uid: currentUserAccount.uid,
        displayName: currentUserAccount.displayName,
        role: currentUserAccount.role,
      };
      const result =
        format === 'excel'
          ? await exportSystemBackupExcel(settings, actor)
          : await exportSystemBackupJson(settings, actor);
      setBackupNotice(
        `Cópia de segurança ${format === 'excel' ? 'Excel (.xlsx)' : 'JSON'} exportada (${result.totalRecords} registos): ${result.filename}`
      );
      void fetchLatestAuditLogs();
    } catch (err) {
      setBackupError(
        err instanceof Error ? err.message : 'Erro ao exportar cópia de segurança.'
      );
    } finally {
      setExportingBackup(null);
    }
  };

  const handleSelectBackupRestoreFile = async (file: File) => {
    setBackupError(null);
    setBackupNotice(null);
    try {
      const parsed = await parseBackupFile(file);
      if (parsed.totalRecords === 0) {
        setBackupError('O ficheiro selecionado não contém registos válidos para restaurar.');
        setBackupPreview(null);
        return;
      }
      setBackupPreview(parsed);
    } catch (err) {
      setBackupPreview(null);
      setBackupError(
        err instanceof Error ? err.message : 'Não foi possível ler o ficheiro de backup.'
      );
    }
  };

  const handleConfirmRestoreBackup = async () => {
    if (!isElderOrAdmin || !backupPreview) return;
    setRestoringBackup(true);
    setBackupError(null);
    setBackupNotice(null);
    try {
      const result = await restoreBackupToFirestore(backupPreview, {
        uid: currentUserAccount.uid,
        displayName: currentUserAccount.displayName,
        role: currentUserAccount.role,
      });
      setBackupNotice(
        `Restauração concluída com sucesso! ${result.restoredCount} registos gravados e sincronizados no Firebase.`
      );
      setBackupPreview(null);
      void fetchLatestAuditLogs();
    } catch (err) {
      setBackupError(
        err instanceof Error
          ? err.message
          : 'Erro ao restaurar os dados para o Firebase. Verifique as permissões e ligação.'
      );
    } finally {
      setRestoringBackup(false);
    }
  };

  const sanitizeHeroSlides = (slides: HeroPhotoSlide[]): HeroPhotoSlide[] =>
    slides
      .filter((s) => s && s.imageUrl && s.imageUrl.trim().length > 0)
      .slice(0, 12)
      .map((s, idx) => ({
        id: sanitizeField(s.id || `slide_${Date.now()}_${idx}`, 64) || `slide_${idx}`,
        imageUrl: s.imageUrl.trim().slice(0, 400),
        caption: sanitizeField(s.caption || '', 160),
      }));

  const buildSettingsPayload = (overrides?: {
    hero?: string | null;
    gallery?: HeroPhotoSlide[];
    logo?: string | null;
  }) => {
    const nextGallery =
      overrides && 'gallery' in overrides
        ? sanitizeHeroSlides(overrides.gallery || [])
        : sanitizeHeroSlides(heroGallery);
    const nextHero =
      overrides && 'hero' in overrides
        ? overrides.hero || ''
        : nextGallery[0]?.imageUrl || heroImageUrl.trim();
    const nextLogo =
      overrides && 'logo' in overrides ? overrides.logo || '' : logoImageUrl.trim();
    const parsedRate = Math.min(100, Math.max(0, Number(defaultLoanInterestRate) || 0));
    const roundedRate = Math.round(parsedRate * 100) / 100;
    const interestPayload = isElderOrAdmin
      ? {
          defaultLoanInterestRate: roundedRate,
          defaultLoanInterestPeriod,
        }
      : {
          ...(settings.defaultLoanInterestRate !== undefined
            ? { defaultLoanInterestRate: settings.defaultLoanInterestRate }
            : {}),
          ...(settings.defaultLoanInterestPeriod
            ? { defaultLoanInterestPeriod: settings.defaultLoanInterestPeriod }
            : {}),
        };
    return {
      familyId: FAMILY_ID,
      familyName: sanitizeField(familyName, 80),
      village: sanitizeField(village, 80),
      region: sanitizeField(region, 80),
      country: sanitizeField(country, 80),
      motto: sanitizeField(motto, 240),
      mission: sanitizeField(mission, 500),
      currency,
      ...(nextHero ? { heroImageUrl: nextHero } : {}),
      ...(nextGallery.length > 0 ? { heroGallery: nextGallery } : {}),
      ...(settings.villageImageUrl !== undefined
        ? { villageImageUrl: settings.villageImageUrl }
        : {}),
      ...(Array.isArray(settings.villageGallery)
        ? { villageGallery: settings.villageGallery }
        : {}),
      ...(nextLogo ? { logoImageUrl: nextLogo } : {}),
      ...interestPayload,
      updatedBy: currentUserAccount.uid,
      updatedAt: serverTimestamp(),
    };
  };

  const handleHeroPhotosUpload = async (files: File[]) => {
    if (!isElderOrAdmin || files.length === 0) return;
    if (heroGallery.length >= 12) {
      setActionNotice('A galeria principal permite no máximo 12 fotografias rotativas.');
      return;
    }
    const availableSlots = Math.max(0, 12 - heroGallery.length);
    const selected = files.slice(0, availableSlots);
    for (const f of selected) {
      if (f.size > MAX_IMAGE_UPLOAD_BYTES) {
        setActionNotice(`A fotografia "${f.name}" excede o limite de 15 MB.`);
        return;
      }
    }

    setUploadingHero(true);
    setActionNotice(null);
    try {
      const addedSlides: HeroPhotoSlide[] = [];
      for (const f of selected) {
        const uploaded = await uploadFamilyImage(f, { isPublic: true });
        addedSlides.push({
          id: `hero_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          imageUrl: uploaded.url,
          caption: `Família ${familyName || settings.familyName} — Aldeia ${village || settings.village}`,
        });
      }
      const nextGallery = [...heroGallery, ...addedSlides];
      await setDoc(
        doc(db, 'familySettings', 'main'),
        buildSettingsPayload({
          gallery: nextGallery,
          hero: nextGallery[0]?.imageUrl || '',
        })
      );
      setHeroGallery(nextGallery);
      setHeroImageUrl(nextGallery[0]?.imageUrl || '');
      setActionNotice(
        `${addedSlides.length} ${
          addedSlides.length === 1
            ? 'fotografia adicionada'
            : 'fotografias adicionadas'
        } à galeria principal animada. Pode personalizar a descrição no rodapé de cada foto.`
      );
      await appendAuditLog(
        'UPDATE_HERO_PHOTO',
        `${addedSlides.length} foto(s) adicionada(s) à galeria principal da família.`,
        'main'
      );
    } catch (error) {
      if (error instanceof Error && !error.message.includes('Firestore')) {
        setActionNotice(error.message);
      } else {
        handleFirestoreError(error, OperationType.WRITE, 'familySettings/main');
      }
    } finally {
      setUploadingHero(false);
    }
  };

  const handleSaveHeroGalleryOrderOrCaptions = async (nextGallery: HeroPhotoSlide[]) => {
    if (!isElderOrAdmin) return;
    setUploadingHero(true);
    setActionNotice(null);
    try {
      const cleaned = sanitizeHeroSlides(nextGallery);
      await setDoc(
        doc(db, 'familySettings', 'main'),
        buildSettingsPayload({
          gallery: cleaned,
          hero: cleaned[0]?.imageUrl || null,
        })
      );
      setHeroGallery(cleaned);
      setHeroImageUrl(cleaned[0]?.imageUrl || '');
      setActionNotice('Galeria rotativa da área principal atualizada com sucesso.');
      await appendAuditLog(
        'UPDATE_HERO_PHOTO',
        `Galeria principal atualizada (${cleaned.length} fotografia(s)).`,
        'main'
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'familySettings/main');
    } finally {
      setUploadingHero(false);
    }
  };

  const handleResetHeroPhoto = async () => {
    if (!isElderOrAdmin) return;
    setUploadingHero(true);
    try {
      await setDoc(
        doc(db, 'familySettings', 'main'),
        buildSettingsPayload({ hero: null, gallery: [] })
      );
      setHeroGallery([]);
      setHeroImageUrl('');
      setActionNotice('Galeria principal restaurada para a imagem padrão da família.');
      await appendAuditLog('RESET_HERO_PHOTO', 'Galeria principal restaurada para o padrão.', 'main');
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'familySettings/main');
    } finally {
      setUploadingHero(false);
    }
  };

  const handleLogoUpload = async (file: File) => {
    if (!isElderOrAdmin) return;
    if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
      setActionNotice('O logótipo selecionado excede o limite de 15 MB.');
      return;
    }
    setUploadingLogo(true);
    setActionNotice(null);
    try {
      const uploaded = await uploadFamilyImage(file, { isPublic: true });
      await setDoc(
        doc(db, 'familySettings', 'main'),
        buildSettingsPayload({ logo: uploaded.url })
      );
      setLogoImageUrl(uploaded.url);
      setActionNotice(
        'Logótipo da família atualizado! Será incluído automaticamente em toda a plataforma e em todos os PDFs descarregados.'
      );
      await appendAuditLog('UPDATE_FAMILY_LOGO', 'Logótipo oficial da família atualizado.', 'main');
    } catch (error) {
      if (error instanceof Error && !error.message.includes('Firestore')) {
        setActionNotice(error.message);
      } else {
        handleFirestoreError(error, OperationType.WRITE, 'familySettings/main');
      }
    } finally {
      setUploadingLogo(false);
    }
  };

  const handleResetLogo = async () => {
    if (!isElderOrAdmin) return;
    setUploadingLogo(true);
    try {
      await setDoc(
        doc(db, 'familySettings', 'main'),
        buildSettingsPayload({ logo: null })
      );
      setLogoImageUrl('');
      setActionNotice('Logótipo restaurado para o emblema padrão da Família Ne Nkanga.');
      await appendAuditLog('RESET_FAMILY_LOGO', 'Logótipo restaurado para o padrão.', 'main');
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'familySettings/main');
    } finally {
      setUploadingLogo(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEditFamily) return;
    setSavingSettings(true);
    setSavedNotice(false);
    try {
      await setDoc(doc(db, 'familySettings', 'main'), buildSettingsPayload());
      setSavedNotice(true);
      await appendAuditLog('UPDATE_SETTINGS', 'Identidade e moeda da família atualizadas.', 'main');
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'familySettings/main');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleApproveOrReject = async (
    target: UserAccount,
    nextStatus: 'active' | 'rejected'
  ) => {
    if (!isElderOrAdmin) return;
    setActionNotice(null);
    try {
      const now = serverTimestamp();
      const chosenLineage: LineageType =
        lineageOverrides[target.uid] || target.lineageType || 'familia_materna';
      const chosenCategory = LINEAGE_DEFINITIONS[chosenLineage].profileCategory;

      const batch = writeBatch(db);
      let linkedMemberId = target.linkedMemberId;

      if (
        nextStatus === 'active' &&
        chosenCategory === 'familia' &&
        !linkedMemberId
      ) {
        const rawTargetName = sanitizeField(target.displayName || 'Membro Ne Nkanga', 140);
        const safeTargetName =
          rawTargetName.length >= 3 ? rawTargetName : `${rawTargetName} Ne Nkanga`.slice(0, 140);
        const effectiveBirthDate =
          target.birthDate && target.birthDate.trim().length >= 4
            ? target.birthDate.trim().slice(0, 16)
            : '1980-01-01';
        const identitySignature = await buildIdentitySignature(
          safeTargetName,
          effectiveBirthDate
        );
        const readIdxServer = async (key: string) => {
          const ref = doc(db, 'memberIdentityIndex', key);
          if (navigator.onLine) {
            try {
              return await getDocFromServer(ref);
            } catch {
              return await getDoc(ref);
            }
          }
          return await getDoc(ref);
        };
        const checkMemberDocExists = async (mId?: string) => {
          if (!mId) return false;
          if (members.some((m) => m.id === mId)) return true;
          try {
            const snap = await getDocFromServer(doc(db, 'members', mId));
            return snap.exists();
          } catch {
            return false;
          }
        };

        const existingSigSnap = await readIdxServer(identitySignature);
        const sigMemberId = existingSigSnap.exists()
          ? (existingSigSnap.data().memberId as string | undefined)
          : undefined;
        const sigMemberExists = await checkMemberDocExists(sigMemberId);

        if (sigMemberId && sigMemberExists) {
          linkedMemberId = sigMemberId;
          batch.update(doc(db, 'members', sigMemberId), {
            platformAccessStatus: 'active_user',
            linkedUid: target.uid,
            ...(target.username ? { username: target.username } : {}),
            ...(target.fatherFamilyName
              ? { fatherFamilyName: target.fatherFamilyName }
              : {}),
            ...(target.motherFamilyName
              ? { motherFamilyName: target.motherFamilyName }
              : {}),
            ...(target.photoUrl ? { photoUrl: target.photoUrl.slice(0, 400) } : {}),
            updatedAt: now,
          });
        } else {
          const docHash = target.documentNumber
            ? await buildDocumentHash(target.documentNumber)
            : '';
          const existingDocSnap = docHash ? await readIdxServer(docHash) : null;
          const docMemberId = existingDocSnap?.exists()
            ? (existingDocSnap.data().memberId as string | undefined)
            : undefined;
          const docMemberExists = await checkMemberDocExists(docMemberId);

          if (docMemberId && docMemberExists) {
            linkedMemberId = docMemberId;
            batch.update(doc(db, 'members', docMemberId), {
              platformAccessStatus: 'active_user',
              linkedUid: target.uid,
              ...(target.username ? { username: target.username } : {}),
              ...(target.fatherFamilyName
                ? { fatherFamilyName: target.fatherFamilyName }
                : {}),
              ...(target.motherFamilyName
                ? { motherFamilyName: target.motherFamilyName }
                : {}),
              ...(target.photoUrl ? { photoUrl: target.photoUrl.slice(0, 400) } : {}),
              updatedAt: now,
            });
          } else {
            const memberId = `mem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
            const memberCode = `NNK-${String(totalMembersFallback + 1).padStart(3, '0')}`;
            const rawCountry = sanitizeField(target.country || 'Angola', 80);
            const cleanCountry = rawCountry.length >= 2 ? rawCountry : 'Angola';
            const residesInAngola = cleanCountry.trim().toLowerCase() === 'angola';
            const rawCity = sanitizeField(target.provinceOrCity || target.village || 'Tanga', 100);
            const cleanCity = rawCity.length >= 2 ? rawCity : 'Tanga';
            const rawVillage = sanitizeField(target.village || settings.village || 'Tanga', 80);
            const cleanVillage = rawVillage.length >= 2 ? rawVillage : 'Tanga';
            const rawFamily = sanitizeField(target.familyName || settings.familyName || 'Ne Nkanga', 80);
            const cleanFamily = rawFamily.length >= 2 ? rawFamily : 'Ne Nkanga';

            const createdAdminLockIds: string[] = [];
            await setDoc(doc(db, 'memberIdentityIndex', identitySignature), {
              familyId: FAMILY_ID,
              indexType: 'signature',
              memberId,
              fullName: safeTargetName,
              country: cleanCountry,
              provinceOrCity: cleanCity,
              createdBy: currentUserAccount.uid,
              createdAt: serverTimestamp(),
            });
            createdAdminLockIds.push(identitySignature);

            if (docHash) {
              await setDoc(doc(db, 'memberIdentityIndex', docHash), {
                familyId: FAMILY_ID,
                indexType: 'document',
                memberId,
                fullName: safeTargetName,
                country: cleanCountry,
                provinceOrCity: cleanCity,
                createdBy: currentUserAccount.uid,
                createdAt: serverTimestamp(),
              });
              createdAdminLockIds.push(docHash);
            }

            batch.set(doc(db, 'members', memberId), {
              familyId: FAMILY_ID,
              memberCode,
              fullName: safeTargetName,
              normalizedName: normalizeText(safeTargetName),
              ...(target.username ? { username: target.username } : {}),
              familyName: cleanFamily,
              ...(target.fatherFamilyName
                ? { fatherFamilyName: target.fatherFamilyName }
                : {}),
              ...(target.motherFamilyName
                ? { motherFamilyName: target.motherFamilyName }
                : {}),
              lineageType: chosenLineage,
              gender: target.gender || 'M',
              birthDate: effectiveBirthDate,
              vitalStatus: 'alive',
              platformAccessStatus: 'active_user',
              linkedUid: target.uid,
              generation: chosenLineage === 'neto_geracao' ? 3 : 2,
              branchName: `Ramo Aldeia ${cleanVillage}`.slice(0, 100),
              ...(target.fatherName ? { fatherName: target.fatherName } : {}),
              ...(target.motherName ? { motherName: target.motherName } : {}),
              ...(target.fatherVillage ? { fatherVillage: target.fatherVillage } : {}),
              ...(target.motherVillage ? { motherVillage: target.motherVillage } : {}),
              residesInAngola,
              country: cleanCountry,
              provinceOrCity: cleanCity,
              originVillage: cleanVillage,
              ...(target.photoUrl ? { photoUrl: target.photoUrl.slice(0, 400) } : {}),
              ...(docHash ? { documentHash: docHash } : {}),
              identitySignature,
              approvedForOfficialDoc: true,
              createdBy: currentUserAccount.uid,
              createdAt: now,
              updatedAt: now,
            });

            batch.set(doc(db, 'memberContacts', memberId), {
              familyId: FAMILY_ID,
              memberId,
              ownerUid: target.uid,
              documentType: target.documentType || 'BI',
              ...(target.documentNumber ? { documentNumber: target.documentNumber } : {}),
              ...(target.phone ? { phone: target.phone } : {}),
              ...(target.email ? { email: target.email } : {}),
              ...(target.address ? { address: target.address } : {}),
              updatedAt: now,
            });

            linkedMemberId = memberId;

            batch.update(doc(db, 'users', target.uid), {
              status: nextStatus,
              lineageType: chosenLineage,
              profileCategory: chosenCategory,
              approvedBy: currentUserAccount.uid,
              ...(linkedMemberId ? { linkedMemberId } : {}),
              updatedAt: now,
            });

            if (nextStatus === 'active') {
              batch.set(doc(db, 'memberDirectory', target.uid), {
                uid: target.uid,
                familyId: FAMILY_ID,
                displayName: target.displayName,
                ...(target.username ? { username: target.username } : {}),
                role: target.role,
                profileCategory: chosenCategory,
                lineageType: chosenLineage,
                ...(target.familyName ? { familyName: target.familyName } : {}),
                village: target.village,
                ...(target.country ? { country: target.country } : {}),
                ...(target.provinceOrCity ? { provinceOrCity: target.provinceOrCity } : {}),
                ...(target.photoUrl ? { photoUrl: target.photoUrl } : {}),
                status: 'active',
                isOnline: false,
                updatedAt: now,
              });
            }

            try {
              await batch.commit();
            } catch (err) {
              await Promise.allSettled(
                createdAdminLockIds.map((lId) => deleteDoc(doc(db, 'memberIdentityIndex', lId)))
              );
              throw err;
            }
            setUsersList((prev) =>
              prev.map((u) =>
                u.uid === target.uid
                  ? {
                      ...u,
                      status: nextStatus,
                      lineageType: chosenLineage,
                      profileCategory: chosenCategory,
                      approvedBy: currentUserAccount.uid,
                      ...(linkedMemberId ? { linkedMemberId } : {}),
                    }
                  : u
              )
            );
            await appendAuditLog(
              'APPROVE_MEMBER',
              `Aprovado: ${target.displayName} (${getLineageShortLabel(
                chosenLineage,
                chosenCategory
              )})`,
              target.uid
            );
            setActionNotice(`Conta de ${target.displayName} aprovada e integrada na plataforma.`);
            return;
          }
        }
      }

      batch.update(doc(db, 'users', target.uid), {
        status: nextStatus,
        lineageType: chosenLineage,
        profileCategory: chosenCategory,
        approvedBy: currentUserAccount.uid,
        ...(linkedMemberId ? { linkedMemberId } : {}),
        updatedAt: now,
      });

      if (nextStatus === 'active') {
        batch.set(doc(db, 'memberDirectory', target.uid), {
          uid: target.uid,
          familyId: FAMILY_ID,
          displayName: target.displayName,
          ...(target.username ? { username: target.username } : {}),
          role: target.role,
          profileCategory: chosenCategory,
          lineageType: chosenLineage,
          ...(target.familyName ? { familyName: target.familyName } : {}),
          village: target.village,
          ...(target.country ? { country: target.country } : {}),
          ...(target.provinceOrCity ? { provinceOrCity: target.provinceOrCity } : {}),
          ...(target.photoUrl ? { photoUrl: target.photoUrl } : {}),
          status: 'active',
          isOnline: false,
          updatedAt: now,
        });
      }

      await batch.commit();
      setUsersList((prev) =>
        prev.map((u) =>
          u.uid === target.uid
            ? {
                ...u,
                status: nextStatus,
                lineageType: chosenLineage,
                profileCategory: chosenCategory,
                approvedBy: currentUserAccount.uid,
                ...(linkedMemberId ? { linkedMemberId } : {}),
              }
            : u
        )
      );

      await appendAuditLog(
        nextStatus === 'active' ? 'APPROVE_MEMBER' : 'REJECT_MEMBER',
        `${nextStatus === 'active' ? 'Aprovado' : 'Recusado'}: ${target.displayName} (${getLineageShortLabel(
          chosenLineage,
          chosenCategory
        )})`,
        target.uid
      );
      setActionNotice(
        nextStatus === 'active'
          ? `Conta de ${target.displayName} aprovada e integrada na plataforma.`
          : `Pedido de ${target.displayName} recusado.`
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `users/${target.uid}`);
    }
  };

  const handleRoleChange = async (target: UserAccount, newRole: UserRole) => {
    if (!isElderOrAdmin) return;
    if (target.uid === currentUserAccount.uid) return;
    if (!isSuperAdmin) {
      if (target.role === 'super_admin' || target.status !== 'active') return;
      if (newRole !== 'elder' && newRole !== 'member' && newRole !== target.role) return;
    }
    try {
      const now = serverTimestamp();
      const batch = writeBatch(db);
      batch.update(doc(db, 'users', target.uid), {
        role: newRole,
        updatedAt: now,
      });
      if (target.status === 'active') {
        batch.set(
          doc(db, 'memberDirectory', target.uid),
          {
            uid: target.uid,
            familyId: FAMILY_ID,
            displayName: target.displayName,
            ...(target.username ? { username: target.username } : {}),
            role: newRole,
            profileCategory: target.profileCategory || 'familia',
            lineageType: target.lineageType || 'familia_materna',
            ...(target.familyName ? { familyName: target.familyName } : {}),
            village: target.village,
            ...(target.country ? { country: target.country } : {}),
            ...(target.provinceOrCity ? { provinceOrCity: target.provinceOrCity } : {}),
            ...(target.photoUrl ? { photoUrl: target.photoUrl } : {}),
            status: 'active',
            updatedAt: now,
          },
          { merge: true }
        );
      }
      await batch.commit();

      if (newRole === 'super_admin') {
        await setDoc(doc(db, 'admins', target.uid), {
          uid: target.uid,
          email: target.email,
          grantedBy: currentUserAccount.uid,
          createdAt: serverTimestamp(),
        });
      } else {
        await deleteDoc(doc(db, 'admins', target.uid)).catch(() => undefined);
      }

      const targetHasLiveMember = Boolean(
        (target.linkedMemberId && members.some((m) => m.id === target.linkedMemberId)) ||
          members.some((m) => m.linkedUid === target.uid)
      );
      if (
        target.status === 'active' &&
        !targetHasLiveMember &&
        (newRole === 'super_admin' || newRole === 'elder')
      ) {
        const linkedId = await import('../lib/memberProvisioning').then((mod) =>
          mod.ensureLinkedFamilyMemberForUser(
            { ...target, role: newRole },
            members,
            settings,
            currentUserAccount.uid
          )
        );
        if (linkedId) {
          target.linkedMemberId = linkedId;
        }
      }

      setUsersList((prev) =>
        prev.map((u) => (u.uid === target.uid ? { ...u, role: newRole, ...(target.linkedMemberId ? { linkedMemberId: target.linkedMemberId } : {}) } : u))
      );
      await appendAuditLog(
        'CHANGE_ROLE',
        `Cargo de ${target.displayName} alterado para ${ROLE_LABELS[newRole]}.`,
        target.uid
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `users/${target.uid}`);
    }
  };

  const handleStatusChange = async (target: UserAccount, newStatus: AccountStatus) => {
    if (!isElderOrAdmin) return;
    if (target.uid === currentUserAccount.uid) return;
    if (!isSuperAdmin && target.role === 'super_admin') return;
    try {
      const now = serverTimestamp();
      const batch = writeBatch(db);
      batch.update(doc(db, 'users', target.uid), {
        status: newStatus,
        approvedBy: currentUserAccount.uid,
        updatedAt: now,
      });
      if (newStatus === 'active' || newStatus === 'suspended') {
        batch.set(
          doc(db, 'memberDirectory', target.uid),
          {
            uid: target.uid,
            familyId: FAMILY_ID,
            displayName: target.displayName,
            ...(target.username ? { username: target.username } : {}),
            role: target.role,
            profileCategory: target.profileCategory || 'familia',
            lineageType: target.lineageType || 'familia_materna',
            ...(target.familyName ? { familyName: target.familyName } : {}),
            village: target.village,
            ...(target.country ? { country: target.country } : {}),
            ...(target.provinceOrCity ? { provinceOrCity: target.provinceOrCity } : {}),
            ...(target.photoUrl ? { photoUrl: target.photoUrl } : {}),
            status: newStatus,
            ...(newStatus === 'suspended' ? { isOnline: false } : {}),
            updatedAt: now,
          },
          { merge: true }
        );
      }
      await batch.commit();
      setUsersList((prev) =>
        prev.map((u) => (u.uid === target.uid ? { ...u, status: newStatus } : u))
      );
      setActionNotice(
        newStatus === 'suspended'
          ? `Conta de ${target.displayName} suspensa.`
          : `Estado da conta de ${target.displayName} atualizado para ${newStatus}.`
      );
      await appendAuditLog(
        'CHANGE_STATUS',
        `Estado de ${target.displayName} alterado para ${newStatus}.`,
        target.uid
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `users/${target.uid}`);
    }
  };

  const handleDeleteAccount = async (target: UserAccount) => {
    if (!isElderOrAdmin) return;
    if (target.uid === currentUserAccount.uid) return;
    if (!isSuperAdmin && target.role === 'super_admin') return;
    setDeletingUid(target.uid);
    setActionNotice(null);
    try {
      await deleteDoc(doc(db, 'users', target.uid));
      await deleteDoc(doc(db, 'memberDirectory', target.uid)).catch(() => undefined);
      if (isSuperAdmin && target.role === 'super_admin') {
        await deleteDoc(doc(db, 'admins', target.uid)).catch(() => undefined);
      }
      if (target.username) {
        await deleteDoc(doc(db, 'usernameIndex', target.username.toLowerCase())).catch(
          () => undefined
        );
      }
      setUsersList((prev) => prev.filter((u) => u.uid !== target.uid));
      setConfirmDeleteUid(null);
      setActionNotice(`Conta de "${target.displayName}" eliminada da plataforma.`);
      await appendAuditLog(
        'DELETE_ACCOUNT',
        `Conta de ${target.displayName} (${target.email}) eliminada.`,
        target.uid
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `users/${target.uid}`);
    } finally {
      setDeletingUid(null);
    }
  };

  const handleSendAdminPasswordReset = async (req: PasswordSupportRequest) => {
    if (!isSuperAdmin || resolvingReqId) return;
    setResolvingReqId(req.id);
    setActionNotice(null);
    try {
      await sendPasswordResetEmail(auth, req.requesterEmail);
      await updateDoc(doc(db, 'passwordSupportRequests', req.id), {
        status: 'resolved',
        resolvedByUid: currentUserAccount.uid,
        resolvedByName: currentUserAccount.displayName,
        adminNote: `Link oficial de redefinição enviado para ${req.requesterEmail}.`,
        updatedAt: serverTimestamp(),
      });
      setActionNotice(
        `Link de redefinição de palavra-passe enviado para ${req.requesterEmail} (${req.requesterName}).`
      );
      await appendAuditLog(
        'PASSWORD_RESET_SENT',
        `Link de troca de senha enviado para ${req.requesterName} (${req.requesterEmail}).`,
        req.requesterUid
      );
    } catch (error) {
      setActionNotice(
        error instanceof Error
          ? `Não foi possível enviar o e-mail de redefinição: ${error.message}`
          : 'Erro ao enviar o e-mail de redefinição.'
      );
    } finally {
      setResolvingReqId(null);
    }
  };

  const handleResolvePasswordRequestOnly = async (req: PasswordSupportRequest) => {
    if (!isSuperAdmin || resolvingReqId) return;
    setResolvingReqId(req.id);
    try {
      await updateDoc(doc(db, 'passwordSupportRequests', req.id), {
        status: 'resolved',
        resolvedByUid: currentUserAccount.uid,
        resolvedByName: currentUserAccount.displayName,
        adminNote: 'Pedido analisado e tratado pelo Administrador Geral.',
        updatedAt: serverTimestamp(),
      });
      setActionNotice(`Pedido de ${req.requesterName} marcado como resolvido.`);
      await appendAuditLog(
        'RESOLVE_PASSWORD_REQUEST',
        `Pedido de apoio de palavra-passe de ${req.requesterName} (${req.requesterEmail}) marcado como resolvido.`,
        req.requesterUid || req.id
      );
    } catch (error) {
      handleFirestoreError(
        error,
        OperationType.UPDATE,
        `passwordSupportRequests/${req.id}`
      );
    } finally {
      setResolvingReqId(null);
    }
  };

  const handleUserLineageUpdate = async (target: UserAccount, newLineage: LineageType) => {
    if (!isElderOrAdmin) return;
    try {
      const newCat = LINEAGE_DEFINITIONS[newLineage].profileCategory;
      const now = serverTimestamp();
      const batch = writeBatch(db);
      batch.update(doc(db, 'users', target.uid), {
        lineageType: newLineage,
        profileCategory: newCat,
        updatedAt: now,
      });
      if (target.status === 'active') {
        batch.set(
          doc(db, 'memberDirectory', target.uid),
          {
            uid: target.uid,
            familyId: FAMILY_ID,
            displayName: target.displayName,
            ...(target.username ? { username: target.username } : {}),
            role: target.role,
            profileCategory: newCat,
            lineageType: newLineage,
            ...(target.familyName ? { familyName: target.familyName } : {}),
            village: target.village || 'Tanga',
            ...(target.country ? { country: target.country } : {}),
            ...(target.provinceOrCity ? { provinceOrCity: target.provinceOrCity } : {}),
            ...(target.photoUrl ? { photoUrl: target.photoUrl } : {}),
            status: 'active',
            updatedAt: now,
          },
          { merge: true }
        );
      }
      await batch.commit();
      setUsersList((prev) =>
        prev.map((u) =>
          u.uid === target.uid
            ? { ...u, lineageType: newLineage, profileCategory: newCat }
            : u
        )
      );
      await appendAuditLog(
        'UPDATE_LINEAGE',
        `Linhagem de ${target.displayName} atualizada para ${getLineageShortLabel(newLineage)}.`,
        target.uid
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `users/${target.uid}`);
    }
  };

  const handleFileRequestDecision = async (
    req: FileDownloadRequest,
    decision: 'approved' | 'rejected' | 'revoked',
    daysValid = 1
  ) => {
    if (!isElderOrAdmin) return;
    try {
      const expiresAtMs =
        decision === 'approved' ? Date.now() + daysValid * 24 * 60 * 60 * 1000 : undefined;
      await setDoc(
        doc(db, 'fileDownloadRequests', req.id),
        {
          status: decision,
          approvedByUid: currentUserAccount.uid,
          approvedByName: currentUserAccount.displayName,
          ...(expiresAtMs ? { expiresAtMs } : {}),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      );
      await appendAuditLog(
        `FILE_${decision.toUpperCase()}`,
        `Pedido de ficheiro (${req.reason}) de ${req.requesterName}: ${decision}`,
        req.id
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `fileDownloadRequests/${req.id}`);
    }
  };

  const pendingUsers = usersList.filter((u) => u.status === 'pending');
  const pendingFileRequests = fileRequests.filter((r) => r.status === 'pending');
  const pendingPasswordRequests = passwordRequests.filter((r) => r.status === 'pending');
  const eldersCount = usersList.filter((u) => u.role === 'elder' && u.status === 'active').length;

  // Demographic & Account Statistics with Visual Chart Breakdown
  const demographics = useMemo(() => {
    const livingMembers = members.filter((m) => m.vitalStatus === 'alive');
    const deceasedMembers = members.filter((m) => m.vitalStatus === 'deceased');
    const activeAccounts = usersList.filter((u) => u.status === 'active');
    const suspendedAccounts = usersList.filter((u) => u.status === 'suspended');

    let children = 0;
    let adolescents = 0;
    let adults = 0;
    let ageUnknown = 0;

    for (const m of members) {
      if (m.vitalStatus === 'deceased') continue;
      const age = computeAgeYears(m.birthDate);
      if (age === null) {
        ageUnknown += 1;
      } else if (age < 12) {
        children += 1;
      } else if (age < 18) {
        adolescents += 1;
      } else {
        adults += 1;
      }
    }

    const maleCount = members.filter((m) => m.gender === 'M').length;
    const femaleCount = members.filter((m) => m.gender === 'F').length;
    const angolaCount = members.filter((m) => m.residesInAngola).length;
    const diasporaCount = members.length - angolaCount;

    return {
      totalMembers: members.length,
      livingCount: livingMembers.length,
      deceasedCount: deceasedMembers.length,
      activeAccountsCount: activeAccounts.length,
      suspendedAccountsCount: suspendedAccounts.length,
      children,
      adolescents,
      adults,
      ageUnknown,
      maleCount,
      femaleCount,
      angolaCount,
      diasporaCount,
    };
  }, [members, usersList]);

  const auditActionTypes = useMemo(
    () =>
      Array.from(new Set(auditLogs.map((l) => l.action).filter(Boolean))).sort((a, b) =>
        a.localeCompare(b)
      ),
    [auditLogs]
  );

  const auditStats = useMemo(() => {
    let criticalCount = 0;
    let warningCount = 0;
    let offlineCount = 0;
    const actors = new Set<string>();
    for (const log of auditLogs) {
      const sev = log.severity || inferAuditSeverity(log.action);
      if (sev === 'critical') criticalCount += 1;
      else if (sev === 'warning') warningCount += 1;
      if (log.connectivity === 'offline') offlineCount += 1;
      if (log.actorUid) actors.add(log.actorUid);
    }
    return {
      total: auditLogs.length,
      criticalCount,
      warningCount,
      offlineCount,
      uniqueActors: actors.size,
    };
  }, [auditLogs]);

  const filteredAuditLogs = useMemo(() => {
    const q = normalizeText(auditSearch);
    const fromMs = auditDateFrom ? new Date(`${auditDateFrom}T00:00:00`).getTime() : 0;
    const toMs = auditDateTo ? new Date(`${auditDateTo}T23:59:59`).getTime() : 0;
    return auditLogs.filter((l) => {
      const cat = l.category || inferAuditCategory(l.action);
      const sev = l.severity || inferAuditSeverity(l.action);
      const conn = l.connectivity || 'online';
      if (auditActionFilter !== 'all' && l.action !== auditActionFilter) return false;
      if (auditRoleFilter !== 'all' && l.actorRole !== auditRoleFilter) return false;
      if (auditCategoryFilter !== 'all' && cat !== auditCategoryFilter) return false;
      if (auditSeverityFilter !== 'all' && sev !== auditSeverityFilter) return false;
      if (auditConnectivityFilter !== 'all' && conn !== auditConnectivityFilter) return false;
      if (fromMs || toMs) {
        const ms = getAuditTimestampMs(l);
        if (fromMs && (!ms || ms < fromMs)) return false;
        if (toMs && (!ms || ms > toMs)) return false;
      }
      if (!q) return true;
      const metaText = l.metadata ? Object.entries(l.metadata).map(([k, v]) => `${k} ${v}`).join(' ') : '';
      const hay = normalizeText(
        `${l.id} ${l.action} ${cat} ${sev} ${l.details} ${l.actorName} ${l.actorRole} ${l.actorUid} ${l.targetName || ''} ${l.targetType || ''} ${l.targetId || ''} ${l.clientInfo || ''} ${metaText}`
      );
      return hay.includes(q);
    });
  }, [
    auditLogs,
    auditSearch,
    auditActionFilter,
    auditRoleFilter,
    auditCategoryFilter,
    auditSeverityFilter,
    auditConnectivityFilter,
    auditDateFrom,
    auditDateTo,
  ]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-[#0A2E6E]">
          Administração, Mais Velhos & Segurança
        </h1>
        <p className="text-sm text-slate-600 mt-1">
          Aprovação de novos cadastros, classificação familiar, liberação de ficheiros e auditoria de segurança.
        </p>
      </div>

      {actionNotice && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{actionNotice}</span>
        </div>
      )}

      {/* Current User Permissions Summary */}
      <div className="bg-white border border-[#DCE6F5] rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3.5">
          <div className="w-12 h-12 rounded-full bg-[#DCEEFF] border-2 border-[#F4B400] text-[#0A2E6E] flex items-center justify-center overflow-hidden shrink-0">
            {currentUserAccount.photoUrl ? (
              <FamilyImage
                src={currentUserAccount.photoUrl}
                alt={currentUserAccount.displayName}
                className="w-full h-full object-cover"
              />
            ) : (
              <Shield className="w-5 h-5" />
            )}
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-[#0A2E6E]">
                {currentUserAccount.displayName}
              </h2>
              {currentUserAccount.username && (
                <span className="text-xs font-mono font-semibold text-[#155EEF]">
                  @{currentUserAccount.username}
                </span>
              )}
              <span
                className={`px-2 py-0.5 rounded text-[11px] font-bold ${getLineageBadgeClasses(
                  currentUserAccount.lineageType
                )}`}
              >
                {getLineageShortLabel(
                  currentUserAccount.lineageType,
                  currentUserAccount.profileCategory
                )}
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              {ROLE_LABELS[currentUserAccount.role]} · {currentUserAccount.email}
            </p>
          </div>
        </div>
        <div className="text-xs text-slate-600 max-w-md">
          {currentUserAccount.role === 'super_admin' &&
            'Administrador do sistema: aprova cadastros, indica os Mais Velhos da Família, libera downloads e audita acessos.'}
          {currentUserAccount.role === 'elder' &&
            'Mais Velho da Família: aprova cadastros pendentes, valida linhagem, libera ficheiros protegidos e modera a página principal.'}
          {currentUserAccount.role === 'treasurer' &&
            'Tesoureiro(a): gere contribuições, despesas e empresas familiares.'}
          {currentUserAccount.role === 'secretary' &&
            'Secretário(a): gere membros, atas e eventos familiares.'}
          {currentUserAccount.role === 'member' &&
            'Conta aprovada na plataforma da Família Ne Nkanga.'}
        </div>
      </div>

      {/* Governance Metrics Strip & Demographic Charts for Elders & Admins */}
      {isElderOrAdmin && (
        <div className="space-y-4">
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-[#DCE6F5] rounded-xl p-4">
              <p className="text-xs text-slate-500">Cadastros Pendentes</p>
              <p className="text-2xl font-bold text-[#0A2E6E] mt-1 tabular-nums">
                {pendingUsers.length}
              </p>
            </div>
            <div className="bg-white border border-[#DCE6F5] rounded-xl p-4">
              <p className="text-xs text-slate-500">Pedidos de Ficheiro</p>
              <p className="text-2xl font-bold text-[#0A2E6E] mt-1 tabular-nums">
                {pendingFileRequests.length}
              </p>
            </div>
            <div className="bg-white border border-[#DCE6F5] rounded-xl p-4">
              <p className="text-xs text-slate-500">Mais Velhos Designados</p>
              <p className="text-2xl font-bold text-[#0A2E6E] mt-1 tabular-nums">
                {eldersCount}
              </p>
            </div>
            <div className="bg-white border border-[#DCE6F5] rounded-xl p-4">
              <p className="text-xs text-slate-500">Contas Ativas</p>
              <p className="text-2xl font-bold text-[#0A2E6E] mt-1 tabular-nums">
                {demographics.activeAccountsCount}
              </p>
            </div>
          </div>

          {/* Comprehensive Demographic Statistics & Visual Charts */}
          <div className="bg-white border border-[#DCE6F5] rounded-2xl p-5 sm:p-6 space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <BarChart3 className="w-5 h-5 text-[#155EEF]" />
                <h2 className="text-base font-bold text-[#0A2E6E]">
                  Estatísticas & Gráficos da Família
                </h2>
              </div>
              <span className="text-xs text-slate-500 tabular-nums">
                Total de {demographics.totalMembers} membros registados · {demographics.angolaCount} Angola · {demographics.diasporaCount} Diáspora
              </span>
            </div>

            {/* Key Demographic Figures */}
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3 text-center">
              <div className="p-3 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5]">
                <p className="text-[11px] text-slate-600">Vivos</p>
                <p className="text-lg font-extrabold text-emerald-700 tabular-nums mt-0.5">
                  {demographics.livingCount}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5]">
                <p className="text-[11px] text-slate-600">Ativos (Conta)</p>
                <p className="text-lg font-extrabold text-[#155EEF] tabular-nums mt-0.5">
                  {demographics.activeAccountsCount}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5]">
                <p className="text-[11px] text-slate-600">Falecidos</p>
                <p className="text-lg font-extrabold text-slate-700 tabular-nums mt-0.5">
                  {demographics.deceasedCount}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-[#FFF8E6] border border-[#F4B400]/40">
                <p className="text-[11px] text-slate-600">Crianças (&lt;12)</p>
                <p className="text-lg font-extrabold text-[#0A2E6E] tabular-nums mt-0.5">
                  {demographics.children}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-[#FFF8E6] border border-[#F4B400]/40">
                <p className="text-[11px] text-slate-600">Adolescentes (12–17)</p>
                <p className="text-lg font-extrabold text-[#0A2E6E] tabular-nums mt-0.5">
                  {demographics.adolescents}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-[#FFF8E6] border border-[#F4B400]/40">
                <p className="text-[11px] text-slate-600">Adultos (18+)</p>
                <p className="text-lg font-extrabold text-[#0A2E6E] tabular-nums mt-0.5">
                  {demographics.adults}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-blue-50 border border-blue-200">
                <p className="text-[11px] text-slate-600">Masculino</p>
                <p className="text-lg font-extrabold text-[#155EEF] tabular-nums mt-0.5">
                  {demographics.maleCount}
                </p>
              </div>
              <div className="p-3 rounded-xl bg-rose-50 border border-rose-200">
                <p className="text-[11px] text-slate-600">Feminino</p>
                <p className="text-lg font-extrabold text-rose-700 tabular-nums mt-0.5">
                  {demographics.femaleCount}
                </p>
              </div>
            </div>

            {/* Visual Charts Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 pt-1">
              {/* Chart 1: Estado Vital & Contas */}
              <div className="p-4 rounded-xl border border-[#DCE6F5] bg-[#FAFCFF] space-y-3">
                <h3 className="text-xs font-bold text-[#0A2E6E]">
                  Estado Vital & Contas na Plataforma
                </h3>
                {[
                  {
                    label: 'Membros Vivos',
                    value: demographics.livingCount,
                    total: Math.max(1, demographics.totalMembers),
                    barClass: 'bg-emerald-500',
                  },
                  {
                    label: 'Contas Digitais Ativas',
                    value: demographics.activeAccountsCount,
                    total: Math.max(1, usersList.length || 1),
                    barClass: 'bg-[#155EEF]',
                  },
                  {
                    label: 'Membros Falecidos (Em Memória)',
                    value: demographics.deceasedCount,
                    total: Math.max(1, demographics.totalMembers),
                    barClass: 'bg-slate-500',
                  },
                ].map((item) => {
                  const pct = Math.round((item.value / item.total) * 100);
                  return (
                    <div key={item.label} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-700 font-medium">{item.label}</span>
                        <span className="font-bold text-[#0A2E6E] tabular-nums">
                          {item.value} ({pct}%)
                        </span>
                      </div>
                      <div className="h-2.5 w-full bg-slate-200/80 rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${item.barClass}`}
                          style={{ width: `${Math.min(100, pct)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Chart 2: Faixas Etárias (Vivos) */}
              <div className="p-4 rounded-xl border border-[#DCE6F5] bg-[#FAFCFF] space-y-3">
                <h3 className="text-xs font-bold text-[#0A2E6E]">
                  Distribuição Etária (Membros Vivos)
                </h3>
                {[
                  {
                    label: 'Crianças (0–11 anos)',
                    value: demographics.children,
                    barClass: 'bg-[#F4B400]',
                  },
                  {
                    label: 'Adolescentes (12–17 anos)',
                    value: demographics.adolescents,
                    barClass: 'bg-amber-500',
                  },
                  {
                    label: 'Adultos (18+ anos)',
                    value: demographics.adults,
                    barClass: 'bg-[#0A2E6E]',
                  },
                  ...(demographics.ageUnknown > 0
                    ? [
                        {
                          label: 'Idade não informada',
                          value: demographics.ageUnknown,
                          barClass: 'bg-slate-400',
                        },
                      ]
                    : []),
                ].map((item) => {
                  const base = Math.max(1, demographics.livingCount);
                  const pct = Math.round((item.value / base) * 100);
                  return (
                    <div key={item.label} className="space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-slate-700 font-medium">{item.label}</span>
                        <span className="font-bold text-[#0A2E6E] tabular-nums">
                          {item.value} ({pct}%)
                        </span>
                      </div>
                      <div className="h-2.5 w-full bg-slate-200/80 rounded-full overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${item.barClass}`}
                          style={{ width: `${Math.min(100, pct)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Chart 3: Proporção Masculino vs Feminino (SVG Ring Chart) */}
              <div className="p-4 rounded-xl border border-[#DCE6F5] bg-[#FAFCFF] flex flex-col justify-between gap-3">
                <h3 className="text-xs font-bold text-[#0A2E6E]">
                  Composição por Género
                </h3>
                {(() => {
                  const totalGender = Math.max(1, demographics.maleCount + demographics.femaleCount);
                  const malePct = Math.round((demographics.maleCount / totalGender) * 100);
                  const femalePct =
                    demographics.maleCount + demographics.femaleCount > 0 ? 100 - malePct : 0;
                  const radius = 36;
                  const circ = 2 * Math.PI * radius;
                  const maleDash = (malePct / 100) * circ;
                  return (
                    <div className="flex items-center gap-4">
                      <svg
                        viewBox="0 0 96 96"
                        className="w-24 h-24 shrink-0"
                        aria-label="Gráfico de composição por género"
                      >
                        <circle
                          cx="48"
                          cy="48"
                          r={radius}
                          fill="none"
                          stroke="#E11D48"
                          strokeWidth="12"
                          strokeOpacity={
                            demographics.maleCount + demographics.femaleCount === 0 ? 0.2 : 0.85
                          }
                        />
                        <circle
                          cx="48"
                          cy="48"
                          r={radius}
                          fill="none"
                          stroke="#155EEF"
                          strokeWidth="12"
                          strokeDasharray={`${maleDash} ${circ}`}
                          transform="rotate(-90 48 48)"
                        />
                        <text
                          x="48"
                          y="52"
                          textAnchor="middle"
                          className="fill-[#0A2E6E] text-sm font-extrabold"
                        >
                          {demographics.totalMembers}
                        </text>
                      </svg>
                      <div className="space-y-2 text-xs flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 text-slate-700 font-medium">
                            <span className="w-2.5 h-2.5 rounded-full bg-[#155EEF] shrink-0" />
                            Masculino
                          </span>
                          <span className="font-bold text-[#0A2E6E] tabular-nums">
                            {demographics.maleCount} ({malePct}%)
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 text-slate-700 font-medium">
                            <span className="w-2.5 h-2.5 rounded-full bg-rose-600 shrink-0" />
                            Feminino
                          </span>
                          <span className="font-bold text-[#0A2E6E] tabular-nums">
                            {demographics.femaleCount} ({femalePct}%)
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })()}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Pending Member Approvals Queue (Super Admin & Elders) */}
      {isElderOrAdmin && (
        <div className="bg-white border border-[#DCE6F5] rounded-2xl overflow-hidden">
          <div className="px-5 py-4 bg-[#FFF8E6] border-b border-[#F4B400]/40 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <UserCheck className="w-5 h-5 text-[#0A2E6E]" />
              <h2 className="text-sm font-bold text-[#0A2E6E]">
                Cadastros Pendentes de Aprovação ({pendingUsers.length})
              </h2>
            </div>
            <span className="text-xs text-slate-600">
              Verificação completa antes da entrada
            </span>
          </div>

          {loadingUsers ? (
            <div className="p-6 text-sm text-slate-500">A verificar pedidos...</div>
          ) : pendingUsers.length === 0 ? (
            <div className="p-6 text-sm text-slate-500">
              Não existem novos cadastros a aguardar aprovação neste momento.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {pendingUsers.map((u) => {
                const selectedLineage =
                  lineageOverrides[u.uid] || u.lineageType || 'familia_materna';
                return (
                  <div
                    key={u.uid}
                    className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                  >
                    <div className="flex items-start gap-3.5 min-w-0">
                      <div className="w-14 h-14 rounded-full bg-[#DCEEFF] border-2 border-[#155EEF] text-[#0A2E6E] font-bold text-sm flex items-center justify-center overflow-hidden shrink-0">
                        {u.photoUrl ? (
                          <FamilyImage
                            src={u.photoUrl}
                            alt={u.displayName}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          u.displayName.slice(0, 2).toUpperCase()
                        )}
                      </div>
                      <div className="space-y-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-bold text-sm text-[#0A2E6E]">{u.displayName}</p>
                          {u.username && (
                            <span className="text-xs font-mono font-semibold text-[#155EEF]">
                              @{u.username}
                            </span>
                          )}
                          <span
                            className={`px-2 py-0.5 rounded text-[11px] font-bold ${getLineageBadgeClasses(
                              selectedLineage
                            )}`}
                          >
                            {getLineageShortLabel(selectedLineage)}
                          </span>
                        </div>
                        <p className="text-xs text-slate-600 flex flex-wrap items-center gap-2">
                          <span>{u.email}</span>
                          {u.phone && (
                            <span className="inline-flex items-center gap-1">
                              <Phone className="w-3 h-3" /> {u.phone}
                            </span>
                          )}
                          <span className="inline-flex items-center gap-1">
                            <MapPin className="w-3 h-3" />{' '}
                            {u.provinceOrCity || u.village}, {u.country || 'Angola'}
                          </span>
                        </p>
                        <p className="text-xs text-slate-500">
                          Família: {u.familyName || settings.familyName} · Aldeia: {u.village}
                          {u.fatherFamilyName ? ` · Fam. Pai: ${u.fatherFamilyName}` : ''}
                          {u.motherFamilyName ? ` · Fam. Mãe: ${u.motherFamilyName}` : ''}
                          {u.documentNumber
                            ? ` · Doc (${u.documentType || 'BI'}): ${u.documentNumber}`
                            : ''}
                          {u.birthDate ? ` · Nasc.: ${u.birthDate}` : ''}
                        </p>
                        <div className="pt-1 flex flex-wrap items-center gap-2">
                          <label className="text-[11px] font-semibold text-slate-600">
                            Confirmar / ajustar perfil:
                          </label>
                          <select
                            value={selectedLineage}
                            onChange={(e) =>
                              setLineageOverrides((prev) => ({
                                ...prev,
                                [u.uid]: e.target.value as LineageType,
                              }))
                            }
                            className="px-2 py-1 text-xs border border-slate-300 rounded-md bg-white font-medium"
                          >
                            <option value="familia_materna">
                              Família Ne Nkanga (Mãe)
                            </option>
                            <option value="filho_paterno">
                              Filho(a) da Família (Pai)
                            </option>
                            <option value="neto_geracao">
                              Neto(a) / Gerações Seguintes
                            </option>
                            <option value="conjuge">Cônjuge / Agregado</option>
                            <option value="amigo">Amigo da Família</option>
                            <option value="convidado">Convidado</option>
                          </select>
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-2 shrink-0 self-start lg:self-center">
                      <button
                        type="button"
                        onClick={() => void handleApproveOrReject(u, 'active')}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Aprovar Entrada</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleApproveOrReject(u, 'rejected')}
                        className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-red-200 text-red-700 text-xs font-semibold hover:bg-red-50"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>Recusar</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Protected Family File Download Requests (Elders & Admin) */}
      {isElderOrAdmin && (
        <div className="bg-white border border-[#DCE6F5] rounded-2xl overflow-hidden">
          <div className="px-5 py-4 bg-[#F2F6FC] border-b border-[#DCE6F5] flex items-center justify-between">
            <div className="flex items-center gap-2">
              <FileLock2 className="w-4 h-4 text-[#155EEF]" />
              <h2 className="text-sm font-bold text-[#0A2E6E]">
                Liberação de Ficheiros Familiares Protegidos ({pendingFileRequests.length} pendentes)
              </h2>
            </div>
          </div>

          {fileRequests.length === 0 ? (
            <div className="p-6 text-sm text-slate-500">
              Nenhum pedido de download registado.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {fileRequests.slice(0, 12).map((req) => (
                <div
                  key={req.id}
                  className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span className="font-bold text-[#0A2E6E]">{req.requesterName}</span>
                      <span className="px-2 py-0.5 rounded bg-blue-50 text-[#155EEF] font-semibold">
                        {req.reason}
                      </span>
                      {req.status === 'pending' && (
                        <span className="inline-flex items-center gap-1 text-amber-700 font-semibold">
                          <Clock className="w-3.5 h-3.5" /> Aguardando
                        </span>
                      )}
                      {req.status === 'approved' && (
                        <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                          <Unlock className="w-3.5 h-3.5" /> Liberado
                        </span>
                      )}
                      {(req.status === 'rejected' || req.status === 'revoked') && (
                        <span className="text-red-700 font-semibold">
                          {req.status === 'rejected' ? 'Recusado' : 'Revogado'}
                        </span>
                      )}
                    </div>
                    {req.purposeDetails && (
                      <p className="text-xs text-slate-600">{req.purposeDetails}</p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    {req.status === 'pending' && (
                      <>
                        <button
                          type="button"
                          onClick={() => void handleFileRequestDecision(req, 'approved', 1)}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700"
                        >
                          Liberar 24h
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleFileRequestDecision(req, 'approved', 7)}
                          className="px-3 py-1.5 rounded-lg bg-[#155EEF] text-white text-xs font-bold hover:bg-[#0A2E6E]"
                        >
                          Liberar Festa (7d)
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleFileRequestDecision(req, 'rejected')}
                          className="px-3 py-1.5 rounded-lg border border-red-200 text-red-700 text-xs font-semibold hover:bg-red-50"
                        >
                          Recusar
                        </button>
                      </>
                    )}
                    {req.status === 'approved' && (
                      <button
                        type="button"
                        onClick={() => void handleFileRequestDecision(req, 'revoked')}
                        className="px-3 py-1.5 rounded-lg border border-red-200 text-red-700 text-xs font-semibold hover:bg-red-50"
                      >
                        Revogar
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Admin & Elders: Account Suspension/Deletion, Lineage & Admin Assignment */}
      {isElderOrAdmin && (
        <div className="bg-white border border-[#DCE6F5] rounded-2xl overflow-hidden">
          <div className="px-5 py-4 bg-[#F2F6FC] border-b border-[#DCE6F5] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-[#155EEF]" />
              <h2 className="text-sm font-bold text-[#0A2E6E]">
                Gestão de Contas, Mais Velhos, Administradores & Linhagem
              </h2>
            </div>
            <span className="text-xs text-slate-600">
              {isSuperAdmin
                ? 'Administrador Geral pode promover administradores e Mais Velhos, suspender ou eliminar contas'
                : 'Mais Velho pode nomear outros Mais Velhos, suspender, reativar ou eliminar contas de membros'}
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-semibold text-slate-600 bg-slate-50/50">
                  <th className="py-3 px-4">Utilizador</th>
                  <th className="py-3 px-4">Linhagem / Perfil</th>
                  <th className="py-3 px-4">Cargo Familiar</th>
                  <th className="py-3 px-4">Estado</th>
                  <th className="py-3 px-4 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {usersList.map((u) => {
                  const isSelf = u.uid === currentUserAccount.uid;
                  const canManageTarget =
                    !isSelf && (isSuperAdmin || u.role !== 'super_admin');
                  return (
                    <tr key={u.uid}>
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2.5">
                          <div className="w-8 h-8 rounded-full bg-[#DCEEFF] text-[#0A2E6E] font-bold text-xs flex items-center justify-center overflow-hidden shrink-0">
                            {u.photoUrl ? (
                              <FamilyImage
                                src={u.photoUrl}
                                alt={u.displayName}
                                className="w-full h-full object-cover"
                              />
                            ) : (
                              u.displayName.slice(0, 2).toUpperCase()
                            )}
                          </div>
                          <div>
                            <div className="font-semibold text-slate-900">
                              {u.displayName}
                              {u.username ? (
                                <span className="ml-1.5 text-[11px] font-mono font-normal text-[#155EEF]">
                                  @{u.username}
                                </span>
                              ) : null}
                            </div>
                            <div className="text-xs text-slate-500">{u.email}</div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-4">
                        <select
                          value={u.lineageType || 'familia_materna'}
                          disabled={!canManageTarget && !isSuperAdmin}
                          onChange={(e) =>
                            void handleUserLineageUpdate(u, e.target.value as LineageType)
                          }
                          aria-label={`Linhagem de ${u.displayName}`}
                          className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white font-medium disabled:bg-slate-50"
                        >
                          <option value="familia_materna">Família Ne Nkanga</option>
                          <option value="filho_paterno">Filho(a) da Família</option>
                          <option value="neto_geracao">Neto(a) / Geração</option>
                          <option value="conjuge">Cônjuge</option>
                          <option value="amigo">Amigo</option>
                          <option value="convidado">Convidado</option>
                        </select>
                      </td>
                      <td className="py-3 px-4">
                        {isSuperAdmin ? (
                          <select
                            value={u.role}
                            disabled={isSelf}
                            onChange={(e) =>
                              void handleRoleChange(u, e.target.value as UserRole)
                            }
                            aria-label={`Cargo de ${u.displayName}`}
                            className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white font-medium disabled:bg-slate-50"
                          >
                            <option value="super_admin">Administrador do Sistema</option>
                            <option value="elder">Mais Velho(a) da Família</option>
                            <option value="treasurer">Tesoureiro(a)</option>
                            <option value="secretary">Secretário(a)</option>
                            <option value="member">Membro Familiar</option>
                          </select>
                        ) : currentUserAccount.role === 'elder' &&
                          !isSelf &&
                          u.role !== 'super_admin' &&
                          u.status === 'active' ? (
                          <select
                            value={u.role}
                            onChange={(e) =>
                              void handleRoleChange(u, e.target.value as UserRole)
                            }
                            aria-label={`Nomear Mais Velho para ${u.displayName}`}
                            className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white font-medium"
                          >
                            {u.role !== 'elder' && u.role !== 'member' && (
                              <option value={u.role}>{ROLE_LABELS[u.role]}</option>
                            )}
                            <option value="member">Membro Familiar</option>
                            <option value="elder">Mais Velho(a) da Família</option>
                          </select>
                        ) : (
                          <span className="text-xs font-medium text-slate-700">
                            {ROLE_LABELS[u.role]}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4">
                        {canManageTarget ? (
                          <select
                            value={u.status}
                            onChange={(e) =>
                              void handleStatusChange(u, e.target.value as AccountStatus)
                            }
                            aria-label={`Estado da conta de ${u.displayName}`}
                            className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                          >
                            <option value="active">Ativo</option>
                            <option value="pending">Pendente</option>
                            <option value="suspended">Suspenso</option>
                            <option value="rejected">Recusado</option>
                          </select>
                        ) : (
                          <span className="text-xs font-semibold text-slate-600">
                            {u.status === 'active'
                              ? 'Ativo'
                              : u.status === 'suspended'
                              ? 'Suspenso'
                              : u.status === 'pending'
                              ? 'Pendente'
                              : 'Recusado'}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        {canManageTarget ? (
                          confirmDeleteUid === u.uid ? (
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={deletingUid === u.uid}
                                onClick={() => void handleDeleteAccount(u)}
                                className="px-2.5 py-1 rounded-md bg-red-600 text-white text-xs font-bold hover:bg-red-700 disabled:opacity-50"
                              >
                                {deletingUid === u.uid ? 'A eliminar...' : 'Confirmar'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteUid(null)}
                                className="px-2 py-1 rounded-md border border-slate-300 text-xs text-slate-600 hover:bg-slate-50"
                              >
                                Cancelar
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteUid(u.uid)}
                              title={`Eliminar conta de ${u.displayName}`}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-red-200 text-red-700 text-xs font-semibold hover:bg-red-50"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Eliminar</span>
                            </button>
                          )
                        ) : (
                          <span className="text-[11px] text-slate-400">
                            {isSelf ? 'Conta atual' : 'Protegida'}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Super Admin: Password Support & Official Reset Queue */}
      {isSuperAdmin && (
        <div className="bg-white border border-[#DCE6F5] rounded-2xl overflow-hidden">
          <div className="px-5 py-4 bg-[#FFF8E6] border-b border-[#F4B400]/40 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <KeyRound className="w-4 h-4 text-[#0A2E6E]" />
              <h2 className="text-sm font-bold text-[#0A2E6E]">
                Pedidos de Apoio com Palavra-passe ({pendingPasswordRequests.length} pendentes)
              </h2>
            </div>
            <span className="text-[11px] text-slate-600">
              Por segurança, as senhas são encriptadas — o Administrador envia o link oficial de troca para o e-mail do membro
            </span>
          </div>
          {passwordRequests.length === 0 ? (
            <div className="p-6 text-sm text-slate-500">
              Nenhum pedido de ajuda ou troca de palavra-passe registado.
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {passwordRequests.slice(0, 15).map((req) => (
                <div
                  key={req.id}
                  className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-bold text-sm text-[#0A2E6E]">
                        {req.requesterName}
                      </span>
                      {req.username && (
                        <span className="font-mono text-[#155EEF]">@{req.username}</span>
                      )}
                      <span className="text-slate-600">{req.requesterEmail}</span>
                      {req.status === 'pending' ? (
                        <span className="text-amber-700 font-bold">· Pendente</span>
                      ) : (
                        <span className="text-emerald-700 font-bold">· Resolvido</span>
                      )}
                    </div>
                    <p className="text-slate-700">{req.reason}</p>
                    {req.adminNote && (
                      <p className="text-emerald-700 font-medium">{req.adminNote}</p>
                    )}
                  </div>
                  {req.status === 'pending' && (
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={resolvingReqId === req.id}
                        onClick={() => void handleSendAdminPasswordReset(req)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#155EEF] text-white font-bold hover:bg-[#0A2E6E] disabled:opacity-60"
                      >
                        <MailCheck className="w-3.5 h-3.5" />
                        <span>
                          {resolvingReqId === req.id
                            ? 'A enviar...'
                            : 'Enviar Link de Nova Senha'}
                        </span>
                      </button>
                      <button
                        type="button"
                        disabled={resolvingReqId === req.id}
                        onClick={() => void handleResolvePasswordRequestOnly(req)}
                        className="px-3 py-1.5 rounded-lg border border-slate-300 text-slate-700 font-semibold hover:bg-slate-50"
                      >
                        Marcar Resolvido
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Comprehensive Backup & Restore (Excel .xlsx & JSON) — Super Admin & Elders */}
      {isElderOrAdmin && (
        <div className="bg-white border border-[#DCE6F5] rounded-2xl overflow-hidden">
          <div className="px-5 py-4 bg-[#F2F6FC] border-b border-[#DCE6F5] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Database className="w-4 h-4 text-[#155EEF]" />
              <div>
                <h2 className="text-sm font-bold text-[#0A2E6E]">
                  Backup & Restauro Completo do Sistema (Excel & JSON)
                </h2>
                <p className="text-[11px] text-slate-600">
                  Exporte e restaure membros, parentescos, eventos, histórias, tesouraria, publicações e documentos.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={exportingBackup !== null}
                onClick={() => void handleExportBackup('excel')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-700 text-white text-xs font-bold hover:bg-emerald-800 disabled:opacity-50"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                <span>
                  {exportingBackup === 'excel' ? 'A exportar Excel...' : 'Exportar Excel (.xlsx)'}
                </span>
              </button>
              <button
                type="button"
                disabled={exportingBackup !== null}
                onClick={() => void handleExportBackup('json')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0A2E6E] text-white text-xs font-bold hover:bg-[#155EEF] disabled:opacity-50"
              >
                <FileJson className="w-3.5 h-3.5 text-[#F4B400]" />
                <span>
                  {exportingBackup === 'json' ? 'A exportar JSON...' : 'Exportar JSON'}
                </span>
              </button>
            </div>
          </div>

          <div className="p-5 space-y-4">
            {backupNotice && (
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-800 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>{backupNotice}</span>
              </div>
            )}
            {backupError && (
              <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-semibold text-red-700">
                {backupError}
              </div>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-4 rounded-xl border border-dashed border-[#155EEF]/40 bg-[#F8FAFF]">
              <div className="text-xs text-slate-700 space-y-0.5">
                <p className="font-bold text-[#0A2E6E]">
                  Restaurar a partir de ficheiro Excel (.xlsx) ou JSON
                </p>
                <p className="text-slate-500">
                  Os registos existentes com o mesmo identificador são atualizados e os restantes repostos no Firebase.
                </p>
              </div>
              <label className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-white border border-[#155EEF] text-[#0A2E6E] text-xs font-bold hover:bg-blue-50 cursor-pointer shrink-0">
                <Upload className="w-3.5 h-3.5 text-[#155EEF]" />
                <span>Selecionar Backup (.xlsx / .json)</span>
                <input
                  type="file"
                  accept=".xlsx,.xls,.json"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = '';
                    if (f) void handleSelectBackupRestoreFile(f);
                  }}
                />
              </label>
            </div>

            {backupPreview && (
              <div className="p-4 rounded-xl bg-[#FFF8E6] border border-[#F4B400]/60 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-extrabold text-[#0A2E6E]">
                      Pré-visualização do Ficheiro ({backupPreview.sourceFormat.toUpperCase()}) ·{' '}
                      {backupPreview.totalRecords} registos encontrados
                    </p>
                    {backupPreview.exportedAt && (
                      <p className="text-[11px] text-slate-600">
                        Exportado em {new Date(backupPreview.exportedAt).toLocaleString('pt-PT')}
                      </p>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setBackupPreview(null)}
                      className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Cancelar
                    </button>
                    <button
                      type="button"
                      disabled={restoringBackup}
                      onClick={() => void handleConfirmRestoreBackup()}
                      className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-[#0A2E6E] text-white text-xs font-bold hover:bg-[#155EEF] disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#F4B400]" />
                      <span>
                        {restoringBackup
                          ? 'A restaurar no Firebase...'
                          : 'Confirmar Restauro Completo'}
                      </span>
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-2">
                  {backupPreview.counts.map((c) => (
                    <span
                      key={c.collection}
                      className="px-2.5 py-1 rounded-md bg-white border border-amber-200 text-[11px] font-semibold text-[#0A2E6E]"
                    >
                      {c.label}: <strong>{c.count}</strong>
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Comprehensive System Audit Log (Super Admin & Elders) */}
      {isElderOrAdmin && (
        <div className="bg-white border border-[#DCE6F5] rounded-2xl overflow-hidden">
          <div className="px-5 py-4 bg-[#F2F6FC] border-b border-[#DCE6F5] flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <ShieldAlert className="w-5 h-5 text-[#0A2E6E] shrink-0" />
              <div>
                <h2 className="text-sm font-bold text-[#0A2E6E]">
                  Auditoria Completa & Rastreabilidade do Sistema (Admin & Mais Velhos)
                </h2>
                <p className="text-[11px] text-slate-600">
                  Registo detalhado de sessões, cadastros, aprovações, finanças, documentos, histórias, eventos, sincronizações offline e segurança ({filteredAuditLogs.length} de {auditLogs.length}).
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {(syncQueue.pendingCount > 0 || syncQueue.errorCount > 0) && (
                <button
                  type="button"
                  onClick={() => void (syncQueue.errorCount > 0 ? syncQueue.retryFailed() : syncQueue.syncNow())}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border ${
                    syncQueue.errorCount > 0
                      ? 'bg-red-50 text-red-700 border-red-200 hover:bg-red-100'
                      : 'bg-amber-50 text-amber-800 border-amber-200 hover:bg-amber-100'
                  }`}
                >
                  <WifiOff className="w-3.5 h-3.5" />
                  <span className="tabular-nums">
                    {syncQueue.errorCount > 0
                      ? `${syncQueue.errorCount} erro(s) · Reenviar`
                      : `${syncQueue.pendingCount} pendente(s) · Sincronizar`}
                  </span>
                </button>
              )}
              <button
                type="button"
                disabled={refreshingAudit}
                onClick={() => void fetchLatestAuditLogs()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-[#DCE6F5] text-xs font-bold text-[#0A2E6E] hover:bg-blue-50 disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshingAudit ? 'animate-spin' : ''}`} />
                <span>Atualizar</span>
              </button>
              <button
                type="button"
                onClick={() => exportAuditLogsExcel(filteredAuditLogs)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 text-white text-xs font-bold hover:bg-emerald-800"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Excel</span>
              </button>
              <button
                type="button"
                onClick={() => exportAuditLogsJson(filteredAuditLogs)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0A2E6E] text-white text-xs font-bold hover:bg-[#155EEF]"
              >
                <Download className="w-3.5 h-3.5 text-[#F4B400]" />
                <span>JSON</span>
              </button>
            </div>
          </div>

          {/* Audit Summary KPIs */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 p-4 border-b border-slate-100 bg-white">
            <div className="p-2.5 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5]">
              <p className="text-[10px] font-bold uppercase text-slate-500">Total Auditado</p>
              <p className="text-lg font-extrabold text-[#0A2E6E] mt-0.5">{auditStats.total}</p>
            </div>
            <div className="p-2.5 rounded-xl bg-red-50/70 border border-red-200">
              <p className="text-[10px] font-bold uppercase text-red-700">Ações Críticas</p>
              <p className="text-lg font-extrabold text-red-800 mt-0.5">{auditStats.criticalCount}</p>
            </div>
            <div className="p-2.5 rounded-xl bg-amber-50/70 border border-amber-200">
              <p className="text-[10px] font-bold uppercase text-amber-800">Alterações / Avisos</p>
              <p className="text-lg font-extrabold text-amber-900 mt-0.5">{auditStats.warningCount}</p>
            </div>
            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
              <p className="text-[10px] font-bold uppercase text-slate-600">Registos Offline</p>
              <p className="text-lg font-extrabold text-slate-900 mt-0.5">{auditStats.offlineCount}</p>
            </div>
            <div className="p-2.5 rounded-xl bg-emerald-50/70 border border-emerald-200 col-span-2 sm:col-span-1">
              <p className="text-[10px] font-bold uppercase text-emerald-800">Utilizadores Ativos</p>
              <p className="text-lg font-extrabold text-emerald-900 mt-0.5">{auditStats.uniqueActors}</p>
            </div>
          </div>

          {/* Rich Multi-Criteria Filters */}
          <div className="p-4 border-b border-slate-100 bg-slate-50/70 space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={auditSearch}
                  onChange={(e) => setAuditSearch(e.target.value)}
                  placeholder="Pesquisar ação, utilizador, alvo ou detalhe..."
                  className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                />
              </div>
              <select
                value={auditCategoryFilter}
                onChange={(e) => setAuditCategoryFilter(e.target.value)}
                aria-label="Filtrar por módulo ou categoria"
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="all">Todas as Categorias / Módulos</option>
                {(Object.keys(AUDIT_CATEGORY_LABELS) as AuditCategory[]).map((cat) => (
                  <option key={cat} value={cat}>
                    {AUDIT_CATEGORY_LABELS[cat]}
                  </option>
                ))}
              </select>
              <select
                value={auditSeverityFilter}
                onChange={(e) => setAuditSeverityFilter(e.target.value)}
                aria-label="Filtrar por severidade"
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="all">Todas as Severidades</option>
                <option value="critical">Crítico / Segurança</option>
                <option value="warning">Alteração / Atenção</option>
                <option value="info">Informativo</option>
              </select>
              <select
                value={auditActionFilter}
                onChange={(e) => setAuditActionFilter(e.target.value)}
                aria-label="Filtrar por tipo de ação"
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="all">Todas as Ações ({auditActionTypes.length})</option>
                {auditActionTypes.map((act) => (
                  <option key={act} value={act}>
                    {act}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 items-center">
              <select
                value={auditRoleFilter}
                onChange={(e) => setAuditRoleFilter(e.target.value)}
                aria-label="Filtrar por cargo"
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="all">Todos os Perfis / Cargos</option>
                <option value="super_admin">Administrador Geral</option>
                <option value="elder">Mais Velhos da Família</option>
                <option value="treasurer">Tesouraria</option>
                <option value="secretary">Secretariado</option>
                <option value="member">Membro Familiar</option>
              </select>
              <select
                value={auditConnectivityFilter}
                onChange={(e) => setAuditConnectivityFilter(e.target.value)}
                aria-label="Filtrar por modo de ligação"
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="all">Online & Offline</option>
                <option value="online">Apenas Online</option>
                <option value="offline">Apenas Offline</option>
              </select>
              <input
                type="date"
                value={auditDateFrom}
                onChange={(e) => setAuditDateFrom(e.target.value)}
                aria-label="Data inicial"
                title="Data inicial"
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              />
              <input
                type="date"
                value={auditDateTo}
                onChange={(e) => setAuditDateTo(e.target.value)}
                aria-label="Data final"
                title="Data final"
                className="px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
              />
              <button
                type="button"
                onClick={() => {
                  setAuditSearch('');
                  setAuditActionFilter('all');
                  setAuditRoleFilter('all');
                  setAuditCategoryFilter('all');
                  setAuditSeverityFilter('all');
                  setAuditConnectivityFilter('all');
                  setAuditDateFrom('');
                  setAuditDateTo('');
                }}
                className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-100"
              >
                <Filter className="w-3.5 h-3.5" />
                <span>Limpar Filtros</span>
              </button>
            </div>
          </div>

          {filteredAuditLogs.length === 0 ? (
            <div className="p-6 text-sm text-slate-500 text-center">
              Nenhuma ação encontrada para os filtros selecionados.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 max-h-[28rem] overflow-y-auto">
              {filteredAuditLogs.map((log) => {
                const tsMs = getAuditTimestampMs(log);
                const timeStr = tsMs
                  ? new Date(tsMs).toLocaleString('pt-PT', {
                      day: '2-digit',
                      month: '2-digit',
                      year: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                      second: '2-digit',
                    })
                  : 'Sessão atual';
                const cat = log.category || inferAuditCategory(log.action);
                const sev = log.severity || inferAuditSeverity(log.action);
                const sevMeta = AUDIT_SEVERITY_META[sev];
                const isOfflineLog = log.connectivity === 'offline';

                return (
                  <div
                    key={log.id}
                    className="px-5 py-3 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 text-xs hover:bg-slate-50/90"
                  >
                    <div className="flex items-start gap-2.5 min-w-0 flex-1">
                      <Activity
                        className={`w-4 h-4 mt-0.5 shrink-0 ${
                          sev === 'critical'
                            ? 'text-red-600'
                            : sev === 'warning'
                            ? 'text-amber-600'
                            : 'text-[#155EEF]'
                        }`}
                      />
                      <div className="min-w-0 space-y-1 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="px-1.5 py-0.5 rounded bg-[#DCEEFF] text-[#0A2E6E] font-bold text-[10px]">
                            {log.action}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded border font-semibold text-[10px] ${sevMeta.badgeClass}`}
                          >
                            {sevMeta.label}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-medium text-[10px]">
                            {AUDIT_CATEGORY_LABELS[cat] || cat}
                          </span>
                          {isOfflineLog && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 font-semibold text-[10px]">
                              <WifiOff className="w-2.5 h-2.5" />
                              Offline
                            </span>
                          )}
                          <span className="text-[11px] text-slate-400 font-mono">{timeStr}</span>
                        </div>
                        <p className="text-slate-800 break-words leading-snug">{log.details}</p>
                        {(log.targetName || log.targetId || log.clientInfo) && (
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-500">
                            {log.targetName && (
                              <span>
                                Alvo: <strong className="text-slate-700">{log.targetName}</strong>
                              </span>
                            )}
                            {log.targetId && (
                              <span className="font-mono text-[10px] text-slate-400">
                                ID: {log.targetId}
                              </span>
                            )}
                            {log.clientInfo && (
                              <span className="inline-flex items-center gap-1 text-slate-500">
                                <Laptop className="w-3 h-3" />
                                {log.clientInfo}
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-between lg:justify-end gap-2 shrink-0 text-[11px] text-slate-500 pl-6 lg:pl-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-semibold text-[#0A2E6E]">{log.actorName}</span>
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                          {ROLE_LABELS[log.actorRole] || log.actorRole}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSelectedAuditLog(log)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-[#DCE6F5] bg-white text-[#0A2E6E] font-semibold hover:bg-blue-50"
                      >
                        <Eye className="w-3 h-3" />
                        <span>Detalhes</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Detailed Audit Inspection Modal */}
      {selectedAuditLog && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setSelectedAuditLog(null)}
        >
          <div
            className="bg-white border border-[#DCE6F5] rounded-2xl max-w-2xl w-full shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 bg-[#F2F6FC] border-b border-[#DCE6F5] flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <ShieldAlert className="w-5 h-5 text-[#0A2E6E] shrink-0" />
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-[#0A2E6E] truncate">
                    Detalhes Completos da Auditoria
                  </h3>
                  <p className="text-[11px] text-slate-500 font-mono truncate">
                    {selectedAuditLog.id}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedAuditLog(null)}
                aria-label="Fechar detalhes da auditoria"
                className="p-1.5 rounded-lg text-slate-500 hover:bg-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-xs max-h-[75vh] overflow-y-auto">
              <div className="flex flex-wrap items-center gap-2">
                <span className="px-2 py-1 rounded bg-[#DCEEFF] text-[#0A2E6E] font-bold">
                  {selectedAuditLog.action}
                </span>
                <span
                  className={`px-2 py-1 rounded border font-semibold ${
                    AUDIT_SEVERITY_META[
                      selectedAuditLog.severity || inferAuditSeverity(selectedAuditLog.action)
                    ].badgeClass
                  }`}
                >
                  {
                    AUDIT_SEVERITY_META[
                      selectedAuditLog.severity || inferAuditSeverity(selectedAuditLog.action)
                    ].label
                  }
                </span>
                <span className="px-2 py-1 rounded bg-slate-100 text-slate-700 font-medium">
                  {AUDIT_CATEGORY_LABELS[
                    selectedAuditLog.category || inferAuditCategory(selectedAuditLog.action)
                  ] || selectedAuditLog.category}
                </span>
                <span
                  className={`px-2 py-1 rounded font-semibold ${
                    selectedAuditLog.connectivity === 'offline'
                      ? 'bg-amber-100 text-amber-900'
                      : 'bg-emerald-50 text-emerald-800'
                  }`}
                >
                  {selectedAuditLog.connectivity === 'offline' ? 'Registado Offline' : 'Registado Online'}
                </span>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1">
                <p className="text-[11px] font-bold uppercase text-slate-500">Descrição da Operação</p>
                <p className="text-sm text-slate-800 leading-relaxed">{selectedAuditLog.details}</p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-3 rounded-xl border border-slate-200 space-y-1">
                  <p className="text-[10px] font-bold uppercase text-slate-500">Responsável</p>
                  <p className="font-bold text-[#0A2E6E]">{selectedAuditLog.actorName}</p>
                  <p className="text-slate-600">
                    Cargo: {ROLE_LABELS[selectedAuditLog.actorRole] || selectedAuditLog.actorRole}
                  </p>
                  <p className="font-mono text-[11px] text-slate-400 break-all">
                    UID: {selectedAuditLog.actorUid}
                  </p>
                </div>
                <div className="p-3 rounded-xl border border-slate-200 space-y-1">
                  <p className="text-[10px] font-bold uppercase text-slate-500">Data, Hora & Dispositivo</p>
                  <p className="font-bold text-slate-800">
                    {getAuditTimestampMs(selectedAuditLog)
                      ? new Date(getAuditTimestampMs(selectedAuditLog)).toLocaleString('pt-PT', {
                          dateStyle: 'full',
                          timeStyle: 'medium',
                        })
                      : 'Sessão atual'}
                  </p>
                  <p className="text-slate-600">
                    Origem: {selectedAuditLog.clientInfo || 'Não registada'}
                  </p>
                </div>
              </div>

              {(selectedAuditLog.targetName || selectedAuditLog.targetType || selectedAuditLog.targetId) && (
                <div className="p-3 rounded-xl border border-slate-200 space-y-1">
                  <p className="text-[10px] font-bold uppercase text-slate-500">Entidade / Registo Alvo</p>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-slate-700">
                    {selectedAuditLog.targetType && (
                      <span>
                        Tipo: <strong>{selectedAuditLog.targetType}</strong>
                      </span>
                    )}
                    {selectedAuditLog.targetName && (
                      <span>
                        Nome: <strong>{selectedAuditLog.targetName}</strong>
                      </span>
                    )}
                    {selectedAuditLog.targetId && (
                      <span className="font-mono text-[11px] text-slate-500">
                        ID: {selectedAuditLog.targetId}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {selectedAuditLog.metadata && Object.keys(selectedAuditLog.metadata).length > 0 && (
                <div className="p-3 rounded-xl border border-slate-200 space-y-2">
                  <p className="text-[10px] font-bold uppercase text-slate-500">
                    Metadados Técnicos e Parâmetros
                  </p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {Object.entries(selectedAuditLog.metadata).map(([k, v]) => (
                      <div
                        key={k}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-100 flex items-center justify-between gap-2"
                      >
                        <span className="font-semibold text-slate-600">{k}</span>
                        <span className="font-mono text-slate-800 truncate">{String(v)}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Institutional Settings Form + Hero Photo & Family Logo Control */}
      <form
        onSubmit={handleSaveSettings}
        className="bg-white border border-[#DCE6F5] rounded-2xl p-6 space-y-5"
      >
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <h2 className="text-base font-bold text-[#0A2E6E]">
            Identidade Pública, Logótipo & Configurações Gerais
          </h2>
          {savedNotice && (
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
              <CheckCircle2 className="w-4 h-4" />
              Alterações guardadas
            </span>
          )}
        </div>

        {/* Family Logo + Hero Photo Management (Super Admin & Elders Only) */}
        {(heroImageUrl.startsWith('/api/media/') || logoImageUrl.startsWith('/api/media/')) && (
          <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-900">
            Uma fotografia antiga guardada em cache temporário pode não carregar neste servidor. Carregue novamente o Logótipo ou a Fotografia Principal abaixo (ou clique em Restaurar/Padrão) para guardar permanentemente na nuvem.
          </div>
        )}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Custom Family Logo (used across UI & ALL PDFs) */}
          <div className="p-4 rounded-xl bg-[#FFF8E6] border border-[#F4B400]/50 flex flex-col sm:flex-row sm:items-center gap-4">
            <div className="w-24 h-24 rounded-full overflow-hidden border-2 border-[#F4B400] bg-white shrink-0 mx-auto sm:mx-0">
              <FamilyImage
                src={logoImageUrl || defaultEmblemImg}
                fallbackSrc={defaultEmblemImg}
                alt="Logótipo oficial da família"
                className="w-full h-full object-cover"
              />
            </div>
            <div className="flex-1 space-y-2 min-w-0">
              <h3 className="text-xs font-bold text-[#0A2E6E]">
                Logótipo Oficial da Família (Plataforma & Todos os PDFs)
              </h3>
              <p className="text-xs text-slate-600 leading-relaxed">
                O logótipo escolhido aparece no cabeçalho, na página principal e é inserido automaticamente em todos os relatórios PDF gerados na plataforma.
              </p>
              {isElderOrAdmin && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <label className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0A2E6E] text-white text-xs font-bold hover:bg-[#155EEF] cursor-pointer">
                    <Camera className="w-3.5 h-3.5 text-[#F4B400]" />
                    <span>{uploadingLogo ? 'A guardar...' : 'Trocar Logótipo'}</span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      disabled={uploadingLogo}
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        if (!f) return;
                        try {
                          const buffered = await cloneFileToMemory(f);
                          e.target.value = '';
                          void handleLogoUpload(buffered);
                        } catch (err) {
                          setActionNotice(
                            err instanceof Error
                              ? err.message
                              : 'Não foi possível ler a imagem do logótipo.'
                          );
                        }
                      }}
                      className="hidden"
                    />
                  </label>
                  {logoImageUrl && (
                    <button
                      type="button"
                      disabled={uploadingLogo}
                      onClick={() => void handleResetLogo()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Padrão</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Animated Multi-Photo Hero Gallery */}
          <div className="p-4 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5] space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-bold text-[#0A2E6E]">
                  Galeria Principal Animada (Página Inicial & Início)
                </h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Carregue várias fotografias (até 12) com descrição curta no rodapé. Passam automaticamente de forma animada na área principal.
                </p>
              </div>
              {isElderOrAdmin && (
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-bold hover:bg-[#0A2E6E] cursor-pointer whitespace-nowrap">
                    <Plus className="w-3.5 h-3.5 text-[#F4B400]" />
                    <span>{uploadingHero ? 'A enviar...' : 'Adicionar Fotos'}</span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/gif"
                      multiple
                      disabled={uploadingHero || heroGallery.length >= 12}
                      onChange={async (e) => {
                        const list = e.target.files;
                        if (!list || list.length === 0) return;
                        try {
                          const buffered = await cloneFileListToMemory(list);
                          e.target.value = '';
                          void handleHeroPhotosUpload(buffered);
                        } catch (err) {
                          e.target.value = '';
                          setActionNotice(
                            err instanceof Error ? err.message : 'Não foi possível ler as imagens.'
                          );
                        }
                      }}
                      className="hidden"
                    />
                  </label>
                  {(heroGallery.length > 0 || heroImageUrl) && (
                    <button
                      type="button"
                      disabled={uploadingHero}
                      onClick={() => void handleResetHeroPhoto()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>Padrão</span>
                    </button>
                  )}
                </div>
              )}
            </div>

            {heroGallery.length === 0 ? (
              <div className="flex items-center gap-3 p-3 rounded-xl bg-white border border-[#DCE6F5]">
                <div className="w-24 h-16 rounded-lg overflow-hidden border border-[#DCE6F5] shrink-0">
                  <FamilyImage
                    src={defaultHeroImg}
                    fallbackSrc={defaultHeroImg}
                    alt="Imagem padrão da família"
                    className="w-full h-full object-cover"
                  />
                </div>
                <p className="text-xs text-slate-500">
                  A usar a fotografia padrão da Família Ne Nkanga. Clique em <strong>Adicionar Fotos</strong> para criar uma apresentação rotativa com descrições no rodapé.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
                {heroGallery.map((slide, idx) => (
                  <div
                    key={slide.id}
                    className="p-2.5 rounded-xl bg-white border border-[#DCE6F5] flex flex-col sm:flex-row sm:items-center gap-2.5"
                  >
                    <div className="w-24 h-16 rounded-lg overflow-hidden border border-slate-200 shrink-0 bg-slate-100">
                      <FamilyImage
                        src={slide.imageUrl}
                        fallbackSrc={defaultHeroImg}
                        alt={slide.caption || `Foto ${idx + 1}`}
                        className="w-full h-full object-cover"
                      />
                    </div>
                    <div className="flex-1 min-w-0">
                      <label className="block text-[10px] font-bold text-slate-500 mb-0.5">
                        Descrição curta no rodapé (Foto {idx + 1})
                      </label>
                      <input
                        type="text"
                        value={slide.caption}
                        disabled={!isElderOrAdmin}
                        maxLength={140}
                        placeholder="Ex: Encontro familiar na Aldeia Tanga"
                        onChange={(e) => {
                          const val = e.target.value;
                          setHeroGallery((prev) =>
                            prev.map((item) =>
                              item.id === slide.id ? { ...item, caption: val } : item
                            )
                          );
                        }}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white disabled:bg-slate-50"
                      />
                    </div>
                    {isElderOrAdmin && (
                      <div className="flex items-center gap-1 shrink-0 self-end sm:self-center">
                        <button
                          type="button"
                          disabled={idx === 0 || uploadingHero}
                          onClick={() => {
                            const next = [...heroGallery];
                            [next[idx - 1], next[idx]] = [next[idx], next[idx - 1]];
                            void handleSaveHeroGalleryOrderOrCaptions(next);
                          }}
                          title="Mover para cima"
                          className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                        >
                          <ArrowUp className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={idx === heroGallery.length - 1 || uploadingHero}
                          onClick={() => {
                            const next = [...heroGallery];
                            [next[idx], next[idx + 1]] = [next[idx + 1], next[idx]];
                            void handleSaveHeroGalleryOrderOrCaptions(next);
                          }}
                          title="Mover para baixo"
                          className="p-1.5 rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 disabled:opacity-40"
                        >
                          <ArrowDown className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          disabled={uploadingHero}
                          onClick={() => {
                            const next = heroGallery.filter((item) => item.id !== slide.id);
                            void handleSaveHeroGalleryOrderOrCaptions(next);
                          }}
                          title="Remover foto"
                          className="p-1.5 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 disabled:opacity-40"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                ))}

                {isElderOrAdmin && (
                  <div className="flex justify-end pt-1">
                    <button
                      type="button"
                      disabled={uploadingHero}
                      onClick={() => void handleSaveHeroGalleryOrderOrCaptions(heroGallery)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0A2E6E] text-white text-xs font-bold hover:bg-[#155EEF] disabled:opacity-50"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>Guardar Legendas da Galeria</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Nome da Família
            </label>
            <input
              type="text"
              value={familyName}
              onChange={(e) => setFamilyName(e.target.value)}
              disabled={!canEditFamily}
              maxLength={80}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg disabled:bg-slate-50"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Aldeia
            </label>
            <input
              type="text"
              value={village}
              onChange={(e) => setVillage(e.target.value)}
              disabled={!canEditFamily}
              maxLength={80}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg disabled:bg-slate-50"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Região / Província
            </label>
            <input
              type="text"
              value={region}
              onChange={(e) => setRegion(e.target.value)}
              disabled={!canEditFamily}
              maxLength={80}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg disabled:bg-slate-50"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              País
            </label>
            <input
              type="text"
              value={country}
              onChange={(e) => setCountry(e.target.value)}
              disabled={!canEditFamily}
              maxLength={80}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg disabled:bg-slate-50"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Moeda da Caixa
            </label>
            <select
              value={currency}
              onChange={(e) => setCurrency(e.target.value as 'AOA' | 'EUR' | 'USD')}
              disabled={!canEditFamily}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white disabled:bg-slate-50"
            >
              <option value="AOA">Kwanza (AOA)</option>
              <option value="EUR">Euro (EUR)</option>
              <option value="USD">Dólar (USD)</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Lema da Família
            </label>
            <input
              type="text"
              value={motto}
              onChange={(e) => setMotto(e.target.value)}
              disabled={!canEditFamily}
              maxLength={240}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg disabled:bg-slate-50"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Nossa Missão
            </label>
            <input
              type="text"
              value={mission}
              onChange={(e) => setMission(e.target.value)}
              disabled={!canEditFamily}
              maxLength={500}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg disabled:bg-slate-50"
              required
            />
          </div>
        </div>

        <div className="p-4 rounded-xl bg-[#F8FAFF] border border-[#DCE6F5] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold text-[#0A2E6E]">
                Taxa de Juros Padrão para Empréstimos & Dívidas da Caixa
              </h3>
              <p className="text-[11px] text-slate-600 mt-0.5">
                Definida pelo Administrador Geral ou Mais Velhos da Família. Aplicada automaticamente no cálculo de juros acumulados por mês ou por ano e visível aos devedores.
              </p>
            </div>
            {!isElderOrAdmin && (
              <span className="px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-[11px] font-semibold text-amber-800">
                Exclusivo Administrador / Mais Velhos
              </span>
            )}
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Taxa de Juro Padrão (%)
              </label>
              <input
                type="number"
                min={0}
                max={100}
                step="0.1"
                value={defaultLoanInterestRate}
                onChange={(e) => setDefaultLoanInterestRate(e.target.value)}
                disabled={!isElderOrAdmin}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white disabled:bg-slate-50 tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Periodicidade dos Juros
              </label>
              <select
                value={defaultLoanInterestPeriod}
                onChange={(e) =>
                  setDefaultLoanInterestPeriod(e.target.value as LoanInterestPeriod)
                }
                disabled={!isElderOrAdmin}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white disabled:bg-slate-50"
              >
                <option value="monthly">Por Mês (% ao mês)</option>
                <option value="annual">Por Ano (% ao ano)</option>
              </select>
            </div>
          </div>
        </div>

        {canEditFamily && (
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingSettings}
              className="inline-flex items-center gap-2 px-5 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-bold hover:bg-[#0A2E6E]"
            >
              <Save className="w-4 h-4" />
              <span>{savingSettings ? 'A guardar...' : 'Guardar Identidade'}</span>
            </button>
          </div>
        )}
      </form>
    </div>
  );
};
