import { useEffect, useRef, useState } from 'react';
import {
  getRedirectResult,
  onAuthStateChanged,
  signOut,
  User,
} from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  Camera,
  Clock,
  Home,
  Lock,
  Menu,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  User as UserIcon,
} from 'lucide-react';
import {
  AuthScreen,
  PENDING_FATHER_PHOTO_KEY,
  PENDING_MOTHER_PHOTO_KEY,
  PENDING_PHOTO_STORAGE_KEY,
  PENDING_REG_STORAGE_KEY,
  PendingRegistrationPayload,
} from './components/AuthScreen';
import { CommunicationsModule } from './components/CommunicationsModule';
import { DashboardHome } from './components/DashboardHome';
import { DocumentsModule } from './components/DocumentsModule';
import { ErrorBoundary } from './components/ErrorBoundary';
import { EventsHistoryModule } from './components/EventsHistoryModule';
import { FamilyImage } from './components/FamilyImage';
import { GlobalSearchSelection, HeaderGlobalSearch } from './components/HeaderGlobalSearch';
import { MembersModule } from './components/MembersModule';
import { AppNotificationItem, NotificationsBell } from './components/NotificationsBell';
import { OfflineIndicator } from './components/OfflineIndicator';
import { OurFamilyView } from './components/OurFamilyView';
import { ProfileModule } from './components/ProfileModule';
import { PublicHomePage } from './components/PublicHomePage';
import { PWAInstallButton } from './components/PWAInstallButton';
import { SettingsAdminModule } from './components/SettingsAdminModule';
import { Sidebar } from './components/Sidebar';
import { SocialNetworkModule } from './components/SocialNetworkModule';
import { StoriesModule } from './components/StoriesModule';
import { SyncHeaderControl } from './components/SyncHeaderControl';
import { TraditionalRemediesModule } from './components/TraditionalRemediesModule';
import { TreasuryModule } from './components/TreasuryModule';
import {
  auth,
  authPersistenceReady,
  BOOTSTRAPPED_ADMIN_EMAIL,
  db,
  ensureFreshAuthToken,
  FIREBASE_WEB_CONFIG,
  isPermissionDeniedError,
} from './lib/firebase';
import {
  cacheKnownFamilyNames,
  cacheKnownGlobalNames,
  cacheKnownPersonEntries,
  cacheKnownVillages,
  deduplicateFamilyMembers,
  extractUniqueFamilyNames,
  extractUniqueVillages,
} from './lib/familyIntelligence';
import { getLineageBadgeClasses, getLineageShortLabel } from './lib/lineage';
import { ensureLinkedFamilyMemberForUser } from './lib/memberProvisioning';
import { prewarmFamilyMedia } from './lib/mediaResolver';
import { cloneFileToMemory, uploadFamilyImage } from './lib/mediaUpload';
import {
  playMessageNotificationSound,
  playOnlineNotificationSound,
} from './lib/notificationSound';
import {
  cacheUserAccountLocally,
  clearOfflineSession,
  readOfflineSession,
  saveOfflineSession,
} from './lib/offlineAuth';
import { readOfflineSnapshot, writeOfflineSnapshot } from './lib/offlineCache';
import {
  getSyncSnapshot,
  overlayPendingReplayOps,
  syncPendingWritesNow,
} from './lib/offlineSyncQueue';
import { recordAuditLog, recordSyncBatchAudit } from './lib/auditLogger';
import {
  claimOrUpdateUsernameIndex,
  isUsernameAvailable,
  isValidUsername,
  normalizeUsernameInput,
  suggestUsernameFromName,
} from './lib/usernameIndex';
import {
  Contribution,
  Conversation,
  DeathReport,
  Expense,
  FAMILY_ID,
  FamilyCommunication,
  FamilyDocument,
  FamilyEnterprise,
  FamilyEvent,
  FamilyLoan,
  FamilyMember,
  FamilySettings,
  FamilyStory,
  FileDownloadRequest,
  KinshipAssertion,
  MAX_IMAGE_UPLOAD_BYTES,
  MemberDirectoryEntry,
  MemberUploadedDocument,
  NavSection,
  PasswordSupportRequest,
  PendingPost,
  PublicEvent,
  PublicHighlight,
  SocialPost,
  TraditionalDisease,
  TraditionalRemedy,
  UserAccount,
  UserRole,
} from './types/family';

const DEFAULT_SETTINGS: FamilySettings = {
  familyId: FAMILY_ID,
  familyName: 'Ne Nkanga',
  village: 'Tanga',
  region: 'Zaire',
  country: 'Angola',
  motto: 'Unidos, partilhando valores, construindo o nosso futuro.',
  mission: 'Preservar a nossa história, apoiar os nossos membros e construir um futuro melhor.',
  currency: 'AOA',
  updatedBy: 'system',
};

const HEADER_ROLE_LABELS: Record<UserRole, string> = {
  super_admin: 'Administrador',
  elder: 'Mais Velho(a)',
  treasurer: 'Tesoureiro(a)',
  secretary: 'Secretário(a)',
  member: 'Membro',
};

function dataUrlToImageFile(dataUrl: string, filename: string): File | null {
  try {
    const parts = dataUrl.split(',');
    if (parts.length !== 2) return null;
    const mimeMatch = parts[0].match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const binary = atob(parts[1]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new File([bytes], filename, { type: mime });
  } catch {
    return null;
  }
}

function readPendingRegistrationDraft(userEmail: string): PendingRegistrationPayload | null {
  try {
    const raw = localStorage.getItem(PENDING_REG_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingRegistrationPayload;
    if (
      parsed.email &&
      userEmail &&
      parsed.email.trim().toLowerCase() !== userEmail.trim().toLowerCase()
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

const CACHED_ACCOUNT_PREFIX = 'nkanga_cached_account_v1:';

function cacheUserAccount(account: UserAccount | null) {
  if (!account?.uid) return;
  try {
    const safeCopy = { ...account };
    delete safeCopy.createdAt;
    delete safeCopy.updatedAt;
    if (safeCopy.photoUrl?.startsWith('data:') && safeCopy.photoUrl.length > 1500) {
      delete safeCopy.photoUrl;
    }
    if (safeCopy.fatherPhotoUrl?.startsWith('data:') && safeCopy.fatherPhotoUrl.length > 1500) {
      delete safeCopy.fatherPhotoUrl;
    }
    if (safeCopy.motherPhotoUrl?.startsWith('data:') && safeCopy.motherPhotoUrl.length > 1500) {
      delete safeCopy.motherPhotoUrl;
    }
    localStorage.setItem(`${CACHED_ACCOUNT_PREFIX}${account.uid}`, JSON.stringify(safeCopy));
    cacheUserAccountLocally(safeCopy);
    saveOfflineSession(safeCopy);
  } catch {
    // Ignore storage quota errors
  }
}

function readCachedUserAccount(uid: string): UserAccount | null {
  try {
    const raw = localStorage.getItem(`${CACHED_ACCOUNT_PREFIX}${uid}`);
    if (!raw) return null;
    return JSON.parse(raw) as UserAccount;
  } catch {
    return null;
  }
}

function FamilyPlatformApp() {
  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [userAccount, setUserAccount] = useState<UserAccount | null>(null);
  const [offlineAccount, setOfflineAccount] = useState<UserAccount | null>(() =>
    readOfflineSession()
  );
  const [isDeviceOnline, setIsDeviceOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [bootProfileError, setBootProfileError] = useState<string | null>(null);
  const [firebasePermissionBlocked, setFirebasePermissionBlocked] = useState(false);

  // Public landing vs Auth screen toggle (auth only opens when clicking Entrar / Cadastrar-se)
  const [showAuthScreen, setShowAuthScreen] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [uploadingPendingPhoto, setUploadingPendingPhoto] = useState(false);
  const [pendingPhotoError, setPendingPhotoError] = useState<string | null>(null);

  const [activeSection, setActiveSection] = useState<NavSection>('inicio');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [jumpMemberId, setJumpMemberId] = useState<string | null>(null);
  const [jumpPostId, setJumpPostId] = useState<string | null>(null);
  const [jumpChatPeerUid, setJumpChatPeerUid] = useState<string | null>(null);
  const [openPlanEventRequested, setOpenPlanEventRequested] = useState(false);
  const [notifications, setNotifications] = useState<AppNotificationItem[]>([]);
  const directoryRef = useRef<MemberDirectoryEntry[]>([]);
  const prevOnlineUidsRef = useRef<Set<string>>(new Set());
  const directoryHydratedRef = useRef(false);
  const prevConvTimestampsRef = useRef<Map<string, number>>(new Map());
  const convHydratedRef = useRef(false);

  // Public non-sensitive landing state (offline-first hydrated)
  const [settings, setSettings] = useState<FamilySettings>(
    () => readOfflineSnapshot<FamilySettings>('familySettings') ?? DEFAULT_SETTINGS
  );
  const [publicHighlights, setPublicHighlights] = useState<PublicHighlight[]>(
    () => readOfflineSnapshot<PublicHighlight[]>('publicHighlights') ?? []
  );
  const [publicEvents, setPublicEvents] = useState<PublicEvent[]>(
    () => readOfflineSnapshot<PublicEvent[]>('publicEvents') ?? []
  );

  // Internal family platform state (offline-first hydrated & deduplicated)
  const [members, setMembers] = useState<FamilyMember[]>(
    () => deduplicateFamilyMembers(readOfflineSnapshot<FamilyMember[]>('members') ?? [])
  );
  const [membersLoaded, setMembersLoaded] = useState(
    () => (readOfflineSnapshot<FamilyMember[]>('members')?.length ?? 0) > 0
  );
  const autoLinkedUidRef = useRef<string | null>(null);
  const sessionAuditLoggedUidRef = useRef<string | null>(null);
  const [directory, setDirectory] = useState<MemberDirectoryEntry[]>(
    () => readOfflineSnapshot<MemberDirectoryEntry[]>('memberDirectory') ?? []
  );
  const [posts, setPosts] = useState<SocialPost[]>(
    () => readOfflineSnapshot<SocialPost[]>('posts') ?? []
  );
  const [pendingPosts, setPendingPosts] = useState<PendingPost[]>(
    () => readOfflineSnapshot<PendingPost[]>('pendingPosts') ?? []
  );
  const [contributions, setContributions] = useState<Contribution[]>(
    () => readOfflineSnapshot<Contribution[]>('contributions') ?? []
  );
  const [expenses, setExpenses] = useState<Expense[]>(
    () => readOfflineSnapshot<Expense[]>('expenses') ?? []
  );
  const [loans, setLoans] = useState<FamilyLoan[]>(
    () => readOfflineSnapshot<FamilyLoan[]>('loans') ?? []
  );
  const [enterprises, setEnterprises] = useState<FamilyEnterprise[]>(
    () => readOfflineSnapshot<FamilyEnterprise[]>('enterprises') ?? []
  );
  const [events, setEvents] = useState<FamilyEvent[]>(
    () => readOfflineSnapshot<FamilyEvent[]>('events') ?? []
  );
  const [stories, setStories] = useState<FamilyStory[]>(
    () => readOfflineSnapshot<FamilyStory[]>('stories') ?? []
  );
  const [documents, setDocuments] = useState<FamilyDocument[]>(
    () => readOfflineSnapshot<FamilyDocument[]>('documents') ?? []
  );
  const [memberDocuments, setMemberDocuments] = useState<MemberUploadedDocument[]>(
    () => readOfflineSnapshot<MemberUploadedDocument[]>('memberDocuments') ?? []
  );
  const [kinshipAssertions, setKinshipAssertions] = useState<KinshipAssertion[]>(
    () => readOfflineSnapshot<KinshipAssertion[]>('kinshipAssertions') ?? []
  );
  const [communications, setCommunications] = useState<FamilyCommunication[]>(
    () => readOfflineSnapshot<FamilyCommunication[]>('communications') ?? []
  );
  const [fileRequests, setFileRequests] = useState<FileDownloadRequest[]>(
    () => readOfflineSnapshot<FileDownloadRequest[]>('fileDownloadRequests') ?? []
  );
  const [deathReports, setDeathReports] = useState<DeathReport[]>(
    () => readOfflineSnapshot<DeathReport[]>('deathReports') ?? []
  );
  const [passwordRequests, setPasswordRequests] = useState<PasswordSupportRequest[]>(
    () => readOfflineSnapshot<PasswordSupportRequest[]>('passwordSupportRequests') ?? []
  );
  const [traditionalDiseases, setTraditionalDiseases] = useState<TraditionalDisease[]>(
    () => readOfflineSnapshot<TraditionalDisease[]>('traditionalDiseases') ?? []
  );
  const [traditionalRemedies, setTraditionalRemedies] = useState<TraditionalRemedy[]>(
    () => readOfflineSnapshot<TraditionalRemedy[]>('traditionalRemedies') ?? []
  );
  const [pendingApprovalsCount, setPendingApprovalsCount] = useState(0);

  // 1. Public Landing Subscriptions (only real approved data + offline-first sync)
  useEffect(() => {
    const unsubSettings = onSnapshot(
      doc(db, 'familySettings', 'main'),
      (snap) => {
        setFirebasePermissionBlocked(false);
        if (snap.exists()) {
          const next = snap.data() as FamilySettings;
          setSettings(next);
          writeOfflineSnapshot('familySettings', next);
        }
      },
      (err) => {
        if (isPermissionDeniedError(err)) {
          setFirebasePermissionBlocked(true);
        }
        // Keep cached/default settings when offline
      }
    );

    const qHighlights = query(
      collection(db, 'publicHighlights'),
      where('familyId', '==', FAMILY_ID),
      where('approvedForPublic', '==', true),
      limit(12)
    );
    const unsubHighlights = onSnapshot(
      qHighlights,
      (snap) => {
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<PublicHighlight, 'id'>),
        }));
        list.sort((a, b) => {
          const ta = (a.publishedAt as { seconds?: number })?.seconds || 0;
          const tb = (b.publishedAt as { seconds?: number })?.seconds || 0;
          return tb - ta;
        });
        if (snap.metadata.fromCache && list.length === 0 && (readOfflineSnapshot<PublicHighlight[]>('publicHighlights')?.length ?? 0) > 0) {
          return;
        }
        setPublicHighlights(list);
        writeOfflineSnapshot('publicHighlights', list);
      },
      () => {
        // Keep offline snapshot on transient read failure
      }
    );

    const qPublicEvents = query(
      collection(db, 'publicEvents'),
      where('familyId', '==', FAMILY_ID),
      where('approvedForPublic', '==', true),
      limit(12)
    );
    const unsubPublicEvents = onSnapshot(
      qPublicEvents,
      (snap) => {
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<PublicEvent, 'id'>),
        }));
        list.sort((a, b) => b.date.localeCompare(a.date));
        if (snap.metadata.fromCache && list.length === 0 && (readOfflineSnapshot<PublicEvent[]>('publicEvents')?.length ?? 0) > 0) {
          return;
        }
        setPublicEvents(list);
        writeOfflineSnapshot('publicEvents', list);
      },
      () => {
        // Keep offline snapshot on transient read failure
      }
    );

    return () => {
      unsubSettings();
      unsubHighlights();
      unsubPublicEvents();
    };
  }, []);

  // Pre-warm key logo, hero gallery & public highlight media into IndexedDB without starving initial Firestore listeners
  useEffect(() => {
    const urls = [
      settings.logoImageUrl,
      settings.heroImageUrl,
      settings.villageImageUrl,
      ...(settings.heroGallery || []).slice(0, 6).map((slide) => slide.imageUrl),
      ...(settings.villageGallery || []).slice(0, 4).map((slide) => slide.imageUrl),
    ];
    const timer = window.setTimeout(() => {
      void prewarmFamilyMedia(urls);
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [
    settings.logoImageUrl,
    settings.heroImageUrl,
    settings.heroGallery,
    settings.villageImageUrl,
    settings.villageGallery,
  ]);

  useEffect(() => {
    if (publicHighlights.length === 0) return;
    const urls = publicHighlights.slice(0, 6).flatMap((h) => [h.imageUrl, ...(h.imageUrls || []).slice(0, 1)]);
    const timer = window.setTimeout(() => {
      void prewarmFamilyMedia(urls);
    }, 3500);
    return () => window.clearTimeout(timer);
  }, [publicHighlights]);

  useEffect(() => {
    if (members.length === 0 && posts.length === 0 && stories.length === 0) return;
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    const urls = [
      ...members.slice(0, 12).map((m) => m.photoUrl),
      ...posts.slice(0, 6).flatMap((p) => [p.imageUrl, ...(p.imageUrls || []).slice(0, 1)]),
      ...stories.slice(0, 6).flatMap((s) => (s.photos || []).slice(0, 1).map((ph) => ph.url)),
    ];
    const timer = window.setTimeout(() => {
      void prewarmFamilyMedia(urls);
    }, 5500);
    return () => window.clearTimeout(timer);
  }, [members, posts, stories]);

  useEffect(() => {
    const onOnline = () => setIsDeviceOnline(true);
    const onOffline = () => setIsDeviceOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const MAX_INITIAL_SYSTEM_ADMINS = 4;

  const claimInitialAdminSlotIfAvailable = async (
    uid: string,
    safeEmail: string
  ): Promise<boolean> => {
    const initRef = doc(db, 'systemBootstrap', 'init');
    return runTransaction(db, async (tx) => {
      const initSnap = await tx.get(initRef);
      const now = serverTimestamp();
      if (!initSnap.exists()) {
        tx.set(initRef, {
          familyId: FAMILY_ID,
          adminUid: uid,
          adminEmail: safeEmail,
          adminUids: [uid],
          adminCount: 1,
          createdAt: now,
          updatedAt: now,
        });
        return true;
      }

      const data = initSnap.data() as {
        adminUid?: string;
        adminUids?: string[];
      };
      const existingUids = Array.isArray(data.adminUids)
        ? data.adminUids.filter((id): id is string => typeof id === 'string' && id.length > 0)
        : data.adminUid
          ? [data.adminUid]
          : [];

      if (existingUids.includes(uid)) {
        return true;
      }

      if (existingUids.length < MAX_INITIAL_SYSTEM_ADMINS) {
        const nextUids = [...existingUids, uid];
        tx.update(initRef, {
          adminUids: nextUids,
          adminCount: nextUids.length,
          updatedAt: now,
        });
        return true;
      }

      return false;
    });
  };

  const hydrateAuthenticatedUser = async (user: User) => {
    setBootProfileError(null);
    setFirebasePermissionBlocked(false);

    const cached = readCachedUserAccount(user.uid);
    if (cached) {
      setUserAccount(cached);
      saveOfflineSession(cached);
      setAuthReady(true);
    }

    if (typeof navigator !== 'undefined' && !navigator.onLine && cached) {
      return;
    }

    try {
      const isOnlineNow = typeof navigator === 'undefined' ? true : navigator.onLine;
      if (isOnlineNow) {
        await ensureFreshAuthToken(false);
      }

      const userRef = doc(db, 'users', user.uid);
      let snap;
      if (!isOnlineNow) {
        snap = await Promise.race([
          getDoc(userRef),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error('offline-read-timeout')), 2500)
          ),
        ]);
      } else {
        try {
          snap = await getDoc(userRef);
        } catch (readErr) {
          if (isPermissionDeniedError(readErr)) {
            await ensureFreshAuthToken(true);
            snap = await getDoc(userRef);
          } else {
            throw readErr;
          }
        }
      }

      if (snap.exists()) {
        let fresh = snap.data() as UserAccount;
        const safeEmail = (fresh.email || user.email || 'membro@nkanga.ao').slice(0, 160);
        const isBootAdmin =
          user.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();

        if (fresh.status === 'pending' && fresh.role === 'member') {
          const claimedSlot = await claimInitialAdminSlotIfAvailable(user.uid, safeEmail).catch(
            () => false
          );
          if (claimedSlot || isBootAdmin) {
            const now = serverTimestamp();
            const safeVillage =
              fresh.village && fresh.village.trim().length >= 2 ? fresh.village.trim() : 'Tanga';
            const batch = writeBatch(db);
            batch.set(doc(db, 'admins', user.uid), {
              uid: user.uid,
              email: safeEmail,
              grantedBy: 'system_bootstrap',
              createdAt: now,
            });
            const resolvedCat = 'familia' as const;
            const resolvedLin =
              fresh.lineageType &&
              fresh.lineageType !== 'amigo' &&
              fresh.lineageType !== 'convidado'
                ? fresh.lineageType
                : 'familia_materna';
            batch.update(userRef, {
              role: 'super_admin',
              status: 'active',
              profileCategory: resolvedCat,
              lineageType: resolvedLin,
              updatedAt: now,
            });
            batch.set(
              doc(db, 'memberDirectory', user.uid),
              {
                uid: user.uid,
                familyId: FAMILY_ID,
                ...(fresh.username ? { username: fresh.username } : {}),
                displayName: fresh.displayName,
                role: 'super_admin',
                profileCategory: resolvedCat,
                lineageType: resolvedLin,
                ...(fresh.familyName ? { familyName: fresh.familyName } : {}),
                village: safeVillage,
                ...(fresh.country ? { country: fresh.country } : {}),
                ...(fresh.provinceOrCity ? { provinceOrCity: fresh.provinceOrCity } : {}),
                ...(fresh.photoUrl ? { photoUrl: fresh.photoUrl } : {}),
                status: 'active',
                isOnline: true,
                lastSeenAt: now,
                updatedAt: now,
              },
              { merge: true }
            );
            await batch.commit();
            fresh = {
              ...fresh,
              role: 'super_admin',
              status: 'active',
              profileCategory: resolvedCat,
              lineageType: resolvedLin,
            };
          }
        }

        cacheUserAccount(fresh);
        setUserAccount(fresh);
        setFirebasePermissionBlocked(false);
      } else {
        const safeEmail = (user.email || 'membro@nkanga.ao').slice(0, 160);
        const draft = readPendingRegistrationDraft(safeEmail);

        const rawName = (
          draft?.displayName ||
          user.displayName ||
          user.email?.split('@')[0] ||
          'Familiar Ne Nkanga'
        )
          .trim()
          .slice(0, 120);
        const safeDisplayName = rawName.length >= 2 ? rawName : 'Familiar Ne Nkanga';
        const rawVillage = (draft?.village || 'Tanga').trim().slice(0, 80);
        const safeVillage = rawVillage.length >= 2 ? rawVillage : 'Tanga';

        // Optional profile & parent photographs upload from pending registration buffer
        let uploadedPhotoUrl: string | undefined = user.photoURL || undefined;
        let uploadedFatherPhotoUrl: string | undefined;
        let uploadedMotherPhotoUrl: string | undefined;
        try {
          const pendingPhotoData = sessionStorage.getItem(PENDING_PHOTO_STORAGE_KEY);
          if (pendingPhotoData) {
            const photoFile = dataUrlToImageFile(pendingPhotoData, `perfil_${user.uid}.jpg`);
            if (photoFile) {
              const uploaded = await uploadFamilyImage(photoFile);
              uploadedPhotoUrl = uploaded.url;
            }
          }
          const pendingFatherPhoto = sessionStorage.getItem(PENDING_FATHER_PHOTO_KEY);
          if (pendingFatherPhoto) {
            const fFile = dataUrlToImageFile(pendingFatherPhoto, `pai_${user.uid}.jpg`);
            if (fFile) {
              const uploadedF = await uploadFamilyImage(fFile);
              uploadedFatherPhotoUrl = uploadedF.url;
            }
          }
          const pendingMotherPhoto = sessionStorage.getItem(PENDING_MOTHER_PHOTO_KEY);
          if (pendingMotherPhoto) {
            const mFile = dataUrlToImageFile(pendingMotherPhoto, `mae_${user.uid}.jpg`);
            if (mFile) {
              const uploadedM = await uploadFamilyImage(mFile);
              uploadedMotherPhotoUrl = uploadedM.url;
            }
          }
        } catch {
          // Non-blocking: user can also upload photo later
        }

        const isBootAdmin =
          user.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();

        const claimedAdminSlot = await claimInitialAdminSlotIfAvailable(user.uid, safeEmail);
        const shouldBeSuperAdmin = claimedAdminSlot || isBootAdmin;
        const now = serverTimestamp();

        const rawUsernameCandidate = draft?.username
          ? normalizeUsernameInput(draft.username)
          : suggestUsernameFromName(safeDisplayName);
        const baseUsername = isValidUsername(rawUsernameCandidate)
          ? rawUsernameCandidate
          : suggestUsernameFromName(safeDisplayName);
        const usernameFree = await isUsernameAvailable(baseUsername, user.uid);
        const chosenUsername = usernameFree
          ? baseUsername
          : `${baseUsername.slice(0, 34)}_${user.uid.slice(0, 4).toLowerCase()}`;

        const draftFields: Partial<UserAccount> = {
          username: chosenUsername,
          ...(draft?.familyName ? { familyName: draft.familyName } : { familyName: 'Ne Nkanga' }),
          ...(draft?.fatherFamilyName ? { fatherFamilyName: draft.fatherFamilyName } : {}),
          ...(draft?.motherFamilyName ? { motherFamilyName: draft.motherFamilyName } : {}),
          ...(draft?.profileCategory
            ? { profileCategory: draft.profileCategory }
            : { profileCategory: 'familia' }),
          ...(draft?.lineageType
            ? { lineageType: draft.lineageType }
            : { lineageType: 'familia_materna' }),
          ...(draft?.fatherName ? { fatherName: draft.fatherName } : {}),
          ...(draft?.motherName ? { motherName: draft.motherName } : {}),
          ...(draft?.fatherVillage ? { fatherVillage: draft.fatherVillage } : {}),
          ...(draft?.motherVillage ? { motherVillage: draft.motherVillage } : {}),
          ...(draft?.fatherCountry ? { fatherCountry: draft.fatherCountry } : {}),
          ...(draft?.fatherProvince ? { fatherProvince: draft.fatherProvince } : {}),
          ...(draft?.fatherMunicipality ? { fatherMunicipality: draft.fatherMunicipality } : {}),
          ...(uploadedFatherPhotoUrl ? { fatherPhotoUrl: uploadedFatherPhotoUrl } : {}),
          ...(draft?.motherCountry ? { motherCountry: draft.motherCountry } : {}),
          ...(draft?.motherProvince ? { motherProvince: draft.motherProvince } : {}),
          ...(draft?.motherMunicipality ? { motherMunicipality: draft.motherMunicipality } : {}),
          ...(uploadedMotherPhotoUrl ? { motherPhotoUrl: uploadedMotherPhotoUrl } : {}),
          ...(draft?.country ? { country: draft.country } : { country: 'Angola' }),
          ...(draft?.provinceOrCity ? { provinceOrCity: draft.provinceOrCity } : {}),
          ...(draft?.municipality ? { municipality: draft.municipality } : {}),
          ...(draft?.phone ? { phone: draft.phone.replace(/\D/g, '').slice(0, 15) } : {}),
          ...(draft?.address ? { address: draft.address } : {}),
          ...(draft?.birthDate ? { birthDate: draft.birthDate } : {}),
          ...(draft?.gender ? { gender: draft.gender } : {}),
          ...(draft?.documentType ? { documentType: draft.documentType } : {}),
          ...(draft?.documentNumber ? { documentNumber: draft.documentNumber } : {}),
          ...(uploadedPhotoUrl ? { photoUrl: uploadedPhotoUrl } : {}),
        };

        if (shouldBeSuperAdmin) {
          // One of the first 4 registrations (or bootstrapped admin) becomes General System Administrator
          const batch = writeBatch(db);
          batch.set(doc(db, 'admins', user.uid), {
            uid: user.uid,
            email: safeEmail,
            grantedBy: 'system_bootstrap',
            createdAt: now,
          });
          const adminProfile: UserAccount = {
            uid: user.uid,
            familyId: FAMILY_ID,
            displayName: safeDisplayName,
            email: safeEmail,
            role: 'super_admin',
            status: 'active',
            village: safeVillage,
            ...draftFields,
            profileCategory: 'familia',
            lineageType:
              draft?.lineageType && draft.profileCategory === 'familia'
                ? draft.lineageType
                : 'familia_materna',
          };
          batch.set(userRef, {
            ...adminProfile,
            createdAt: now,
            updatedAt: now,
          });
          batch.set(doc(db, 'memberDirectory', user.uid), {
            uid: user.uid,
            familyId: FAMILY_ID,
            username: chosenUsername,
            displayName: safeDisplayName,
            role: 'super_admin',
            profileCategory: adminProfile.profileCategory,
            lineageType: adminProfile.lineageType,
            familyName: adminProfile.familyName || 'Ne Nkanga',
            village: adminProfile.village,
            ...(adminProfile.country ? { country: adminProfile.country } : {}),
            ...(adminProfile.provinceOrCity
              ? { provinceOrCity: adminProfile.provinceOrCity }
              : {}),
            ...(uploadedPhotoUrl ? { photoUrl: uploadedPhotoUrl } : {}),
            status: 'active',
            isOnline: true,
            lastSeenAt: now,
            updatedAt: now,
          });
          await batch.commit();
          setUserAccount(adminProfile);
        } else {
          // 5th+ registrations start pending approval from System Admin or Elders
          const pendingProfile: UserAccount = {
            uid: user.uid,
            familyId: FAMILY_ID,
            displayName: safeDisplayName,
            email: safeEmail,
            role: 'member',
            status: 'pending',
            village: safeVillage,
            ...draftFields,
          };
          await setDoc(userRef, {
            ...pendingProfile,
            createdAt: now,
            updatedAt: now,
          });
          setUserAccount(pendingProfile);
        }

        void claimOrUpdateUsernameIndex({
          uid: user.uid,
          email: safeEmail,
          username: chosenUsername,
        }).catch(() => undefined);

        const savedSnap = await getDoc(userRef);
        if (savedSnap.exists()) {
          cacheUserAccount(savedSnap.data() as UserAccount);
        }
        localStorage.removeItem(PENDING_REG_STORAGE_KEY);
        sessionStorage.removeItem(PENDING_PHOTO_STORAGE_KEY);
        sessionStorage.removeItem(PENDING_FATHER_PHOTO_KEY);
        sessionStorage.removeItem(PENDING_MOTHER_PHOTO_KEY);
      }
    } catch (error) {
      const fallback = readCachedUserAccount(user.uid) || readOfflineSession();
      if (isPermissionDeniedError(error)) {
        setFirebasePermissionBlocked(true);
        if (fallback) {
          setUserAccount(fallback);
        } else {
          setUserAccount(null);
        }
        setBootProfileError(
          `Permissão recusada no Firebase (projeto "${FIREBASE_WEB_CONFIG.projectId}"). Publique o ficheiro firestore.rules no Firebase Console (Firestore Database → Regras → Publicar) para permitir guardar e ler os dados.`
        );
        return;
      }
      if (fallback) {
        setUserAccount(fallback);
      } else {
        setBootProfileError(
          error instanceof Error
            ? `Não foi possível guardar ou carregar o seu perfil no Firebase (${error.message}).`
            : 'Erro ao carregar o perfil familiar.'
        );
      }
    } finally {
      setAuthReady(true);
    }
  };

  // 2. Auth State, Registration Hydration & First-4 Admins Bootstrap vs Pending Approval
  useEffect(() => {
    let cancelled = false;
    let unsub: (() => void) | undefined;

    void getRedirectResult(auth).catch(() => undefined);

    void authPersistenceReady
      .then(async () => {
        if (typeof auth.authStateReady === 'function') {
          await auth.authStateReady().catch(() => undefined);
        }
        if (cancelled) return;
        unsub = onAuthStateChanged(auth, async (user) => {
          if (cancelled) return;
          setFirebaseUser(user);
          setBootProfileError(null);
          if (!user) {
            setUserAccount(null);
            // Keep offline vault session intact even after internet returns until explicit sign-out
            const savedOffline = readOfflineSession();
            if (savedOffline) {
              setOfflineAccount(savedOffline);
            }
            setShowAuthScreen(false);
            setAuthReady(true);
            return;
          }

          setOfflineAccount(null);
          await hydrateAuthenticatedUser(user);
        });
      })
      .catch(() => {
        if (!cancelled) {
          const savedOffline = readOfflineSession();
          if (savedOffline) {
            setOfflineAccount(savedOffline);
          }
          setAuthReady(true);
        }
      });

    return () => {
      cancelled = true;
      if (unsub) unsub();
    };
  }, []);

  // Live listener on current user's account doc so pending -> active updates immediately upon Elder/Admin approval
  useEffect(() => {
    if (!authReady || !firebaseUser) return;
    const unsub = onSnapshot(
      doc(db, 'users', firebaseUser.uid),
      (snap) => {
        if (snap.exists()) {
          const next = snap.data() as UserAccount;
          cacheUserAccount(next);
          setUserAccount(next);
          setBootProfileError(null);
        }
      },
      () => {
        // Ignore transient read errors during offline or bootstrap commit
      }
    );
    return unsub;
  }, [authReady, firebaseUser]);

  const effectiveAccount = userAccount || offlineAccount;
  const activeUid = effectiveAccount?.status === 'active' ? effectiveAccount.uid : null;
  const activeRole = effectiveAccount?.role;
  const isElderOrAdmin = activeRole === 'super_admin' || activeRole === 'elder';
  const isCoreFamilyMember = Boolean(
    effectiveAccount &&
      (effectiveAccount.role === 'super_admin' ||
        effectiveAccount.role === 'elder' ||
        (effectiveAccount.profileCategory !== 'amigo' &&
          effectiveAccount.profileCategory !== 'convidado' &&
          effectiveAccount.lineageType !== 'amigo' &&
          effectiveAccount.lineageType !== 'convidado'))
  );

  // Sync React state live when local optimistic mutations update offline cache snapshots
  useEffect(() => {
    const onCacheUpdated = (ev: Event) => {
      const key = (ev as CustomEvent<{ key?: string }>).detail?.key;
      if (!key) return;
      switch (key) {
        case 'members': {
          const next = readOfflineSnapshot<FamilyMember[]>('members');
          if (next) {
            setMembers(deduplicateFamilyMembers(overlayPendingReplayOps('members', next)));
            setMembersLoaded(true);
          }
          break;
        }
        case 'posts': {
          const next = readOfflineSnapshot<SocialPost[]>('posts');
          if (next) setPosts(overlayPendingReplayOps('posts', next));
          break;
        }
        case 'pendingPosts': {
          const next = readOfflineSnapshot<PendingPost[]>('pendingPosts');
          if (next) setPendingPosts(overlayPendingReplayOps('pendingPosts', next));
          break;
        }
        case 'contributions': {
          const next = readOfflineSnapshot<Contribution[]>('contributions');
          if (next) setContributions(overlayPendingReplayOps('contributions', next));
          break;
        }
        case 'expenses': {
          const next = readOfflineSnapshot<Expense[]>('expenses');
          if (next) setExpenses(overlayPendingReplayOps('expenses', next));
          break;
        }
        case 'loans': {
          const next = readOfflineSnapshot<FamilyLoan[]>('loans');
          if (next) setLoans(overlayPendingReplayOps('loans', next));
          break;
        }
        case 'enterprises': {
          const next = readOfflineSnapshot<FamilyEnterprise[]>('enterprises');
          if (next) setEnterprises(overlayPendingReplayOps('enterprises', next));
          break;
        }
        case 'events': {
          const next = readOfflineSnapshot<FamilyEvent[]>('events');
          if (next) setEvents(overlayPendingReplayOps('events', next));
          break;
        }
        case 'stories': {
          const next = readOfflineSnapshot<FamilyStory[]>('stories');
          if (next) setStories(overlayPendingReplayOps('stories', next));
          break;
        }
        case 'documents': {
          const next = readOfflineSnapshot<FamilyDocument[]>('documents');
          if (next) setDocuments(overlayPendingReplayOps('documents', next));
          break;
        }
        case 'memberDocuments': {
          const next = readOfflineSnapshot<MemberUploadedDocument[]>('memberDocuments');
          if (next) setMemberDocuments(overlayPendingReplayOps('memberDocuments', next));
          break;
        }
        case 'kinshipAssertions': {
          const next = readOfflineSnapshot<KinshipAssertion[]>('kinshipAssertions');
          if (next) setKinshipAssertions(overlayPendingReplayOps('kinshipAssertions', next));
          break;
        }
        case 'communications': {
          const next = readOfflineSnapshot<FamilyCommunication[]>('communications');
          if (next) setCommunications(overlayPendingReplayOps('communications', next));
          break;
        }
        case 'fileDownloadRequests': {
          const next = readOfflineSnapshot<FileDownloadRequest[]>('fileDownloadRequests');
          if (next) setFileRequests(overlayPendingReplayOps('fileDownloadRequests', next));
          break;
        }
        case 'deathReports': {
          const next = readOfflineSnapshot<DeathReport[]>('deathReports');
          if (next) setDeathReports(overlayPendingReplayOps('deathReports', next));
          break;
        }
        case 'passwordSupportRequests': {
          const next = readOfflineSnapshot<PasswordSupportRequest[]>('passwordSupportRequests');
          if (next) setPasswordRequests(overlayPendingReplayOps('passwordSupportRequests', next));
          break;
        }
        case 'traditionalDiseases': {
          const next = readOfflineSnapshot<TraditionalDisease[]>('traditionalDiseases');
          if (next) setTraditionalDiseases(overlayPendingReplayOps('traditionalDiseases', next));
          break;
        }
        case 'traditionalRemedies': {
          const next = readOfflineSnapshot<TraditionalRemedy[]>('traditionalRemedies');
          if (next) setTraditionalRemedies(overlayPendingReplayOps('traditionalRemedies', next));
          break;
        }
        case 'familySettings': {
          const next = readOfflineSnapshot<FamilySettings>('familySettings');
          if (next) setSettings(next);
          break;
        }
        case '__all__': {
          const mems = readOfflineSnapshot<FamilyMember[]>('members');
          if (mems) {
            setMembers(deduplicateFamilyMembers(overlayPendingReplayOps('members', mems)));
            if (mems.length > 0) setMembersLoaded(true);
          }
          const dir = readOfflineSnapshot<MemberDirectoryEntry[]>('memberDirectory');
          if (dir) setDirectory(dir);
          const pos = readOfflineSnapshot<SocialPost[]>('posts');
          if (pos) setPosts(overlayPendingReplayOps('posts', pos));
          const pPos = readOfflineSnapshot<PendingPost[]>('pendingPosts');
          if (pPos) setPendingPosts(overlayPendingReplayOps('pendingPosts', pPos));
          const cons = readOfflineSnapshot<Contribution[]>('contributions');
          if (cons) setContributions(overlayPendingReplayOps('contributions', cons));
          const exps = readOfflineSnapshot<Expense[]>('expenses');
          if (exps) setExpenses(overlayPendingReplayOps('expenses', exps));
          const lns = readOfflineSnapshot<FamilyLoan[]>('loans');
          if (lns) setLoans(overlayPendingReplayOps('loans', lns));
          const ents = readOfflineSnapshot<FamilyEnterprise[]>('enterprises');
          if (ents) setEnterprises(overlayPendingReplayOps('enterprises', ents));
          const evs = readOfflineSnapshot<FamilyEvent[]>('events');
          if (evs) setEvents(overlayPendingReplayOps('events', evs));
          const sts = readOfflineSnapshot<FamilyStory[]>('stories');
          if (sts) setStories(overlayPendingReplayOps('stories', sts));
          const docs = readOfflineSnapshot<FamilyDocument[]>('documents');
          if (docs) setDocuments(overlayPendingReplayOps('documents', docs));
          const mDocs = readOfflineSnapshot<MemberUploadedDocument[]>('memberDocuments');
          if (mDocs) setMemberDocuments(overlayPendingReplayOps('memberDocuments', mDocs));
          const kins = readOfflineSnapshot<KinshipAssertion[]>('kinshipAssertions');
          if (kins) setKinshipAssertions(overlayPendingReplayOps('kinshipAssertions', kins));
          const comms = readOfflineSnapshot<FamilyCommunication[]>('communications');
          if (comms) setCommunications(overlayPendingReplayOps('communications', comms));
          const reqs = readOfflineSnapshot<FileDownloadRequest[]>('fileDownloadRequests');
          if (reqs) setFileRequests(overlayPendingReplayOps('fileDownloadRequests', reqs));
          const dReps = readOfflineSnapshot<DeathReport[]>('deathReports');
          if (dReps) setDeathReports(overlayPendingReplayOps('deathReports', dReps));
          const pReqs = readOfflineSnapshot<PasswordSupportRequest[]>('passwordSupportRequests');
          if (pReqs) setPasswordRequests(overlayPendingReplayOps('passwordSupportRequests', pReqs));
          const td = readOfflineSnapshot<TraditionalDisease[]>('traditionalDiseases');
          if (td) setTraditionalDiseases(overlayPendingReplayOps('traditionalDiseases', td));
          const tr = readOfflineSnapshot<TraditionalRemedy[]>('traditionalRemedies');
          if (tr) setTraditionalRemedies(overlayPendingReplayOps('traditionalRemedies', tr));
          const fs = readOfflineSnapshot<FamilySettings>('familySettings');
          if (fs) setSettings(fs);
          const pubH = readOfflineSnapshot<PublicHighlight[]>('publicHighlights');
          if (pubH) setPublicHighlights(pubH);
          const pubE = readOfflineSnapshot<PublicEvent[]>('publicEvents');
          if (pubE) setPublicEvents(pubE);
          break;
        }
        default:
          break;
      }
    };
    window.addEventListener('nkanga-offline-cache-updated', onCacheUpdated);
    return () => window.removeEventListener('nkanga-offline-cache-updated', onCacheUpdated);
  }, []);

  // Automatically refresh auth token, re-hydrate account, and sync queued offline mutations when online
  useEffect(() => {
    if (!authReady || !firebaseUser || !isDeviceOnline) return;
    let cancelled = false;

    const timer = setTimeout(() => {
      void (async () => {
        if (cancelled) return;
        await ensureFreshAuthToken(true);
        if (cancelled) return;
        await hydrateAuthenticatedUser(firebaseUser);
        if (cancelled) return;
        const pendingBefore = getSyncSnapshot().replayCount;
        const syncedOk = await syncPendingWritesNow();
        const pendingAfter = getSyncSnapshot().replayCount;
        const syncedNowCount = Math.max(0, pendingBefore - pendingAfter);
        const actor = userAccount || offlineAccount;
        if (syncedOk && syncedNowCount > 0 && actor && actor.status === 'active') {
          void recordAuditLog(
            { uid: actor.uid, displayName: actor.displayName, role: actor.role },
            'SINCRONIZACAO_OFFLINE',
            `${syncedNowCount} alteração(ões) guardada(s) offline sincronizada(s) automaticamente com o Firebase.`,
            actor.uid,
            {
              category: 'sincronizacao',
              severity: 'info',
              targetType: 'sync_queue',
              targetName: 'Fila Offline',
              metadata: { syncedCount: syncedNowCount, remainingCount: pendingAfter },
            }
          );
        }
      })();
    }, 500);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [authReady, firebaseUser, isDeviceOnline]);

  // Capture permanent offline sync batch errors in the system audit trail
  useEffect(() => {
    const onSyncDone = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{
          syncedCount?: number;
          errorCount?: number;
          remaining?: number;
          lastError?: string;
        }>
      ).detail;
      if (!detail || !detail.errorCount) return;
      const actor = userAccount || offlineAccount;
      if (!actor || actor.status !== 'active') return;
      recordSyncBatchAudit(
        { uid: actor.uid, displayName: actor.displayName, role: actor.role },
        detail.syncedCount || 0,
        detail.errorCount,
        detail.remaining || 0,
        detail.lastError
      );
    };
    window.addEventListener('nkanga-sync-completed', onSyncDone);
    return () => window.removeEventListener('nkanga-sync-completed', onSyncDone);
  }, [userAccount, offlineAccount]);

  // Log authenticated session start (online or offline vault) once per active user
  useEffect(() => {
    if (!authReady || !effectiveAccount || effectiveAccount.status !== 'active') return;
    if (sessionAuditLoggedUidRef.current === effectiveAccount.uid) return;
    sessionAuditLoggedUidRef.current = effectiveAccount.uid;
    const isOfflineMode = !firebaseUser || !isDeviceOnline;
    void recordAuditLog(
      {
        uid: effectiveAccount.uid,
        displayName: effectiveAccount.displayName,
        role: effectiveAccount.role,
      },
      isOfflineMode ? 'LOGIN_OFFLINE' : 'LOGIN_SESSAO',
      isOfflineMode
        ? `Sessão iniciada em modo offline (${effectiveAccount.email}).`
        : `Sessão autenticada na plataforma (${effectiveAccount.email}).`,
      effectiveAccount.uid,
      {
        category: 'autenticacao',
        severity: 'info',
        targetType: 'session',
        targetName: effectiveAccount.email,
        metadata: {
          email: effectiveAccount.email,
          username: effectiveAccount.username,
          lineageType: effectiveAccount.lineageType,
          authMode: firebaseUser ? 'firebase' : 'offline_vault',
        },
      }
    );
  }, [authReady, effectiveAccount?.uid, effectiveAccount?.status, firebaseUser, isDeviceOnline]);

  // 3. Online Presence Synchronization for Chat & Active Directory
  useEffect(() => {
    if (!authReady || !activeUid || !userAccount || !firebaseUser) return;

    const dirRef = doc(db, 'memberDirectory', activeUid);
    const setPresence = (online: boolean) => {
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;
      void setDoc(
        dirRef,
        {
          uid: activeUid,
          familyId: FAMILY_ID,
          ...(userAccount.username ? { username: userAccount.username } : {}),
          displayName: userAccount.displayName,
          role: userAccount.role,
          profileCategory: userAccount.profileCategory || 'familia',
          lineageType: userAccount.lineageType || 'familia_materna',
          ...(userAccount.familyName ? { familyName: userAccount.familyName } : {}),
          village: userAccount.village,
          ...(userAccount.country ? { country: userAccount.country } : {}),
          ...(userAccount.provinceOrCity
            ? { provinceOrCity: userAccount.provinceOrCity }
            : {}),
          ...(userAccount.photoUrl ? { photoUrl: userAccount.photoUrl } : {}),
          status: 'active',
          isOnline: online,
          lastSeenAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: true }
      ).catch(() => undefined);
    };

    setPresence(true);

    const onVisibility = () => {
      setPresence(document.visibilityState === 'visible');
    };
    const onPageHide = () => {
      setPresence(false);
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      setPresence(false);
    };
  }, [
    authReady,
    activeUid,
    userAccount?.username,
    userAccount?.displayName,
    userAccount?.familyName,
    userAccount?.role,
    userAccount?.profileCategory,
    userAccount?.lineageType,
    userAccount?.photoUrl,
  ]);

  // 4. Internal Real-time Firestore Subscriptions (Strictly gated on role/category)
  useEffect(() => {
    if (!authReady || !activeUid || !firebaseUser) return;

    directoryHydratedRef.current = false;
    convHydratedRef.current = false;

    const qDirectory = query(
      collection(db, 'memberDirectory'),
      where('familyId', '==', FAMILY_ID),
      limit(250)
    );
    const unsubDirectory = onSnapshot(
      qDirectory,
      (snap) => {
        const list = snap.docs.map((d) => d.data() as MemberDirectoryEntry);
        directoryRef.current = list;
        const nextOnlineSet = new Set(
          list
            .filter((entry) => entry.isOnline && entry.status === 'active')
            .map((entry) => entry.uid)
        );
        if (directoryHydratedRef.current && !snap.metadata.fromCache) {
          const newlyOnline = list.filter(
            (entry) =>
              entry.uid !== activeUid &&
              entry.isOnline &&
              entry.status === 'active' &&
              !prevOnlineUidsRef.current.has(entry.uid)
          );
          if (newlyOnline.length > 0) {
            const added: AppNotificationItem[] = newlyOnline.map((entry) => ({
              id: `online_${entry.uid}_${Date.now()}`,
              type: 'online',
              title: `${entry.displayName} ficou online`,
              body: `${entry.provinceOrCity || entry.village || 'Família Ne Nkanga'} · Disponível para conversar`,
              timestamp: Date.now(),
              read: false,
              peerUid: entry.uid,
            }));
            setNotifications((prev) => [...added, ...prev].slice(0, 30));
            playOnlineNotificationSound();
          }
        }
        prevOnlineUidsRef.current = nextOnlineSet;
        if (!snap.metadata.fromCache || list.length > 0) {
          directoryHydratedRef.current = true;
        }
        if (snap.metadata.fromCache && list.length === 0 && (readOfflineSnapshot<MemberDirectoryEntry[]>('memberDirectory')?.length ?? 0) > 0) {
          return;
        }
        setDirectory(list);
        writeOfflineSnapshot('memberDirectory', list);
      },
      (err) => console.warn('memberDirectory snapshot warning:', err.message)
    );

    let unsubConversations: (() => void) | undefined;
    if (isCoreFamilyMember) {
      const qConversations = query(
        collection(db, 'conversations'),
        where('familyId', '==', FAMILY_ID),
        where('participants', 'array-contains', activeUid),
        limit(40)
      );
      unsubConversations = onSnapshot(
        qConversations,
        (snap) => {
          const nextTimestamps = new Map<string, number>();
          const newAlerts: AppNotificationItem[] = [];

          for (const docSnap of snap.docs) {
            const conv = docSnap.data() as Omit<Conversation, 'id'>;
            const updatedSec =
              (conv.updatedAt as { seconds?: number } | undefined)?.seconds || 0;
            nextTimestamps.set(docSnap.id, updatedSec);

            if (
              convHydratedRef.current &&
              !snap.metadata.hasPendingWrites &&
              conv.lastSenderUid !== activeUid
            ) {
              const prevSec = prevConvTimestampsRef.current.get(docSnap.id);
              if (prevSec === undefined || updatedSec > prevSec) {
                const senderPeer = directoryRef.current.find(
                  (d) => d.uid === conv.lastSenderUid
                );
                const senderName = senderPeer?.displayName || 'Familiar Ne Nkanga';
                newAlerts.push({
                  id: `msg_${docSnap.id}_${updatedSec || Date.now()}`,
                  type: 'message',
                  title: `Nova mensagem de ${senderName}`,
                  body: conv.lastMessage || 'Nova mensagem recebida.',
                  timestamp: Date.now(),
                  read: false,
                  peerUid: conv.lastSenderUid,
                });
              }
            }
          }

          prevConvTimestampsRef.current = nextTimestamps;
          if (!snap.metadata.fromCache || snap.docs.length > 0) {
            convHydratedRef.current = true;
          }

          if (newAlerts.length > 0) {
            setNotifications((prev) => [...newAlerts, ...prev].slice(0, 30));
            playMessageNotificationSound();
          }
        },
        () => undefined
      );
    }

    const qPosts = query(
      collection(db, 'posts'),
      where('familyId', '==', FAMILY_ID),
      limit(250)
    );
    const unsubPosts = onSnapshot(
      qPosts,
      (snap) => {
        const list = overlayPendingReplayOps(
          'posts',
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<SocialPost, 'id'>),
          }))
        );
        if (snap.metadata.fromCache && snap.docs.length === 0 && (readOfflineSnapshot<SocialPost[]>('posts')?.length ?? 0) > 0) {
          return;
        }
        setPosts(list);
        writeOfflineSnapshot('posts', list);
      },
      (err) => console.warn('posts snapshot warning:', err.message)
    );

    const qEvents = query(
      collection(db, 'events'),
      where('familyId', '==', FAMILY_ID),
      limit(150)
    );
    const unsubEvents = onSnapshot(
      qEvents,
      (snap) => {
        const list = overlayPendingReplayOps(
          'events',
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<FamilyEvent, 'id'>),
          }))
        );
        if (snap.metadata.fromCache && snap.docs.length === 0 && (readOfflineSnapshot<FamilyEvent[]>('events')?.length ?? 0) > 0) {
          return;
        }
        setEvents(list);
        writeOfflineSnapshot('events', list);
      },
      (err) => console.warn('events snapshot warning:', err.message)
    );

    const qComms = query(
      collection(db, 'communications'),
      where('familyId', '==', FAMILY_ID),
      limit(150)
    );
    const unsubComms = onSnapshot(
      qComms,
      (snap) => {
        const list = overlayPendingReplayOps(
          'communications',
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<FamilyCommunication, 'id'>),
          }))
        );
        if (snap.metadata.fromCache && snap.docs.length === 0 && (readOfflineSnapshot<FamilyCommunication[]>('communications')?.length ?? 0) > 0) {
          return;
        }
        setCommunications(list);
        writeOfflineSnapshot('communications', list);
      },
      (err) => console.warn('communications snapshot warning:', err.message)
    );

    // Pending social posts (all for Admin/Elder, own submissions for non-core)
    const qPendingPosts =
      activeRole === 'super_admin' || activeRole === 'elder'
        ? query(
            collection(db, 'pendingPosts'),
            where('familyId', '==', FAMILY_ID),
            limit(100)
          )
        : query(
            collection(db, 'pendingPosts'),
            where('familyId', '==', FAMILY_ID),
            where('authorUid', '==', activeUid),
            limit(40)
          );
    const unsubPendingPosts = onSnapshot(
      qPendingPosts,
      (snap) => {
        const list = overlayPendingReplayOps(
          'pendingPosts',
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<PendingPost, 'id'>),
          }))
        );
        if (snap.metadata.fromCache && snap.docs.length === 0 && (readOfflineSnapshot<PendingPost[]>('pendingPosts')?.length ?? 0) > 0) {
          return;
        }
        setPendingPosts(list);
        writeOfflineSnapshot('pendingPosts', list);
      },
      () => undefined
    );

    // Core Family Members Only: civil registry, finances, official docs, protected file requests, death reports, kinship assertions
    let unsubMembers: (() => void) | undefined;
    let unsubContribs: (() => void) | undefined;
    let unsubExpenses: (() => void) | undefined;
    let unsubLoans: (() => void) | undefined;
    let unsubEnts: (() => void) | undefined;
    let unsubDocs: (() => void) | undefined;
    let unsubStories: (() => void) | undefined;
    let unsubMemberDocs: (() => void) | undefined;
    let unsubKinships: (() => void) | undefined;
    let unsubFileReqs: (() => void) | undefined;
    let unsubDeathReports: (() => void) | undefined;
    let unsubTraditionalDiseases: (() => void) | undefined;
    let unsubTraditionalRemedies: (() => void) | undefined;

    if (isCoreFamilyMember) {
      unsubMemberDocs = onSnapshot(
        query(
          collection(db, 'memberDocuments'),
          where('familyId', '==', FAMILY_ID),
          limit(200)
        ),
        (snap) => {
          const list = overlayPendingReplayOps(
            'memberDocuments',
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<MemberUploadedDocument, 'id'>),
            }))
          );
          if (snap.metadata.fromCache && snap.docs.length === 0 && (readOfflineSnapshot<MemberUploadedDocument[]>('memberDocuments')?.length ?? 0) > 0) {
            return;
          }
          setMemberDocuments(list);
          writeOfflineSnapshot('memberDocuments', list);
        },
        (err) => console.warn('memberDocuments snapshot warning:', err.message)
      );
      unsubMembers = onSnapshot(
        query(collection(db, 'members'), where('familyId', '==', FAMILY_ID), limit(250)),
        (snap) => {
          const rawList = overlayPendingReplayOps(
            'members',
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<FamilyMember, 'id'>),
            }))
          );
          if (snap.metadata.fromCache && snap.docs.length === 0 && (readOfflineSnapshot<FamilyMember[]>('members')?.length ?? 0) > 0) {
            setMembersLoaded(true);
            return;
          }
          const list = deduplicateFamilyMembers(rawList);
          setMembers(list);
          setMembersLoaded(true);
          writeOfflineSnapshot('members', list);
        },
        (err) => {
          console.warn('members snapshot warning:', err.message);
          setMembersLoaded(true);
        }
      );

      unsubContribs = onSnapshot(
        query(
          collection(db, 'contributions'),
          where('familyId', '==', FAMILY_ID),
          limit(1000)
        ),
        (snap) => {
          const list = overlayPendingReplayOps(
            'contributions',
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<Contribution, 'id'>),
            }))
          );
          if (snap.metadata.fromCache && snap.docs.length === 0 && (readOfflineSnapshot<Contribution[]>('contributions')?.length ?? 0) > 0) {
            return;
          }
          setContributions(list);
          writeOfflineSnapshot('contributions', list);
        },
        (err) => console.warn('contributions snapshot warning:', err.message)
      );

      unsubExpenses = onSnapshot(
        query(collection(db, 'expenses'), where('familyId', '==', FAMILY_ID), limit(1000)),
        (snap) => {
          const list = overlayPendingReplayOps(
            'expenses',
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<Expense, 'id'>),
            }))
          );
          if (snap.metadata.fromCache && snap.docs.length === 0 && (readOfflineSnapshot<Expense[]>('expenses')?.length ?? 0) > 0) {
            return;
          }
          setExpenses(list);
          writeOfflineSnapshot('expenses', list);
        },
        (err) => console.warn('expenses snapshot warning:', err.message)
      );

      unsubLoans = onSnapshot(
        query(collection(db, 'loans'), where('familyId', '==', FAMILY_ID), limit(1000)),
        (snap) => {
          const list = overlayPendingReplayOps(
            'loans',
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<FamilyLoan, 'id'>),
            }))
          );
          if (snap.metadata.fromCache && snap.docs.length === 0 && (readOfflineSnapshot<FamilyLoan[]>('loans')?.length ?? 0) > 0) {
            return;
          }
          setLoans(list);
          writeOfflineSnapshot('loans', list);
        },
        (err) => console.warn('loans snapshot warning:', err.message)
      );

      unsubEnts = onSnapshot(
        query(collection(db, 'enterprises'), where('familyId', '==', FAMILY_ID), limit(300)),
        (snap) => {
          const list = overlayPendingReplayOps(
            'enterprises',
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<FamilyEnterprise, 'id'>),
            }))
          );
          if (snap.metadata.fromCache && snap.docs.length === 0 && (readOfflineSnapshot<FamilyEnterprise[]>('enterprises')?.length ?? 0) > 0) {
            return;
          }
          setEnterprises(list);
          writeOfflineSnapshot('enterprises', list);
        },
        (err) => console.warn('enterprises snapshot warning:', err.message)
      );

      unsubDocs = onSnapshot(
        query(collection(db, 'documents'), where('familyId', '==', FAMILY_ID), limit(300)),
        (snap) => {
          const list = overlayPendingReplayOps(
            'documents',
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<FamilyDocument, 'id'>),
            }))
          );
          if (snap.metadata.fromCache && snap.docs.length === 0 && (readOfflineSnapshot<FamilyDocument[]>('documents')?.length ?? 0) > 0) {
            return;
          }
          setDocuments(list);
          writeOfflineSnapshot('documents', list);
        },
        (err) => console.warn('documents snapshot warning:', err.message)
      );

      unsubStories = onSnapshot(
        query(collection(db, 'stories'), where('familyId', '==', FAMILY_ID), limit(300)),
        (snap) => {
          const list = overlayPendingReplayOps(
            'stories',
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<FamilyStory, 'id'>),
            }))
          );
          if (snap.metadata.fromCache && snap.docs.length === 0 && (readOfflineSnapshot<FamilyStory[]>('stories')?.length ?? 0) > 0) {
            return;
          }
          setStories(list);
          writeOfflineSnapshot('stories', list);
        },
        (err) => console.warn('stories snapshot warning:', err.message)
      );

      const qFileReqs =
        activeRole === 'super_admin' || activeRole === 'elder'
          ? query(
              collection(db, 'fileDownloadRequests'),
              where('familyId', '==', FAMILY_ID),
              limit(100)
            )
          : query(
              collection(db, 'fileDownloadRequests'),
              where('familyId', '==', FAMILY_ID),
              where('requesterUid', '==', activeUid),
              limit(40)
            );

      unsubFileReqs = onSnapshot(
        qFileReqs,
        (snap) => {
          const list = overlayPendingReplayOps(
            'fileDownloadRequests',
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<FileDownloadRequest, 'id'>),
            }))
          );
          if (snap.metadata.fromCache && snap.docs.length === 0 && (readOfflineSnapshot<FileDownloadRequest[]>('fileDownloadRequests')?.length ?? 0) > 0) {
            return;
          }
          setFileRequests(list);
          writeOfflineSnapshot('fileDownloadRequests', list);
        },
        () => undefined
      );

      unsubDeathReports = onSnapshot(
        query(collection(db, 'deathReports'), where('familyId', '==', FAMILY_ID), limit(80)),
        (snap) => {
          const list = overlayPendingReplayOps(
            'deathReports',
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<DeathReport, 'id'>),
            }))
          );
          if (snap.metadata.fromCache && snap.docs.length === 0 && (readOfflineSnapshot<DeathReport[]>('deathReports')?.length ?? 0) > 0) {
            return;
          }
          setDeathReports(list);
          writeOfflineSnapshot('deathReports', list);
        },
        () => undefined
      );

      unsubKinships = onSnapshot(
        query(collection(db, 'kinshipAssertions'), where('familyId', '==', FAMILY_ID), limit(250)),
        (snap) => {
          const list = overlayPendingReplayOps(
            'kinshipAssertions',
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<KinshipAssertion, 'id'>),
            }))
          );
          if (snap.metadata.fromCache && snap.docs.length === 0 && (readOfflineSnapshot<KinshipAssertion[]>('kinshipAssertions')?.length ?? 0) > 0) {
            return;
          }
          setKinshipAssertions(list);
          writeOfflineSnapshot('kinshipAssertions', list);
        },
        () => {
          // Keep offline snapshot
        }
      );

      unsubTraditionalDiseases = onSnapshot(
        query(collection(db, 'traditionalDiseases'), where('familyId', '==', FAMILY_ID), limit(250)),
        (snap) => {
          const list = overlayPendingReplayOps(
            'traditionalDiseases',
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<TraditionalDisease, 'id'>),
            }))
          );
          if (snap.metadata.fromCache && snap.docs.length === 0 && (readOfflineSnapshot<TraditionalDisease[]>('traditionalDiseases')?.length ?? 0) > 0) {
            return;
          }
          setTraditionalDiseases(list);
          writeOfflineSnapshot('traditionalDiseases', list);
        },
        (err) => console.warn('traditionalDiseases snapshot warning:', err.message)
      );

      unsubTraditionalRemedies = onSnapshot(
        query(collection(db, 'traditionalRemedies'), where('familyId', '==', FAMILY_ID), limit(250)),
        (snap) => {
          const list = overlayPendingReplayOps(
            'traditionalRemedies',
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<TraditionalRemedy, 'id'>),
            }))
          );
          if (snap.metadata.fromCache && snap.docs.length === 0 && (readOfflineSnapshot<TraditionalRemedy[]>('traditionalRemedies')?.length ?? 0) > 0) {
            return;
          }
          setTraditionalRemedies(list);
          writeOfflineSnapshot('traditionalRemedies', list);
        },
        (err) => console.warn('traditionalRemedies snapshot warning:', err.message)
      );
    } else {
      setMembers([]);
      setContributions([]);
      setExpenses([]);
      setLoans([]);
      setEnterprises([]);
      setDocuments([]);
      setMemberDocuments([]);
      setStories([]);
      setFileRequests([]);
      setDeathReports([]);
      setKinshipAssertions([]);
      setTraditionalDiseases([]);
      setTraditionalRemedies([]);
    }

    const qPasswordReqs =
      activeRole === 'super_admin'
        ? query(
            collection(db, 'passwordSupportRequests'),
            where('familyId', '==', FAMILY_ID),
            limit(60)
          )
        : query(
            collection(db, 'passwordSupportRequests'),
            where('familyId', '==', FAMILY_ID),
            where('requesterUid', '==', activeUid),
            limit(20)
          );
    const unsubPasswordReqs = onSnapshot(
      qPasswordReqs,
      (snap) => {
        const list = overlayPendingReplayOps(
          'passwordSupportRequests',
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<PasswordSupportRequest, 'id'>),
          }))
        );
        setPasswordRequests(list);
        writeOfflineSnapshot('passwordSupportRequests', list);
      },
      () => undefined
    );

    let unsubPending: (() => void) | undefined;
    if (activeRole === 'super_admin' || activeRole === 'elder') {
      const qPending = query(
        collection(db, 'users'),
        where('status', '==', 'pending'),
        limit(50)
      );
      unsubPending = onSnapshot(
        qPending,
        (snap) => setPendingApprovalsCount(snap.size),
        () => setPendingApprovalsCount(0)
      );
    } else {
      setPendingApprovalsCount(0);
    }

    return () => {
      unsubDirectory();
      if (unsubConversations) unsubConversations();
      unsubPosts();
      unsubPendingPosts();
      unsubEvents();
      unsubComms();
      if (unsubMembers) unsubMembers();
      if (unsubContribs) unsubContribs();
      if (unsubExpenses) unsubExpenses();
      if (unsubLoans) unsubLoans();
      if (unsubEnts) unsubEnts();
      if (unsubDocs) unsubDocs();
      if (unsubStories) unsubStories();
      if (unsubMemberDocs) unsubMemberDocs();
      if (unsubKinships) unsubKinships();
      if (unsubFileReqs) unsubFileReqs();
      if (unsubDeathReports) unsubDeathReports();
      if (unsubTraditionalDiseases) unsubTraditionalDiseases();
      if (unsubTraditionalRemedies) unsubTraditionalRemedies();
      unsubPasswordReqs();
      if (unsubPending) unsubPending();
    };
  }, [authReady, activeUid, activeRole, isCoreFamilyMember, firebaseUser]);

  // Cache registered family names, villages, and non-PII person directory locally for autocomplete across signup, profile, and members
  useEffect(() => {
    const knownNames = extractUniqueFamilyNames(members, directory, settings);
    cacheKnownFamilyNames(knownNames);

    const knownVillages = extractUniqueVillages(members, directory, settings);
    cacheKnownVillages(knownVillages);

    const personEntries = [
      ...members.map((m) => ({
        fullName: m.fullName,
        familyName: m.familyName || 'Ne Nkanga',
        originVillage: m.originVillage || 'Tanga',
        gender: m.gender,
        country: m.country || 'Angola',
        provinceOrCity: m.provinceOrCity || 'Luanda',
        fatherName: m.fatherName,
        motherName: m.motherName,
        generation: m.generation || 2,
        lineageType: m.lineageType || 'familia_materna',
        vitalStatus: m.vitalStatus || 'alive',
      })),
      ...directory.map((d) => ({
        fullName: d.displayName,
        familyName: d.familyName || 'Ne Nkanga',
        originVillage: d.village || 'Tanga',
        gender: 'M' as const,
        country: d.country || 'Angola',
        provinceOrCity: d.provinceOrCity || 'Luanda',
        generation: d.lineageType === 'neto_geracao' ? 3 : 2,
        lineageType: d.lineageType || 'familia_materna',
        vitalStatus: 'alive' as const,
      })),
    ];
    cacheKnownPersonEntries(personEntries);

    cacheKnownGlobalNames([
      ...members.flatMap((m) => [
        { name: m.fullName, source: 'member' as const, subtitle: `${m.familyName || 'Ne Nkanga'} · ${m.originVillage || 'Tanga'}` },
        ...(m.fatherName ? [{ name: m.fatherName, source: 'parent' as const, subtitle: `Pai de ${m.fullName}` }] : []),
        ...(m.motherName ? [{ name: m.motherName, source: 'parent' as const, subtitle: `Mãe de ${m.fullName}` }] : []),
        ...(m.spouseNames || []).map((sp) => ({ name: sp, source: 'spouse' as const, subtitle: `Cônjuge de ${m.fullName}` })),
      ]),
      ...directory.map((d) => ({
        name: d.displayName,
        source: 'directory' as const,
        subtitle: d.village ? `Conta · ${d.village}` : 'Conta registada',
      })),
      ...contributions.map((c) => ({
        name: c.memberName,
        source: 'contribution' as const,
        subtitle: `Contribuinte · ${c.country || c.originRegion}`,
      })),
      ...expenses.map((ex) => ({
        name: ex.beneficiary,
        source: 'expense' as const,
        subtitle: `Beneficiário · ${ex.category}`,
      })),
      ...loans.map((l) => ({
        name: l.partyName,
        source: 'loan' as const,
        subtitle: l.loanType === 'emprestimo_concedido' ? 'Mutuário' : 'Credor',
      })),
      ...stories.map((st) => ({
        name: st.narrator || '',
        source: 'story' as const,
        subtitle: 'Narrador de história',
      })),
      ...traditionalRemedies.map((rem) => ({
        name: rem.originOrSource || '',
        source: 'remedy' as const,
        subtitle: 'Fonte de receita tradicional',
      })),
    ]);
  }, [members, directory, settings, contributions, expenses, loans, stories, traditionalRemedies]);

  // 4b. Automatically ensure General Admin & active core family members exist in `members` with their lineage & generation
  useEffect(() => {
    if (!authReady || !activeUid || !userAccount || !firebaseUser || !isCoreFamilyMember || !membersLoaded) {
      return;
    }
    const hasLiveLinkedMember = Boolean(
      (userAccount.linkedMemberId &&
        members.some((m) => m.id === userAccount.linkedMemberId)) ||
        members.some((m) => m.linkedUid === activeUid)
    );
    if (hasLiveLinkedMember) return;
    if (autoLinkedUidRef.current === activeUid) return;
    autoLinkedUidRef.current = activeUid;

    void ensureLinkedFamilyMemberForUser(userAccount, members, settings, activeUid).then(
      (memberId) => {
        if (memberId) {
          setUserAccount((prev) =>
            prev && prev.uid === activeUid ? { ...prev, linkedMemberId: memberId } : prev
          );
        } else {
          autoLinkedUidRef.current = null;
        }
      }
    ).catch(() => {
      autoLinkedUidRef.current = null;
    });
  }, [authReady, activeUid, userAccount, firebaseUser, isCoreFamilyMember, membersLoaded, members, settings]);

  const handleRefreshAccountStatus = async () => {
    if (!firebaseUser) return;
    setCheckingStatus(true);
    setBootProfileError(null);
    await hydrateAuthenticatedUser(firebaseUser);
    setCheckingStatus(false);
  };

  const handlePendingPhotoUpload = async (rawFile: File) => {
    setPendingPhotoError(null);
    if (!userAccount) return;
    if (rawFile.size > MAX_IMAGE_UPLOAD_BYTES) {
      setPendingPhotoError('A imagem excede o limite de 15 MB.');
      return;
    }
    setUploadingPendingPhoto(true);
    try {
      const safeFile = await cloneFileToMemory(rawFile);
      const uploaded = await uploadFamilyImage(safeFile);
      await updateDoc(doc(db, 'users', userAccount.uid), {
        photoUrl: uploaded.url,
        updatedAt: serverTimestamp(),
      });
      setUserAccount({ ...userAccount, photoUrl: uploaded.url });
    } catch (err) {
      setPendingPhotoError(
        err instanceof Error ? err.message : 'Não foi possível carregar a fotografia.'
      );
    } finally {
      setUploadingPendingPhoto(false);
    }
  };

  const handleBackToPublicHome = async () => {
    if (effectiveAccount && effectiveAccount.status === 'active') {
      void recordAuditLog(
        {
          uid: effectiveAccount.uid,
          displayName: effectiveAccount.displayName,
          role: effectiveAccount.role,
        },
        'LOGOUT_SESSAO',
        `Sessão encerrada voluntariamente pelo utilizador (${effectiveAccount.email}).`,
        effectiveAccount.uid,
        {
          category: 'autenticacao',
          severity: 'info',
          targetType: 'session',
          targetName: effectiveAccount.email,
        }
      );
    }
    sessionAuditLoggedUidRef.current = null;
    clearOfflineSession();
    setOfflineAccount(null);
    if (activeUid && firebaseUser) {
      await setDoc(
        doc(db, 'memberDirectory', activeUid),
        {
          isOnline: false,
          lastSeenAt: serverTimestamp(),
        },
        { merge: true }
      ).catch(() => undefined);
    }
    await signOut(auth).catch(() => undefined);
    setShowAuthScreen(false);
  };

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#F2F6FC] flex items-center justify-center">
        <div className="text-center space-y-3">
          <div className="w-14 h-14 rounded-full border-2 border-[#155EEF] border-t-[#F4B400] animate-spin mx-auto" />
          <p className="text-sm font-semibold text-[#0A2E6E]">
            A iniciar plataforma Família Ne Nkanga...
          </p>
        </div>
        <OfflineIndicator />
      </div>
    );
  }

  // Allow explicit reconnect/login flow from offline banner without losing offline session if cancelled
  if (showAuthScreen && !firebaseUser) {
    return (
      <>
        <AuthScreen
          initialMode={authMode}
          logoImageUrl={settings.logoImageUrl}
          onBackToHome={() => setShowAuthScreen(false)}
          onOfflineLoginSuccess={(account) => {
            saveOfflineSession(account);
            setOfflineAccount(account);
            setShowAuthScreen(false);
          }}
        />
        <OfflineIndicator />
      </>
    );
  }

  // Logged-out experience: ALWAYS start on PublicHomePage; AuthScreen only opens on button click
  if (!firebaseUser && !offlineAccount) {
    return (
      <>
        <PublicHomePage
          settings={settings}
          highlights={publicHighlights}
          events={publicEvents}
          onOpenAuth={(mode) => {
            setAuthMode(mode);
            setShowAuthScreen(true);
          }}
        />
        <OfflineIndicator />
      </>
    );
  }

  const activeAccount = userAccount || offlineAccount;

  if (!activeAccount) {
    return (
      <div className="min-h-screen bg-[#F2F6FC] flex items-center justify-center p-6">
        <div className="max-w-lg w-full bg-white border border-[#DCE6F5] rounded-2xl p-6 text-center space-y-4 shadow-sm">
          {firebasePermissionBlocked && (
            <div className="w-12 h-12 rounded-full bg-red-50 text-red-600 flex items-center justify-center mx-auto">
              <ShieldAlert className="w-6 h-6" />
            </div>
          )}
          <p className="text-sm font-semibold text-[#0A2E6E]">
            {bootProfileError || 'A carregar perfil familiar...'}
          </p>
          {firebasePermissionBlocked && (
            <div className="text-left p-3.5 rounded-xl bg-amber-50 border border-amber-200 text-xs text-amber-950 space-y-1.5">
              <p className="font-bold">Como resolver no Firebase Console ({FIREBASE_WEB_CONFIG.projectId}):</p>
              <ol className="list-decimal list-inside space-y-1">
                <li>Abra o projeto <strong>{FIREBASE_WEB_CONFIG.projectId}</strong> no Firebase Console.</li>
                <li>Aceda a <strong>Firestore Database → Regras (Rules)</strong>.</li>
                <li>Cole o conteúdo do ficheiro <code>firestore.rules</code> do projeto e clique em <strong>Publicar</strong>.</li>
                <li>Depois clique em <strong>Tentar Novamente</strong> abaixo.</li>
              </ol>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            <button
              type="button"
              disabled={checkingStatus}
              onClick={() => void handleRefreshAccountStatus()}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-bold hover:bg-[#0A2E6E] disabled:opacity-60"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${checkingStatus ? 'animate-spin' : ''}`} />
              <span>Tentar Novamente</span>
            </button>
            <button
              type="button"
              onClick={() => void handleBackToPublicHome()}
              className="px-4 py-2 rounded-lg border border-slate-300 text-slate-700 text-xs font-semibold hover:bg-slate-50"
            >
              Voltar à Página Principal
            </button>
          </div>
        </div>
        <OfflineIndicator />
      </div>
    );
  }

  if (activeAccount.status === 'pending') {
    return (
      <div className="min-h-screen bg-gradient-to-br from-[#DCEEFF] via-[#F2F6FC] to-white flex items-center justify-center p-6">
        <div className="max-w-lg w-full bg-white border border-[#DCE6F5] rounded-2xl p-8 text-center space-y-5 shadow-sm">
          <div className="relative w-20 h-20 mx-auto">
            <div className="w-20 h-20 rounded-full bg-[#FFF8E6] border-2 border-[#F4B400] text-[#0A2E6E] flex items-center justify-center overflow-hidden">
              {activeAccount.photoUrl ? (
                <FamilyImage
                  src={activeAccount.photoUrl}
                  alt={activeAccount.displayName}
                  referrerPolicy="no-referrer"
                  className="w-full h-full object-cover"
                />
              ) : (
                <Clock className="w-8 h-8" />
              )}
            </div>
            <label
              title="Enviar ou atualizar fotografia de perfil"
              className="absolute -bottom-1 -right-1 w-8 h-8 rounded-full bg-[#155EEF] text-white flex items-center justify-center border-2 border-white cursor-pointer hover:bg-[#0A2E6E]"
            >
              <Camera className="w-4 h-4" />
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                className="hidden"
                disabled={uploadingPendingPhoto}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handlePendingPhotoUpload(file);
                  e.target.value = '';
                }}
              />
            </label>
          </div>

          {pendingPhotoError && (
            <p className="text-xs text-red-600 font-medium">{pendingPhotoError}</p>
          )}

          <div className="space-y-2">
            <span
              className={`inline-block px-3 py-1 rounded-md text-xs font-bold ${getLineageBadgeClasses(
                activeAccount.lineageType
              )}`}
            >
              Perfil Reconhecido:{' '}
              {getLineageShortLabel(activeAccount.lineageType, activeAccount.profileCategory)}
            </span>
            <h2 className="text-xl font-extrabold text-[#0A2E6E]">
              Cadastro Aguardando Aprovação Familiar
            </h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              Olá <strong>{activeAccount.displayName}</strong>
              {activeAccount.username ? ` (@${activeAccount.username})` : ''}. O seu pedido de entrada na plataforma{' '}
              <strong>Família {settings.familyName}</strong> foi registado com sucesso e aguarda validação do{' '}
              <strong>Administrador do Sistema</strong> ou dos{' '}
              <strong>Mais Velhos da Família</strong>.
            </p>
            <p className="text-xs text-slate-500">
              {activeAccount.provinceOrCity || activeAccount.village},{' '}
              {activeAccount.country || 'Angola'} · Esta verificação protege os membros e os documentos oficiais da família.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
            <button
              type="button"
              disabled={checkingStatus}
              onClick={() => void handleRefreshAccountStatus()}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#155EEF] text-white text-xs font-bold hover:bg-[#0A2E6E] disabled:opacity-60 transition-colors"
            >
              <RefreshCw className={`w-4 h-4 ${checkingStatus ? 'animate-spin' : ''}`} />
              <span>{checkingStatus ? 'A verificar...' : 'Verificar Estado'}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleBackToPublicHome()}
              className="px-4 py-2.5 rounded-lg border border-slate-300 text-slate-700 text-xs font-semibold hover:bg-slate-50"
            >
              Voltar à Página Principal
            </button>
          </div>
        </div>
        <OfflineIndicator />
      </div>
    );
  }

  if (activeAccount.status === 'rejected' || activeAccount.status === 'suspended') {
    return (
      <div className="min-h-screen bg-[#F2F6FC] flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-white border border-[#DCE6F5] rounded-2xl p-7 text-center space-y-4">
          <div className="w-14 h-14 rounded-full bg-red-50 text-red-600 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-7 h-7" />
          </div>
          <h2 className="text-lg font-bold text-slate-900">
            {activeAccount.status === 'rejected' ? 'Cadastro Não Aprovado' : 'Acesso Suspenso'}
          </h2>
          <p className="text-sm text-slate-600 leading-relaxed">
            {activeAccount.status === 'rejected'
              ? 'O seu pedido de adesão não foi aprovado pela administração ou pelos Mais Velhos da Família Ne Nkanga.'
              : 'A sua conta foi temporariamente suspensa pela administração da Família Ne Nkanga.'}
          </p>
          <button
            type="button"
            onClick={() => void handleBackToPublicHome()}
            className="px-5 py-2.5 rounded-lg bg-[#0A2E6E] text-white text-xs font-bold hover:bg-[#155EEF]"
          >
            Voltar à Página Principal
          </button>
        </div>
        <OfflineIndicator />
      </div>
    );
  }

  const isPrivilegedManager =
    activeAccount.role === 'super_admin' ||
    activeAccount.role === 'elder' ||
    activeAccount.role === 'secretary';

  const nowMs = Date.now();
  const activeApprovedFileReq = fileRequests.find(
    (r) =>
      r.requesterUid === activeAccount.uid &&
      r.status === 'approved' &&
      (!r.expiresAtMs || r.expiresAtMs > nowMs)
  );
  const activeReleaseExpiresAt = activeApprovedFileReq?.expiresAtMs ?? null;
  const canDownloadProtectedFiles =
    isCoreFamilyMember && (isElderOrAdmin || Boolean(activeApprovedFileReq));
  const pendingFileRequestsCount = isElderOrAdmin
    ? fileRequests.filter((r) => r.status === 'pending').length
    : 0;

  const hasPersonalDebts = isCoreFamilyMember && loans.some((loan) => {
    if (loan.status === 'settled' || loan.remainingAmountAOA <= 0) return false;
    if (loan.loanType !== 'emprestimo_concedido') return false;
    if (loan.debtorUid && loan.debtorUid === activeAccount.uid) return true;
    if (
      activeAccount.linkedMemberId &&
      loan.memberId &&
      loan.memberId === activeAccount.linkedMemberId
    ) {
      return true;
    }
    return false;
  });

  const handleGlobalSearchSelect = (target: GlobalSearchSelection) => {
    setJumpMemberId(target.memberId || null);
    setJumpPostId(target.postId || null);
    setActiveSection(target.section);
  };

  return (
    <div className="min-h-screen bg-[#F2F6FC] flex">
      <Sidebar
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        onSignOut={() => void handleBackToPublicHome()}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        familyName={settings.familyName}
        village={settings.village}
        logoImageUrl={settings.logoImageUrl}
        isCoreFamilyMember={isCoreFamilyMember}
        hasPersonalDebts={hasPersonalDebts}
      />

      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Bar Contract (Profile shortcut + Global Search + Actions) */}
        <header className="sticky top-0 z-30 bg-white/95 backdrop-blur-sm border-b border-[#DCE6F5] shadow-[0_1px_3px_rgba(10,46,110,0.04)] px-4 sm:px-8 py-3 flex flex-wrap md:flex-nowrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Abrir menu"
              className="lg:hidden p-2 rounded-lg text-slate-600 hover:bg-slate-100"
            >
              <Menu className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={() => setActiveSection('perfil')}
              title="Abrir Meu Perfil"
              className="flex items-center gap-2.5 min-w-0 text-left group"
            >
              <div className="w-9 h-9 rounded-full bg-[#DCEEFF] text-[#0A2E6E] flex items-center justify-center overflow-hidden shrink-0 border border-[#DCE6F5] group-hover:border-[#155EEF] transition-colors">
                {activeAccount.photoUrl ? (
                  <FamilyImage
                    src={activeAccount.photoUrl}
                    alt={activeAccount.displayName}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <UserIcon className="w-4 h-4 text-[#155EEF]" />
                )}
              </div>
              <span className="text-sm font-bold text-[#0A2E6E] truncate max-w-[160px] xl:max-w-[220px] group-hover:text-[#155EEF] transition-colors">
                Bem-vindo, {activeAccount.displayName}!
              </span>
            </button>
          </div>

          <div className="order-3 md:order-2 w-full md:flex-1 md:max-w-md flex justify-center">
            <HeaderGlobalSearch
              members={members}
              directory={directory}
              posts={posts}
              events={events}
              stories={stories}
              remedies={traditionalRemedies}
              diseases={traditionalDiseases}
              documents={documents}
              memberDocuments={memberDocuments}
              kinshipAssertions={kinshipAssertions}
              communications={communications}
              currentUser={activeAccount}
              isCoreFamilyMember={isCoreFamilyMember}
              onSelectResult={handleGlobalSearchSelect}
            />
          </div>

          <div className="order-2 md:order-3 flex items-center gap-2 shrink-0">
            <span
              className={`hidden xl:inline-block px-2 py-0.5 rounded text-[11px] font-bold ${getLineageBadgeClasses(
                activeAccount.lineageType
              )}`}
            >
              {getLineageShortLabel(
                activeAccount.lineageType,
                activeAccount.profileCategory
              )}
            </span>

            <span className="hidden xl:inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 whitespace-nowrap">
              <ShieldCheck className="w-3.5 h-3.5 text-[#155EEF]" />
              {HEADER_ROLE_LABELS[activeAccount.role]}
            </span>

            <PWAInstallButton variant="header" />

            <SyncHeaderControl />

            <NotificationsBell
              notifications={notifications}
              onMarkAllRead={() =>
                setNotifications((prev) => prev.map((n) => ({ ...n, read: true })))
              }
              onClearAll={() => setNotifications([])}
              onSelectNotification={(item) => {
                setNotifications((prev) =>
                  prev.map((n) => (n.id === item.id ? { ...n, read: true } : n))
                );
                if (item.peerUid) {
                  setJumpChatPeerUid(item.peerUid);
                }
                setActiveSection('redesocial');
              }}
            />

            <button
              type="button"
              onClick={() => setActiveSection('inicio')}
              title="Voltar ao menu Início"
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
                activeSection === 'inicio'
                  ? 'bg-[#0A2E6E] text-white'
                  : 'bg-[#155EEF] text-white hover:bg-[#0A2E6E]'
              }`}
            >
              <Home className="w-3.5 h-3.5 text-[#F4B400]" />
              <span className="hidden sm:inline">Início</span>
            </button>
          </div>
        </header>

        {/* Main Viewport */}
        <main className="flex-1 p-4 sm:p-8 max-w-7xl w-full mx-auto">
          {firebasePermissionBlocked && (
            <div className="mb-5 bg-red-50 border border-red-200 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs text-red-900 space-y-1">
                <p className="font-bold">
                  O Firebase ({FIREBASE_WEB_CONFIG.projectId}) recusou a leitura/gravação (PERMISSION_DENIED).
                </p>
                <p>
                  Para que todos os dados sejam gravados na nuvem, abra o Firebase Console do projeto{' '}
                  <strong>{FIREBASE_WEB_CONFIG.projectId}</strong> → <strong>Firestore Database → Regras</strong>, cole o conteúdo de{' '}
                  <code>firestore.rules</code> e clique em <strong>Publicar</strong>.
                </p>
              </div>
              <button
                type="button"
                disabled={checkingStatus}
                onClick={() => void handleRefreshAccountStatus()}
                className="px-3.5 py-2 rounded-lg bg-red-700 text-white text-xs font-bold hover:bg-red-800 disabled:opacity-60 shrink-0"
              >
                {checkingStatus ? 'A verificar...' : 'Verificar Novamente'}
              </button>
            </div>
          )}
          {offlineAccount && !firebaseUser && isDeviceOnline && (
            <div className="mb-5 bg-[#FFF8E6] border border-[#F4B400]/60 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs text-[#0A2E6E]">
                <strong className="font-bold">Ligação à internet restabelecida:</strong> A sua sessão continua ativa no dispositivo. Confirme rapidamente a sua conta Google ou E-mail para enviar automaticamente para o Firebase os registos guardados offline.
              </div>
              <button
                type="button"
                onClick={() => {
                  setAuthMode('login');
                  setShowAuthScreen(true);
                }}
                className="px-3.5 py-2 rounded-lg bg-[#0A2E6E] text-white text-xs font-bold hover:bg-[#155EEF] shrink-0"
              >
                Confirmar Conta para Sincronizar
              </button>
            </div>
          )}
          {activeSection === 'inicio' && (
            <DashboardHome
              settings={settings}
              members={members}
              contributions={contributions}
              expenses={expenses}
              loans={loans}
              enterprises={enterprises}
              events={events}
              posts={posts}
              stories={stories}
              remedies={traditionalRemedies}
              directory={directory}
              currentUser={activeAccount}
              canEditSettings={isPrivilegedManager}
              isCoreFamilyMember={isCoreFamilyMember}
              pendingApprovalsCount={pendingApprovalsCount}
              pendingFileRequestsCount={pendingFileRequestsCount}
              onNavigate={setActiveSection}
              onPlanFutureEvent={() => {
                setOpenPlanEventRequested(true);
                setActiveSection('eventos');
              }}
              onOpenPost={(postId) => {
                setJumpPostId(postId);
                setActiveSection('redesocial');
              }}
            />
          )}

          {activeSection === 'perfil' && (
            <ProfileModule
              currentUser={activeAccount}
              settings={settings}
              members={members}
              directory={directory}
              kinshipAssertions={kinshipAssertions}
              passwordRequests={passwordRequests}
              onProfileUpdated={(updated) => {
                cacheUserAccount(updated);
                if (userAccount) {
                  setUserAccount(updated);
                } else {
                  saveOfflineSession(updated);
                  setOfflineAccount(updated);
                }
              }}
            />
          )}

          {activeSection === 'familia' && (
            <OurFamilyView
              members={members}
              settings={settings}
              onNavigate={setActiveSection}
              userRole={activeAccount.role}
              currentUid={activeAccount.uid}
              currentUserName={activeAccount.displayName}
              onSettingsUpdated={(next) => {
                setSettings(next);
                writeOfflineSnapshot('familySettings', next);
              }}
              onOpenMemberProfile={
                isCoreFamilyMember
                  ? (memberId) => {
                      setJumpMemberId(memberId);
                      setActiveSection('membros');
                    }
                  : undefined
              }
            />
          )}

          {activeSection === 'membros' &&
            (isCoreFamilyMember ? (
              <MembersModule
                members={members}
                directory={directory}
                posts={posts}
                events={events}
                stories={stories}
                deathReports={deathReports}
                memberDocuments={memberDocuments}
                kinshipAssertions={kinshipAssertions}
                contributions={contributions}
                expenses={expenses}
                loans={loans}
                enterprises={enterprises}
                settings={settings}
                currentUid={activeAccount.uid}
                currentUser={activeAccount}
                userRole={activeAccount.role}
                canDownloadProtectedFiles={canDownloadProtectedFiles}
                onRequestFileAccess={() => setActiveSection('documentos')}
                externalIdentifiedMemberId={jumpMemberId}
                onClearExternalMember={() => setJumpMemberId(null)}
              />
            ) : (
              <div className="bg-white border border-[#DCE6F5] rounded-2xl p-8 text-center space-y-3 max-w-xl mx-auto">
                <Lock className="w-8 h-8 text-[#0A2E6E] mx-auto" />
                <h2 className="text-lg font-bold text-[#0A2E6E]">
                  Registo Civil Exclusivo da Família
                </h2>
                <p className="text-sm text-slate-600">
                  Esta área destina-se apenas aos membros familiares. Utilize a Rede Social, Eventos e Comunicações.
                </p>
              </div>
            ))}

          {activeSection === 'redesocial' && (
            <SocialNetworkModule
              currentUser={activeAccount}
              directory={directory}
              members={members}
              isCoreFamilyMember={isCoreFamilyMember}
              pendingPosts={pendingPosts}
              focusPostId={jumpPostId}
              focusChatPeerUid={jumpChatPeerUid}
              onClearFocusPost={() => setJumpPostId(null)}
              onClearFocusChatPeer={() => setJumpChatPeerUid(null)}
              onOpenMemberProfile={(memberId) => {
                setJumpMemberId(memberId);
                setActiveSection('membros');
              }}
            />
          )}

          {activeSection === 'caixa' &&
            (isCoreFamilyMember ? (
              <TreasuryModule
                members={members}
                directory={directory}
                contributions={contributions}
                expenses={expenses}
                loans={loans}
                events={events}
                enterprises={enterprises}
                settings={settings}
                currentUser={activeAccount}
                currentUid={activeAccount.uid}
                currentUserName={activeAccount.displayName}
                userRole={activeAccount.role}
                canDownloadProtectedFiles={canDownloadProtectedFiles}
                isCoreFamilyMember={isCoreFamilyMember}
                onRequestFileAccess={() => setActiveSection('documentos')}
              />
            ) : (
              <div className="bg-white border border-[#DCE6F5] rounded-2xl p-8 text-center space-y-3 max-w-xl mx-auto">
                <Lock className="w-8 h-8 text-[#0A2E6E] mx-auto" />
                <h2 className="text-lg font-bold text-[#0A2E6E]">
                  Caixa da Família Restrita
                </h2>
                <p className="text-sm text-slate-600">
                  Contas de Amigo ou Convidado não têm acesso à Caixa nem aos Documentos da família.
                </p>
              </div>
            ))}

          {activeSection === 'eventos' && (
            <EventsHistoryModule
              events={events}
              documents={documents}
              posts={posts}
              stories={stories}
              members={members}
              directory={directory}
              contributions={contributions}
              expenses={expenses}
              memberDocuments={memberDocuments}
              kinshipAssertions={kinshipAssertions}
              authorName={activeAccount.displayName}
              settings={settings}
              currentUid={activeAccount.uid}
              userRole={activeAccount.role}
              canDownloadProtectedFiles={canDownloadProtectedFiles}
              isCoreFamilyMember={isCoreFamilyMember}
              onRequestFileAccess={() => setActiveSection('documentos')}
              openPlanMode={openPlanEventRequested}
              onClearOpenPlanMode={() => setOpenPlanEventRequested(false)}
            />
          )}

          {activeSection === 'historias' &&
            (isCoreFamilyMember ? (
              <StoriesModule
                stories={stories}
                members={members}
                settings={settings}
                currentUid={activeAccount.uid}
                authorName={activeAccount.displayName}
                userRole={activeAccount.role}
                isCoreFamilyMember={isCoreFamilyMember}
              />
            ) : (
              <div className="bg-white border border-[#DCE6F5] rounded-2xl p-8 text-center space-y-3 max-w-xl mx-auto">
                <Lock className="w-8 h-8 text-[#0A2E6E] mx-auto" />
                <h2 className="text-lg font-bold text-[#0A2E6E]">
                  Histórias Exclusivas da Família
                </h2>
                <p className="text-sm text-slate-600">
                  Esta área destina-se apenas aos membros familiares. Utilize a Rede Social para acompanhar e reagir às publicações.
                </p>
              </div>
            ))}

          {activeSection === 'receitas' &&
            (isCoreFamilyMember ? (
              <TraditionalRemediesModule
                diseases={traditionalDiseases}
                remedies={traditionalRemedies}
                settings={settings}
                currentUid={activeAccount.uid}
                authorName={activeAccount.displayName}
                userRole={activeAccount.role}
                isCoreFamilyMember={isCoreFamilyMember}
              />
            ) : (
              <div className="bg-white border border-[#DCE6F5] rounded-2xl p-8 text-center space-y-3 max-w-xl mx-auto">
                <Lock className="w-8 h-8 text-[#0A2E6E] mx-auto" />
                <h2 className="text-lg font-bold text-[#0A2E6E]">
                  Receitas Tradicionais da Família
                </h2>
                <p className="text-sm text-slate-600">
                  Esta área destina-se apenas aos membros familiares para preservar as receitas medicinais ancestrais da Aldeia Tanga.
                </p>
              </div>
            ))}

          {activeSection === 'documentos' &&
            (isCoreFamilyMember ? (
              <DocumentsModule
                members={members}
                contributions={contributions}
                expenses={expenses}
                loans={loans}
                enterprises={enterprises}
                events={events}
                stories={stories}
                documents={documents}
                memberDocuments={memberDocuments}
                kinshipAssertions={kinshipAssertions}
                posts={posts}
                settings={settings}
                currentUser={activeAccount}
                canDownloadProtectedFiles={canDownloadProtectedFiles}
                isCoreFamilyMember={isCoreFamilyMember}
                fileRequests={fileRequests}
                activeReleaseExpiresAt={activeReleaseExpiresAt}
              />
            ) : (
              <div className="bg-white border border-[#DCE6F5] rounded-2xl p-8 text-center space-y-3 max-w-xl mx-auto">
                <Lock className="w-8 h-8 text-[#0A2E6E] mx-auto" />
                <h2 className="text-lg font-bold text-[#0A2E6E]">
                  Documentos Restritos à Família
                </h2>
                <p className="text-sm text-slate-600">
                  Contas de Amigo ou Convidado não têm acesso aos documentos oficiais nem ao arquivo da família.
                </p>
              </div>
            ))}

          {activeSection === 'comunicacoes' && (
            <CommunicationsModule
              communications={communications}
              currentUid={activeAccount.uid}
              authorName={activeAccount.displayName}
              userRole={activeAccount.role}
              isCoreFamilyMember={isCoreFamilyMember}
            />
          )}

          {activeSection === 'definicoes' && (
            <SettingsAdminModule
              settings={settings}
              currentUserAccount={activeAccount}
              fileRequests={fileRequests}
              members={members}
              passwordRequests={passwordRequests}
            />
          )}
        </main>
      </div>
      <OfflineIndicator />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <FamilyPlatformApp />
    </ErrorBoundary>
  );
}
