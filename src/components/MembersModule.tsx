import React, { useEffect, useMemo, useState } from 'react';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  AlertTriangle,
  Award,
  AtSign,
  BookOpen,
  Calendar,
  Camera,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Flower2,
  GitBranch,
  Globe,
  HeartHandshake,
  Lock,
  MapPin,
  MessageSquare,
  Pencil,
  Plus,
  Save,
  Search,
  ShieldCheck,
  Smartphone,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
  X,
  XCircle,
} from 'lucide-react';
import {
  buildDocumentHash,
  buildIdentitySignature,
  DuplicateCandidate,
  findDuplicateCandidates,
  normalizeText,
  sanitizeField,
} from '../lib/antiDuplication';
import { auth, BOOTSTRAPPED_ADMIN_EMAIL, db, FirestoreErrorInfo, handleFirestoreError, OperationType } from '../lib/firebase';
import { MentionTextarea } from './MentionTextarea';
import {
  canEditRegisteredMemberProfile,
  formatGenderLabel,
  formatVitalBadgeShort,
  formatVitalStatusLabel,
  getDirectFamilyRelations,
  getInverseKinshipLabel,
  getKinshipRelationsForMember,
  getLineageBadgeClasses,
  getLineageShortLabel,
  getMemberSpouseIds,
  getMemberSpouses,
  inferLineageFromAncestry,
  KINSHIP_DEGREE_PRESETS,
  LINEAGE_DEFINITIONS,
} from '../lib/lineage';
import { FamilyImage } from './FamilyImage';
import { FamilyNameAutocomplete } from './FamilyNameAutocomplete';
import { SmartSuggestInput, SmartSuggestOption } from './SmartSuggestInput';
import { LocationCascadeSelect } from './LocationCascadeSelect';
import { openOrDownloadFamilyMedia } from '../lib/mediaResolver';
import { cloneFileToMemory, uploadFamilyImage } from '../lib/mediaUpload';
import {
  buildPrivacyViewer,
  isEventVisibleToViewer,
  isPostVisibleToViewer,
} from '../lib/privacyFilter';
import { ChronologicalMarkerBar, ChronologicalTextView } from './ChronologicalTextView';
import { applyOptimisticCollectionCache, enqueueOfflineReplay, fastCommit } from '../lib/offlineSyncQueue';
import { recordAuditLog } from '../lib/auditLogger';
import { isValidUsername, normalizeUsernameInput } from '../lib/usernameIndex';
import {
  analyzeFamilyIntelligence,
  extractUniqueFamilyNames,
  extractUniqueVillages,
  findExactMemberMatchByName,
  GenerationConflict,
  LineageSuggestion,
  organizeMembersByGeneration,
  UnlinkedParentMatch,
  UnlinkedSpouseMatch,
} from '../lib/familyIntelligence';
import { readOfflineSnapshot } from '../lib/offlineCache';
import { PdfPreviewSourcePayload } from '../lib/pdfPreviewTypes';
import {
  canViewTreasuryOverview,
  computePersonalTreasurySummary,
} from '../lib/treasuryUtils';
import { DocumentPreviewModal } from './DocumentPreviewModal';
import { MemberTreasuryWaveCard } from './TreasuryWaveCharts';
import {
  Contribution,
  CustomFieldType,
  CustomMemberField,
  DeathReport,
  DocumentType,
  EventAttendance,
  Expense,
  FAMILY_ID,
  FamilyEnterprise,
  FamilyEvent,
  FamilyLoan,
  FamilyMember,
  FamilySettings,
  FamilyStory,
  FIELD_LIMITS,
  KinshipAssertion,
  LineageType,
  MAX_IMAGE_UPLOAD_BYTES,
  MemberContact,
  MemberDirectoryEntry,
  MemberUploadedDocument,
  PlatformAccessStatus,
  PostComment,
  sanitizePhoneDigits,
  SocialPost,
  UserAccount,
  UserRole,
  VitalStatus,
} from '../types/family';

interface MembersModuleProps {
  members: FamilyMember[];
  directory?: MemberDirectoryEntry[];
  posts?: SocialPost[];
  events?: FamilyEvent[];
  stories?: FamilyStory[];
  deathReports?: DeathReport[];
  memberDocuments?: MemberUploadedDocument[];
  kinshipAssertions?: KinshipAssertion[];
  contributions?: Contribution[];
  expenses?: Expense[];
  loans?: FamilyLoan[];
  enterprises?: FamilyEnterprise[];
  settings: FamilySettings;
  currentUid: string;
  currentUser?: UserAccount;
  userRole: UserRole;
  canDownloadProtectedFiles: boolean;
  onRequestFileAccess: () => void;
  initialView?: 'directory' | 'register' | 'tree' | 'identificacao';
  externalIdentifiedMemberId?: string | null;
  onClearExternalMember?: () => void;
}

function isSafeHttpUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function sanitizeCustomFields(fields: CustomMemberField[]): CustomMemberField[] {
  const result: CustomMemberField[] = [];
  for (let i = 0; i < fields.length && result.length < 25; i++) {
    const f = fields[i];
    const cleanLabel = sanitizeField(f.label, FIELD_LIMITS.customFieldLabel);
    if (!cleanLabel) continue;
    const cleanId =
      sanitizeField(f.id || `cf_${i}_${Date.now()}`, 64).replace(/[^a-zA-Z0-9_-]/g, '') ||
      `cf_${i}_${Date.now()}`;
    const validType: CustomFieldType =
      f.fieldType === 'number' || f.fieldType === 'date' || f.fieldType === 'url'
        ? f.fieldType
        : 'text';
    const cleanValue = sanitizeField(f.value || '', FIELD_LIMITS.customFieldValue);
    result.push({
      id: cleanId,
      label: cleanLabel,
      fieldType: validType,
      value: cleanValue,
    });
  }
  return result;
}

const ACCESS_STATUS_LABELS: Record<PlatformAccessStatus, string> = {
  active_user: 'Usa a plataforma',
  offline_no_phone: 'Sem telemóvel / Offline',
  not_registered_yet: 'Sem conta ainda (pode aderir depois)',
};

export const MembersModule: React.FC<MembersModuleProps> = ({
  members,
  directory = [],
  posts = [],
  events = [],
  stories = [],
  deathReports = [],
  memberDocuments = [],
  kinshipAssertions = [],
  contributions = [],
  expenses = [],
  loans = [],
  enterprises = [],
  settings,
  currentUid,
  currentUser,
  userRole,
  canDownloadProtectedFiles,
  onRequestFileAccess,
  initialView = 'directory',
  externalIdentifiedMemberId = null,
  onClearExternalMember,
}) => {
  const cachedAttendancesByEvent = useMemo(
    () =>
      readOfflineSnapshot<Record<string, EventAttendance[]>>('meetingAttendancesByEvent') || {},
    [events.length]
  );

  const viewerTreasuryPersonal = useMemo(
    () =>
      computePersonalTreasurySummary(
        currentUser || { uid: currentUid, displayName: '' },
        members,
        contributions,
        loans
      ),
    [currentUser, currentUid, members, contributions, loans]
  );

  const viewerCanSeeFamilyTreasury = useMemo(
    () =>
      canViewTreasuryOverview(
        currentUser || { role: userRole, status: 'active' as const },
        { isContributor: viewerTreasuryPersonal.isContributor }
      ),
    [currentUser, userRole, viewerTreasuryPersonal.isContributor]
  );

  const [subView, setSubView] = useState<'directory' | 'register' | 'tree' | 'identificacao'>(
    externalIdentifiedMemberId ? 'identificacao' : initialView
  );
  const [geoFilter, setGeoFilter] = useState<'all' | 'angola' | 'diaspora'>('all');
  const [genFilter, setGenFilter] = useState<string>('all');
  const [lineageFilter, setLineageFilter] = useState<string>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedMember, setSelectedMember] = useState<FamilyMember | null>(null);
  const [selectedContact, setSelectedContact] = useState<MemberContact | null>(null);
  const [loadingContact, setLoadingContact] = useState(false);

  // Registration Form State
  const [fullName, setFullName] = useState('');
  const [usernameInput, setUsernameInput] = useState('');
  const [memberFamilyName, setMemberFamilyName] = useState(settings.familyName || 'Ne Nkanga');
  const [fatherFamilyName, setFatherFamilyName] = useState('');
  const [motherFamilyName, setMotherFamilyName] = useState(settings.familyName || 'Ne Nkanga');
  const [gender, setGender] = useState<'M' | 'F'>('M');
  const [birthDate, setBirthDate] = useState('');
  const [vitalStatus, setVitalStatus] = useState<VitalStatus>('alive');
  const [deathDate, setDeathDate] = useState('');
  const [deathPlace, setDeathPlace] = useState('');
  const [platformAccessStatus, setPlatformAccessStatus] =
    useState<PlatformAccessStatus>('active_user');
  const [generation, setGeneration] = useState<number>(2);
  const [manualLineageType, setManualLineageType] = useState<LineageType>('familia_materna');
  const [branchName, setBranchName] = useState('Ramo Aldeia Tanga');

  // Parents & Multi-Spouses (with smart searchable suggestions + parent villages, locations & photos)
  const [fatherId, setFatherId] = useState('');
  const [fatherNameInput, setFatherNameInput] = useState('');
  const [fatherVillage, setFatherVillage] = useState('Tanga');
  const [fatherCountry, setFatherCountry] = useState('Angola');
  const [fatherProvince, setFatherProvince] = useState('Zaire');
  const [fatherMunicipality, setFatherMunicipality] = useState('Nóqui');
  const [fatherPhotoFile, setFatherPhotoFile] = useState<File | null>(null);
  const [fatherPhotoPreview, setFatherPhotoPreview] = useState<string | null>(null);

  const [motherId, setMotherId] = useState('');
  const [motherNameInput, setMotherNameInput] = useState('');
  const [motherVillage, setMotherVillage] = useState('Tanga');
  const [motherCountry, setMotherCountry] = useState('Angola');
  const [motherProvince, setMotherProvince] = useState('Zaire');
  const [motherMunicipality, setMotherMunicipality] = useState('Nóqui');
  const [motherPhotoFile, setMotherPhotoFile] = useState<File | null>(null);
  const [motherPhotoPreview, setMotherPhotoPreview] = useState<string | null>(null);

  const [spouseIds, setSpouseIds] = useState<string[]>([]);
  const [spouseNames, setSpouseNames] = useState<string[]>([]);
  const [spouseNameInput, setSpouseNameInput] = useState('');

  const [residesInAngola, setResidesInAngola] = useState(true);
  const [country, setCountry] = useState('Angola');
  const [provinceOrCity, setProvinceOrCity] = useState('Luanda');
  const [municipality, setMunicipality] = useState('Luanda');
  const [originVillage, setOriginVillage] = useState('Tanga');
  const [occupation, setOccupation] = useState('');
  const [biography, setBiography] = useState('');
  const [autobiography, setAutobiography] = useState('');
  const [customFields, setCustomFields] = useState<CustomMemberField[]>([]);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);

  // Inline Member Edit Drawer State
  const [editingMember, setEditingMember] = useState(false);
  const [editUsername, setEditUsername] = useState('');
  const [editFamilyName, setEditFamilyName] = useState('');
  const [editFatherFamilyName, setEditFatherFamilyName] = useState('');
  const [editMotherFamilyName, setEditMotherFamilyName] = useState('');
  const [editFatherId, setEditFatherId] = useState('');
  const [editFatherName, setEditFatherName] = useState('');
  const [editFatherVillage, setEditFatherVillage] = useState('');
  const [editFatherCountry, setEditFatherCountry] = useState('Angola');
  const [editFatherProvince, setEditFatherProvince] = useState('Zaire');
  const [editFatherMunicipality, setEditFatherMunicipality] = useState('');
  const [editFatherPhotoFile, setEditFatherPhotoFile] = useState<File | null>(null);
  const [editFatherPhotoPreview, setEditFatherPhotoPreview] = useState<string | null>(null);
  const [editMotherId, setEditMotherId] = useState('');
  const [editMotherName, setEditMotherName] = useState('');
  const [editMotherVillage, setEditMotherVillage] = useState('');
  const [editMotherCountry, setEditMotherCountry] = useState('Angola');
  const [editMotherProvince, setEditMotherProvince] = useState('Zaire');
  const [editMotherMunicipality, setEditMotherMunicipality] = useState('');
  const [editMotherPhotoFile, setEditMotherPhotoFile] = useState<File | null>(null);
  const [editMotherPhotoPreview, setEditMotherPhotoPreview] = useState<string | null>(null);
  const [editSpouseIds, setEditSpouseIds] = useState<string[]>([]);
  const [editSpouseNames, setEditSpouseNames] = useState<string[]>([]);
  const [editSpouseSearch, setEditSpouseSearch] = useState('');
  const [editResidesInAngola, setEditResidesInAngola] = useState(true);
  const [editCountry, setEditCountry] = useState('Angola');
  const [editProvinceOrCity, setEditProvinceOrCity] = useState('');
  const [editMunicipality, setEditMunicipality] = useState('');
  const [editOccupation, setEditOccupation] = useState('');
  const [editBiography, setEditBiography] = useState('');
  const [editAutobiography, setEditAutobiography] = useState('');
  const [editCustomFields, setEditCustomFields] = useState<CustomMemberField[]>([]);
  const [editVitalStatus, setEditVitalStatus] = useState<VitalStatus>('alive');
  const [editDeathDate, setEditDeathDate] = useState('');
  const [editDeathPlace, setEditDeathPlace] = useState('');
  const [editAccessStatus, setEditAccessStatus] =
    useState<PlatformAccessStatus>('active_user');
  const [editPhotoFile, setEditPhotoFile] = useState<File | null>(null);
  const [editPhotoPreview, setEditPhotoPreview] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // Persisted Kinship Tagging State
  const [kinSearchQuery, setKinSearchQuery] = useState('');
  const [kinToMemberId, setKinToMemberId] = useState('');
  const [kinPresetLabel, setKinPresetLabel] = useState(KINSHIP_DEGREE_PRESETS[0].label);
  const [kinCustomLabel, setKinCustomLabel] = useState('');
  const [kinNotes, setKinNotes] = useState('');
  const [savingKinship, setSavingKinship] = useState(false);
  const [kinError, setKinError] = useState<string | null>(null);
  const [kinSuccess, setKinSuccess] = useState<string | null>(null);
  const [fixingScenarioKey, setFixingScenarioKey] = useState<string | null>(null);
  const [scenarioFeedback, setScenarioFeedback] = useState<string | null>(null);

  // Isolated PII Contact fields
  const [documentType, setDocumentType] = useState<DocumentType>('BI');
  const [documentNumber, setDocumentNumber] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');

  const [docHashPreview, setDocHashPreview] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);
  const [overrideSimilar, setOverrideSimilar] = useState(false);

  // Death Reporting & Elder/Admin Confirmation State
  const [reportingDeathMember, setReportingDeathMember] = useState<FamilyMember | null>(null);
  const [reportDeathDate, setReportDeathDate] = useState(
    new Date().toISOString().slice(0, 10)
  );
  const [reportDeathPlace, setReportDeathPlace] = useState('');
  const [reportDeathNotes, setReportDeathNotes] = useState('');
  const [submittingDeathReport, setSubmittingDeathReport] = useState(false);
  const [deathReportError, setDeathReportError] = useState<string | null>(null);
  const [deathActionNotice, setDeathActionNotice] = useState<string | null>(null);
  const [processingReportId, setProcessingReportId] = useState<string | null>(null);

  // Tree focus state
  const [treeFocusId, setTreeFocusId] = useState<string | null>(null);
  const [pdfPreviewPayload, setPdfPreviewPayload] =
    useState<PdfPreviewSourcePayload | null>(null);

  // Cross-Platform Member Identification Search State
  const [idSearchQuery, setIdSearchQuery] = useState('');
  const [identifiedMemberId, setIdentifiedMemberId] = useState<string | null>(null);
  const [loadingMentionsAndEvents, setLoadingMentionsAndEvents] = useState(false);
  const [matchedComments, setMatchedComments] = useState<
    { post: SocialPost; comment: PostComment }[]
  >([]);
  const [matchedEventAttendances, setMatchedEventAttendances] = useState<
    { event: FamilyEvent; attendance: EventAttendance }[]
  >([]);

  const isCoreFamilyMember =
    userRole === 'super_admin' ||
    userRole === 'elder' ||
    (currentUser?.profileCategory !== 'amigo' &&
      currentUser?.profileCategory !== 'convidado' &&
      currentUser?.lineageType !== 'amigo' &&
      currentUser?.lineageType !== 'convidado');

  const canManageAll =
    isCoreFamilyMember &&
    (userRole === 'super_admin' || userRole === 'elder' || userRole === 'secretary');
  const isElderOrAdmin = userRole === 'super_admin' || userRole === 'elder';
  const isOwnMemberRecord = (m?: FamilyMember | null) =>
    Boolean(
      m &&
        ((currentUser?.linkedMemberId && m.id === currentUser.linkedMemberId) ||
          m.linkedUid === currentUid)
    );
  const canEditMemberProfile = (m?: FamilyMember | null) =>
    canEditRegisteredMemberProfile(m, {
      uid: currentUid,
      role: userRole,
      isCoreFamily: isCoreFamilyMember,
    });

  const auditActor = {
    uid: currentUid,
    displayName: currentUser?.displayName || 'Membro Familiar',
    role: userRole,
  };

  const pendingDeathReports = useMemo(
    () =>
      deathReports
        .filter((r) => r.status === 'pending')
        .sort((a, b) => {
          const secB = (b.createdAt as { seconds?: number } | undefined)?.seconds || 0;
          const secA = (a.createdAt as { seconds?: number } | undefined)?.seconds || 0;
          return secB - secA;
        }),
    [deathReports]
  );

  useEffect(() => {
    setSubView(initialView);
  }, [initialView]);

  useEffect(() => {
    if (externalIdentifiedMemberId) {
      const target = members.find((m) => m.id === externalIdentifiedMemberId);
      setSubView('identificacao');
      setIdentifiedMemberId(externalIdentifiedMemberId);
      if (target) setIdSearchQuery(target.fullName);
      if (onClearExternalMember) onClearExternalMember();
    }
  }, [externalIdentifiedMemberId, members, onClearExternalMember]);

  useEffect(() => {
    let cancelled = false;
    async function computeHash() {
      const h = await buildDocumentHash(documentNumber);
      if (!cancelled) setDocHashPreview(h);
    }
    void computeHash();
    return () => {
      cancelled = true;
    };
  }, [documentNumber]);

  const membersById = useMemo(
    () => new Map(members.map((m) => [m.id, m])),
    [members]
  );

  // Real-time Anti-Duplication Candidates
  const duplicateCandidates: DuplicateCandidate[] = useMemo(() => {
    return findDuplicateCandidates(members, fullName, birthDate, docHashPreview);
  }, [members, fullName, birthDate, docHashPreview]);

  const hasHardDuplicate = duplicateCandidates.some(
    (c) => c.reason === 'document_exact' || c.reason === 'signature_exact'
  );

  const familyNameSuggestions = useMemo(
    () => extractUniqueFamilyNames(members, directory, settings),
    [members, directory, settings]
  );

  const villageSuggestions = useMemo(
    () => extractUniqueVillages(members, directory, settings),
    [members, directory, settings]
  );

  const villageSuggestOptions: SmartSuggestOption<string>[] = useMemo(
    () =>
      villageSuggestions.map((v) => ({
        value: v,
        label: v,
        subtitle: 'Aldeia registada',
        badge: normalizeText(v) === 'tanga' ? 'Origem' : undefined,
      })),
    [villageSuggestions]
  );

  type PersonSuggestItem = {
    member?: FamilyMember;
    directoryEntry?: MemberDirectoryEntry;
    fullName: string;
    familyName: string;
    originVillage: string;
    country?: string;
    provinceOrCity?: string;
    municipality?: string;
    photoUrl?: string;
    memberCode?: string;
    gender?: 'M' | 'F';
  };

  const allRegisteredPersonOptions: SmartSuggestOption<PersonSuggestItem>[] = useMemo(() => {
    const items: SmartSuggestOption<PersonSuggestItem>[] = [];
    const seen = new Set<string>();
    for (const m of members) {
      const k = normalizeText(m.fullName);
      if (k) seen.add(k);
      items.push({
        value: m.fullName,
        label: m.fullName,
        subtitle: `Fam. ${m.familyName || settings.familyName} · Aldeia ${m.originVillage}${m.birthDate ? ` · ${m.birthDate}` : ''}`,
        badge: m.vitalStatus === 'deceased' ? `${m.memberCode} · Memória` : m.memberCode,
        photoUrl: m.photoUrl,
        data: {
          member: m,
          fullName: m.fullName,
          familyName: m.familyName || settings.familyName,
          originVillage: m.originVillage || 'Tanga',
          country: m.country,
          provinceOrCity: m.provinceOrCity,
          municipality: m.municipality,
          photoUrl: m.photoUrl,
          memberCode: m.memberCode,
          gender: m.gender,
        },
      });
    }
    for (const d of directory) {
      const k = normalizeText(d.displayName);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      items.push({
        value: d.displayName,
        label: d.displayName,
        subtitle: `Fam. ${d.familyName || settings.familyName} · Aldeia ${d.village || 'Tanga'}`,
        badge: 'Conta ativa',
        photoUrl: d.photoUrl,
        data: {
          directoryEntry: d,
          fullName: d.displayName,
          familyName: d.familyName || settings.familyName,
          originVillage: d.village || 'Tanga',
          country: d.country,
          provinceOrCity: d.provinceOrCity,
          photoUrl: d.photoUrl,
        },
      });
    }
    return items.sort((a, b) => a.value.localeCompare(b.value));
  }, [members, directory, settings.familyName]);

  const fatherPersonOptions = useMemo(
    () => allRegisteredPersonOptions.filter((opt) => opt.data?.gender !== 'F'),
    [allRegisteredPersonOptions]
  );

  const motherPersonOptions = useMemo(
    () => allRegisteredPersonOptions.filter((opt) => opt.data?.gender !== 'M'),
    [allRegisteredPersonOptions]
  );

  const generationGroups = useMemo(
    () => organizeMembersByGeneration(members),
    [members]
  );

  const intelligence = useMemo(
    () =>
      analyzeFamilyIntelligence(
        members,
        kinshipAssertions,
        events,
        posts,
        memberDocuments,
        settings
      ),
    [members, kinshipAssertions, events, posts, memberDocuments, settings]
  );

  const matchedFatherByName = useMemo(
    () =>
      fatherId
        ? membersById.get(fatherId)
        : findExactMemberMatchByName(fatherNameInput, members, 'M'),
    [fatherId, fatherNameInput, members, membersById]
  );

  const matchedMotherByName = useMemo(
    () =>
      motherId
        ? membersById.get(motherId)
        : findExactMemberMatchByName(motherNameInput, members, 'F'),
    [motherId, motherNameInput, members, membersById]
  );

  // Automatic Lineage Classification based on Mother/Father/Grandparents/Great-Grandparents or manual link
  const recognizedLineage = useMemo(() => {
    return inferLineageFromAncestry({
      mother: matchedMotherByName,
      father: matchedFatherByName,
      motherLineage: matchedMotherByName?.lineageType,
      fatherLineage: matchedFatherByName?.lineageType,
      motherFamilyName,
      motherVillage,
      fatherFamilyName,
      fatherVillage,
      hasMotherInFamily: Boolean(matchedMotherByName),
      hasFatherInFamily: Boolean(matchedFatherByName),
      allMembers: members,
      isSpouse: manualLineageType === 'conjuge',
      fallback: manualLineageType,
    });
  }, [
    matchedFatherByName,
    matchedMotherByName,
    motherFamilyName,
    motherVillage,
    fatherFamilyName,
    fatherVillage,
    members,
    manualLineageType,
  ]);

  // Kinship relations for currently viewed member
  const selectedMemberKinship = useMemo(() => {
    if (!selectedMember) return [];
    return getKinshipRelationsForMember(selectedMember.id, members, 4);
  }, [selectedMember, members]);

  // Filtered Directory List
  const filteredMembers = useMemo(() => {
    const q = normalizeText(searchTerm);
    return members
      .filter((m) => {
        if (geoFilter === 'angola' && !m.residesInAngola) return false;
        if (geoFilter === 'diaspora' && m.residesInAngola) return false;
        if (genFilter !== 'all' && String(m.generation) !== genFilter) return false;
        if (lineageFilter !== 'all' && (m.lineageType || 'familia_materna') !== lineageFilter) {
          return false;
        }
        if (!q) return true;
        return (
          normalizeText(m.fullName).includes(q) ||
          normalizeText(m.username || '').includes(q) ||
          normalizeText(m.familyName || '').includes(q) ||
          normalizeText(m.fatherFamilyName || '').includes(q) ||
          normalizeText(m.motherFamilyName || '').includes(q) ||
          normalizeText(m.memberCode).includes(q) ||
          normalizeText(m.country).includes(q) ||
          normalizeText(m.provinceOrCity).includes(q) ||
          normalizeText(m.originVillage).includes(q) ||
          normalizeText(m.branchName).includes(q)
        );
      })
      .sort((a, b) => a.generation - b.generation || a.fullName.localeCompare(b.fullName));
  }, [members, geoFilter, genFilter, lineageFilter, searchTerm]);

  const generations = useMemo(() => {
    const gens = Array.from(new Set(members.map((m) => m.generation))).sort((a, b) => a - b);
    return gens.length > 0 ? gens : [1, 2, 3];
  }, [members]);

  // Cross-platform identification search target & mentions scanner
  const identifiedMember = useMemo(() => {
    if (!identifiedMemberId) return null;
    return membersById.get(identifiedMemberId) || null;
  }, [identifiedMemberId, membersById]);

  const idSearchCandidates = useMemo(() => {
    const q = normalizeText(idSearchQuery);
    if (!q) return members.slice(0, 8);
    return members
      .filter(
        (m) =>
          m.normalizedName.includes(q) ||
          normalizeText(m.username || '').includes(q) ||
          normalizeText(m.memberCode).includes(q) ||
          normalizeText(m.familyName || '').includes(q) ||
          normalizeText(m.fatherFamilyName || '').includes(q) ||
          normalizeText(m.motherFamilyName || '').includes(q) ||
          normalizeText(m.originVillage).includes(q)
      )
      .slice(0, 10);
  }, [members, idSearchQuery]);

  const identifiedKinship = useMemo(() => {
    if (!identifiedMember) return [];
    return getKinshipRelationsForMember(identifiedMember.id, members, 4);
  }, [identifiedMember, members]);

  const privacyViewer = useMemo(
    () =>
      buildPrivacyViewer(
        currentUser || { uid: currentUid, role: userRole },
        members
      ),
    [currentUser, currentUid, userRole, members]
  );

  const matchedPostsForMember = useMemo(() => {
    if (!identifiedMember) return [];
    const normName = normalizeText(identifiedMember.fullName);
    const linkedDir = directory.find(
      (d) => normalizeText(d.displayName) === normName || d.uid === identifiedMember.linkedUid
    );
    const targetUid = identifiedMember.linkedUid || linkedDir?.uid;

    return posts.filter((p) => {
      if (!isPostVisibleToViewer(p, privacyViewer)) return false;
      if (targetUid && p.authorUid === targetUid) return true;
      if (p.mentionedMemberIds?.includes(identifiedMember.id)) return true;
      if (p.relatedMemberIds?.includes(identifiedMember.id)) return true;
      if (targetUid && p.mentionedUids?.includes(targetUid)) return true;
      if (p.mentionedNames?.some((n) => normalizeText(n) === normName)) return true;
      if (p.relatedMemberNames?.some((n) => normalizeText(n) === normName)) return true;
      return (
        normalizeText(p.content).includes(`@${normName}`) ||
        normalizeText(p.title || '').includes(normName)
      );
    });
  }, [identifiedMember, posts, directory, privacyViewer]);

  const matchedHistoricalEventsForMember = useMemo(() => {
    if (!identifiedMember) return [];
    const normName = normalizeText(identifiedMember.fullName);
    const attendedEventIds = new Set(matchedEventAttendances.map((item) => item.event.id));
    return events
      .filter((ev) => {
        if (!isEventVisibleToViewer(ev, privacyViewer)) return false;
        if (attendedEventIds.has(ev.id)) return true;
        if (ev.mentionedMemberIds?.includes(identifiedMember.id)) return true;
        if (ev.relatedMemberIds?.includes(identifiedMember.id)) return true;
        if (identifiedMember.linkedUid && ev.mentionedUids?.includes(identifiedMember.linkedUid)) {
          return true;
        }
        return (
          normalizeText(ev.title).includes(normName) ||
          normalizeText(ev.summary).includes(normName)
        );
      })
      .sort((a, b) => a.date.localeCompare(b.date));
  }, [identifiedMember, events, matchedEventAttendances, privacyViewer]);

  const docsForIdentifiedMember = useMemo(() => {
    if (!identifiedMember) return [];
    const normName = normalizeText(identifiedMember.fullName);
    return memberDocuments
      .filter(
        (d) =>
          d.targetMemberId === identifiedMember.id ||
          (identifiedMember.linkedUid &&
            d.scope === 'self' &&
            d.uploadedByUid === identifiedMember.linkedUid) ||
          (d.targetMemberName && normalizeText(d.targetMemberName) === normName) ||
          (normName.length >= 4 &&
            normalizeText(`${d.title} ${d.summary || ''}`).includes(`@${normName}`))
      )
      .sort((a, b) => a.docDate.localeCompare(b.docDate));
  }, [identifiedMember, memberDocuments]);

  const recordedKinshipsForIdentified = useMemo(() => {
    if (!identifiedMember) return [];
    return kinshipAssertions.filter(
      (k) => k.fromMemberId === identifiedMember.id || k.toMemberId === identifiedMember.id
    );
  }, [identifiedMember, kinshipAssertions]);

  useEffect(() => {
    if (subView !== 'identificacao' || !identifiedMember) {
      setMatchedComments([]);
      setMatchedEventAttendances([]);
      return;
    }

    let cancelled = false;
    const memberSnapshot = identifiedMember;
    const normName = normalizeText(memberSnapshot.fullName);
    const linkedDir = directory.find(
      (d) => normalizeText(d.displayName) === normName || d.uid === memberSnapshot.linkedUid
    );
    const targetUid = memberSnapshot.linkedUid || linkedDir?.uid;

    async function scanIdentifications() {
      setLoadingMentionsAndEvents(true);
      try {
        // Scan comments on visible recent posts that actually have comments
        const commentHits: { post: SocialPost; comment: PostComment }[] = [];
        await Promise.all(
          posts
            .filter((p) => isPostVisibleToViewer(p, privacyViewer) && (p.commentsCount ?? 1) > 0)
            .slice(0, 20)
            .map(async (post) => {
            try {
              const snap = await getDocs(
                query(
                  collection(db, 'posts', post.id, 'comments'),
                  where('familyId', '==', FAMILY_ID),
                  limit(80)
                )
              );
              snap.docs.forEach((d) => {
                const c = { id: d.id, ...(d.data() as Omit<PostComment, 'id'>) };
                const isMentioned =
                  c.mentionedMemberIds?.includes(memberSnapshot.id) ||
                  (targetUid && c.mentionedUids?.includes(targetUid)) ||
                  c.mentionedNames?.some((n) => normalizeText(n) === normName) ||
                  normalizeText(c.text).includes(`@${normName}`) ||
                  (targetUid && c.authorUid === targetUid);
                if (isMentioned) {
                  commentHits.push({ post, comment: c });
                }
              });
            } catch {
              // Ignore restricted/missing post comments
            }
          })
        );

        // Scan event attendances across visible events that have attendees
        const eventHits: { event: FamilyEvent; attendance: EventAttendance }[] = [];
        await Promise.all(
          events
            .filter((ev) => isEventVisibleToViewer(ev, privacyViewer) && (ev.attendeesCount ?? 1) > 0)
            .slice(0, 25)
            .map(async (ev) => {
            try {
              const snap = await getDocs(
                query(
                  collection(db, 'events', ev.id, 'attendances'),
                  where('familyId', '==', FAMILY_ID),
                  limit(120)
                )
              );
              snap.docs.forEach((d) => {
                const att = { id: d.id, ...(d.data() as Omit<EventAttendance, 'id'>) };
                const matches =
                  att.memberId === memberSnapshot.id ||
                  (targetUid && att.uid === targetUid) ||
                  normalizeText(att.fullName) === normName;
                if (matches) {
                  eventHits.push({ event: ev, attendance: att });
                }
              });
            } catch {
              // Ignore inaccessible event attendances
            }
          })
        );

        if (!cancelled) {
          setMatchedComments(commentHits);
          setMatchedEventAttendances(eventHits);
        }
      } finally {
        if (!cancelled) setLoadingMentionsAndEvents(false);
      }
    }

    void scanIdentifications();
    return () => {
      cancelled = true;
    };
  }, [subView, identifiedMember, posts, events, directory]);

  // Load isolated contact PII when viewing a member
  const openMemberDetail = async (member: FamilyMember) => {
    setSelectedMember(member);
    setEditingMember(false);
    setEditError(null);
    setEditPhotoFile(null);
    setEditPhotoPreview(null);
    setSelectedContact(null);
    if (canManageAll || member.createdBy === currentUid) {
      setLoadingContact(true);
      try {
        const snap = await getDoc(doc(db, 'memberContacts', member.id));
        if (snap.exists()) {
          setSelectedContact(snap.data() as MemberContact);
        }
      } catch {
        setSelectedContact(null);
      } finally {
        setLoadingContact(false);
      }
    }
  };

  const handleSaveKinshipAssertion = async (sourceMember: FamilyMember) => {
    setKinError(null);
    setKinSuccess(null);
    if (!isCoreFamilyMember) {
      setKinError('Contas de Amigo ou Convidado não têm permissão para registar parentesco.');
      return;
    }
    const target = membersById.get(kinToMemberId);
    if (!target || target.id === sourceMember.id) {
      setKinError('Selecione outro membro familiar distinto.');
      return;
    }
    const rawLabel = kinCustomLabel.trim() || kinPresetLabel;
    const cleanLabel = sanitizeField(rawLabel, FIELD_LIMITS.relationLabel);
    if (cleanLabel.length < 2) {
      setKinError('Indique o grau ou relação de parentesco.');
      return;
    }

    setSavingKinship(true);
    try {
      const effectiveActorUid = auth.currentUser?.uid || currentUid;
      const safeLabel = (val: string | undefined, fallback: string) => {
        const s = sanitizeField(val || '', FIELD_LIMITS.fullName);
        return s.length >= 2 ? s : fallback;
      };
      const reverseLabel = sanitizeField(
        getInverseKinshipLabel(cleanLabel),
        FIELD_LIMITS.relationLabel
      );
      const cleanNotes = sanitizeField(kinNotes, FIELD_LIMITS.notes);
      const kinId = `kin_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const kinPayload = {
        familyId: FAMILY_ID,
        fromMemberId: sourceMember.id,
        fromMemberName: safeLabel(sourceMember.fullName, 'Membro Familiar'),
        toMemberId: target.id,
        toMemberName: safeLabel(target.fullName, 'Membro Familiar'),
        relationLabel: cleanLabel,
        ...(reverseLabel ? { reverseRelationLabel: reverseLabel } : {}),
        ...(cleanNotes ? { notes: cleanNotes } : {}),
        createdByUid: effectiveActorUid,
        createdByName: safeLabel(currentUser?.displayName, 'Membro Familiar').slice(0, 120),
      };

      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        enqueueOfflineReplay({
          label: `Parentesco: ${target.fullName}`,
          collectionName: 'kinshipAssertions',
          docId: kinId,
          opType: 'set',
          payload: kinPayload,
          timestampFields: ['createdAt'],
        });
      } else {
        await fastCommit(
          `Parentesco: ${target.fullName}`,
          `kinshipAssertions/${kinId}`,
          setDoc(doc(db, 'kinshipAssertions', kinId), {
            ...kinPayload,
            createdAt: serverTimestamp(),
          }),
          {
            fallbackReplay: {
              label: `Parentesco: ${target.fullName}`,
              collectionName: 'kinshipAssertions',
              docId: kinId,
              opType: 'set',
              payload: kinPayload,
              timestampFields: ['createdAt'],
            },
          }
        );
      }
      applyOptimisticCollectionCache<KinshipAssertion>('kinshipAssertions', (prev) => [
        {
          id: kinId,
          ...kinPayload,
          createdAt: { seconds: Math.floor(Date.now() / 1000) },
        },
        ...prev.filter((item) => item.id !== kinId),
      ]);
      void recordAuditLog(
        auditActor,
        'LINK_KINSHIP',
        `Vínculo registado: ${target.fullName} como ${cleanLabel} de ${sourceMember.fullName}.`,
        kinId
      );
      setKinToMemberId('');
      setKinSearchQuery('');
      setKinCustomLabel('');
      setKinNotes('');
      setKinSuccess(
        !isOnline
          ? `Relação guardada offline no dispositivo: ${target.fullName} identificado(a) como ${cleanLabel} de ${sourceMember.fullName}.`
          : `Relação gravada: ${target.fullName} identificado(a) como ${cleanLabel} de ${sourceMember.fullName}.`
      );
    } catch (error) {
      setKinError(
        error instanceof Error ? error.message : 'Não foi possível gravar a relação.'
      );
    } finally {
      setSavingKinship(false);
    }
  };

  const handleDeleteKinshipAssertion = async (kin: KinshipAssertion) => {
    if (!isElderOrAdmin && kin.createdByUid !== currentUid) return;
    try {
      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        enqueueOfflineReplay({
          label: 'Remover parentesco',
          collectionName: 'kinshipAssertions',
          docId: kin.id,
          opType: 'delete',
        });
      } else {
        await fastCommit(
          'Remover parentesco',
          `kinshipAssertions/${kin.id}`,
          deleteDoc(doc(db, 'kinshipAssertions', kin.id)),
          {
            fallbackReplay: {
              label: 'Remover parentesco',
              collectionName: 'kinshipAssertions',
              docId: kin.id,
              opType: 'delete',
            },
          }
        );
      }
      applyOptimisticCollectionCache<KinshipAssertion>('kinshipAssertions', (prev) =>
        prev.filter((item) => item.id !== kin.id)
      );
      void recordAuditLog(
        auditActor,
        'DELETE_KINSHIP',
        `Ligação de parentesco removida entre ${kin.fromMemberName} e ${kin.toMemberName}.`,
        kin.id
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `kinshipAssertions/${kin.id}`);
    }
  };

  const startEditMember = (member: FamilyMember) => {
    if (!canEditMemberProfile(member)) {
      setEditError(
        'Apenas quem cadastrou este membro, o Administrador Geral ou o Mais Velho da família pode editar este perfil.'
      );
      return;
    }
    const spousesInfo = getMemberSpouses(member, members);
    setEditUsername(member.username || '');
    setEditFamilyName(member.familyName || settings.familyName);
    setEditFatherFamilyName(member.fatherFamilyName || '');
    setEditMotherFamilyName(member.motherFamilyName || '');
    setEditFatherId(member.fatherId || '');
    setEditFatherName(member.fatherName || '');
    setEditFatherVillage(member.fatherVillage || '');
    setEditFatherCountry(member.fatherCountry || 'Angola');
    setEditFatherProvince(member.fatherProvince || 'Zaire');
    setEditFatherMunicipality(member.fatherMunicipality || '');
    setEditFatherPhotoFile(null);
    setEditFatherPhotoPreview(member.fatherPhotoUrl || null);
    setEditMotherId(member.motherId || '');
    setEditMotherName(member.motherName || '');
    setEditMotherVillage(member.motherVillage || '');
    setEditMotherCountry(member.motherCountry || 'Angola');
    setEditMotherProvince(member.motherProvince || 'Zaire');
    setEditMotherMunicipality(member.motherMunicipality || '');
    setEditMotherPhotoFile(null);
    setEditMotherPhotoPreview(member.motherPhotoUrl || null);
    setEditSpouseIds(getMemberSpouseIds(member));
    setEditSpouseNames(spousesInfo.externalSpouseNames);
    setEditSpouseSearch('');
    setEditResidesInAngola(member.residesInAngola);
    setEditCountry(member.country || 'Angola');
    setEditProvinceOrCity(member.provinceOrCity || '');
    setEditMunicipality(member.municipality || '');
    setEditOccupation(member.occupation || '');
    setEditBiography(member.biography || '');
    setEditAutobiography(member.autobiography || '');
    setEditCustomFields(member.customFields ? [...member.customFields] : []);
    setEditVitalStatus(member.vitalStatus);
    setEditDeathDate(member.deathDate || '');
    setEditDeathPlace(member.deathPlace || '');
    setEditAccessStatus(member.platformAccessStatus || 'active_user');
    setEditPhotoFile(null);
    setEditPhotoPreview(member.photoUrl || null);
    setEditError(null);
    setEditingMember(true);
  };

  const handleSaveMemberEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMember) return;
    if (!canEditMemberProfile(selectedMember)) {
      setEditError(
        'Apenas quem cadastrou este membro, o Administrador Geral ou o Mais Velho da família pode editar este perfil.'
      );
      return;
    }
    setEditError(null);
    const cleanEditUser = editUsername.trim() ? normalizeUsernameInput(editUsername) : '';
    if (cleanEditUser && !isValidUsername(cleanEditUser)) {
      setEditError(
        'O nome de utilizador deve ter 3 a 40 caracteres (letras minúsculas, números, ponto, hífen ou _).'
      );
      return;
    }

    setSavingEdit(true);
    try {
      let nextPhotoUrl = selectedMember.photoUrl;
      if (editPhotoFile) {
        const uploaded = await uploadFamilyImage(editPhotoFile);
        nextPhotoUrl = uploaded.url;
      }
      let nextFatherPhotoUrl = selectedMember.fatherPhotoUrl;
      if (editFatherPhotoFile) {
        const uploadedF = await uploadFamilyImage(editFatherPhotoFile);
        nextFatherPhotoUrl = uploadedF.url;
      }
      let nextMotherPhotoUrl = selectedMember.motherPhotoUrl;
      if (editMotherPhotoFile) {
        const uploadedM = await uploadFamilyImage(editMotherPhotoFile);
        nextMotherPhotoUrl = uploadedM.url;
      }

      const cleanCountry =
        sanitizeField(editResidesInAngola ? 'Angola' : editCountry, FIELD_LIMITS.country) ||
        'Angola';
      const cleanCity =
        sanitizeField(editProvinceOrCity, FIELD_LIMITS.provinceOrCity) ||
        selectedMember.provinceOrCity;
      const cleanMunicipality = sanitizeField(editMunicipality, FIELD_LIMITS.municipality);

      const cleanSpouseIds = Array.from(new Set(editSpouseIds)).slice(0, 10);
      const linkedSpouseNames = cleanSpouseIds
        .map((id) => membersById.get(id)?.fullName || '')
        .filter(Boolean);
      const cleanSpouseNames = Array.from(
        new Set([...linkedSpouseNames, ...editSpouseNames.map((n) => sanitizeField(n, 140)).filter(Boolean)])
      ).slice(0, 10);
      const cleanCustom = sanitizeCustomFields(editCustomFields);

      const canFullMemberEdit = canEditMemberProfile(selectedMember);
      const isCollaborativeDeceasedEdit = false;

      const editMatchedFather =
        (editFatherId ? membersById.get(editFatherId) : undefined) ||
        findExactMemberMatchByName(editFatherName, members, 'M', selectedMember.id);
      const editMatchedMother =
        (editMotherId ? membersById.get(editMotherId) : undefined) ||
        findExactMemberMatchByName(editMotherName, members, 'F', selectedMember.id);

      const recalculatedLineage =
        canFullMemberEdit &&
        (editMatchedFather ||
          editMatchedMother ||
          editFatherFamilyName.trim() ||
          editMotherFamilyName.trim())
          ? inferLineageFromAncestry({
              mother: editMatchedMother,
              father: editMatchedFather,
              motherLineage: editMatchedMother?.lineageType,
              fatherLineage: editMatchedFather?.lineageType,
              motherFamilyName: editMotherFamilyName,
              motherVillage: editMotherVillage,
              fatherFamilyName: editFatherFamilyName,
              fatherVillage: editFatherVillage,
              hasMotherInFamily: Boolean(editMatchedMother),
              hasFatherInFamily: Boolean(editMatchedFather),
              allMembers: members,
              isSpouse: selectedMember.lineageType === 'conjuge',
              fallback: selectedMember.lineageType || 'familia_materna',
            }).lineageType
          : selectedMember.lineageType;

      const patchData: Record<string, unknown> = {
        familyName: sanitizeField(editFamilyName, FIELD_LIMITS.familyName) || settings.familyName,
        residesInAngola: editResidesInAngola,
        country: cleanCountry,
        provinceOrCity: cleanCity,
        ...(cleanMunicipality ? { municipality: cleanMunicipality } : {}),
        ...(canFullMemberEdit
          ? {
              vitalStatus: editVitalStatus,
              platformAccessStatus:
                editVitalStatus === 'deceased' ? 'offline_no_phone' : editAccessStatus,
              ...(recalculatedLineage ? { lineageType: recalculatedLineage } : {}),
            }
          : {}),
        ...(editMatchedFather ? { fatherId: editMatchedFather.id } : {}),
        ...(editMatchedMother ? { motherId: editMatchedMother.id } : {}),
        ...(editDeathDate.trim() ? { deathDate: editDeathDate.trim().slice(0, 32) } : {}),
        ...(editDeathPlace.trim() ? { deathPlace: sanitizeField(editDeathPlace, 120) } : {}),
        spouseIds: cleanSpouseIds,
        spouseNames: cleanSpouseNames,
        ...(cleanSpouseIds[0] ? { spouseId: cleanSpouseIds[0] } : {}),
        customFields: cleanCustom,
      };
      if (cleanEditUser && canFullMemberEdit) patchData.username = cleanEditUser;
      if (editFatherFamilyName.trim()) {
        patchData.fatherFamilyName = sanitizeField(editFatherFamilyName, FIELD_LIMITS.familyName);
      }
      if (editMotherFamilyName.trim()) {
        patchData.motherFamilyName = sanitizeField(editMotherFamilyName, FIELD_LIMITS.familyName);
      }
      if (editFatherName.trim()) {
        patchData.fatherName = sanitizeField(editFatherName, FIELD_LIMITS.fullName);
      }
      if (editFatherVillage.trim()) {
        patchData.fatherVillage = sanitizeField(editFatherVillage, FIELD_LIMITS.originVillage);
      }
      if (editFatherCountry.trim()) {
        patchData.fatherCountry = sanitizeField(editFatherCountry, FIELD_LIMITS.country);
      }
      if (editFatherProvince.trim()) {
        patchData.fatherProvince = sanitizeField(editFatherProvince, FIELD_LIMITS.provinceOrCity);
      }
      if (editFatherMunicipality.trim()) {
        patchData.fatherMunicipality = sanitizeField(
          editFatherMunicipality,
          FIELD_LIMITS.municipality
        );
      }
      if (nextFatherPhotoUrl) patchData.fatherPhotoUrl = nextFatherPhotoUrl.slice(0, 400);
      if (editMotherName.trim()) {
        patchData.motherName = sanitizeField(editMotherName, FIELD_LIMITS.fullName);
      }
      if (editMotherVillage.trim()) {
        patchData.motherVillage = sanitizeField(editMotherVillage, FIELD_LIMITS.originVillage);
      }
      if (editMotherCountry.trim()) {
        patchData.motherCountry = sanitizeField(editMotherCountry, FIELD_LIMITS.country);
      }
      if (editMotherProvince.trim()) {
        patchData.motherProvince = sanitizeField(editMotherProvince, FIELD_LIMITS.provinceOrCity);
      }
      if (editMotherMunicipality.trim()) {
        patchData.motherMunicipality = sanitizeField(
          editMotherMunicipality,
          FIELD_LIMITS.municipality
        );
      }
      if (nextMotherPhotoUrl) patchData.motherPhotoUrl = nextMotherPhotoUrl.slice(0, 400);
      if (editOccupation.trim()) {
        patchData.occupation = sanitizeField(editOccupation, FIELD_LIMITS.occupation);
      }
      if (editBiography.trim()) {
        patchData.biography = sanitizeField(editBiography, FIELD_LIMITS.biography);
      }
      if (editAutobiography.trim()) {
        patchData.autobiography = sanitizeField(editAutobiography, FIELD_LIMITS.autobiography);
      }
      if (nextPhotoUrl) patchData.photoUrl = nextPhotoUrl.slice(0, 400);

      const optimisticUpdatedMember: FamilyMember = {
        ...selectedMember,
        username: cleanEditUser || selectedMember.username,
        familyName: patchData.familyName as string,
        fatherId: (patchData.fatherId as string) || selectedMember.fatherId,
        motherId: (patchData.motherId as string) || selectedMember.motherId,
        fatherFamilyName:
          (patchData.fatherFamilyName as string) || selectedMember.fatherFamilyName,
        motherFamilyName:
          (patchData.motherFamilyName as string) || selectedMember.motherFamilyName,
        fatherName: (patchData.fatherName as string) || selectedMember.fatherName,
        fatherVillage: (patchData.fatherVillage as string) || selectedMember.fatherVillage,
        fatherCountry: (patchData.fatherCountry as string) || selectedMember.fatherCountry,
        fatherProvince: (patchData.fatherProvince as string) || selectedMember.fatherProvince,
        fatherMunicipality:
          (patchData.fatherMunicipality as string) || selectedMember.fatherMunicipality,
        fatherPhotoUrl: nextFatherPhotoUrl,
        motherName: (patchData.motherName as string) || selectedMember.motherName,
        motherVillage: (patchData.motherVillage as string) || selectedMember.motherVillage,
        motherCountry: (patchData.motherCountry as string) || selectedMember.motherCountry,
        motherProvince: (patchData.motherProvince as string) || selectedMember.motherProvince,
        motherMunicipality:
          (patchData.motherMunicipality as string) || selectedMember.motherMunicipality,
        motherPhotoUrl: nextMotherPhotoUrl,
        spouseId: cleanSpouseIds[0] || undefined,
        spouseIds: cleanSpouseIds,
        spouseNames: cleanSpouseNames,
        residesInAngola: editResidesInAngola,
        country: cleanCountry,
        provinceOrCity: cleanCity,
        municipality: cleanMunicipality || selectedMember.municipality,
        occupation: (patchData.occupation as string) || selectedMember.occupation,
        biography: (patchData.biography as string) || selectedMember.biography,
        autobiography: (patchData.autobiography as string) || selectedMember.autobiography,
        customFields: cleanCustom,
        vitalStatus: (patchData.vitalStatus as VitalStatus) || selectedMember.vitalStatus,
        lineageType: recalculatedLineage,
        deathDate: (patchData.deathDate as string) || selectedMember.deathDate,
        deathPlace: (patchData.deathPlace as string) || selectedMember.deathPlace,
        platformAccessStatus:
          (patchData.platformAccessStatus as PlatformAccessStatus) ||
          selectedMember.platformAccessStatus,
        photoUrl: nextPhotoUrl,
      };

      applyOptimisticCollectionCache<FamilyMember>('members', (prev) =>
        prev.map((m) => (m.id === selectedMember.id ? optimisticUpdatedMember : m))
      );

      const memberEditReplay = {
        label: `Edição de ${selectedMember.fullName}`,
        collectionName: 'members' as const,
        docId: selectedMember.id,
        opType: 'update' as const,
        payload: patchData,
        timestampFields: ['updatedAt'],
      };
      if (!navigator.onLine || !auth.currentUser) {
        enqueueOfflineReplay(memberEditReplay);
      } else {
        await fastCommit(
          memberEditReplay.label,
          `members/${selectedMember.id}`,
          updateDoc(doc(db, 'members', selectedMember.id), {
            ...patchData,
            updatedAt: serverTimestamp(),
          }),
          { toastOnSuccess: true, fallbackReplay: memberEditReplay }
        );
      }

      void recordAuditLog(
        auditActor,
        'UPDATE_MEMBER',
        `Ficha do membro ${selectedMember.fullName} (${selectedMember.memberCode}) atualizada.`,
        selectedMember.id
      );

      setSelectedMember(
        isCollaborativeDeceasedEdit ? optimisticUpdatedMember : optimisticUpdatedMember
      );
      setEditingMember(false);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setEditError(
        /permission|insufficient/i.test(msg)
          ? 'Sem permissão no Firebase (PERMISSION_DENIED) para guardar esta edição.'
          : !msg.includes('Firestore')
          ? msg
          : 'Não foi possível confirmar a edição no Firebase. Ficou guardada no dispositivo.'
      );
      console.error('Erro ao editar membro:', error);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleSubmitDeathReport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reportingDeathMember) return;
    setDeathReportError(null);
    const cleanDate = reportDeathDate.trim().slice(0, 16);
    if (cleanDate.length < 4) {
      setDeathReportError('Indique a data ou ano do falecimento.');
      return;
    }

    setSubmittingDeathReport(true);
    try {
      const cleanPlace = sanitizeField(reportDeathPlace, 120);
      const cleanNotes = sanitizeField(reportDeathNotes, 400);
      const effectiveReporterUid = auth.currentUser?.uid || currentUid;
      const rawReporterName = sanitizeField(currentUser?.displayName || '', 120);
      const safeReporterName = rawReporterName.length >= 2 ? rawReporterName : 'Membro Familiar';
      const rawDeceasedName = sanitizeField(reportingDeathMember.fullName || '', 140);
      const safeDeceasedName = rawDeceasedName.length >= 2 ? rawDeceasedName : 'Membro Familiar';
      const reportId = `death_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const reportPayload = {
        familyId: FAMILY_ID,
        memberId: reportingDeathMember.id,
        memberName: safeDeceasedName,
        ...(reportingDeathMember.linkedUid
          ? { linkedUid: reportingDeathMember.linkedUid }
          : {}),
        deathDate: cleanDate,
        ...(cleanPlace ? { deathPlace: cleanPlace } : {}),
        ...(cleanNotes ? { causeOrNotes: cleanNotes } : {}),
        reportedByUid: effectiveReporterUid,
        reportedByName: safeReporterName,
        status: 'pending' as const,
      };
      const nowSec = Math.floor(Date.now() / 1000);
      applyOptimisticCollectionCache<DeathReport>('deathReports', (prev) => [
        {
          id: reportId,
          ...reportPayload,
          createdAt: { seconds: nowSec },
          updatedAt: { seconds: nowSec },
        },
        ...prev.filter((r) => r.id !== reportId),
      ]);
      const deathReplay = {
        label: `Comunicação de falecimento (${safeDeceasedName})`,
        collectionName: 'deathReports' as const,
        docId: reportId,
        opType: 'set' as const,
        payload: reportPayload,
        timestampFields: ['createdAt', 'updatedAt'],
      };
      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        enqueueOfflineReplay(deathReplay);
      } else {
        const now = serverTimestamp();
        await fastCommit(
          deathReplay.label,
          `deathReports/${reportId}`,
          setDoc(doc(db, 'deathReports', reportId), {
            ...reportPayload,
            createdAt: now,
            updatedAt: now,
          }),
          { fallbackReplay: deathReplay }
        );
      }
      setDeathActionNotice(
        !isOnline
          ? `Comunicação de falecimento de "${reportingDeathMember.fullName}" guardada offline no dispositivo. Será sincronizada automaticamente quando ficar online.`
          : `Comunicação de falecimento de "${reportingDeathMember.fullName}" enviada ao Administrador e aos Mais Velhos para confirmação.`
      );
      setReportingDeathMember(null);
      setReportDeathPlace('');
      setReportDeathNotes('');
    } catch (error) {
      if (error instanceof Error && !error.message.includes('Firestore')) {
        setDeathReportError(error.message);
      } else {
        handleFirestoreError(error, OperationType.CREATE, 'deathReports');
      }
    } finally {
      setSubmittingDeathReport(false);
    }
  };

  const handleConfirmDeathReport = async (report: DeathReport) => {
    if (!isElderOrAdmin || processingReportId) return;
    setProcessingReportId(report.id);
    setDeathActionNotice(null);
    try {
      const member = membersById.get(report.memberId);
      const linkedUid = member?.linkedUid || report.linkedUid;
      let targetUser: UserAccount | null = null;
      if (linkedUid && linkedUid !== currentUid) {
        try {
          const uSnap = await getDoc(doc(db, 'users', linkedUid));
          if (uSnap.exists()) {
            targetUser = uSnap.data() as UserAccount;
          }
        } catch {
          targetUser = null;
        }
      }

      const now = serverTimestamp();
      const eventId = `evt_obit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const batch = writeBatch(db);

      const tributeLocation =
        sanitizeField(
          report.deathPlace || member?.provinceOrCity || member?.originVillage || 'Aldeia Tanga',
          120
        ) || 'Aldeia Tanga';
      const tributeSummary =
        sanitizeField(
          `Registo oficial na história familiar: ${member?.fullName || report.memberName}` +
            (report.deathDate ? ` (Falecimento: ${report.deathDate})` : '') +
            (report.deathPlace ? ` · Local: ${report.deathPlace}` : '') +
            (report.causeOrNotes ? `. ${report.causeOrNotes}` : '. Memória preservada no arquivo oficial da Família Ne Nkanga.'),
          1200
        ) || 'Memória preservada na história da família.';

      batch.set(doc(db, 'events', eventId), {
        familyId: FAMILY_ID,
        title: sanitizeField(`Em Memória de ${member?.fullName || report.memberName}`, 160),
        eventType: 'Homenagem',
        date: report.deathDate,
        location: tributeLocation,
        isHistorical: true,
        approvedForPublic: false,
        approvedForOfficialDoc: true,
        summary: tributeSummary,
        ...(member?.photoUrl ? { imageUrls: [member.photoUrl] } : {}),
        attendeesCount: 0,
        createdBy: currentUid,
        createdAt: now,
        updatedAt: now,
      });

      if (member) {
        batch.update(doc(db, 'members', member.id), {
          vitalStatus: 'deceased',
          deathDate: report.deathDate,
          ...(report.deathPlace ? { deathPlace: report.deathPlace } : {}),
          platformAccessStatus: 'offline_no_phone',
          approvedForOfficialDoc: true,
          updatedAt: now,
        });
      }

      batch.update(doc(db, 'deathReports', report.id), {
        status: 'confirmed',
        reviewedByUid: currentUid,
        reviewedByName: currentUser?.displayName || 'Liderança Familiar',
        createdEventId: eventId,
        updatedAt: now,
      });

      const canDeactivateAccount =
        Boolean(linkedUid) &&
        linkedUid !== currentUid &&
        Boolean(targetUser) &&
        (userRole === 'super_admin' || targetUser?.role !== 'super_admin');

      if (canDeactivateAccount && linkedUid && targetUser) {
        batch.update(doc(db, 'users', linkedUid), {
          status: 'suspended',
          approvedBy: currentUid,
          updatedAt: now,
        });
        batch.set(
          doc(db, 'memberDirectory', linkedUid),
          {
            uid: linkedUid,
            familyId: FAMILY_ID,
            ...(targetUser.username ? { username: targetUser.username } : {}),
            displayName: targetUser.displayName,
            role: targetUser.role,
            profileCategory: targetUser.profileCategory || 'familia',
            lineageType: targetUser.lineageType || 'familia_materna',
            ...(targetUser.familyName ? { familyName: targetUser.familyName } : {}),
            village: targetUser.village || 'Tanga',
            ...(targetUser.country ? { country: targetUser.country } : {}),
            ...(targetUser.provinceOrCity ? { provinceOrCity: targetUser.provinceOrCity } : {}),
            ...(targetUser.photoUrl ? { photoUrl: targetUser.photoUrl } : {}),
            status: 'suspended',
            isOnline: false,
            updatedAt: now,
          },
          { merge: true }
        );
      }

      await batch.commit();

      void recordAuditLog(
        auditActor,
        'CONFIRM_DEATH',
        `Falecimento confirmado para ${report.memberName}. Conta associada desativada e registo integrado na história da família.`,
        report.memberId,
        {
          category: 'membros',
          severity: 'critical',
          targetType: 'member',
          targetName: report.memberName,
          metadata: {
            deathDate: report.deathDate,
            deathPlace: report.deathPlace || '',
            reportId: report.id,
          },
        }
      );

      setDeathActionNotice(
        `Falecimento de "${report.memberName}" confirmado. O registo entrou na História da Família e a conta associada foi inativada.`
      );
      if (selectedMember?.id === report.memberId) {
        setSelectedMember((prev) =>
          prev
            ? {
                ...prev,
                vitalStatus: 'deceased',
                deathDate: report.deathDate,
                ...(report.deathPlace ? { deathPlace: report.deathPlace } : {}),
                platformAccessStatus: 'offline_no_phone',
                approvedForOfficialDoc: true,
              }
            : null
        );
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `deathReports/${report.id}`);
    } finally {
      setProcessingReportId(null);
    }
  };

  const handleRejectDeathReport = async (report: DeathReport) => {
    if (!isElderOrAdmin || processingReportId) return;
    setProcessingReportId(report.id);
    setDeathActionNotice(null);
    try {
      await updateDoc(doc(db, 'deathReports', report.id), {
        status: 'rejected',
        reviewedByUid: currentUid,
        reviewedByName: currentUser?.displayName || 'Liderança Familiar',
        updatedAt: serverTimestamp(),
      });
      setDeathActionNotice(`Comunicação de falecimento para "${report.memberName}" recusada.`);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `deathReports/${report.id}`);
    } finally {
      setProcessingReportId(null);
    }
  };

  const openIdentificationsForMember = (member: FamilyMember) => {
    setIdentifiedMemberId(member.id);
    setIdSearchQuery(member.fullName);
    setSelectedMember(null);
    setSubView('identificacao');
  };

  const prefillChildRegistration = (parent: FamilyMember) => {
    if (!isCoreFamilyMember) return;
    setFormError(null);
    setFormSuccess(null);
    setOverrideSimilar(false);
    setFullName('');
    setBirthDate('');
    setDocumentNumber('');
    setGeneration(Math.min(12, parent.generation + 1));
    setBranchName(parent.branchName);
    const parentSpouseIds = getMemberSpouseIds(parent);
    const firstSpouse = parentSpouseIds[0] ? membersById.get(parentSpouseIds[0]) : undefined;
    if (parent.gender === 'M') {
      setFatherId(parent.id);
      setFatherNameInput(parent.fullName);
      setFatherFamilyName(parent.familyName || '');
      setFatherVillage(parent.originVillage || 'Tanga');
      setFatherPhotoPreview(parent.photoUrl || null);
      setMotherId(firstSpouse?.id || '');
      setMotherNameInput(firstSpouse?.fullName || '');
      setMotherFamilyName(firstSpouse?.familyName || settings.familyName || 'Ne Nkanga');
      setMotherVillage(firstSpouse?.originVillage || 'Tanga');
      setMotherPhotoPreview(firstSpouse?.photoUrl || null);
    } else {
      setMotherId(parent.id);
      setMotherNameInput(parent.fullName);
      setMotherFamilyName(parent.familyName || settings.familyName || 'Ne Nkanga');
      setMotherVillage(parent.originVillage || 'Tanga');
      setMotherPhotoPreview(parent.photoUrl || null);
      setFatherId(firstSpouse?.id || '');
      setFatherNameInput(firstSpouse?.fullName || '');
      setFatherFamilyName(firstSpouse?.familyName || '');
      setFatherVillage(firstSpouse?.originVillage || 'Tanga');
      setFatherPhotoPreview(firstSpouse?.photoUrl || null);
    }
    setSpouseIds([]);
    setSpouseNames([]);
    setSpouseNameInput('');
    setSelectedMember(null);
    setSubView('register');
  };

  const handleCreateMember = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFormSuccess(null);

    if (!isCoreFamilyMember) {
      setFormError('Contas de Amigo ou Convidado não podem cadastrar membros familiares.');
      return;
    }

    const cleanName = sanitizeField(fullName, FIELD_LIMITS.fullName);
    if (cleanName.length < 3 || normalizeText(cleanName).length < 3) {
      setFormError('Indique o nome completo do membro (mínimo 3 letras).');
      return;
    }
    const cleanUsername = usernameInput.trim() ? normalizeUsernameInput(usernameInput) : '';
    if (cleanUsername && !isValidUsername(cleanUsername)) {
      setFormError(
        'O nome de utilizador deve ter 3 a 40 caracteres (letras minúsculas, números, ponto, hífen ou _).'
      );
      return;
    }
    if (!birthDate || birthDate.trim().length < 4) {
      setFormError('A data ou ano de nascimento é obrigatória para o controlo anti-duplicidade.');
      return;
    }

    if (hasHardDuplicate) {
      setFormError(
        'Registo bloqueado: este membro ou documento de identificação já se encontra registado na Família Ne Nkanga.'
      );
      return;
    }

    if (duplicateCandidates.length > 0 && !overrideSimilar) {
      setFormError(
        'Foram encontrados membros com nome/data semelhantes. Verifique abaixo antes de confirmar.'
      );
      return;
    }

    const effectiveActorUid = auth.currentUser?.uid || currentUid;
    const isOnlineWithAuth = Boolean(
      (typeof navigator === 'undefined' || navigator.onLine) && auth.currentUser
    );
    const cleanBirthDate = birthDate.trim().slice(0, 32);

    setSubmitting(true);
    let attemptedMemberId = '';
    let failingStep = 'memberIdentityIndex_lookup';
    let memberCoreKeysForDiag: Record<string, string> = {};
    try {

      const identitySignature = await buildIdentitySignature(cleanName, cleanBirthDate);
      const docHash = await buildDocumentHash(documentNumber);

      // Server-side atomic index verification (stale orphan locks are overwritten atomically in the batch)
      if (isOnlineWithAuth) {
        const readIndexServerFirst = async (key: string) => {
          const ref = doc(db, 'memberIdentityIndex', key);
          try {
            return await getDocFromServer(ref);
          } catch {
            return await getDoc(ref);
          }
        };
        const memberActuallyExists = async (mId?: string): Promise<boolean> => {
          if (!mId) return false;
          if (membersById.has(mId)) return true;
          try {
            const mSnap = await getDocFromServer(doc(db, 'members', mId));
            return mSnap.exists();
          } catch (err: unknown) {
            const code = (err as { code?: string })?.code || '';
            if (code === 'unavailable' || code === 'failed-precondition') {
              try {
                const cachedSnap = await getDoc(doc(db, 'members', mId));
                return cachedSnap.exists();
              } catch {
                return false;
              }
            }
            return false;
          }
        };

        try {
          const sigSnap = await readIndexServerFirst(identitySignature);
          if (sigSnap.exists()) {
            const existingInfo = sigSnap.data();
            if (await memberActuallyExists(existingInfo.memberId as string | undefined)) {
              setFormError(
                `Anti-duplicidade ativa: "${existingInfo.fullName}" (${existingInfo.provinceOrCity}, ${existingInfo.country}) já possui registo único idêntico na plataforma.`
              );
              setSubmitting(false);
              return;
            }
          }
          if (docHash) {
            const docSnap = await readIndexServerFirst(docHash);
            if (docSnap.exists()) {
              const existingInfo = docSnap.data();
              if (await memberActuallyExists(existingInfo.memberId as string | undefined)) {
                setFormError(
                  `Anti-duplicidade ativa: Este número de documento já pertence a "${existingInfo.fullName}" (${existingInfo.country}).`
                );
                setSubmitting(false);
                return;
              }
            }
          }
        } catch {
          // Non-blocking: atomic batch will reserve/overwrite safely
        }
      }

      const memberId = `mem_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      attemptedMemberId = memberId;
      const nextIndex = members.length + 1;
      const memberCode = `NNK-${String(nextIndex).padStart(3, '0')}`;
      const resolvedFather =
        (fatherId ? membersById.get(fatherId) : undefined) ||
        findExactMemberMatchByName(fatherNameInput, members, 'M');
      const resolvedMother =
        (motherId ? membersById.get(motherId) : undefined) ||
        findExactMemberMatchByName(motherNameInput, members, 'F');
      const effectiveFatherId = resolvedFather?.id || '';
      const effectiveMotherId = resolvedMother?.id || '';

      const effectiveFatherName =
        sanitizeField(resolvedFather?.fullName || fatherNameInput, FIELD_LIMITS.fullName);
      const effectiveMotherName =
        sanitizeField(resolvedMother?.fullName || motherNameInput, FIELD_LIMITS.fullName);
      const effectiveFatherFamily =
        sanitizeField(
          fatherFamilyName.trim() || resolvedFather?.familyName || '',
          FIELD_LIMITS.familyName
        );
      const effectiveMotherFamily =
        sanitizeField(
          motherFamilyName.trim() || resolvedMother?.familyName || '',
          FIELD_LIMITS.familyName
        );
      const effectiveFatherVillage =
        sanitizeField(
          fatherVillage.trim() || resolvedFather?.originVillage || '',
          FIELD_LIMITS.originVillage
        );
      const effectiveMotherVillage =
        sanitizeField(
          motherVillage.trim() || resolvedMother?.originVillage || '',
          FIELD_LIMITS.originVillage
        );
      const effectiveFatherCountry = sanitizeField(
        fatherCountry.trim() || resolvedFather?.country || '',
        FIELD_LIMITS.country
      );
      const effectiveFatherProvince = sanitizeField(
        fatherProvince.trim() || resolvedFather?.provinceOrCity || '',
        FIELD_LIMITS.provinceOrCity
      );
      const effectiveFatherMunicipality = sanitizeField(
        fatherMunicipality.trim() || resolvedFather?.municipality || '',
        FIELD_LIMITS.municipality
      );
      const effectiveMotherCountry = sanitizeField(
        motherCountry.trim() || resolvedMother?.country || '',
        FIELD_LIMITS.country
      );
      const effectiveMotherProvince = sanitizeField(
        motherProvince.trim() || resolvedMother?.provinceOrCity || '',
        FIELD_LIMITS.provinceOrCity
      );
      const effectiveMotherMunicipality = sanitizeField(
        motherMunicipality.trim() || resolvedMother?.municipality || '',
        FIELD_LIMITS.municipality
      );

      const rawCountry = sanitizeField(residesInAngola ? 'Angola' : country, FIELD_LIMITS.country);
      const cleanCountry = rawCountry.length >= 2 ? rawCountry : 'Angola';
      const rawCity = sanitizeField(provinceOrCity, FIELD_LIMITS.provinceOrCity);
      const cleanCity = rawCity.length >= 2 ? rawCity : 'Aldeia Tanga';
      const cleanMunicipality = sanitizeField(municipality, FIELD_LIMITS.municipality);
      const rawBranch = sanitizeField(branchName, FIELD_LIMITS.branchName);
      const cleanBranch = rawBranch.length >= 2 ? rawBranch : 'Ramo Tanga';
      const rawVillage = sanitizeField(originVillage, FIELD_LIMITS.originVillage);
      const cleanVillage = rawVillage.length >= 2 ? rawVillage : 'Tanga';
      const rawFamilyName = sanitizeField(memberFamilyName, FIELD_LIMITS.familyName);
      const defaultFamilyFallback =
        sanitizeField(settings.familyName || 'Ne Nkanga', FIELD_LIMITS.familyName) || 'Ne Nkanga';
      const cleanFamilyName = rawFamilyName.length >= 2 ? rawFamilyName : defaultFamilyFallback;
      const safeGeneration = Math.min(12, Math.max(1, Math.round(Number(generation) || 2)));

      const resolvedAccessStatus: PlatformAccessStatus =
        vitalStatus === 'deceased' ? 'offline_no_phone' : platformAccessStatus;

      let uploadedPhotoUrl: string | undefined;
      if (photoFile) {
        const uploaded = await uploadFamilyImage(photoFile);
        uploadedPhotoUrl = uploaded.url.slice(0, 400);
      }
      let uploadedFatherPhotoUrl: string | undefined = resolvedFather?.photoUrl
        ? resolvedFather.photoUrl.slice(0, 400)
        : undefined;
      if (fatherPhotoFile) {
        const uploadedF = await uploadFamilyImage(fatherPhotoFile);
        uploadedFatherPhotoUrl = uploadedF.url.slice(0, 400);
      }
      let uploadedMotherPhotoUrl: string | undefined = resolvedMother?.photoUrl
        ? resolvedMother.photoUrl.slice(0, 400)
        : undefined;
      if (motherPhotoFile) {
        const uploadedM = await uploadFamilyImage(motherPhotoFile);
        uploadedMotherPhotoUrl = uploadedM.url.slice(0, 400);
      }

      const cleanCustom = sanitizeCustomFields(customFields);
      const rawSpouseTexts = [
        ...spouseNames.map((n) => sanitizeField(n, 140)).filter(Boolean),
        ...(spouseNameInput.trim() ? [sanitizeField(spouseNameInput, 140)] : []),
      ];
      const autoMatchedSpouseIds: string[] = [];
      const externalSpouseList: string[] = [];
      for (const spText of rawSpouseTexts) {
        const matched = findExactMemberMatchByName(spText, members);
        if (matched) {
          autoMatchedSpouseIds.push(matched.id);
        } else {
          externalSpouseList.push(spText);
        }
      }
      const cleanSpouseIds = Array.from(
        new Set([...spouseIds, ...autoMatchedSpouseIds])
      ).slice(0, 10);
      const linkedSpNames = cleanSpouseIds
        .map((id) => membersById.get(id)?.fullName || '')
        .filter(Boolean);
      const cleanSpouseNames = Array.from(
        new Set([...linkedSpNames, ...externalSpouseList])
      ).slice(0, 10);

      const memberCorePayload: Omit<FamilyMember, 'id' | 'createdAt' | 'updatedAt'> = {
        familyId: FAMILY_ID,
        memberCode,
        fullName: cleanName,
        normalizedName: normalizeText(cleanName),
        ...(cleanUsername ? { username: cleanUsername } : {}),
        familyName: cleanFamilyName,
        ...(effectiveFatherFamily ? { fatherFamilyName: effectiveFatherFamily } : {}),
        ...(effectiveMotherFamily ? { motherFamilyName: effectiveMotherFamily } : {}),
        lineageType: recognizedLineage.lineageType,
        gender,
        birthDate: cleanBirthDate,
        vitalStatus,
        ...(vitalStatus === 'deceased' && deathDate.trim().length >= 1
          ? { deathDate: deathDate.trim().slice(0, 32) }
          : {}),
        ...(vitalStatus === 'deceased' && deathPlace.trim()
          ? { deathPlace: sanitizeField(deathPlace, 120) }
          : {}),
        platformAccessStatus: resolvedAccessStatus,
        generation: safeGeneration,
        branchName: cleanBranch,
        ...(effectiveFatherId ? { fatherId: effectiveFatherId } : {}),
        ...(effectiveMotherId ? { motherId: effectiveMotherId } : {}),
        ...(cleanSpouseIds[0] ? { spouseId: cleanSpouseIds[0] } : {}),
        ...(cleanSpouseIds.length > 0 ? { spouseIds: cleanSpouseIds } : {}),
        ...(cleanSpouseNames.length > 0 ? { spouseNames: cleanSpouseNames } : {}),
        ...(effectiveFatherName ? { fatherName: effectiveFatherName } : {}),
        ...(effectiveMotherName ? { motherName: effectiveMotherName } : {}),
        ...(effectiveFatherVillage ? { fatherVillage: effectiveFatherVillage } : {}),
        ...(effectiveMotherVillage ? { motherVillage: effectiveMotherVillage } : {}),
        ...(effectiveFatherCountry ? { fatherCountry: effectiveFatherCountry } : {}),
        ...(effectiveFatherProvince ? { fatherProvince: effectiveFatherProvince } : {}),
        ...(effectiveFatherMunicipality ? { fatherMunicipality: effectiveFatherMunicipality } : {}),
        ...(uploadedFatherPhotoUrl ? { fatherPhotoUrl: uploadedFatherPhotoUrl } : {}),
        ...(effectiveMotherCountry ? { motherCountry: effectiveMotherCountry } : {}),
        ...(effectiveMotherProvince ? { motherProvince: effectiveMotherProvince } : {}),
        ...(effectiveMotherMunicipality ? { motherMunicipality: effectiveMotherMunicipality } : {}),
        ...(uploadedMotherPhotoUrl ? { motherPhotoUrl: uploadedMotherPhotoUrl } : {}),
        residesInAngola,
        country: cleanCountry,
        provinceOrCity: cleanCity,
        ...(cleanMunicipality ? { municipality: cleanMunicipality } : {}),
        originVillage: cleanVillage,
        ...(occupation.trim()
          ? { occupation: sanitizeField(occupation, FIELD_LIMITS.occupation) }
          : {}),
        ...(biography.trim()
          ? { biography: sanitizeField(biography, FIELD_LIMITS.biography) }
          : {}),
        ...(autobiography.trim()
          ? { autobiography: sanitizeField(autobiography, FIELD_LIMITS.autobiography) }
          : {}),
        ...(cleanCustom.length > 0 ? { customFields: cleanCustom } : {}),
        ...(uploadedPhotoUrl ? { photoUrl: uploadedPhotoUrl } : {}),
        ...(docHash ? { documentHash: docHash } : {}),
        identitySignature,
        ...(vitalStatus === 'deceased' ? { approvedForOfficialDoc: true } : {}),
        createdBy: effectiveActorUid,
      };

      const sigIndexPayload = {
        familyId: FAMILY_ID,
        indexType: 'signature' as const,
        memberId,
        fullName: cleanName,
        country: cleanCountry,
        provinceOrCity: cleanCity,
        createdBy: effectiveActorUid,
      };
      const docHashIndexPayload = docHash
        ? {
            familyId: FAMILY_ID,
            indexType: 'document' as const,
            memberId,
            fullName: cleanName,
            country: cleanCountry,
            provinceOrCity: cleanCity,
            createdBy: effectiveActorUid,
          }
        : null;
      const contactPayload = {
        familyId: FAMILY_ID,
        memberId,
        ownerUid: effectiveActorUid,
        documentType,
        ...(documentNumber.trim()
          ? { documentNumber: sanitizeField(documentNumber, FIELD_LIMITS.documentNumber) }
          : {}),
        ...(sanitizePhoneDigits(phone) ? { phone: sanitizePhoneDigits(phone) } : {}),
        ...(email.trim() ? { email: sanitizeField(email, FIELD_LIMITS.email) } : {}),
        ...(address.trim() ? { address: sanitizeField(address, FIELD_LIMITS.address) } : {}),
      };

      const rawAuthorDisplay = sanitizeField(currentUser?.displayName || 'Membro Familiar', 120);
      const createdByNameClean =
        rawAuthorDisplay.length >= 2 ? rawAuthorDisplay : 'Membro Familiar';
      const safeMemberLabel = (raw?: string) => {
        const s = sanitizeField(raw || '', FIELD_LIMITS.fullName);
        return s.length >= 2 ? s : 'Membro Familiar';
      };

      const secondaryKinships: Array<{ id: string; data: Omit<KinshipAssertion, 'id' | 'createdAt'> }> = [];
      if (resolvedFather) {
        secondaryKinships.push({
          id: `kin_${Date.now()}_f_${Math.random().toString(36).slice(2, 6)}`,
          data: {
            familyId: FAMILY_ID,
            fromMemberId: memberId,
            fromMemberName: cleanName,
            toMemberId: resolvedFather.id,
            toMemberName: safeMemberLabel(resolvedFather.fullName),
            relationLabel: 'Pai',
            reverseRelationLabel: 'Filho(a)',
            notes: 'Ligação automática detetada no cadastro.',
            createdByUid: effectiveActorUid,
            createdByName: createdByNameClean,
          },
        });
      }
      if (resolvedMother) {
        secondaryKinships.push({
          id: `kin_${Date.now()}_m_${Math.random().toString(36).slice(2, 6)}`,
          data: {
            familyId: FAMILY_ID,
            fromMemberId: memberId,
            fromMemberName: cleanName,
            toMemberId: resolvedMother.id,
            toMemberName: safeMemberLabel(resolvedMother.fullName),
            relationLabel: 'Mãe',
            reverseRelationLabel: 'Filho(a)',
            notes: 'Ligação automática detetada no cadastro.',
            createdByUid: effectiveActorUid,
            createdByName: createdByNameClean,
          },
        });
      }

      const spouseBacklinksToSync: FamilyMember[] = [];
      for (const spId of cleanSpouseIds) {
        const spMember = membersById.get(spId);
        if (!spMember) continue;
        secondaryKinships.push({
          id: `kin_${Date.now()}_sp_${Math.random().toString(36).slice(2, 6)}`,
          data: {
            familyId: FAMILY_ID,
            fromMemberId: memberId,
            fromMemberName: cleanName,
            toMemberId: spMember.id,
            toMemberName: safeMemberLabel(spMember.fullName),
            relationLabel: 'Cônjuge (Esposo/Esposa)',
            reverseRelationLabel: 'Cônjuge (Esposo/Esposa)',
            notes: 'Ligação conjugal automática detetada no cadastro.',
            createdByUid: effectiveActorUid,
            createdByName: createdByNameClean,
          },
        });
        spouseBacklinksToSync.push(spMember);
      }

      if (effectiveFatherId || effectiveMotherId) {
        const existingSiblings = members
          .filter(
            (m) =>
              (effectiveFatherId && m.fatherId === effectiveFatherId) ||
              (effectiveMotherId && m.motherId === effectiveMotherId)
          )
          .slice(0, 10);
        for (const sib of existingSiblings) {
          secondaryKinships.push({
            id: `kin_${Date.now()}_sib_${Math.random().toString(36).slice(2, 6)}`,
            data: {
              familyId: FAMILY_ID,
              fromMemberId: memberId,
              fromMemberName: cleanName,
              toMemberId: sib.id,
              toMemberName: safeMemberLabel(sib.fullName),
              relationLabel: 'Irmão / Irmã',
              reverseRelationLabel: 'Irmão / Irmã',
              notes: 'Irmandade detetada automaticamente pelos pais em comum.',
              createdByUid: effectiveActorUid,
              createdByName: createdByNameClean,
            },
          });
        }
      }

      const memEventEntry =
        vitalStatus === 'deceased'
          ? {
              id: `evt_mem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              data: (() => {
                const rawDeceasedLoc = sanitizeField(deathPlace.trim(), 120);
                const safeDeceasedLoc =
                  rawDeceasedLoc.length >= 2 ? rawDeceasedLoc : cleanCity || cleanVillage;
                const deceasedEventDate =
                  deathDate.trim().length >= 4 ? deathDate.trim().slice(0, 32) : cleanBirthDate;
                return {
                  familyId: FAMILY_ID,
                  title: sanitizeField(`Em Memória de ${cleanName}`, 160),
                  eventType: 'Homenagem' as const,
                  date: deceasedEventDate,
                  location: safeDeceasedLoc,
                  isHistorical: true,
                  approvedForPublic: false,
                  approvedForOfficialDoc: true,
                  summary: sanitizeField(
                    `Registo em memória de ${cleanName} (${memberCode}), da Família ${cleanFamilyName}, Aldeia ${cleanVillage}.` +
                      (deathDate.trim() ? ` Falecimento: ${deathDate.trim()}.` : ''),
                    FIELD_LIMITS.summary
                  ),
                  ...(uploadedPhotoUrl ? { imageUrls: [uploadedPhotoUrl] } : {}),
                  attendeesCount: 0,
                  createdBy: effectiveActorUid,
                };
              })(),
            }
          : null;

      // Update local offline snapshot immediately so UI refreshes cleanly even offline
      applyOptimisticCollectionCache<FamilyMember>('members', (prev) => [
        { id: memberId, ...memberCorePayload },
        ...prev.filter((m) => m.id !== memberId),
      ]);

      if (!isOnlineWithAuth) {
        enqueueOfflineReplay(
          {
            label: `Índice ${cleanName}`,
            collectionName: 'memberIdentityIndex',
            docId: identitySignature,
            opType: 'set',
            payload: sigIndexPayload,
            timestampFields: ['createdAt'],
          },
          { silentToast: true }
        );
        if (docHash && docHashIndexPayload) {
          enqueueOfflineReplay(
            {
              label: `Documento índice ${cleanName}`,
              collectionName: 'memberIdentityIndex',
              docId: docHash,
              opType: 'set',
              payload: docHashIndexPayload,
              timestampFields: ['createdAt'],
            },
            { silentToast: true }
          );
        }
        enqueueOfflineReplay({
          label: `Registo de ${cleanName}`,
          collectionName: 'members',
          docId: memberId,
          opType: 'set',
          payload: memberCorePayload,
          timestampFields: ['createdAt', 'updatedAt'],
        });
        enqueueOfflineReplay(
          {
            label: `Contactos de ${cleanName}`,
            collectionName: 'memberContacts',
            docId: memberId,
            opType: 'set',
            payload: contactPayload,
            timestampFields: ['updatedAt'],
          },
          { silentToast: true }
        );
        for (const k of secondaryKinships) {
          applyOptimisticCollectionCache<KinshipAssertion>('kinshipAssertions', (prev) => [
            { id: k.id, ...k.data },
            ...prev,
          ]);
          enqueueOfflineReplay(
            {
              label: `Parentesco ${k.data.toMemberName}`,
              collectionName: 'kinshipAssertions',
              docId: k.id,
              opType: 'set',
              payload: k.data,
              timestampFields: ['createdAt'],
            },
            { silentToast: true }
          );
        }
        if (memEventEntry) {
          applyOptimisticCollectionCache<FamilyEvent>('events', (prev) => [
            { id: memEventEntry.id, ...memEventEntry.data },
            ...prev,
          ]);
          enqueueOfflineReplay(
            {
              label: `Homenagem a ${cleanName}`,
              collectionName: 'events',
              docId: memEventEntry.id,
              opType: 'set',
              payload: memEventEntry.data,
              timestampFields: ['createdAt', 'updatedAt'],
            },
            { silentToast: true }
          );
        }
      } else {
        // Atomic batch creation: memberIdentityIndex + members + memberContacts
        memberCoreKeysForDiag = Object.fromEntries(
          Object.entries(memberCorePayload).map(([k, v]) => [
            k,
            Array.isArray(v)
              ? `array(${v.length})`
              : typeof v === 'string'
                ? `string(${v.length})`
                : typeof v,
          ])
        );

        const commitAtomicMemberRegistration = async () => {
          const now = serverTimestamp();
          const batch = writeBatch(db);
          failingStep = 'members';
          batch.set(doc(db, 'memberIdentityIndex', identitySignature), {
            ...sigIndexPayload,
            createdAt: now,
          });
          if (docHash && docHashIndexPayload) {
            batch.set(doc(db, 'memberIdentityIndex', docHash), {
              ...docHashIndexPayload,
              createdAt: now,
            });
          }
          batch.set(doc(db, 'members', memberId), {
            ...memberCorePayload,
            createdAt: now,
            updatedAt: now,
          });
          batch.set(doc(db, 'memberContacts', memberId), {
            ...contactPayload,
            updatedAt: now,
          });
          await batch.commit();
        };

        try {
          await fastCommit(
            `Registo de ${cleanName}`,
            `members/${memberId}`,
            commitAtomicMemberRegistration(),
            { toastOnSuccess: true }
          );
        } catch (commitErr: unknown) {
          const commitMsg = commitErr instanceof Error ? commitErr.message : String(commitErr);
          if (/permission|insufficient/i.test(commitMsg) && auth.currentUser) {
            await auth.currentUser.getIdToken(true).catch(() => undefined);
            await fastCommit(
              `Registo de ${cleanName}`,
              `members/${memberId}`,
              commitAtomicMemberRegistration(),
              { toastOnSuccess: true }
            );
          } else {
            throw commitErr;
          }
        }

        // Secondary kinships, memorial homage, and reciprocal spouse updates run cleanly after atomic core creation
        const secondaryTasks: Promise<unknown>[] = [];
        for (const k of secondaryKinships) {
          secondaryTasks.push(
            addDoc(collection(db, 'kinshipAssertions'), {
              ...k.data,
              createdAt: serverTimestamp(),
            })
          );
        }
        if (memEventEntry) {
          secondaryTasks.push(
            setDoc(doc(db, 'events', memEventEntry.id), {
              ...memEventEntry.data,
              createdAt: serverTimestamp(),
              updatedAt: serverTimestamp(),
            })
          );
        }
        for (const spMember of spouseBacklinksToSync) {
          if (!canEditMemberProfile(spMember)) continue;
          const partnerSpouseIds = Array.from(
            new Set([...getMemberSpouseIds(spMember), memberId])
          ).slice(0, 10);
          const partnerSpouseNames = Array.from(
            new Set([...(spMember.spouseNames || []), cleanName])
          ).slice(0, 10);
          secondaryTasks.push(
            updateDoc(doc(db, 'members', spMember.id), {
              spouseIds: partnerSpouseIds,
              spouseNames: partnerSpouseNames,
              ...(partnerSpouseIds[0] ? { spouseId: partnerSpouseIds[0] } : {}),
              updatedAt: serverTimestamp(),
            })
          );
        }
        if (secondaryTasks.length > 0) {
          void Promise.allSettled(secondaryTasks).then((results) => {
            results.forEach((res) => {
              if (res.status === 'rejected') {
                console.warn('Aviso em atualização secundária de parentesco/evento:', res.reason);
              }
            });
          });
        }
      }

      void recordAuditLog(
        auditActor,
        'CREATE_MEMBER',
        `Membro "${cleanName}" (${memberCode}, ${vitalStatus === 'deceased' ? 'Em Memória' : 'Vivo'}, ${recognizedLineage.label}) registado.`,
        memberId,
        {
          category: 'membros',
          severity: 'info',
          targetType: 'member',
          targetName: cleanName,
          metadata: {
            memberCode,
            vitalStatus,
            lineage: recognizedLineage.label,
            country: cleanCountry,
            village: cleanVillage,
          },
        }
      );

      const linkedSummaryParts: string[] = [];
      if (resolvedFather) linkedSummaryParts.push(`Pai: ${resolvedFather.fullName}`);
      if (resolvedMother) linkedSummaryParts.push(`Mãe: ${resolvedMother.fullName}`);
      if (cleanSpouseIds.length > 0) linkedSummaryParts.push(`${cleanSpouseIds.length} cônjuge(s)`);

      setFormSuccess(
        `Membro "${cleanName}" registado como ${recognizedLineage.label} sob o código único ${memberCode}` +
          (linkedSummaryParts.length > 0 ? ` (${linkedSummaryParts.join(', ')} ligados)` : '') +
          (vitalStatus === 'deceased' ? ' e preservado na História da Família.' : '.')
      );
      setFullName('');
      setUsernameInput('');
      setFatherFamilyName('');
      setMotherFamilyName(settings.familyName || 'Ne Nkanga');
      setBirthDate('');
      setDeathDate('');
      setDeathPlace('');
      setDocumentNumber('');
      setPhone('');
      setEmail('');
      setAddress('');
      setOccupation('');
      setBiography('');
      setAutobiography('');
      setCustomFields([]);
      setFatherId('');
      setFatherNameInput('');
      setFatherPhotoFile(null);
      setFatherPhotoPreview(null);
      setMotherId('');
      setMotherNameInput('');
      setMotherPhotoFile(null);
      setMotherPhotoPreview(null);
      setSpouseIds([]);
      setSpouseNames([]);
      setSpouseNameInput('');
      setPhotoFile(null);
      setPhotoPreview(null);
      setOverrideSimilar(false);
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      if (/permission|insufficient/i.test(errMsg)) {
        const errInfo: FirestoreErrorInfo = {
          error: `${errMsg} [etapa: ${failingStep}]`,
          operationType: OperationType.WRITE,
          path: attemptedMemberId ? `${failingStep}/${attemptedMemberId}` : failingStep,
          authInfo: {
            userId: auth.currentUser?.uid,
            email: auth.currentUser?.email,
            emailVerified: auth.currentUser?.emailVerified,
            isAnonymous: auth.currentUser?.isAnonymous,
            tenantId: auth.currentUser?.tenantId,
            providerInfo:
              auth.currentUser?.providerData?.map((provider) => ({
                providerId: provider.providerId,
                email: provider.email,
              })) || [],
          },
        };
        console.error('Firestore Error: ', JSON.stringify(errInfo), memberCoreKeysForDiag);

        let diagnosticMessage =
          `Permissão recusada no Firebase Firestore (etapa: ${failingStep}). Publique as regras atualizadas do ficheiro firestore.rules no Firebase Console (Firestore Database → Regras → Publicar) e tente novamente.`;
        try {
          if (!auth.currentUser) {
            diagnosticMessage =
              'A sua sessão Firebase não está autenticada online. Termine a sessão e volte a entrar com internet ativa para registar novos membros.';
          } else {
            const uSnap = await getDocFromServer(doc(db, 'users', auth.currentUser.uid)).catch(() => null);
            const isBoot =
              auth.currentUser.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();
            if (!uSnap?.exists() && !isBoot) {
              diagnosticMessage =
                'O seu perfil de utilizador ainda não foi sincronizado no servidor. Saia e volte a entrar para concluir o registo da conta.';
            } else if (uSnap?.exists()) {
              const uData = uSnap.data() as Partial<UserAccount>;
              if (uData.status && uData.status !== 'active' && !isBoot) {
                diagnosticMessage = `A sua conta está com estado "${uData.status}" no servidor e aguarda aprovação do Administrador ou dos Mais Velhos.`;
              } else if (
                (uData.profileCategory === 'amigo' ||
                  uData.profileCategory === 'convidado' ||
                  uData.lineageType === 'amigo' ||
                  uData.lineageType === 'convidado') &&
                uData.role !== 'super_admin' &&
                uData.role !== 'elder' &&
                !isBoot
              ) {
                diagnosticMessage =
                  'Contas de Amigo ou Convidado não têm permissão para cadastrar membros familiares.';
              }
            }
          }
        } catch {
          // Keep fallback diagnostic message
        }
        setFormError(diagnosticMessage);
      } else {
        setFormError(errMsg);
      }
      console.error('Erro no registo de membro:', error);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteMember = async (member: FamilyMember) => {
    if (!canManageAll) return;
    try {
      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        enqueueOfflineReplay({
          label: `Remover membro (${member.fullName})`,
          collectionName: 'members',
          docId: member.id,
          opType: 'delete',
        });
        enqueueOfflineReplay(
          {
            label: 'Limpar índice de identidade',
            collectionName: 'memberIdentityIndex',
            docId: member.identitySignature,
            opType: 'delete',
          },
          { silentToast: true }
        );
        enqueueOfflineReplay(
          {
            label: 'Limpar contactos de membro',
            collectionName: 'memberContacts',
            docId: member.id,
            opType: 'delete',
          },
          { silentToast: true }
        );
        if (member.documentHash) {
          enqueueOfflineReplay(
            {
              label: 'Limpar índice de documento',
              collectionName: 'memberIdentityIndex',
              docId: member.documentHash,
              opType: 'delete',
            },
            { silentToast: true }
          );
        }
      } else {
        await fastCommit(
          `Remover membro (${member.fullName})`,
          `members/${member.id}`,
          deleteDoc(doc(db, 'members', member.id)),
          {
            fallbackReplay: {
              label: `Remover membro (${member.fullName})`,
              collectionName: 'members',
              docId: member.id,
              opType: 'delete',
            },
          }
        );
        await deleteDoc(doc(db, 'memberIdentityIndex', member.identitySignature)).catch(() => undefined);
        await deleteDoc(doc(db, 'memberContacts', member.id)).catch(() => undefined);
        if (member.documentHash) {
          await deleteDoc(doc(db, 'memberIdentityIndex', member.documentHash)).catch(() => undefined);
        }
      }
      applyOptimisticCollectionCache<FamilyMember>('members', (prev) =>
        prev.filter((m) => m.id !== member.id)
      );
      void recordAuditLog(
        auditActor,
        'DELETE_MEMBER',
        `Membro "${member.fullName}" (${member.memberCode}) removido do diretório.`,
        member.id
      );
      setSelectedMember(null);
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `members/${member.id}`);
    }
  };

  const handleFixUnlinkedParent = async (match: UnlinkedParentMatch) => {
    const key = `parent_${match.child.id}_${match.role}`;
    setFixingScenarioKey(key);
    setScenarioFeedback(null);
    try {
      const canUpdateChild = canEditMemberProfile(match.child);
      const memberPatch =
        match.role === 'Pai'
          ? {
              fatherId: match.matchedParent.id,
              fatherName: match.matchedParent.fullName,
              ...(match.matchedParent.familyName ? { fatherFamilyName: match.matchedParent.familyName } : {}),
              ...(match.matchedParent.originVillage ? { fatherVillage: match.matchedParent.originVillage } : {}),
            }
          : {
              motherId: match.matchedParent.id,
              motherName: match.matchedParent.fullName,
              ...(match.matchedParent.familyName ? { motherFamilyName: match.matchedParent.familyName } : {}),
              ...(match.matchedParent.originVillage ? { motherVillage: match.matchedParent.originVillage } : {}),
            };
      const kinId = `kin_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const kinPayload = {
        familyId: FAMILY_ID,
        fromMemberId: match.child.id,
        fromMemberName: sanitizeField(match.child.fullName, FIELD_LIMITS.fullName),
        toMemberId: match.matchedParent.id,
        toMemberName: sanitizeField(match.matchedParent.fullName, FIELD_LIMITS.fullName),
        relationLabel: match.role,
        reverseRelationLabel: 'Filho(a)',
        notes: 'Ligação corrigida pelo Motor de Inteligência Familiar.',
        createdByUid: auth.currentUser?.uid || currentUid,
        createdByName: sanitizeField(currentUser?.displayName || 'Membro Familiar', 120) || 'Membro Familiar',
      };

      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        if (canUpdateChild) {
          enqueueOfflineReplay({
            label: `Ligar ${match.role} de ${match.child.fullName}`,
            collectionName: 'members',
            docId: match.child.id,
            opType: 'update',
            payload: memberPatch,
            timestampFields: ['updatedAt'],
          });
        }
        enqueueOfflineReplay({
          label: `Vínculo ${match.role}: ${match.matchedParent.fullName}`,
          collectionName: 'kinshipAssertions',
          docId: kinId,
          opType: 'set',
          payload: kinPayload,
          timestampFields: ['createdAt'],
        });
      } else {
        const now = serverTimestamp();
        const batch = writeBatch(db);
        if (canUpdateChild) {
          batch.update(doc(db, 'members', match.child.id), {
            ...memberPatch,
            updatedAt: now,
          });
        }
        batch.set(doc(db, 'kinshipAssertions', kinId), {
          ...kinPayload,
          createdAt: now,
        });
        await fastCommit(
          `Ligar ${match.role} de ${match.child.fullName}`,
          `members/${match.child.id}`,
          batch.commit()
        );
      }

      if (canUpdateChild) {
        applyOptimisticCollectionCache<FamilyMember>('members', (prev) =>
          prev.map((m) => (m.id === match.child.id ? { ...m, ...memberPatch } : m))
        );
      }
      applyOptimisticCollectionCache<KinshipAssertion>('kinshipAssertions', (prev) => [
        {
          id: kinId,
          ...kinPayload,
          createdAt: { seconds: Math.floor(Date.now() / 1000) },
        },
        ...prev.filter((k) => k.id !== kinId),
      ]);
      void recordAuditLog(
        auditActor,
        'FIX_KINSHIP',
        `${match.matchedParent.fullName} ligado(a) como ${match.role} de ${match.child.fullName}.`,
        match.child.id
      );
      setScenarioFeedback(
        `${match.matchedParent.fullName} ligado(a) como ${match.role} de ${match.child.fullName}.`
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `members/${match.child.id}`);
    } finally {
      setFixingScenarioKey(null);
    }
  };

  const handleFixUnlinkedSpouse = async (match: UnlinkedSpouseMatch) => {
    const key = `spouse_${match.member.id}_${match.matchedSpouse.id}`;
    setFixingScenarioKey(key);
    setScenarioFeedback(null);
    try {
      const canUpdateA = canEditMemberProfile(match.member);
      const canUpdateB = canEditMemberProfile(match.matchedSpouse);
      const nextIdsA = Array.from(
        new Set([...getMemberSpouseIds(match.member), match.matchedSpouse.id])
      ).slice(0, 10);
      const nextNamesA = Array.from(
        new Set([...(match.member.spouseNames || []), match.matchedSpouse.fullName])
      ).slice(0, 10);
      const patchA = {
        spouseIds: nextIdsA,
        spouseNames: nextNamesA,
        ...(nextIdsA[0] ? { spouseId: nextIdsA[0] } : {}),
      };

      const nextIdsB = Array.from(
        new Set([...getMemberSpouseIds(match.matchedSpouse), match.member.id])
      ).slice(0, 10);
      const nextNamesB = Array.from(
        new Set([...(match.matchedSpouse.spouseNames || []), match.member.fullName])
      ).slice(0, 10);
      const patchB = {
        spouseIds: nextIdsB,
        spouseNames: nextNamesB,
        ...(nextIdsB[0] ? { spouseId: nextIdsB[0] } : {}),
      };

      const kinId = `kin_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const kinPayload = {
        familyId: FAMILY_ID,
        fromMemberId: match.member.id,
        fromMemberName: sanitizeField(match.member.fullName, FIELD_LIMITS.fullName),
        toMemberId: match.matchedSpouse.id,
        toMemberName: sanitizeField(match.matchedSpouse.fullName, FIELD_LIMITS.fullName),
        relationLabel: 'Cônjuge (Esposo/Esposa)',
        reverseRelationLabel: 'Cônjuge (Esposo/Esposa)',
        notes: 'Vínculo conjugal sincronizado pelo Motor Familiar.',
        createdByUid: auth.currentUser?.uid || currentUid,
        createdByName: sanitizeField(currentUser?.displayName || 'Membro Familiar', 120) || 'Membro Familiar',
      };

      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        if (canUpdateA) {
          enqueueOfflineReplay({
            label: `Sincronizar cônjuge (${match.member.fullName})`,
            collectionName: 'members',
            docId: match.member.id,
            opType: 'update',
            payload: patchA,
            timestampFields: ['updatedAt'],
          });
        }
        if (canUpdateB) {
          enqueueOfflineReplay({
            label: `Sincronizar cônjuge (${match.matchedSpouse.fullName})`,
            collectionName: 'members',
            docId: match.matchedSpouse.id,
            opType: 'update',
            payload: patchB,
            timestampFields: ['updatedAt'],
          });
        }
        enqueueOfflineReplay({
          label: `Vínculo conjugal: ${match.member.fullName}`,
          collectionName: 'kinshipAssertions',
          docId: kinId,
          opType: 'set',
          payload: kinPayload,
          timestampFields: ['createdAt'],
        });
      } else {
        const now = serverTimestamp();
        const batch = writeBatch(db);
        if (canUpdateA) {
          batch.update(doc(db, 'members', match.member.id), {
            ...patchA,
            updatedAt: now,
          });
        }
        if (canUpdateB) {
          batch.update(doc(db, 'members', match.matchedSpouse.id), {
            ...patchB,
            updatedAt: now,
          });
        }
        batch.set(doc(db, 'kinshipAssertions', kinId), {
          ...kinPayload,
          createdAt: now,
        });
        await fastCommit(
          `União conjugal: ${match.member.fullName}`,
          `members/${match.member.id}`,
          batch.commit()
        );
      }

      if (canUpdateA || canUpdateB) {
        applyOptimisticCollectionCache<FamilyMember>('members', (prev) =>
          prev.map((m) => {
            if (canUpdateA && m.id === match.member.id) return { ...m, ...patchA };
            if (canUpdateB && m.id === match.matchedSpouse.id) return { ...m, ...patchB };
            return m;
          })
        );
      }
      applyOptimisticCollectionCache<KinshipAssertion>('kinshipAssertions', (prev) => [
        {
          id: kinId,
          ...kinPayload,
          createdAt: { seconds: Math.floor(Date.now() / 1000) },
        },
        ...prev.filter((k) => k.id !== kinId),
      ]);
      void recordAuditLog(
        auditActor,
        'FIX_SPOUSE',
        `União conjugal sincronizada entre ${match.member.fullName} e ${match.matchedSpouse.fullName}.`,
        match.member.id
      );
      setScenarioFeedback(
        `União conjugal entre ${match.member.fullName} e ${match.matchedSpouse.fullName} sincronizada.`
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `members/${match.member.id}`);
    } finally {
      setFixingScenarioKey(null);
    }
  };

  const handleFixGenerationConflict = async (conflict: GenerationConflict) => {
    if (!canEditMemberProfile(conflict.child)) return;
    const key = `gen_${conflict.child.id}`;
    setFixingScenarioKey(key);
    setScenarioFeedback(null);
    try {
      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        enqueueOfflineReplay({
          label: `Ajuste de geração (${conflict.child.fullName})`,
          collectionName: 'members',
          docId: conflict.child.id,
          opType: 'update',
          payload: { generation: conflict.suggestedGeneration },
          timestampFields: ['updatedAt'],
        });
      } else {
        await fastCommit(
          `Ajuste de geração (${conflict.child.fullName})`,
          `members/${conflict.child.id}`,
          updateDoc(doc(db, 'members', conflict.child.id), {
            generation: conflict.suggestedGeneration,
            updatedAt: serverTimestamp(),
          })
        );
      }
      applyOptimisticCollectionCache<FamilyMember>('members', (prev) =>
        prev.map((m) =>
          m.id === conflict.child.id ? { ...m, generation: conflict.suggestedGeneration } : m
        )
      );
      void recordAuditLog(
        auditActor,
        'FIX_GENERATION',
        `Geração de ${conflict.child.fullName} ajustada para ${conflict.suggestedGeneration}ª.`,
        conflict.child.id
      );
      setScenarioFeedback(
        `Geração de ${conflict.child.fullName} ajustada para ${conflict.suggestedGeneration}ª Geração.`
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `members/${conflict.child.id}`);
    } finally {
      setFixingScenarioKey(null);
    }
  };

  const handleFixLineageSuggestion = async (item: LineageSuggestion) => {
    if (!canEditMemberProfile(item.member)) return;
    const key = `lin_${item.member.id}`;
    setFixingScenarioKey(key);
    setScenarioFeedback(null);
    try {
      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        enqueueOfflineReplay({
          label: `Ajuste de linhagem (${item.member.fullName})`,
          collectionName: 'members',
          docId: item.member.id,
          opType: 'update',
          payload: { lineageType: item.suggestedLineage },
          timestampFields: ['updatedAt'],
        });
      } else {
        await fastCommit(
          `Ajuste de linhagem (${item.member.fullName})`,
          `members/${item.member.id}`,
          updateDoc(doc(db, 'members', item.member.id), {
            lineageType: item.suggestedLineage,
            updatedAt: serverTimestamp(),
          })
        );
      }
      applyOptimisticCollectionCache<FamilyMember>('members', (prev) =>
        prev.map((m) =>
          m.id === item.member.id ? { ...m, lineageType: item.suggestedLineage } : m
        )
      );
      void recordAuditLog(
        auditActor,
        'FIX_LINEAGE',
        `Linhagem de ${item.member.fullName} atualizada para ${getLineageShortLabel(item.suggestedLineage)}.`,
        item.member.id
      );
      setScenarioFeedback(
        `Linhagem de ${item.member.fullName} atualizada para ${getLineageShortLabel(
          item.suggestedLineage
        )}.`
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `members/${item.member.id}`);
    } finally {
      setFixingScenarioKey(null);
    }
  };

  const angolaMembers = members.filter((m) => m.residesInAngola).length;
  const diasporaMembers = members.length - angolaMembers;

  return (
    <div className="space-y-6">
      {/* Header & Sub-Navigation */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#0A2E6E]">
            Membros, Parentesco & Árvore Genealógica
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            <span>{members.length} registados</span>
            <span className="mx-2" aria-hidden="true">·</span>
            <span>{angolaMembers} em Angola</span>
            <span className="mx-2" aria-hidden="true">·</span>
            <span>{diasporaMembers} na Diáspora</span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex flex-wrap items-center p-1 bg-slate-100 rounded-lg border border-slate-200">
            <button
              type="button"
              onClick={() => setSubView('directory')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                subView === 'directory'
                  ? 'bg-white text-[#0A2E6E] shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Diretório
            </button>
            <button
              type="button"
              onClick={() => setSubView('identificacao')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                subView === 'identificacao'
                  ? 'bg-white text-[#0A2E6E] shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Pesquisa & Parentesco
            </button>
            <button
              type="button"
              onClick={() => setSubView('tree')}
              className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                subView === 'tree'
                  ? 'bg-white text-[#0A2E6E] shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Árvore
            </button>
            {isCoreFamilyMember && (
              <button
                type="button"
                onClick={() => {
                  setFormError(null);
                  setFormSuccess(null);
                  setSubView('register');
                }}
                className={`px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap ${
                  subView === 'register'
                    ? 'bg-[#155EEF] text-white shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                + Registar Membro
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={() =>
              canDownloadProtectedFiles
                ? setPdfPreviewPayload({
                    kind: 'members',
                    members: filteredMembers,
                    filterLabel:
                      geoFilter === 'angola'
                        ? 'Residentes em Angola'
                        : geoFilter === 'diaspora'
                        ? 'Na Diáspora (Fora de Angola)'
                        : 'Todos os Membros',
                    settings,
                  })
                : onRequestFileAccess()
            }
            className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold transition-colors whitespace-nowrap shrink-0 ${
              canDownloadProtectedFiles
                ? 'bg-[#F4B400] text-slate-950 hover:bg-[#c58a10]'
                : 'bg-slate-100 text-[#0A2E6E] border border-[#DCE6F5] hover:bg-blue-50'
            }`}
          >
            {canDownloadProtectedFiles ? (
              <Download className="w-3.5 h-3.5" />
            ) : (
              <Lock className="w-3.5 h-3.5 text-[#F4B400]" />
            )}
            <span>{canDownloadProtectedFiles ? 'Baixar PDF' : 'Solicitar PDF'}</span>
          </button>
        </div>
      </div>

      {deathActionNotice && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-900 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
            <span>{deathActionNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setDeathActionNotice(null)}
            className="text-emerald-700 hover:underline shrink-0"
          >
            Fechar
          </button>
        </div>
      )}

      {/* Pending Death Confirmation Banner for Admin & Elders */}
      {isElderOrAdmin && pendingDeathReports.length > 0 && (
        <div className="bg-white border border-amber-300 rounded-2xl overflow-hidden">
          <div className="px-5 py-3.5 bg-amber-50 border-b border-amber-200 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Flower2 className="w-4 h-4 text-[#0A2E6E]" />
              <h2 className="text-xs sm:text-sm font-bold text-[#0A2E6E]">
                Comunicações de Falecimento Aguardando Confirmação ({pendingDeathReports.length})
              </h2>
            </div>
            <span className="text-[11px] text-slate-600 hidden sm:inline">
              Ao confirmar, a conta associada fica inativa e entra na História da Família
            </span>
          </div>
          <div className="divide-y divide-slate-100">
            {pendingDeathReports.map((rep) => (
              <div
                key={rep.id}
                className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-bold text-sm text-[#0A2E6E]">
                      {rep.memberName}
                    </span>
                    <span className="text-slate-500 tabular-nums">
                      Data: {rep.deathDate}
                    </span>
                    {rep.deathPlace && (
                      <span className="text-slate-500">· Local: {rep.deathPlace}</span>
                    )}
                  </div>
                  <p className="text-slate-600">
                    Comunicado por: <strong>{rep.reportedByName}</strong>
                    {rep.causeOrNotes ? ` — ${rep.causeOrNotes}` : ''}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={processingReportId === rep.id}
                    onClick={() => void handleConfirmDeathReport(rep)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0A2E6E] text-white font-bold hover:bg-[#155EEF] disabled:opacity-60"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#F4B400]" />
                    <span>
                      {processingReportId === rep.id
                        ? 'A confirmar...'
                        : 'Confirmar & Registar na História'}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={processingReportId === rep.id}
                    onClick={() => void handleRejectDeathReport(rep)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-red-200 text-red-700 font-semibold hover:bg-red-50 disabled:opacity-60"
                  >
                    <XCircle className="w-3.5 h-3.5" />
                    <span>Recusar</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* DIRECTORY VIEW */}
      {subView === 'directory' && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Identificar membro por nome, família, código (NNK-...), aldeia, país ou cidade..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-9 pr-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#155EEF]/30 focus:border-[#155EEF]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => setGeoFilter('all')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                    geoFilter === 'all'
                      ? 'bg-white text-[#0A2E6E] shadow-sm'
                      : 'text-slate-600'
                  }`}
                >
                  Todos ({members.length})
                </button>
                <button
                  type="button"
                  onClick={() => setGeoFilter('angola')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                    geoFilter === 'angola'
                      ? 'bg-white text-[#0A2E6E] shadow-sm'
                      : 'text-slate-600'
                  }`}
                >
                  Em Angola ({angolaMembers})
                </button>
                <button
                  type="button"
                  onClick={() => setGeoFilter('diaspora')}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                    geoFilter === 'diaspora'
                      ? 'bg-white text-[#0A2E6E] shadow-sm'
                      : 'text-slate-600'
                  }`}
                >
                  Diáspora ({diasporaMembers})
                </button>
              </div>

              <select
                value={genFilter}
                onChange={(e) => setGenFilter(e.target.value)}
                aria-label="Filtrar por geração"
                className="px-3 py-2 text-xs font-medium border border-slate-300 rounded-lg bg-white text-slate-700"
              >
                <option value="all">Todas as gerações</option>
                {generations.map((g) => (
                  <option key={g} value={String(g)}>
                    {g}ª Geração
                  </option>
                ))}
              </select>

              <select
                value={lineageFilter}
                onChange={(e) => setLineageFilter(e.target.value)}
                aria-label="Filtrar por linhagem"
                className="px-3 py-2 text-xs font-medium border border-slate-300 rounded-lg bg-white text-slate-700"
              >
                <option value="all">Todas as linhagens</option>
                <option value="familia_materna">Família Ne Nkanga (Mãe)</option>
                <option value="filho_paterno">Filho(a) da Família (Pai)</option>
                <option value="neto_geracao">Neto(a) / Gerações</option>
                <option value="conjuge">Cônjuge / Agregado</option>
              </select>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            {filteredMembers.length === 0 ? (
              <div className="p-10 text-center">
                <Users className="w-10 h-10 text-slate-300 mx-auto mb-3" />
                <p className="text-sm font-semibold text-slate-800">
                  Nenhum membro encontrado com este filtro
                </p>
                <p className="text-xs text-slate-500 mt-1 mb-4">
                  Verifique a pesquisa ou selecione outro filtro para localizar membros na família.
                </p>
                {isCoreFamilyMember && (
                  <button
                    type="button"
                    onClick={() => setSubView('register')}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-semibold hover:bg-[#0A2E6E]"
                  >
                    <Plus className="w-4 h-4" />
                    <span>Registar Novo Membro</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                      <th className="py-3 px-4">Código</th>
                      <th className="py-3 px-4">Nome Completo</th>
                      <th className="py-3 px-4">Geração & Ramo</th>
                      <th className="py-3 px-4">Localização</th>
                      <th className="py-3 px-4">Estado</th>
                      <th className="py-3 px-4 text-right">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-sm">
                    {filteredMembers.map((m) => (
                      <tr key={m.id} className="hover:bg-blue-50/40 transition-colors">
                        <td className="py-3 px-4 font-mono text-xs font-semibold text-[#155EEF] tabular-nums whitespace-nowrap">
                          {m.memberCode}
                        </td>
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-3">
                            <div className="w-11 h-11 rounded-full bg-[#DCEEFF] text-[#0A2E6E] font-bold text-xs flex items-center justify-center overflow-hidden shrink-0 border-2 border-[#DCE6F5] shadow-xs">
                              {m.photoUrl ? (
                                <FamilyImage
                                  src={m.photoUrl}
                                  alt={m.fullName}
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                m.fullName.slice(0, 2).toUpperCase()
                              )}
                            </div>
                            <div className="min-w-0">
                              <div className="font-semibold text-slate-900">
                                {m.fullName}
                                {m.username ? (
                                  <span className="ml-1.5 text-[11px] font-mono font-normal text-[#155EEF]">
                                    @{m.username}
                                  </span>
                                ) : null}
                                {m.familyName ? ` · Fam. ${m.familyName}` : ''}
                              </div>
                              <div className="text-xs text-slate-500 flex flex-wrap items-center gap-1.5 mt-0.5">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[11px] font-semibold ${getLineageBadgeClasses(
                                    m.lineageType
                                  )}`}
                                >
                                  {getLineageShortLabel(m.lineageType)}
                                </span>
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[11px] font-semibold ${
                                    m.gender === 'F'
                                      ? 'bg-pink-50 text-pink-800 border border-pink-200'
                                      : 'bg-sky-50 text-sky-900 border border-sky-200'
                                  }`}
                                >
                                  {formatGenderLabel(m.gender)}
                                </span>
                                <span>· Aldeia {m.originVillage}</span>
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="font-medium text-slate-800 tabular-nums">
                            {m.generation}ª Geração
                          </div>
                          <div className="text-xs text-slate-500">{m.branchName}</div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-1.5 font-medium text-slate-800">
                            {m.residesInAngola ? (
                              <MapPin className="w-3.5 h-3.5 text-[#155EEF] shrink-0" />
                            ) : (
                              <Globe className="w-3.5 h-3.5 text-[#F4B400] shrink-0" />
                            )}
                            <span>{m.country}</span>
                          </div>
                          <div className="text-xs text-slate-500">
                            {m.provinceOrCity} · {m.residesInAngola ? 'Angola' : 'Diáspora'}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-xs">
                          <div className="font-semibold text-slate-700">
                            {formatVitalBadgeShort(m.vitalStatus, m.gender)}
                          </div>
                          {m.platformAccessStatus && m.platformAccessStatus !== 'active_user' && (
                            <div className="text-[11px] text-amber-700">
                              {ACCESS_STATUS_LABELS[m.platformAccessStatus]}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => openIdentificationsForMember(m)}
                              title="Ver parentesco, menções @ e eventos"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-[#DCE6F5] bg-[#F2F6FC] text-xs font-medium text-[#0A2E6E] hover:border-[#155EEF]"
                            >
                              <AtSign className="w-3.5 h-3.5 text-[#155EEF]" />
                              <span>Relações</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void openMemberDetail(m)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 text-xs font-medium text-slate-700 hover:border-[#155EEF] hover:text-[#155EEF] transition-colors"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span>Ficha</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* INTEGRATED MEMBER SEARCH, KINSHIP DEGREE & MENTIONS VIEW */}
      {subView === 'identificacao' && (
        <div className="space-y-6">
          <div className="bg-white border border-[#DCE6F5] rounded-2xl p-6 space-y-4">
            <div>
              <h2 className="text-lg font-bold text-[#0A2E6E]">
                Pesquisa Completa de Membro & Onde Está Identificado
              </h2>
              <p className="text-xs text-slate-600 mt-1">
                Pesquise qualquer membro (vivo, em memória ou sem telemóvel) para ver o grau de parentesco, todas as menções @ em publicações/comentários e eventos em que participou.
              </p>
            </div>

            <div className="relative max-w-2xl">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={idSearchQuery}
                onChange={(e) => {
                  setIdSearchQuery(e.target.value);
                  if (identifiedMemberId) setIdentifiedMemberId(null);
                }}
                placeholder="Escreva o nome do membro, família, aldeia ou código NNK-..."
                className="w-full pl-10 pr-4 py-2.5 text-sm border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-[#155EEF]/30"
              />
            </div>

            {!identifiedMember && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 pt-1">
                {idSearchCandidates.map((cand) => (
                  <button
                    key={cand.id}
                    type="button"
                    onClick={() => {
                      setIdentifiedMemberId(cand.id);
                      setIdSearchQuery(cand.fullName);
                    }}
                    className="text-left p-3.5 rounded-xl border border-[#DCE6F5] hover:border-[#155EEF] bg-[#F2F6FC]/50 hover:bg-white transition-colors flex items-center gap-3"
                  >
                    <div className="w-10 h-10 rounded-full bg-[#DCEEFF] text-[#0A2E6E] font-bold text-xs flex items-center justify-center overflow-hidden shrink-0">
                      {cand.photoUrl ? (
                        <FamilyImage
                          src={cand.photoUrl}
                          alt={cand.fullName}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        cand.fullName.slice(0, 2).toUpperCase()
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-bold text-[#0A2E6E] truncate">{cand.fullName}</p>
                      <p className="text-xs text-slate-500 truncate">
                        {cand.memberCode}
                        {cand.username ? ` · @${cand.username}` : ''} · Fam.{' '}
                        {cand.familyName || settings.familyName} · Aldeia {cand.originVillage}
                      </p>
                    </div>
                  </button>
                ))}
                {idSearchCandidates.length === 0 && (
                  <p className="text-xs text-slate-500 col-span-full">
                    Nenhum membro encontrado com "{idSearchQuery}".
                  </p>
                )}
              </div>
            )}
          </div>

          {identifiedMember && (
            <div className="space-y-6">
              {/* Identified Profile Header */}
              <div className="bg-white border border-[#DCE6F5] rounded-2xl p-6 flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="flex items-center gap-4 min-w-0">
                  <div className="w-16 h-16 rounded-full bg-[#DCEEFF] border-2 border-[#F4B400] overflow-hidden flex items-center justify-center font-bold text-base text-[#0A2E6E] shrink-0">
                    {identifiedMember.photoUrl ? (
                      <FamilyImage
                        src={identifiedMember.photoUrl}
                        alt={identifiedMember.fullName}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      identifiedMember.fullName.slice(0, 2).toUpperCase()
                    )}
                  </div>
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-xl font-bold text-[#0A2E6E]">
                        {identifiedMember.fullName}
                      </h3>
                      {identifiedMember.username && (
                        <span className="text-xs font-mono font-semibold text-[#155EEF]">
                          @{identifiedMember.username}
                        </span>
                      )}
                      <span
                        className={`px-2 py-0.5 rounded text-xs font-bold ${getLineageBadgeClasses(
                          identifiedMember.lineageType
                        )}`}
                      >
                        {getLineageShortLabel(identifiedMember.lineageType)}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded text-xs font-bold ${
                          identifiedMember.gender === 'F'
                            ? 'bg-pink-50 text-pink-800 border border-pink-200'
                            : 'bg-sky-50 text-sky-900 border border-sky-200'
                        }`}
                      >
                        {formatGenderLabel(identifiedMember.gender)} ·{' '}
                        {formatVitalBadgeShort(
                          identifiedMember.vitalStatus,
                          identifiedMember.gender
                        )}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600">
                      {identifiedMember.memberCode} · Família{' '}
                      {identifiedMember.familyName || settings.familyName} · Aldeia{' '}
                      {identifiedMember.originVillage} · {identifiedMember.provinceOrCity},{' '}
                      {identifiedMember.country}
                    </p>
                    {(() => {
                      const rels = getDirectFamilyRelations(identifiedMember, members);
                      return (
                        <div className="text-xs text-slate-600 space-y-0.5 pt-0.5">
                          <p>
                            <strong className="text-slate-700">Pais:</strong>{' '}
                            {rels.fatherDisplayName || 'Não associado'} (Pai) ·{' '}
                            {rels.motherDisplayName || 'Não associada'} (Mãe)
                          </p>
                          <p className="flex flex-wrap gap-x-3 gap-y-0.5">
                            <span>
                              <strong className="text-slate-700">Irmãos/Irmãs:</strong>{' '}
                              {rels.siblingsSummary}
                            </span>
                            <span>
                              <strong className="text-slate-700">Filhos/Filhas:</strong>{' '}
                              {rels.childrenSummary}
                            </span>
                            <span>
                              <strong className="text-slate-700">Netos/Netas:</strong>{' '}
                              {rels.grandchildrenSummary}
                            </span>
                          </p>
                        </div>
                      );
                    })()}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      canDownloadProtectedFiles || isOwnMemberRecord(identifiedMember)
                        ? setPdfPreviewPayload({
                            kind: 'member',
                            member: identifiedMember,
                            allMembers: members,
                            contact: selectedContact,
                            settings,
                            events: matchedHistoricalEventsForMember,
                            attendances: matchedEventAttendances.map((item) => item.attendance),
                            posts: matchedPostsForMember,
                            stories,
                            memberDocuments: docsForIdentifiedMember,
                            kinshipAssertions: recordedKinshipsForIdentified,
                            contributions: viewerCanSeeFamilyTreasury || isOwnMemberRecord(identifiedMember) ? contributions : [],
                            expenses: viewerCanSeeFamilyTreasury ? expenses : [],
                            loans: viewerCanSeeFamilyTreasury || isOwnMemberRecord(identifiedMember) ? loans : [],
                            enterprises,
                          })
                        : onRequestFileAccess()
                    }
                    className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold ${
                      canDownloadProtectedFiles || isOwnMemberRecord(identifiedMember)
                        ? 'bg-[#F4B400] text-[#0A2E6E] hover:bg-[#e0a300]'
                        : 'bg-slate-100 text-[#0A2E6E] border border-[#DCE6F5] hover:bg-blue-50'
                    }`}
                  >
                    {canDownloadProtectedFiles || isOwnMemberRecord(identifiedMember) ? (
                      <Download className="w-3.5 h-3.5" />
                    ) : (
                      <Lock className="w-3.5 h-3.5 text-[#F4B400]" />
                    )}
                    <span>
                      {isOwnMemberRecord(identifiedMember)
                        ? 'Baixar Minha História (PDF)'
                        : canDownloadProtectedFiles
                        ? 'Baixar História & Ficha (PDF)'
                        : 'Pedir Liberação PDF'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void openMemberDetail(identifiedMember)}
                    className="px-3.5 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-bold hover:bg-[#0A2E6E]"
                  >
                    Abrir Ficha Completa
                  </button>
                  <button
                    type="button"
                    onClick={() => setIdentifiedMemberId(null)}
                    className="px-3 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    Trocar Membro
                  </button>
                </div>
              </div>

              {(viewerCanSeeFamilyTreasury || isOwnMemberRecord(identifiedMember)) &&
                (contributions.length > 0 || loans.length > 0) && (
                  <MemberTreasuryWaveCard
                    target={{
                      memberId: identifiedMember.id,
                      linkedUid: identifiedMember.linkedUid,
                      displayName: identifiedMember.fullName,
                    }}
                    contributions={contributions}
                    loans={loans}
                    events={events}
                    attendancesByEvent={cachedAttendancesByEvent}
                    allMembers={members}
                    compact
                  />
                )}

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
                {/* 1. Kinship Relations & Persisted Kinship Assertions */}
                <div className="bg-white border border-[#DCE6F5] rounded-2xl p-5 space-y-4">
                  <div className="flex items-center gap-2 text-[#0A2E6E] border-b border-slate-100 pb-3">
                    <HeartHandshake className="w-4 h-4 text-[#155EEF]" />
                    <h4 className="text-sm font-bold">
                      Parentesco & Graus ({identifiedKinship.length + recordedKinshipsForIdentified.length})
                    </h4>
                  </div>

                  {identifiedKinship.length > 0 && (
                    <div className="space-y-2 max-h-56 overflow-y-auto">
                      {identifiedKinship.map((rel) => (
                        <button
                          key={rel.targetMember.id}
                          type="button"
                          onClick={() => openIdentificationsForMember(rel.targetMember)}
                          className="w-full text-left p-2.5 rounded-xl bg-[#F2F6FC] hover:bg-blue-50 border border-[#DCE6F5] transition-colors flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-[#0A2E6E] truncate">
                              {rel.targetMember.fullName}
                            </p>
                            <p className="text-[11px] text-slate-600">
                              {rel.relationLabel} · Aldeia {rel.targetMember.originVillage}
                            </p>
                          </div>
                          <span className="px-2 py-0.5 rounded bg-white border border-[#155EEF]/25 text-[10px] font-bold text-[#155EEF] whitespace-nowrap shrink-0">
                            {rel.degreeLabel}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}

                  {recordedKinshipsForIdentified.length > 0 && (
                    <div className="space-y-2 pt-2 border-t border-slate-100">
                      <p className="text-[11px] font-bold text-[#0A2E6E]">
                        Relações Identificadas e Gravadas:
                      </p>
                      {recordedKinshipsForIdentified.map((k) => {
                        const isFrom = k.fromMemberId === identifiedMember.id;
                        const otherName = isFrom ? k.toMemberName : k.fromMemberName;
                        const otherId = isFrom ? k.toMemberId : k.fromMemberId;
                        const relLabel = isFrom
                          ? k.relationLabel
                          : k.reverseRelationLabel || k.relationLabel;
                        return (
                          <div
                            key={k.id}
                            className="p-2.5 rounded-xl bg-amber-50/70 border border-amber-200 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <button
                                type="button"
                                onClick={() => {
                                  const m = membersById.get(otherId);
                                  if (m) openIdentificationsForMember(m);
                                }}
                                className="font-bold text-[#0A2E6E] hover:underline truncate block text-left"
                              >
                                {otherName}
                              </button>
                              <p className="text-[11px] text-slate-700">
                                {relLabel}
                                {k.notes ? ` · ${k.notes}` : ''}
                              </p>
                            </div>
                            {(isElderOrAdmin || k.createdByUid === currentUid) && (
                              <button
                                type="button"
                                onClick={() => void handleDeleteKinshipAssertion(k)}
                                aria-label="Remover parentesco"
                                className="text-slate-400 hover:text-red-600 shrink-0"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}

                  {identifiedKinship.length === 0 && recordedKinshipsForIdentified.length === 0 && (
                    <p className="text-xs text-slate-500 leading-relaxed">
                      Ainda não há ligações parentais diretas registadas para este membro. Identifique abaixo.
                    </p>
                  )}

                  {/* Inline Kinship Tagging Form with Smart Member Suggestions */}
                  {isCoreFamilyMember ? (
                    <div className="pt-3 border-t border-slate-100 space-y-2 text-xs">
                      <p className="font-bold text-[#0A2E6E]">Identificar & Gravar Parentesco</p>
                      {kinError && <p className="text-red-600 text-[11px]">{kinError}</p>}
                      {kinSuccess && (
                        <p className="text-emerald-700 text-[11px] font-semibold">{kinSuccess}</p>
                      )}
                      <div>
                        <SmartSuggestInput<PersonSuggestItem>
                          value={kinSearchQuery}
                          onChange={(val) => {
                            setKinSearchQuery(val);
                            setKinToMemberId('');
                          }}
                          options={allRegisteredPersonOptions.filter(
                            (o) => Boolean(o.data?.member) && o.data?.member?.id !== identifiedMember.id
                          )}
                          onSelectOption={(opt) => {
                            const mem = opt.data?.member;
                            if (!mem) return;
                            setKinToMemberId(mem.id);
                            setKinSearchQuery(mem.fullName);
                          }}
                          headerLabel="Membros já registados (selecione)"
                          placeholder="Escreva o início do nome do familiar..."
                          inputClassName="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-xs"
                        />
                        {kinToMemberId && (
                          <span className="text-[10px] font-bold text-emerald-700 mt-0.5 block">
                            Selecionado: {membersById.get(kinToMemberId)?.fullName} (
                            {membersById.get(kinToMemberId)?.memberCode})
                          </span>
                        )}
                      </div>
                      <select
                        value={kinPresetLabel}
                        onChange={(e) => setKinPresetLabel(e.target.value)}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-xs"
                      >
                        {KINSHIP_DEGREE_PRESETS.map((p) => (
                          <option key={p.label} value={p.label}>
                            É {p.label} de {identifiedMember.fullName}
                          </option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={kinCustomLabel}
                        onChange={(e) => setKinCustomLabel(e.target.value)}
                        maxLength={FIELD_LIMITS.relationLabel}
                        placeholder="Ou escreva grau personalizado (opcional)..."
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs"
                      />
                      <input
                        type="text"
                        value={kinNotes}
                        onChange={(e) => setKinNotes(e.target.value)}
                        maxLength={FIELD_LIMITS.notes}
                        placeholder="Nota sobre este vínculo (opcional)..."
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs"
                      />
                      <button
                        type="button"
                        disabled={savingKinship || !kinToMemberId}
                        onClick={() => void handleSaveKinshipAssertion(identifiedMember)}
                        className="w-full py-1.5 rounded-lg bg-[#155EEF] text-white font-bold hover:bg-[#0A2E6E] disabled:opacity-50"
                      >
                        {savingKinship ? 'A gravar...' : 'Gravar Parentesco no Histórico'}
                      </button>
                    </div>
                  ) : (
                    <div className="pt-3 border-t border-slate-100 text-[11px] text-slate-500">
                      Contas de Amigo ou Convidado apenas visualizam relações e publicações.
                    </div>
                  )}
                </div>

                {/* 2. Social Network Posts & Comments (@ Mentions & Related Tags) */}
                <div className="bg-white border border-[#DCE6F5] rounded-2xl p-5 space-y-3">
                  <div className="flex items-center gap-2 text-[#0A2E6E] border-b border-slate-100 pb-3">
                    <MessageSquare className="w-4 h-4 text-[#F4B400]" />
                    <h4 className="text-sm font-bold">
                      Rede Social & Menções ({matchedPostsForMember.length + matchedComments.length})
                    </h4>
                  </div>

                  {loadingMentionsAndEvents ? (
                    <p className="text-xs text-slate-500">A pesquisar publicações e comentários...</p>
                  ) : matchedPostsForMember.length === 0 && matchedComments.length === 0 ? (
                    <p className="text-xs text-slate-500">
                      Nenhuma publicação ou comentário identificou {identifiedMember.fullName} ainda.
                    </p>
                  ) : (
                    <div className="space-y-2.5 max-h-80 overflow-y-auto">
                      {matchedPostsForMember.map((p) => (
                        <div
                          key={p.id}
                          className="p-3 rounded-xl bg-slate-50 border border-slate-200 space-y-1 text-xs"
                        >
                          <p className="font-bold text-[#0A2E6E]">
                            Publicação de {p.authorName}
                          </p>
                          {p.title && <p className="font-semibold text-slate-800">{p.title}</p>}
                          <p className="text-slate-600 line-clamp-3">{p.content}</p>
                        </div>
                      ))}
                      {matchedComments.map(({ post, comment }) => (
                        <div
                          key={comment.id}
                          className="p-3 rounded-xl bg-[#FFF8E6]/70 border border-[#F4B400]/30 space-y-1 text-xs"
                        >
                          <p className="font-bold text-[#0A2E6E]">
                            Comentário de {comment.authorName} em "{post.title || post.authorName}"
                          </p>
                          <p className="text-slate-700">{comment.text}</p>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* 3. Events, Historical Records & Attendance History */}
                <div className="bg-white border border-[#DCE6F5] rounded-2xl p-5 space-y-3">
                  <div className="flex items-center gap-2 text-[#0A2E6E] border-b border-slate-100 pb-3">
                    <Calendar className="w-4 h-4 text-emerald-600" />
                    <h4 className="text-sm font-bold">
                      Eventos & História Familiar ({matchedHistoricalEventsForMember.length})
                    </h4>
                  </div>

                  {loadingMentionsAndEvents ? (
                    <p className="text-xs text-slate-500">A verificar eventos e história...</p>
                  ) : matchedHistoricalEventsForMember.length === 0 ? (
                    <p className="text-xs text-slate-500">
                      Este membro ainda não consta em eventos ou registos históricos.
                    </p>
                  ) : (
                    <div className="space-y-2.5 max-h-80 overflow-y-auto">
                      {matchedHistoricalEventsForMember.map((ev) => {
                        const att = matchedEventAttendances.find((a) => a.event.id === ev.id)?.attendance;
                        return (
                          <div
                            key={ev.id}
                            className="p-3 rounded-xl bg-emerald-50/60 border border-emerald-200 space-y-1 text-xs"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <p className="font-bold text-[#0A2E6E]">{ev.title}</p>
                              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-white border border-emerald-200 text-emerald-800 shrink-0">
                                {att ? 'Presença' : ev.isHistorical ? 'História' : ev.eventType}
                              </span>
                            </div>
                            <p className="text-slate-600 font-mono tabular-nums">
                              {ev.date} · {ev.location}
                            </p>
                            <p className="text-slate-600 line-clamp-2">{ev.summary}</p>
                            {att?.notes && (
                              <p className="text-slate-500 italic">{att.notes}</p>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {/* Biographies & Personal Documents for Identified Member */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
                <div className="bg-white border border-[#DCE6F5] rounded-2xl p-5 space-y-3">
                  <div className="flex items-center gap-2 text-[#0A2E6E] border-b border-slate-100 pb-3">
                    <BookOpen className="w-4 h-4 text-[#155EEF]" />
                    <h4 className="text-sm font-bold">Biografia, Autobiografia & Campos Personalizados</h4>
                  </div>
                  {identifiedMember.biography ? (
                    <div className="text-xs text-slate-700 space-y-1">
                      <p className="font-bold text-[#0A2E6E]">Biografia (Cronológica)</p>
                      <ChronologicalTextView
                        text={identifiedMember.biography}
                        fallbackDateLabel={identifiedMember.birthDate}
                        compact
                      />
                    </div>
                  ) : null}
                  {identifiedMember.autobiography ? (
                    <div className="text-xs text-slate-700 space-y-1 pt-2 border-t border-slate-100">
                      <p className="font-bold text-[#0A2E6E]">Autobiografia (Cronológica)</p>
                      <ChronologicalTextView
                        text={identifiedMember.autobiography}
                        fallbackDateLabel={identifiedMember.birthDate}
                        compact
                      />
                    </div>
                  ) : null}
                  {identifiedMember.customFields && identifiedMember.customFields.length > 0 && (
                    <div className="pt-2 border-t border-slate-100 space-y-1.5 text-xs">
                      <p className="font-bold text-[#0A2E6E]">Campos Personalizados</p>
                      <div className="flex flex-wrap gap-2">
                        {identifiedMember.customFields.map((cf) => (
                          <span
                            key={cf.id}
                            className="px-2.5 py-1 rounded-lg bg-[#F2F6FC] border border-[#DCE6F5] text-slate-700"
                          >
                            <strong className="text-[#0A2E6E]">{cf.label}:</strong>{' '}
                            {cf.fieldType === 'url' && isSafeHttpUrl(cf.value) ? (
                              <a
                                href={cf.value}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-[#155EEF] underline"
                              >
                                {cf.value}
                              </a>
                            ) : (
                              cf.value || '—'
                            )}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                  {!identifiedMember.biography &&
                    !identifiedMember.autobiography &&
                    (!identifiedMember.customFields ||
                      identifiedMember.customFields.length === 0) && (
                      <p className="text-xs text-slate-500">
                        Nenhuma nota biográfica, autobiografia ou campo personalizado registado ainda.
                      </p>
                    )}
                </div>

                <div className="bg-white border border-[#DCE6F5] rounded-2xl p-5 space-y-3">
                  <div className="flex items-center gap-2 text-[#0A2E6E] border-b border-slate-100 pb-3">
                    <FileText className="w-4 h-4 text-[#155EEF]" />
                    <h4 className="text-sm font-bold">
                      Documentos Pessoais & Biográficos ({docsForIdentifiedMember.length})
                    </h4>
                  </div>
                  {docsForIdentifiedMember.length === 0 ? (
                    <p className="text-xs text-slate-500">
                      Nenhum documento pessoal carregado ainda para {identifiedMember.fullName}. Carregue em Documentos.
                    </p>
                  ) : (
                    <div className="space-y-2 max-h-64 overflow-y-auto">
                      {docsForIdentifiedMember.map((d) => (
                        <div
                          key={d.id}
                          className="p-3 rounded-xl bg-slate-50 border border-slate-200 flex items-center justify-between gap-2 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="font-bold text-[#0A2E6E] truncate">{d.title}</p>
                            <p className="text-[11px] text-slate-500">
                              {d.category} · {d.docDate} · {d.fileType === 'pdf' ? 'PDF' : 'Imagem'}
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                void openOrDownloadFamilyMedia(
                                  d.fileUrl,
                                  `${d.title}.${d.fileType === 'pdf' ? 'pdf' : 'jpg'}`,
                                  'open'
                                ).catch(() => undefined)
                              }
                              className="p-1.5 rounded-lg border border-[#DCE6F5] text-[#0A2E6E] hover:bg-white"
                              title="Abrir documento"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void openOrDownloadFamilyMedia(
                                  d.fileUrl,
                                  `${d.title}.${d.fileType === 'pdf' ? 'pdf' : 'jpg'}`,
                                  'download'
                                ).catch(() => undefined)
                              }
                              className="p-1.5 rounded-lg bg-[#155EEF] text-white hover:bg-[#0A2E6E]"
                              title="Baixar documento"
                            >
                              <Download className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ANTI-DUPLICATION REGISTRATION VIEW */}
      {subView === 'register' && !isCoreFamilyMember && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-6 text-sm text-amber-950 space-y-3">
          <div className="flex items-center gap-2 font-bold text-[#0A2E6E]">
            <Lock className="w-4 h-4 text-[#F4B400]" />
            <span>Acesso Restrito — Cadastro Não Permitido</span>
          </div>
          <p className="text-xs text-slate-700 leading-relaxed">
            Apenas membros de linhagem da Família Ne Nkanga podem cadastrar novos familiares vivos ou em memória. Contas de Amigo e Convidado podem consultar publicações e reagir no espaço social.
          </p>
          <button
            type="button"
            onClick={() => setSubView('directory')}
            className="px-4 py-2 rounded-lg bg-[#0A2E6E] text-white text-xs font-bold"
          >
            Voltar ao Diretório
          </button>
        </div>
      )}

      {subView === 'register' && isCoreFamilyMember && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <form
            onSubmit={handleCreateMember}
            className="lg:col-span-8 bg-white border border-slate-200 rounded-xl p-6 space-y-5"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-lg font-bold text-[#0A2E6E]">
                  Registo Único de Membro Familiar
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Registe familiares ativos, membros sem telemóvel/ainda sem conta ou familiares em memória, com sugestões inteligentes anti-erro.
                </p>
              </div>
              <ShieldCheck className="w-6 h-6 text-[#155EEF] shrink-0" />
            </div>

            {formError && (
              <div className="p-3.5 rounded-lg bg-red-50 border border-red-200 flex items-start gap-2.5 text-sm text-red-800">
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0 text-red-600" />
                <span>{formError}</span>
              </div>
            )}

            {formSuccess && (
              <div className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 flex items-start gap-2.5 text-sm text-emerald-800">
                <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-emerald-600" />
                <span>{formSuccess}</span>
              </div>
            )}

            {/* Profile Photo */}
            <div className="flex flex-col sm:flex-row sm:items-center gap-4 p-4 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5]">
              <div className="w-16 h-16 rounded-full bg-white border-2 border-[#155EEF] overflow-hidden flex items-center justify-center shrink-0">
                {photoPreview ? (
                  <img
                    src={photoPreview}
                    alt="Fotografia de perfil"
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <Camera className="w-6 h-6 text-[#155EEF]" />
                )}
              </div>
              <div className="flex-1 space-y-1">
                <p className="text-xs font-bold text-[#0A2E6E]">
                  Fotografia de Perfil do Membro (até 15 MB)
                </p>
                <p className="text-xs text-slate-500">
                  Identificação visual na árvore genealógica, relatórios PDF e presenças em eventos.
                </p>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-semibold text-[#0A2E6E] hover:border-[#155EEF] cursor-pointer">
                    <Camera className="w-3.5 h-3.5" />
                    <span>{photoFile ? 'Alterar Fotografia' : 'Selecionar Fotografia'}</span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/gif"
                      className="hidden"
                      onChange={async (e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
                          setFormError('A fotografia excede o limite de 15 MB.');
                          return;
                        }
                        try {
                          const buffered = await cloneFileToMemory(file);
                          e.target.value = '';
                          setFormError(null);
                          setPhotoFile(buffered);
                          setPhotoPreview(URL.createObjectURL(buffered));
                        } catch (err) {
                          setFormError(
                            err instanceof Error
                              ? err.message
                              : 'Não foi possível ler os dados da fotografia.'
                          );
                        }
                      }}
                    />
                  </label>
                  {photoPreview && (
                    <button
                      type="button"
                      onClick={() => {
                        setPhotoFile(null);
                        setPhotoPreview(null);
                      }}
                      className="text-xs font-semibold text-red-600 hover:underline"
                    >
                      Remover foto
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {/* Nome Completo with Live Name Suggestions */}
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Nome Completo *
                </label>
                <SmartSuggestInput<PersonSuggestItem>
                  value={fullName}
                  onChange={(val) => {
                    setFullName(val);
                    setOverrideSimilar(false);
                  }}
                  options={allRegisteredPersonOptions}
                  onSelectOption={(opt) => {
                    if (opt.data?.member) {
                      void openMemberDetail(opt.data.member);
                    } else {
                      setFullName(opt.value);
                    }
                  }}
                  headerLabel="Já registados na família (clique para abrir ficha e evitar duplicidade)"
                  maxLength={FIELD_LIMITS.fullName}
                  placeholder="Ex: Manuel Kiala Ne Nkanga"
                  inputClassName="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#155EEF]/30"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Nome de Utilizador (Opcional)
                </label>
                <input
                  type="text"
                  value={usernameInput}
                  onChange={(e) => setUsernameInput(normalizeUsernameInput(e.target.value))}
                  maxLength={FIELD_LIMITS.username}
                  placeholder="Ex: manuel.kiala"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono focus:outline-none focus:ring-2 focus:ring-[#155EEF]/30"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Nome da Família *
                </label>
                <FamilyNameAutocomplete
                  value={memberFamilyName}
                  onChange={setMemberFamilyName}
                  suggestions={familyNameSuggestions}
                  maxLength={FIELD_LIMITS.familyName}
                  placeholder="Ex: Ne Nkanga"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#155EEF]/30"
                  required
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Data de Nascimento (ou Ano) *
                </label>
                <input
                  type="date"
                  value={birthDate}
                  onChange={(e) => {
                    setBirthDate(e.target.value);
                    setOverrideSimilar(false);
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#155EEF]/30"
                  required
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Género
                  </label>
                  <select
                    value={gender}
                    onChange={(e) => setGender(e.target.value as 'M' | 'F')}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="M">Masculino</option>
                    <option value="F">Feminino</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Estado Vital
                  </label>
                  <select
                    value={vitalStatus}
                    onChange={(e) => setVitalStatus(e.target.value as VitalStatus)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="alive">Vivo</option>
                    <option value="deceased">Falecido (Em Memória)</option>
                  </select>
                </div>
              </div>

              {/* Deceased Date & Place OR Offline / Future Platform User Status */}
              {vitalStatus === 'deceased' ? (
                <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Data / Ano do Falecimento
                    </label>
                    <input
                      type="date"
                      value={deathDate}
                      onChange={(e) => setDeathDate(e.target.value)}
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Local do Falecimento / Memorial
                    </label>
                    <input
                      type="text"
                      value={deathPlace}
                      onChange={(e) => setDeathPlace(e.target.value)}
                      maxLength={120}
                      placeholder="Ex: Aldeia Tanga ou Luanda"
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                    />
                  </div>
                </div>
              ) : (
                <div className="sm:col-span-2 p-3.5 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5]">
                  <label className="flex items-center gap-1.5 text-xs font-bold text-[#0A2E6E] mb-1.5">
                    <Smartphone className="w-3.5 h-3.5 text-[#155EEF]" />
                    <span>Acesso à Plataforma Digital</span>
                  </label>
                  <select
                    value={platformAccessStatus}
                    onChange={(e) =>
                      setPlatformAccessStatus(e.target.value as PlatformAccessStatus)
                    }
                    className="w-full px-3 py-2 text-xs font-medium border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="active_user">
                      Usa a plataforma / Tem acesso digital
                    </option>
                    <option value="offline_no_phone">
                      Não usa telemóvel / Sem smartphone (registado por familiar ativo)
                    </option>
                    <option value="not_registered_yet">
                      Ainda não usa a plataforma (poderá criar conta e ligar depois)
                    </option>
                  </select>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Tipo de Documento
                </label>
                <select
                  value={documentType}
                  onChange={(e) => setDocumentType(e.target.value as DocumentType)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="BI">Bilhete de Identidade (BI)</option>
                  <option value="Passaporte">Passaporte</option>
                  <option value="Cedula">Cédula Pessoal</option>
                  <option value="CartaoResidencia">Cartão de Residência</option>
                  <option value="Outro">Outro</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Nº do Documento (Chave Anti-Duplicidade)
                </label>
                <input
                  type="text"
                  value={documentNumber}
                  onChange={(e) => setDocumentNumber(e.target.value)}
                  maxLength={FIELD_LIMITS.documentNumber}
                  placeholder="Opcional para crianças / em memória"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#155EEF]/30"
                />
              </div>
            </div>

            {/* Genealogy Links, Parent Villages & Smart Parent Suggestions */}
            <div className="pt-3 border-t border-slate-100 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <h3 className="text-xs font-bold text-[#0A2E6E]">
                  Linhagem, Aldeias dos Pais & Relações Familiares
                </h3>
                <span
                  className={`px-2.5 py-1 rounded-md text-xs font-bold w-fit ${getLineageBadgeClasses(
                    recognizedLineage.lineageType
                  )}`}
                >
                  Classificação Automática: {recognizedLineage.label}
                </span>
              </div>

              <div className="p-3 rounded-lg bg-[#FFF8E6] border border-[#F4B400]/50 text-xs text-slate-700">
                <strong>Reconhecimento tradicional:</strong> {recognizedLineage.description}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Origem na Linhagem (se pais não ligados)
                  </label>
                  <select
                    value={manualLineageType}
                    onChange={(e) => setManualLineageType(e.target.value as LineageType)}
                    disabled={Boolean(fatherId || motherId)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white disabled:bg-slate-100"
                  >
                    <option value="familia_materna">
                      Mãe é Família Nkanga – Aldeia Tanga (Família)
                    </option>
                    <option value="filho_paterno">
                      Pai é Família Nkanga – Aldeia Tanga (Filho/a da Família)
                    </option>
                    <option value="neto_geracao">
                      Pai ou Mãe é Filho(a) Nkanga – Aldeia Tanga (Neto/a · Avós/Bisavós)
                    </option>
                    <option value="conjuge">Cônjuge / Agregado Familiar</option>
                    <option value="amigo">Amigo da Família (Sem linhagem Nkanga)</option>
                    <option value="convidado">Convidado (Sem linhagem Nkanga)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Geração
                  </label>
                  <select
                    value={generation}
                    onChange={(e) => setGeneration(Number(e.target.value))}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  >
                    <option value={1}>1ª Geração (Fundadores / Anciãos)</option>
                    <option value={2}>2ª Geração (Filhos)</option>
                    <option value={3}>3ª Geração (Netos)</option>
                    <option value={4}>4ª Geração (Bisnetos)</option>
                    <option value={5}>5ª Geração (Trinetos)</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Ramo Familiar
                  </label>
                  <input
                    type="text"
                    value={branchName}
                    onChange={(e) => setBranchName(e.target.value)}
                    maxLength={FIELD_LIMITS.branchName}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    required
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Aldeia de Origem do Membro *
                  </label>
                  <SmartSuggestInput
                    value={originVillage}
                    onChange={setOriginVillage}
                    options={villageSuggestOptions}
                    headerLabel="Aldeias já cadastradas"
                    maxLength={FIELD_LIMITS.originVillage}
                    placeholder="Ex: Tanga"
                    inputClassName="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    required
                  />
                </div>

                {/* Smart Searchable Father Picker + Father Photo, Village & Location */}
                <div className="sm:col-span-2 p-3.5 rounded-xl bg-[#FAFCFF] border border-[#DCE6F5] space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="w-10 h-10 rounded-full bg-white border border-[#155EEF]/40 overflow-hidden flex items-center justify-center shrink-0">
                        {fatherPhotoPreview ? (
                          <FamilyImage src={fatherPhotoPreview} alt="Pai" className="w-full h-full object-cover" />
                        ) : (
                          <Camera className="w-4 h-4 text-[#155EEF]" />
                        )}
                      </div>
                      <span className="text-xs font-bold text-[#0A2E6E]">
                        Dados, Fotografia & Origem do Pai
                      </span>
                    </div>
                    <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-slate-300 text-[11px] font-semibold text-[#0A2E6E] cursor-pointer hover:border-[#155EEF]">
                      <Camera className="w-3.5 h-3.5 text-[#155EEF]" />
                      <span>{fatherPhotoPreview ? 'Alterar Foto do Pai' : 'Foto do Pai'}</span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp,image/gif"
                        className="hidden"
                        onChange={async (e) => {
                          const f = e.target.files?.[0];
                          if (!f) return;
                          if (f.size > MAX_IMAGE_UPLOAD_BYTES) {
                            setFormError('A fotografia do pai excede 15 MB.');
                            return;
                          }
                          try {
                            const buf = await cloneFileToMemory(f);
                            e.target.value = '';
                            setFatherPhotoFile(buf);
                            setFatherPhotoPreview(URL.createObjectURL(buf));
                          } catch {
                            setFormError('Não foi possível ler a imagem selecionada.');
                          }
                        }}
                      />
                    </label>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Nome do Pai (Sugestão automática)
                      </label>
                      <SmartSuggestInput<PersonSuggestItem>
                        value={fatherNameInput}
                        onChange={(val) => {
                          setFatherNameInput(val);
                          setFatherId('');
                        }}
                        options={fatherPersonOptions}
                        onSelectOption={(opt) => {
                          const d = opt.data;
                          if (d?.member) {
                            setFatherId(d.member.id);
                          } else {
                            setFatherId('');
                          }
                          setFatherNameInput(opt.value);
                          if (d?.originVillage) setFatherVillage(d.originVillage);
                          if (d?.familyName) setFatherFamilyName(d.familyName);
                          if (d?.country) setFatherCountry(d.country);
                          if (d?.provinceOrCity) setFatherProvince(d.provinceOrCity);
                          if (d?.municipality) setFatherMunicipality(d.municipality);
                          if (d?.photoUrl) setFatherPhotoPreview(d.photoUrl);
                        }}
                        headerLabel="Pais / familiares já registados"
                        placeholder="Escreva para procurar ou registar..."
                        maxLength={FIELD_LIMITS.fullName}
                        inputClassName="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                      />
                      {matchedFatherByName && (
                        <span className="text-[10px] font-bold text-emerald-700 mt-0.5 block">
                          Ligado automaticamente a {matchedFatherByName.fullName} ({matchedFatherByName.memberCode})
                        </span>
                      )}
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Família do Pai
                      </label>
                      <FamilyNameAutocomplete
                        value={fatherFamilyName}
                        onChange={setFatherFamilyName}
                        suggestions={familyNameSuggestions}
                        placeholder="Ex: Ne Nkanga"
                        maxLength={FIELD_LIMITS.familyName}
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Aldeia do Pai
                      </label>
                      <SmartSuggestInput
                        value={fatherVillage}
                        onChange={setFatherVillage}
                        options={villageSuggestOptions}
                        headerLabel="Aldeias já cadastradas"
                        placeholder="Ex: Tanga"
                        maxLength={FIELD_LIMITS.originVillage}
                        inputClassName="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                      />
                    </div>
                  </div>
                  <LocationCascadeSelect
                    compact
                    country={fatherCountry}
                    province={fatherProvince}
                    municipality={fatherMunicipality}
                    onCountryChange={setFatherCountry}
                    onProvinceChange={setFatherProvince}
                    onMunicipalityChange={setFatherMunicipality}
                    labels={{
                      country: 'País do Pai',
                      province: 'Província do Pai',
                      municipality: 'Município do Pai',
                    }}
                  />
                </div>

                {/* Smart Searchable Mother Picker + Mother Photo, Village & Location */}
                <div className="sm:col-span-2 p-3.5 rounded-xl bg-[#FAFCFF] border border-[#DCE6F5] space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div className="w-10 h-10 rounded-full bg-white border border-[#155EEF]/40 overflow-hidden flex items-center justify-center shrink-0">
                        {motherPhotoPreview ? (
                          <FamilyImage src={motherPhotoPreview} alt="Mãe" className="w-full h-full object-cover" />
                        ) : (
                          <Camera className="w-4 h-4 text-[#155EEF]" />
                        )}
                      </div>
                      <span className="text-xs font-bold text-[#0A2E6E]">
                        Dados, Fotografia & Origem da Mãe
                      </span>
                    </div>
                    <label className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-slate-300 text-[11px] font-semibold text-[#0A2E6E] cursor-pointer hover:border-[#155EEF]">
                      <Camera className="w-3.5 h-3.5 text-[#155EEF]" />
                      <span>{motherPhotoPreview ? 'Alterar Foto da Mãe' : 'Foto da Mãe'}</span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp,image/gif"
                        className="hidden"
                        onChange={async (e) => {
                          const f = e.target.files?.[0];
                          if (!f) return;
                          if (f.size > MAX_IMAGE_UPLOAD_BYTES) {
                            setFormError('A fotografia da mãe excede 15 MB.');
                            return;
                          }
                          try {
                            const buf = await cloneFileToMemory(f);
                            e.target.value = '';
                            setMotherPhotoFile(buf);
                            setMotherPhotoPreview(URL.createObjectURL(buf));
                          } catch {
                            setFormError('Não foi possível ler a imagem selecionada.');
                          }
                        }}
                      />
                    </label>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Nome da Mãe (Sugestão automática)
                      </label>
                      <SmartSuggestInput<PersonSuggestItem>
                        value={motherNameInput}
                        onChange={(val) => {
                          setMotherNameInput(val);
                          setMotherId('');
                        }}
                        options={motherPersonOptions}
                        onSelectOption={(opt) => {
                          const d = opt.data;
                          if (d?.member) {
                            setMotherId(d.member.id);
                          } else {
                            setMotherId('');
                          }
                          setMotherNameInput(opt.value);
                          if (d?.originVillage) setMotherVillage(d.originVillage);
                          if (d?.familyName) setMotherFamilyName(d.familyName);
                          if (d?.country) setMotherCountry(d.country);
                          if (d?.provinceOrCity) setMotherProvince(d.provinceOrCity);
                          if (d?.municipality) setMotherMunicipality(d.municipality);
                          if (d?.photoUrl) setMotherPhotoPreview(d.photoUrl);
                        }}
                        headerLabel="Mães / familiares já registadas"
                        placeholder="Escreva para procurar ou registar..."
                        maxLength={FIELD_LIMITS.fullName}
                        inputClassName="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                      />
                      {matchedMotherByName && (
                        <span className="text-[10px] font-bold text-emerald-700 mt-0.5 block">
                          Ligada automaticamente a {matchedMotherByName.fullName} ({matchedMotherByName.memberCode})
                        </span>
                      )}
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Família da Mãe
                      </label>
                      <FamilyNameAutocomplete
                        value={motherFamilyName}
                        onChange={setMotherFamilyName}
                        suggestions={familyNameSuggestions}
                        placeholder="Ex: Ne Nkanga"
                        maxLength={FIELD_LIMITS.familyName}
                        className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Aldeia da Mãe
                      </label>
                      <SmartSuggestInput
                        value={motherVillage}
                        onChange={setMotherVillage}
                        options={villageSuggestOptions}
                        headerLabel="Aldeias já cadastradas"
                        placeholder="Ex: Tanga"
                        maxLength={FIELD_LIMITS.originVillage}
                        inputClassName="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                      />
                    </div>
                  </div>
                  <LocationCascadeSelect
                    compact
                    country={motherCountry}
                    province={motherProvince}
                    municipality={motherMunicipality}
                    onCountryChange={setMotherCountry}
                    onProvinceChange={setMotherProvince}
                    onMunicipalityChange={setMotherMunicipality}
                    labels={{
                      country: 'País da Mãe',
                      province: 'Província da Mãe',
                      municipality: 'Município da Mãe',
                    }}
                  />
                </div>

                {/* Smart Searchable Multi-Spouse Picker */}
                <div className="sm:col-span-2 space-y-2">
                  <label className="block text-xs font-semibold text-slate-700">
                    Cônjuge(s) / Uniões Conjugais (Opcional — aceita múltiplos cônjuges)
                  </label>
                  <div className="flex gap-2 items-start">
                    <div className="flex-1">
                      <SmartSuggestInput<PersonSuggestItem>
                        value={spouseNameInput}
                        onChange={setSpouseNameInput}
                        options={allRegisteredPersonOptions.filter(
                          (o) => !o.data?.member || !spouseIds.includes(o.data.member.id)
                        )}
                        onSelectOption={(opt) => {
                          if (opt.data?.member) {
                            const mem = opt.data.member;
                            setSpouseIds((prev) =>
                              prev.length < 10 && !prev.includes(mem.id) ? [...prev, mem.id] : prev
                            );
                          } else {
                            const clean = sanitizeField(opt.value, 140);
                            if (clean && !spouseNames.includes(clean)) {
                              setSpouseNames((prev) => (prev.length < 10 ? [...prev, clean] : prev));
                            }
                          }
                          setSpouseNameInput('');
                        }}
                        headerLabel="Pessoas registadas para unir como cônjuge"
                        placeholder="Escreva o nome do cônjuge (registado ou externo)..."
                        maxLength={FIELD_LIMITS.fullName}
                        inputClassName="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                    </div>
                    {spouseNameInput.trim().length >= 2 && (
                      <button
                        type="button"
                        onClick={() => {
                          const clean = sanitizeField(spouseNameInput, 140);
                          if (clean && !spouseNames.includes(clean)) {
                            setSpouseNames((prev) => (prev.length < 10 ? [...prev, clean] : prev));
                          }
                          setSpouseNameInput('');
                        }}
                        className="px-3 py-2 rounded-lg bg-[#0A2E6E] text-white text-xs font-bold hover:bg-[#155EEF] whitespace-nowrap"
                      >
                        + Adicionar
                      </button>
                    )}
                  </div>

                  {(spouseIds.length > 0 || spouseNames.length > 0) && (
                    <div className="flex flex-wrap gap-1.5">
                      {spouseIds.map((sid) => {
                        const sp = membersById.get(sid);
                        if (!sp) return null;
                        return (
                          <span
                            key={sid}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-900"
                          >
                            <span>
                              {sp.fullName} ({sp.memberCode})
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setSpouseIds((prev) => prev.filter((x) => x !== sid))
                              }
                              className="text-emerald-700 hover:text-red-600"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </span>
                        );
                      })}
                      {spouseNames.map((sname) => (
                        <span
                          key={sname}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-blue-50 border border-blue-200 text-xs font-semibold text-[#0A2E6E]"
                        >
                          <span>{sname}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setSpouseNames((prev) => prev.filter((x) => x !== sname))
                            }
                            className="text-slate-500 hover:text-red-600"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Residence: Angola vs Diaspora */}
            <div className="pt-3 border-t border-slate-100">
              <h3 className="text-xs font-bold text-[#0A2E6E] mb-3">
                Localização Atual (Angola ou Diáspora)
              </h3>
              <div className="flex items-center gap-2 mb-4">
                <button
                  type="button"
                  onClick={() => {
                    setResidesInAngola(true);
                    setCountry('Angola');
                    setProvinceOrCity('Luanda');
                    setMunicipality('Luanda');
                  }}
                  className={`px-4 py-2 text-xs font-semibold rounded-lg border transition-colors ${
                    residesInAngola
                      ? 'bg-[#155EEF] text-white border-[#155EEF]'
                      : 'bg-white text-slate-700 border-slate-300'
                  }`}
                >
                  Vive em Angola
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setResidesInAngola(false);
                    setCountry('Portugal');
                    setProvinceOrCity('Lisboa');
                    setMunicipality('Lisboa');
                  }}
                  className={`px-4 py-2 text-xs font-semibold rounded-lg border transition-colors ${
                    !residesInAngola
                      ? 'bg-[#F4B400] text-slate-950 border-[#F4B400]'
                      : 'bg-white text-slate-700 border-slate-300'
                  }`}
                >
                  Vive Fora de Angola (Diáspora)
                </button>
              </div>

              <div className="mb-4">
                <LocationCascadeSelect
                  country={residesInAngola ? 'Angola' : country}
                  province={provinceOrCity}
                  municipality={municipality}
                  lockCountry={residesInAngola}
                  requiredCountry
                  requiredProvince
                  onCountryChange={setCountry}
                  onProvinceChange={setProvinceOrCity}
                  onMunicipalityChange={setMunicipality}
                  labels={{
                    country: 'País de Residência',
                    province: residesInAngola ? 'Província' : 'Cidade / Região',
                    municipality: 'Município / Localidade',
                  }}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Telefone (Privado · só números, máx. 15 dígitos)
                  </label>
                  <input
                    type="tel"
                    inputMode="numeric"
                    pattern="[0-9]*"
                    value={phone}
                    onChange={(e) => setPhone(sanitizePhoneDigits(e.target.value))}
                    maxLength={15}
                    placeholder="Ex: 244923000000"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    E-mail (Privado)
                  </label>
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    maxLength={FIELD_LIMITS.email}
                    placeholder="Opcional"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Profissão / Ocupação
                  </label>
                  <input
                    type="text"
                    value={occupation}
                    onChange={(e) => setOccupation(e.target.value)}
                    maxLength={FIELD_LIMITS.occupation}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Morada (Privada)
                  </label>
                  <input
                    type="text"
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    maxLength={FIELD_LIMITS.address}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Biografia / Memória Familiar (Campo Único · Fatiamento @data)
                  </label>
                  <MentionTextarea
                    rows={3}
                    value={biography}
                    onValueChange={setBiography}
                    members={members}
                    directory={directory}
                    maxLength={FIELD_LIMITS.biography}
                    placeholder="Escreva a biografia completa. Use @1980 ou @12/04/2001 para fatiar cronologicamente e @nome para identificar familiares..."
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                  <ChronologicalMarkerBar
                    onInsertMarker={(marker) =>
                      setBiography((prev) => `${prev ? `${prev.trimEnd()}\n\n` : ''}${marker}`)
                    }
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Autobiografia (Opcional · Fatiamento @data)
                  </label>
                  <MentionTextarea
                    rows={3}
                    value={autobiography}
                    onValueChange={setAutobiography}
                    members={members}
                    directory={directory}
                    maxLength={FIELD_LIMITS.autobiography}
                    placeholder="Relato na primeira pessoa. Use @1995 ou @12/04/2001 para organizar por datas..."
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                  <ChronologicalMarkerBar
                    onInsertMarker={(marker) =>
                      setAutobiography((prev) => `${prev ? `${prev.trimEnd()}\n\n` : ''}${marker}`)
                    }
                  />
                </div>
                <div className="sm:col-span-2 p-3.5 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5] space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div>
                      <p className="text-xs font-bold text-[#0A2E6E]">
                        Campos Personalizados para Biografia & Histórico
                      </p>
                      <p className="text-[11px] text-slate-500">
                        Adicione campos com tipo definido (texto, número, data ou link).
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={customFields.length >= 25}
                      onClick={() =>
                        setCustomFields((prev) => [
                          ...prev,
                          {
                            id: `cf_${Date.now()}_${prev.length}`,
                            label: '',
                            fieldType: 'text',
                            value: '',
                          },
                        ])
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#0A2E6E] text-white text-xs font-bold hover:bg-[#155EEF] disabled:opacity-50"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Adicionar Campo</span>
                    </button>
                  </div>
                  {customFields.map((cf, idx) => (
                    <div key={cf.id} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                      <input
                        type="text"
                        value={cf.label}
                        onChange={(e) =>
                          setCustomFields((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, label: e.target.value } : item
                            )
                          )
                        }
                        maxLength={FIELD_LIMITS.customFieldLabel}
                        placeholder="Nome do campo (ex: Data de Casamento)"
                        className="sm:col-span-4 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                      />
                      <select
                        value={cf.fieldType}
                        onChange={(e) =>
                          setCustomFields((prev) =>
                            prev.map((item, i) =>
                              i === idx
                                ? { ...item, fieldType: e.target.value as CustomFieldType }
                                : item
                            )
                          )
                        }
                        className="sm:col-span-3 px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                      >
                        <option value="text">Texto</option>
                        <option value="number">Número</option>
                        <option value="date">Data</option>
                        <option value="url">Link (URL)</option>
                      </select>
                      <input
                        type={cf.fieldType === 'number' ? 'number' : cf.fieldType === 'date' ? 'date' : 'text'}
                        value={cf.value}
                        onChange={(e) =>
                          setCustomFields((prev) =>
                            prev.map((item, i) =>
                              i === idx ? { ...item, value: e.target.value } : item
                            )
                          )
                        }
                        maxLength={FIELD_LIMITS.customFieldValue}
                        placeholder="Valor..."
                        className="sm:col-span-4 px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setCustomFields((prev) => prev.filter((_, i) => i !== idx))
                        }
                        aria-label="Remover campo"
                        className="sm:col-span-1 p-1.5 text-slate-400 hover:text-red-600 justify-self-end"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {duplicateCandidates.length > 0 && !hasHardDuplicate && (
              <label className="flex items-start gap-2.5 p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 cursor-pointer">
                <input
                  type="checkbox"
                  checked={overrideSimilar}
                  onChange={(e) => setOverrideSimilar(e.target.checked)}
                  className="mt-0.5 rounded border-amber-400"
                />
                <span>
                  Confirmo que verifiquei os possíveis homónimos listados ao lado e trata-se de uma pessoa distinta na família.
                </span>
              </label>
            )}

            <div className="flex justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setSubView('directory')}
                className="px-4 py-2 rounded-lg border border-slate-300 text-sm font-medium text-slate-700 hover:bg-slate-50"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={submitting || hasHardDuplicate}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#155EEF] text-white text-sm font-semibold hover:bg-[#0A2E6E] disabled:opacity-50 transition-colors"
              >
                <UserPlus className="w-4 h-4" />
                <span>{submitting ? 'A validar e gravar...' : 'Registar Membro Único'}</span>
              </button>
            </div>
          </form>

          {/* Right Panel: Real-time Anti-Duplication Scanner */}
          <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
            <div className="flex items-center gap-2.5 text-[#0A2E6E]">
              <UserCheck className="w-5 h-5 shrink-0" />
              <h3 className="font-bold text-sm">Verificação Anti-Duplicidade</h3>
            </div>
            <p className="text-xs text-slate-500 leading-relaxed">
              O sistema sugere nomes já registados enquanto escreve e compara data de nascimento e documento para impedir duplicidades e erros ortográficos.
            </p>

            {duplicateCandidates.length === 0 ? (
              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600">
                {fullName.trim().length >= 3 || docHashPreview
                  ? 'Nenhuma duplicidade detetada até ao momento. Registo livre para prosseguir.'
                  : 'Comece a escrever o nome, data de nascimento ou documento para verificar automaticamente.'}
              </div>
            ) : (
              <div className="space-y-3">
                <div
                  className={`p-3 rounded-lg border text-xs font-semibold ${
                    hasHardDuplicate
                      ? 'bg-red-50 border-red-200 text-red-800'
                      : 'bg-amber-50 border-amber-200 text-amber-800'
                  }`}
                >
                  {hasHardDuplicate
                    ? 'Bloqueio Automático: Membro já registado!'
                    : 'Atenção: Possível correspondência encontrada'}
                </div>

                {duplicateCandidates.map((cand) => (
                  <div
                    key={cand.member.id}
                    className="p-3.5 rounded-lg border border-slate-200 bg-slate-50 space-y-1.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-xs font-bold text-[#155EEF]">
                        {cand.member.memberCode}
                      </span>
                      <span className="text-xs font-semibold text-slate-600 tabular-nums">
                        {cand.score}%
                      </span>
                    </div>
                    <p className="text-sm font-bold text-slate-900">{cand.member.fullName}</p>
                    <p className="text-xs text-slate-600">
                      <span>{cand.member.generation}ª Geração</span>
                      <span className="mx-1.5" aria-hidden="true">·</span>
                      <span>
                        {cand.member.provinceOrCity}, {cand.member.country}
                      </span>
                    </p>
                    <p className="text-xs text-red-700 font-medium">{cand.label}</p>
                    <button
                      type="button"
                      onClick={() => void openMemberDetail(cand.member)}
                      className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-[#155EEF] hover:underline"
                    >
                      <Eye className="w-3.5 h-3.5" />
                      <span>Ver ficha existente</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* GENEALOGICAL TREE VIEW + DETERMINISTIC FAMILY INTELLIGENCE ENGINE */}
      {subView === 'tree' && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <GitBranch className="w-5 h-5 text-[#155EEF] shrink-0" />
              <div>
                <h2 className="text-base font-bold text-[#0A2E6E]">
                  Árvore Genealógica por Gerações & Análise Inteligente da Família
                </h2>
                <p className="text-xs text-slate-500">
                  Membros organizados estritamente por geração. Clique num membro para destacar os graus de parentesco ou resolver cenários detetados.
                </p>
              </div>
            </div>
            {treeFocusId && (
              <button
                type="button"
                onClick={() => setTreeFocusId(null)}
                className="text-xs font-semibold text-[#155EEF] hover:underline whitespace-nowrap"
              >
                Limpar seleção
              </button>
            )}
          </div>

          {/* Motor de Inteligência & Análise Familiar */}
          <div className="bg-white border border-[#DCE6F5] rounded-2xl p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div>
                <h3 className="text-sm font-bold text-[#0A2E6E]">
                  Motor de Inteligência & Análise Familiar
                </h3>
                <p className="text-xs text-slate-500">
                  Deteção automática de vínculos parentais por ligar, cônjuges recíprocos, conflitos de geração, irmandade e coerência de linhagem.
                </p>
              </div>
              <span className="px-2.5 py-1 rounded-md bg-[#F2F6FC] border border-[#DCE6F5] text-xs font-bold text-[#0A2E6E] tabular-nums w-fit">
                {intelligence.summary.detectedScenariosCount === 0
                  ? 'Dados Consistentes'
                  : `${intelligence.summary.detectedScenariosCount} cenário(s) para ação`}
              </span>
            </div>

            {scenarioFeedback && (
              <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-800 flex items-center justify-between gap-2">
                <span>{scenarioFeedback}</span>
                <button
                  type="button"
                  onClick={() => setScenarioFeedback(null)}
                  className="text-emerald-700 hover:underline shrink-0"
                >
                  Fechar
                </button>
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
              <div className="p-3 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5]">
                <span className="text-slate-500 block">Total Analisado</span>
                <strong className="text-lg font-bold text-[#0A2E6E] tabular-nums">
                  {intelligence.summary.totalMembers}
                </strong>
              </div>
              <div className="p-3 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5]">
                <span className="text-slate-500 block">Gerações Mapeadas</span>
                <strong className="text-lg font-bold text-[#0A2E6E] tabular-nums">
                  {intelligence.summary.generationsCount}
                </strong>
              </div>
              <div className="p-3 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5]">
                <span className="text-slate-500 block">Pares Parentais Ligados</span>
                <strong className="text-lg font-bold text-[#0A2E6E] tabular-nums">
                  {intelligence.summary.linkedParentPairs}
                </strong>
              </div>
              <div className="p-3 rounded-xl bg-[#FFF8E6] border border-[#F4B400]/40">
                <span className="text-slate-600 block">Grupos de Irmãos</span>
                <strong className="text-lg font-bold text-[#0A2E6E] tabular-nums">
                  {intelligence.siblingGroups.length}
                </strong>
              </div>
            </div>

            {/* Scenarios Lists */}
            {(intelligence.unlinkedParentMatches.length > 0 ||
              intelligence.unlinkedSpouseMatches.length > 0 ||
              intelligence.generationConflicts.length > 0 ||
              intelligence.lineageSuggestions.length > 0) && (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 text-xs">
                {intelligence.unlinkedParentMatches.slice(0, 6).map((match) => {
                  const k = `parent_${match.child.id}_${match.role}`;
                  return (
                    <div
                      key={k}
                      className="p-3 rounded-xl bg-amber-50/70 border border-amber-200 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="font-bold text-[#0A2E6E]">
                          {match.role} por ligar: {match.child.fullName}
                        </p>
                        <p className="text-slate-600">
                          Nome "{match.typedName}" corresponde a{' '}
                          <strong>{match.matchedParent.fullName}</strong> (
                          {match.matchedParent.memberCode})
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={fixingScenarioKey === k}
                        onClick={() => void handleFixUnlinkedParent(match)}
                        className="px-2.5 py-1.5 rounded-lg bg-[#155EEF] text-white font-bold hover:bg-[#0A2E6E] shrink-0"
                      >
                        {fixingScenarioKey === k ? 'A ligar...' : 'Ligar agora'}
                      </button>
                    </div>
                  );
                })}

                {intelligence.unlinkedSpouseMatches.slice(0, 6).map((match) => {
                  const k = `spouse_${match.member.id}_${match.matchedSpouse.id}`;
                  return (
                    <div
                      key={k}
                      className="p-3 rounded-xl bg-blue-50/70 border border-[#DCE6F5] flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="font-bold text-[#0A2E6E]">
                          Cônjuge sem vínculo recíproco
                        </p>
                        <p className="text-slate-600">
                          {match.member.fullName} & {match.matchedSpouse.fullName}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={fixingScenarioKey === k}
                        onClick={() => void handleFixUnlinkedSpouse(match)}
                        className="px-2.5 py-1.5 rounded-lg bg-[#0A2E6E] text-white font-bold hover:bg-[#155EEF] shrink-0"
                      >
                        {fixingScenarioKey === k ? 'A sincronizar...' : 'Sincronizar cônjuge'}
                      </button>
                    </div>
                  );
                })}

                {intelligence.generationConflicts.slice(0, 4).map((conf) => {
                  const k = `gen_${conf.child.id}`;
                  return (
                    <div
                      key={k}
                      className="p-3 rounded-xl bg-red-50/70 border border-red-200 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="font-bold text-red-900">
                          Conflito de geração: {conf.child.fullName}
                        </p>
                        <p className="text-red-800">
                          Está na {conf.child.generation}ª Ger., mas {conf.relation} ({conf.parent.fullName}) está na {conf.parent.generation}ª Ger.
                        </p>
                      </div>
                      {canManageAll && (
                        <button
                          type="button"
                          disabled={fixingScenarioKey === k}
                          onClick={() => void handleFixGenerationConflict(conf)}
                          className="px-2.5 py-1.5 rounded-lg bg-red-700 text-white font-bold hover:bg-red-800 shrink-0"
                        >
                          {fixingScenarioKey === k
                            ? 'A ajustar...'
                            : `Mover p/ ${conf.suggestedGeneration}ª Ger.`}
                        </button>
                      )}
                    </div>
                  );
                })}

                {intelligence.lineageSuggestions.slice(0, 4).map((lin) => {
                  const k = `lin_${lin.member.id}`;
                  return (
                    <div
                      key={k}
                      className="p-3 rounded-xl bg-[#FFF8E6] border border-[#F4B400]/40 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="font-bold text-[#0A2E6E]">
                          Sugestão de linhagem: {lin.member.fullName}
                        </p>
                        <p className="text-slate-600">{lin.reason}</p>
                      </div>
                      {(canManageAll || lin.member.createdBy === currentUid) && (
                        <button
                          type="button"
                          disabled={fixingScenarioKey === k}
                          onClick={() => void handleFixLineageSuggestion(lin)}
                          className="px-2.5 py-1.5 rounded-lg bg-[#F4B400] text-[#0A2E6E] font-bold hover:bg-[#E0A300] shrink-0"
                        >
                          Aplicar linhagem
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Generational Breakdown & Completeness Snapshot */}
            {intelligence.generationStats.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5 pt-1 text-xs">
                {intelligence.generationStats.map((gs) => (
                  <div
                    key={gs.generation}
                    className="p-3 rounded-xl border border-slate-200 bg-slate-50/70 space-y-1"
                  >
                    <p className="font-bold text-[#0A2E6E]">{gs.label}</p>
                    <p className="text-slate-600 tabular-nums">
                      {gs.total} membros · {gs.alive} vivos · {gs.deceased} em memória ·{' '}
                      {gs.withPhotos} com foto · {gs.withBio} c/ biografia
                    </p>
                  </div>
                ))}
              </div>
            )}

            {intelligence.siblingGroups.length > 0 && (
              <div className="text-xs text-slate-600 pt-1">
                <strong className="text-[#0A2E6E]">Irmandades reconhecidas:</strong>{' '}
                {intelligence.siblingGroups
                  .slice(0, 4)
                  .map((sg) => `${sg.parentName} (${sg.members.length} irmãos)`)
                  .join(' · ')}
              </div>
            )}
            {intelligence.incompleteProfiles.length > 0 && (
              <div className="text-[11px] text-slate-500">
                Registos com dados por completar:{' '}
                <strong className="text-slate-700 tabular-nums">
                  {intelligence.incompleteProfiles.length}
                </strong>{' '}
                (ex.:{' '}
                {intelligence.incompleteProfiles
                  .slice(0, 3)
                  .map((p) => `${p.member.fullName}: falta ${p.missing[0]}`)
                  .join('; ')}
                ).
              </div>
            )}
          </div>

          {generationGroups.map((group) => {
            const gen = group.generation;
            const genMembers = group.members;
            const genLabel = group.label;

            const focusedKinshipMap = new Map(
              treeFocusId
                ? getKinshipRelationsForMember(treeFocusId, members, 4).map((r) => [
                    r.targetMember.id,
                    r,
                  ])
                : []
            );

            return (
              <div key={gen} className="space-y-3">
                <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                  <h3 className="text-sm font-bold text-[#0A2E6E]">{genLabel}</h3>
                  <span className="text-xs text-slate-500 tabular-nums">
                    {genMembers.length} {genMembers.length === 1 ? 'membro' : 'membros'}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {genMembers.map((m) => {
                    const directRel = getDirectFamilyRelations(m, members);
                    const focused = treeFocusId === m.id;
                    const relToFocused = focusedKinshipMap.get(m.id);

                    return (
                      <div
                        key={m.id}
                        onClick={() => setTreeFocusId(focused ? null : m.id)}
                        className={`cursor-pointer rounded-xl p-4 border transition-colors ${
                          focused
                            ? 'bg-blue-50 border-[#155EEF]'
                            : relToFocused
                            ? 'bg-amber-50/70 border-[#F4B400]'
                            : 'bg-white border-slate-200 hover:border-slate-300'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2.5">
                          <div className="flex items-center gap-3 min-w-0">
                            <div className="w-14 h-14 rounded-full bg-[#DCEEFF] text-[#0A2E6E] font-bold text-sm flex items-center justify-center overflow-hidden shrink-0 border-2 border-[#DCE6F5] shadow-xs">
                              {m.photoUrl ? (
                                <FamilyImage
                                  src={m.photoUrl}
                                  alt={m.fullName}
                                  className="w-full h-full object-cover"
                                />
                              ) : (
                                m.fullName.slice(0, 2).toUpperCase()
                              )}
                            </div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="font-mono text-xs text-[#155EEF] font-semibold">
                                  {m.memberCode}
                                </span>
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                    m.gender === 'F'
                                      ? 'bg-pink-50 text-pink-800 border border-pink-200'
                                      : 'bg-sky-50 text-sky-900 border border-sky-200'
                                  }`}
                                >
                                  {formatGenderLabel(m.gender)}
                                </span>
                              </div>
                              <h4 className="font-bold text-slate-900 text-sm truncate mt-0.5">
                                {m.fullName}
                              </h4>
                              <p className="text-[11px] text-slate-500">
                                {formatVitalBadgeShort(m.vitalStatus, m.gender)} ·{' '}
                                {m.residesInAngola ? 'Angola' : m.country}
                              </p>
                            </div>
                          </div>
                        </div>

                        {relToFocused && (
                          <div className="mt-2.5 px-2.5 py-1 rounded-md bg-white border border-[#F4B400]/60 text-xs font-bold text-[#0A2E6E]">
                            {relToFocused.relationLabel} · {relToFocused.degreeLabel}
                          </div>
                        )}

                        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-xs">
                          <span
                            className={`px-1.5 py-0.5 rounded font-semibold ${getLineageBadgeClasses(
                              m.lineageType
                            )}`}
                          >
                            {getLineageShortLabel(m.lineageType)}
                          </span>
                          <span className="text-slate-600">
                            Aldeia {m.originVillage} · {m.branchName}
                          </span>
                        </div>

                        <div className="mt-2.5 pt-2.5 border-t border-slate-100 space-y-1 text-[11px] text-slate-600">
                          <p>
                            <strong className="text-slate-800">Pais:</strong>{' '}
                            {directRel.parentsSummary}
                          </p>
                          {(directRel.linkedSpouses.length > 0 ||
                            directRel.externalSpouseNames.length > 0) && (
                            <p>
                              <strong className="text-slate-800">Cônjuge(s):</strong>{' '}
                              {directRel.spousesSummary}
                            </p>
                          )}
                          <p>
                            <strong className="text-slate-800">Irmãos/Irmãs:</strong>{' '}
                            {directRel.siblingsSummary}
                          </p>
                          <p>
                            <strong className="text-slate-800">Filhos/Filhas:</strong>{' '}
                            {directRel.childrenSummary}
                          </p>
                          <p>
                            <strong className="text-slate-800">Netos/Netas:</strong>{' '}
                            {directRel.grandchildrenSummary}
                          </p>
                        </div>

                        <div className="mt-3 flex items-center justify-between text-xs pt-2 border-t border-slate-100">
                          <span className="text-slate-500 tabular-nums">
                            {directRel.children.length}{' '}
                            {directRel.children.length === 1
                              ? directRel.children[0].relationLabel.toLowerCase()
                              : 'filhos/filhas'}
                            {directRel.grandchildren.length > 0
                              ? ` · ${directRel.grandchildren.length} ${
                                  directRel.grandchildren.length === 1
                                    ? directRel.grandchildren[0].relationLabel.toLowerCase()
                                    : 'netos/netas'
                                }`
                              : ''}
                          </span>
                          <div className="flex items-center gap-2">
                            {isCoreFamilyMember && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  prefillChildRegistration(m);
                                }}
                                className="font-semibold text-[#155EEF] hover:underline"
                              >
                                + Filho(a)
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void openMemberDetail(m);
                              }}
                              className="font-semibold text-slate-700 hover:text-[#0A2E6E]"
                            >
                              Ficha
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* MEMBER DETAIL DRAWER / MODAL */}
      {selectedMember && (
        <div className="fixed inset-0 z-50 flex items-center justify-end bg-slate-900/40">
          <div className="bg-white w-full max-w-lg h-full overflow-y-auto p-6 border-l border-slate-200 shadow-lg flex flex-col justify-between">
            <div className="space-y-5">
              <div className="flex items-start justify-between border-b border-slate-100 pb-4 gap-3">
                <div className="flex items-center gap-3.5 min-w-0">
                  <div className="w-16 h-16 rounded-full bg-[#DCEEFF] border-2 border-[#F4B400] text-[#0A2E6E] font-bold text-base flex items-center justify-center overflow-hidden shrink-0 shadow-xs">
                    {selectedMember.photoUrl ? (
                      <FamilyImage
                        src={selectedMember.photoUrl}
                        alt={selectedMember.fullName}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      selectedMember.fullName.slice(0, 2).toUpperCase()
                    )}
                  </div>
                  <div className="min-w-0">
                    <span className="font-mono text-xs font-bold text-[#155EEF]">
                      {selectedMember.memberCode} · {selectedMember.generation}ª Geração
                      {selectedMember.username ? ` · @${selectedMember.username}` : ''}
                    </span>
                    <h2 className="text-xl font-bold text-slate-900 mt-0.5 truncate">
                      {selectedMember.fullName}
                    </h2>
                    <div className="flex flex-wrap items-center gap-1.5 mt-1">
                      <span
                        className={`px-2 py-0.5 rounded text-[11px] font-bold ${getLineageBadgeClasses(
                          selectedMember.lineageType
                        )}`}
                      >
                        {getLineageShortLabel(selectedMember.lineageType)}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded text-[11px] font-bold ${
                          selectedMember.gender === 'F'
                            ? 'bg-pink-50 text-pink-800 border border-pink-200'
                            : 'bg-sky-50 text-sky-900 border border-sky-200'
                        }`}
                      >
                        {formatGenderLabel(selectedMember.gender)}
                      </span>
                      <span className="text-xs text-slate-500">
                        · Fam. {selectedMember.familyName || settings.familyName}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {canEditMemberProfile(selectedMember) && !editingMember && (
                    <button
                      type="button"
                      onClick={() => startEditMember(selectedMember)}
                      title="Editar ficha do membro"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#DCE6F5] bg-[#F2F6FC] text-xs font-semibold text-[#0A2E6E] hover:border-[#155EEF]"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                      <span>Editar</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setEditingMember(false);
                      setSelectedMember(null);
                    }}
                    aria-label="Fechar ficha"
                    className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 shrink-0"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>
              </div>

              {editingMember ? (
                <form onSubmit={handleSaveMemberEdit} className="space-y-3.5">
                  {editError && (
                    <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                      {editError}
                    </div>
                  )}

                  <div className="flex items-center gap-3 p-3 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5]">
                    <div className="w-12 h-12 rounded-full bg-white border border-[#155EEF] overflow-hidden flex items-center justify-center shrink-0">
                      {editPhotoPreview ? (
                        <FamilyImage
                          src={editPhotoPreview}
                          alt="Nova foto"
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <Camera className="w-5 h-5 text-[#155EEF]" />
                      )}
                    </div>
                    <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-xs font-semibold text-[#0A2E6E] hover:border-[#155EEF] cursor-pointer">
                      <Camera className="w-3.5 h-3.5" />
                      <span>Alterar Fotografia</span>
                      <input
                        type="file"
                        accept="image/jpeg,image/png,image/webp,image/gif"
                        className="hidden"
                        onChange={async (e) => {
                          const f = e.target.files?.[0];
                          if (!f) return;
                          if (f.size > MAX_IMAGE_UPLOAD_BYTES) {
                            setEditError('A fotografia excede 15 MB.');
                            return;
                          }
                          try {
                            const buffered = await cloneFileToMemory(f);
                            e.target.value = '';
                            setEditPhotoFile(buffered);
                            setEditPhotoPreview(URL.createObjectURL(buffered));
                          } catch (err) {
                            setEditError(
                              err instanceof Error ? err.message : 'Não foi possível ler a imagem.'
                            );
                          }
                        }}
                      />
                    </label>
                  </div>

                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Nome de Utilizador
                      </label>
                      <input
                        type="text"
                        value={editUsername}
                        onChange={(e) => setEditUsername(normalizeUsernameInput(e.target.value))}
                        maxLength={FIELD_LIMITS.username}
                        placeholder="Ex: manuel.kiala"
                        disabled={
                          !(
                            canManageAll ||
                            selectedMember.createdBy === currentUid ||
                            selectedMember.linkedUid === currentUid ||
                            currentUser?.linkedMemberId === selectedMember.id
                          )
                        }
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg font-mono disabled:bg-slate-100 disabled:text-slate-500"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Nome da Família
                      </label>
                      <FamilyNameAutocomplete
                        value={editFamilyName}
                        onChange={setEditFamilyName}
                        suggestions={familyNameSuggestions}
                        maxLength={FIELD_LIMITS.familyName}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white"
                      />
                    </div>
                    {/* Pai no Editar */}
                    <div className="col-span-2 p-3 rounded-xl bg-[#FAFCFF] border border-[#DCE6F5] space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <div className="w-8 h-8 rounded-full bg-white border border-[#155EEF]/40 overflow-hidden flex items-center justify-center">
                            {editFatherPhotoPreview ? (
                              <FamilyImage src={editFatherPhotoPreview} alt="Pai" className="w-full h-full object-cover" />
                            ) : (
                              <Camera className="w-3.5 h-3.5 text-[#155EEF]" />
                            )}
                          </div>
                          <span className="font-bold text-[#0A2E6E]">Pai</span>
                        </div>
                        <label className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white border border-slate-300 text-[11px] font-semibold text-[#0A2E6E] cursor-pointer">
                          <Camera className="w-3 h-3" />
                          <span>{editFatherPhotoPreview ? 'Alterar Foto' : 'Foto do Pai'}</span>
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp,image/gif"
                            className="hidden"
                            onChange={async (e) => {
                              const f = e.target.files?.[0];
                              if (!f) return;
                              try {
                                const buf = await cloneFileToMemory(f);
                                e.target.value = '';
                                setEditFatherPhotoFile(buf);
                                setEditFatherPhotoPreview(URL.createObjectURL(buf));
                              } catch {
                                setEditError('Não foi possível ler a imagem.');
                              }
                            }}
                          />
                        </label>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <SmartSuggestInput<PersonSuggestItem>
                          value={editFatherName}
                          onChange={(val) => {
                            setEditFatherName(val);
                            setEditFatherId('');
                          }}
                          options={fatherPersonOptions.filter(
                            (o) => !o.data?.member || o.data.member.id !== selectedMember.id
                          )}
                          onSelectOption={(opt) => {
                            const d = opt.data;
                            setEditFatherId(d?.member?.id || '');
                            setEditFatherName(opt.value);
                            if (d?.familyName) setEditFatherFamilyName(d.familyName);
                            if (d?.originVillage) setEditFatherVillage(d.originVillage);
                            if (d?.country) setEditFatherCountry(d.country);
                            if (d?.provinceOrCity) setEditFatherProvince(d.provinceOrCity);
                            if (d?.municipality) setEditFatherMunicipality(d.municipality);
                            if (d?.photoUrl) setEditFatherPhotoPreview(d.photoUrl);
                          }}
                          headerLabel="Pais / familiares já registados"
                          placeholder="Nome do pai"
                          maxLength={FIELD_LIMITS.fullName}
                          inputClassName="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg"
                        />
                        <FamilyNameAutocomplete
                          value={editFatherFamilyName}
                          onChange={setEditFatherFamilyName}
                          suggestions={familyNameSuggestions}
                          placeholder="Família do pai"
                          maxLength={FIELD_LIMITS.familyName}
                          className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg"
                        />
                        <SmartSuggestInput
                          value={editFatherVillage}
                          onChange={setEditFatherVillage}
                          options={villageSuggestOptions}
                          headerLabel="Aldeias já cadastradas"
                          placeholder="Aldeia do pai"
                          maxLength={FIELD_LIMITS.originVillage}
                          inputClassName="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg"
                        />
                      </div>
                      <LocationCascadeSelect
                        compact
                        country={editFatherCountry}
                        province={editFatherProvince}
                        municipality={editFatherMunicipality}
                        onCountryChange={setEditFatherCountry}
                        onProvinceChange={setEditFatherProvince}
                        onMunicipalityChange={setEditFatherMunicipality}
                        labels={{
                          country: 'País do Pai',
                          province: 'Província do Pai',
                          municipality: 'Município do Pai',
                        }}
                      />
                    </div>

                    {/* Mãe no Editar */}
                    <div className="col-span-2 p-3 rounded-xl bg-[#FAFCFF] border border-[#DCE6F5] space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <div className="w-8 h-8 rounded-full bg-white border border-[#155EEF]/40 overflow-hidden flex items-center justify-center">
                            {editMotherPhotoPreview ? (
                              <FamilyImage src={editMotherPhotoPreview} alt="Mãe" className="w-full h-full object-cover" />
                            ) : (
                              <Camera className="w-3.5 h-3.5 text-[#155EEF]" />
                            )}
                          </div>
                          <span className="font-bold text-[#0A2E6E]">Mãe</span>
                        </div>
                        <label className="inline-flex items-center gap-1 px-2 py-1 rounded bg-white border border-slate-300 text-[11px] font-semibold text-[#0A2E6E] cursor-pointer">
                          <Camera className="w-3 h-3" />
                          <span>{editMotherPhotoPreview ? 'Alterar Foto' : 'Foto da Mãe'}</span>
                          <input
                            type="file"
                            accept="image/jpeg,image/png,image/webp,image/gif"
                            className="hidden"
                            onChange={async (e) => {
                              const f = e.target.files?.[0];
                              if (!f) return;
                              try {
                                const buf = await cloneFileToMemory(f);
                                e.target.value = '';
                                setEditMotherPhotoFile(buf);
                                setEditMotherPhotoPreview(URL.createObjectURL(buf));
                              } catch {
                                setEditError('Não foi possível ler a imagem.');
                              }
                            }}
                          />
                        </label>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                        <SmartSuggestInput<PersonSuggestItem>
                          value={editMotherName}
                          onChange={(val) => {
                            setEditMotherName(val);
                            setEditMotherId('');
                          }}
                          options={motherPersonOptions.filter(
                            (o) => !o.data?.member || o.data.member.id !== selectedMember.id
                          )}
                          onSelectOption={(opt) => {
                            const d = opt.data;
                            setEditMotherId(d?.member?.id || '');
                            setEditMotherName(opt.value);
                            if (d?.familyName) setEditMotherFamilyName(d.familyName);
                            if (d?.originVillage) setEditMotherVillage(d.originVillage);
                            if (d?.country) setEditMotherCountry(d.country);
                            if (d?.provinceOrCity) setEditMotherProvince(d.provinceOrCity);
                            if (d?.municipality) setEditMotherMunicipality(d.municipality);
                            if (d?.photoUrl) setEditMotherPhotoPreview(d.photoUrl);
                          }}
                          headerLabel="Mães / familiares já registadas"
                          placeholder="Nome da mãe"
                          maxLength={FIELD_LIMITS.fullName}
                          inputClassName="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg"
                        />
                        <FamilyNameAutocomplete
                          value={editMotherFamilyName}
                          onChange={setEditMotherFamilyName}
                          suggestions={familyNameSuggestions}
                          placeholder="Família da mãe"
                          maxLength={FIELD_LIMITS.familyName}
                          className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg"
                        />
                        <SmartSuggestInput
                          value={editMotherVillage}
                          onChange={setEditMotherVillage}
                          options={villageSuggestOptions}
                          headerLabel="Aldeias já cadastradas"
                          placeholder="Aldeia da mãe"
                          maxLength={FIELD_LIMITS.originVillage}
                          inputClassName="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg"
                        />
                      </div>
                      <LocationCascadeSelect
                        compact
                        country={editMotherCountry}
                        province={editMotherProvince}
                        municipality={editMotherMunicipality}
                        onCountryChange={setEditMotherCountry}
                        onProvinceChange={setEditMotherProvince}
                        onMunicipalityChange={setEditMotherMunicipality}
                        labels={{
                          country: 'País da Mãe',
                          province: 'Província da Mãe',
                          municipality: 'Município da Mãe',
                        }}
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Estado Vital
                      </label>
                      <select
                        value={editVitalStatus}
                        onChange={(e) => setEditVitalStatus(e.target.value as VitalStatus)}
                        disabled={!(canManageAll || selectedMember.createdBy === currentUid)}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white disabled:bg-slate-100 disabled:text-slate-500"
                      >
                        <option value="alive">Vivo</option>
                        <option value="deceased">Em Memória</option>
                      </select>
                    </div>
                    {editVitalStatus === 'deceased' && (
                      <>
                        <div>
                          <label className="block font-semibold text-slate-700 mb-1">
                            Data do Falecimento
                          </label>
                          <input
                            type="date"
                            value={editDeathDate}
                            onChange={(e) => setEditDeathDate(e.target.value)}
                            className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                          />
                        </div>
                        <div>
                          <label className="block font-semibold text-slate-700 mb-1">
                            Local do Falecimento
                          </label>
                          <input
                            type="text"
                            value={editDeathPlace}
                            onChange={(e) => setEditDeathPlace(e.target.value)}
                            maxLength={120}
                            className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                          />
                        </div>
                      </>
                    )}
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Residência
                      </label>
                      <select
                        value={editResidesInAngola ? 'angola' : 'diaspora'}
                        onChange={(e) => {
                          const inAng = e.target.value === 'angola';
                          setEditResidesInAngola(inAng);
                          if (inAng) setEditCountry('Angola');
                        }}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="angola">Em Angola</option>
                        <option value="diaspora">Diáspora</option>
                      </select>
                    </div>
                    <div className="col-span-2">
                      <LocationCascadeSelect
                        compact
                        country={editResidesInAngola ? 'Angola' : editCountry}
                        province={editProvinceOrCity}
                        municipality={editMunicipality}
                        lockCountry={editResidesInAngola}
                        onCountryChange={setEditCountry}
                        onProvinceChange={setEditProvinceOrCity}
                        onMunicipalityChange={setEditMunicipality}
                        labels={{
                          country: 'País',
                          province: 'Província / Cidade',
                          municipality: 'Município',
                        }}
                      />
                    </div>
                    <div className="col-span-2">
                      <label className="block font-semibold text-slate-700 mb-1">Profissão</label>
                      <input
                        type="text"
                        value={editOccupation}
                        onChange={(e) => setEditOccupation(e.target.value)}
                        maxLength={FIELD_LIMITS.occupation}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div className="col-span-2">
                      <label className="block font-semibold text-slate-700 mb-1">
                        Biografia (Campo Único · Fatiamento @data)
                      </label>
                      <MentionTextarea
                        rows={4}
                        value={editBiography}
                        onValueChange={setEditBiography}
                        members={members}
                        directory={directory}
                        maxLength={FIELD_LIMITS.biography}
                        placeholder="Biografia completa (use @1980 ou @12/04/2001 para fatiar cronologicamente e @nome para identificar familiares)..."
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                      />
                      <ChronologicalMarkerBar
                        onInsertMarker={(marker) =>
                          setEditBiography((prev) => `${prev ? `${prev.trimEnd()}\n\n` : ''}${marker}`)
                        }
                      />
                    </div>
                    <div className="col-span-2">
                      <label className="block font-semibold text-slate-700 mb-1">
                        Autobiografia (Campo Único · Fatiamento @data)
                      </label>
                      <MentionTextarea
                        rows={4}
                        value={editAutobiography}
                        onValueChange={setEditAutobiography}
                        members={members}
                        directory={directory}
                        maxLength={FIELD_LIMITS.autobiography}
                        placeholder="Autobiografia completa (use @1995 ou @12/04/2001 para ordenar datas e @nome para identificar familiares)..."
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                      />
                      <ChronologicalMarkerBar
                        onInsertMarker={(marker) =>
                          setEditAutobiography((prev) => `${prev ? `${prev.trimEnd()}\n\n` : ''}${marker}`)
                        }
                      />
                    </div>
                    <div className="col-span-2 space-y-2 p-2.5 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5]">
                      <label className="block font-bold text-[#0A2E6E]">
                        Cônjuge(s) Associados
                      </label>
                      <div className="flex gap-1.5 items-start">
                        <div className="flex-1">
                          <SmartSuggestInput<PersonSuggestItem>
                            value={editSpouseSearch}
                            onChange={setEditSpouseSearch}
                            options={allRegisteredPersonOptions.filter(
                              (o) =>
                                !o.data?.member ||
                                (o.data.member.id !== selectedMember.id &&
                                  !editSpouseIds.includes(o.data.member.id))
                            )}
                            onSelectOption={(opt) => {
                              if (opt.data?.member) {
                                const mem = opt.data.member;
                                setEditSpouseIds((prev) =>
                                  prev.length < 10 && !prev.includes(mem.id)
                                    ? [...prev, mem.id]
                                    : prev
                                );
                              } else {
                                const clean = sanitizeField(opt.value, 140);
                                if (clean && !editSpouseNames.includes(clean)) {
                                  setEditSpouseNames((prev) =>
                                    prev.length < 10 ? [...prev, clean] : prev
                                  );
                                }
                              }
                              setEditSpouseSearch('');
                            }}
                            headerLabel="Pessoas registadas para associar"
                            placeholder="Pesquisar ou escrever nome de cônjuge..."
                            inputClassName="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded-lg text-xs"
                          />
                        </div>
                        {editSpouseSearch.trim().length >= 2 && (
                          <button
                            type="button"
                            onClick={() => {
                              const clean = sanitizeField(editSpouseSearch, 140);
                              if (clean && !editSpouseNames.includes(clean)) {
                                setEditSpouseNames((prev) =>
                                  prev.length < 10 ? [...prev, clean] : prev
                                );
                              }
                              setEditSpouseSearch('');
                            }}
                            className="px-2.5 py-1.5 rounded-lg bg-[#0A2E6E] text-white text-[11px] font-bold"
                          >
                            + Externo
                          </button>
                        )}
                      </div>
                      {(editSpouseIds.length > 0 || editSpouseNames.length > 0) && (
                        <div className="flex flex-wrap gap-1.5">
                          {editSpouseIds.map((sid) => {
                            const sp = membersById.get(sid);
                            if (!sp) return null;
                            return (
                              <span
                                key={sid}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-emerald-300 text-[11px] font-semibold text-emerald-900"
                              >
                                <span>{sp.fullName}</span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setEditSpouseIds((prev) => prev.filter((x) => x !== sid))
                                  }
                                  className="text-slate-400 hover:text-red-600"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </span>
                            );
                          })}
                          {editSpouseNames.map((sname) => (
                            <span
                              key={sname}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-blue-200 text-[11px] font-semibold text-[#0A2E6E]"
                            >
                              <span>{sname}</span>
                              <button
                                type="button"
                                onClick={() =>
                                  setEditSpouseNames((prev) => prev.filter((x) => x !== sname))
                                }
                                className="text-slate-400 hover:text-red-600"
                              >
                                <X className="w-3 h-3" />
                              </button>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="col-span-2 space-y-2 p-2.5 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5]">
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-[#0A2E6E]">Campos Personalizados</span>
                        <button
                          type="button"
                          disabled={editCustomFields.length >= 25}
                          onClick={() =>
                            setEditCustomFields((prev) => [
                              ...prev,
                              {
                                id: `cf_${Date.now()}_${prev.length}`,
                                label: '',
                                fieldType: 'text',
                                value: '',
                              },
                            ])
                          }
                          className="px-2 py-1 rounded bg-[#0A2E6E] text-white text-[11px] font-bold"
                        >
                          + Campo
                        </button>
                      </div>
                      {editCustomFields.map((cf, idx) => (
                        <div key={cf.id} className="grid grid-cols-12 gap-1.5 items-center">
                          <input
                            type="text"
                            value={cf.label}
                            onChange={(e) =>
                              setEditCustomFields((prev) =>
                                prev.map((it, i) => (i === idx ? { ...it, label: e.target.value } : it))
                              )
                            }
                            maxLength={FIELD_LIMITS.customFieldLabel}
                            placeholder="Campo"
                            className="col-span-4 px-2 py-1 text-[11px] bg-white border border-slate-300 rounded"
                          />
                          <select
                            value={cf.fieldType}
                            onChange={(e) =>
                              setEditCustomFields((prev) =>
                                prev.map((it, i) =>
                                  i === idx
                                    ? { ...it, fieldType: e.target.value as CustomFieldType }
                                    : it
                                )
                              )
                            }
                            className="col-span-3 px-1.5 py-1 text-[11px] bg-white border border-slate-300 rounded"
                          >
                            <option value="text">Texto</option>
                            <option value="number">Número</option>
                            <option value="date">Data</option>
                            <option value="url">URL</option>
                          </select>
                          <input
                            type={
                              cf.fieldType === 'number'
                                ? 'number'
                                : cf.fieldType === 'date'
                                ? 'date'
                                : 'text'
                            }
                            value={cf.value}
                            onChange={(e) =>
                              setEditCustomFields((prev) =>
                                prev.map((it, i) => (i === idx ? { ...it, value: e.target.value } : it))
                              )
                            }
                            maxLength={FIELD_LIMITS.customFieldValue}
                            placeholder="Valor"
                            className="col-span-4 px-2 py-1 text-[11px] bg-white border border-slate-300 rounded"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setEditCustomFields((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="col-span-1 text-slate-400 hover:text-red-600"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center justify-end gap-2 pt-2">
                    <button
                      type="button"
                      onClick={() => setEditingMember(false)}
                      className="px-3.5 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Cancelar
                    </button>
                    <button
                      type="submit"
                      disabled={savingEdit}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-bold hover:bg-[#0A2E6E] disabled:opacity-60"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>{savingEdit ? 'A guardar...' : 'Guardar Ficha'}</span>
                    </button>
                  </div>
                </form>
              ) : (
                <>
                  <dl className="grid grid-cols-2 gap-3 text-sm">
                    <div className="p-3 rounded-lg bg-slate-50">
                      <dt className="text-xs text-slate-500">Nascimento</dt>
                      <dd className="font-semibold text-slate-900 font-mono tabular-nums">
                        {selectedMember.birthDate}
                      </dd>
                    </div>
                    <div className="p-3 rounded-lg bg-slate-50">
                      <dt className="text-xs text-slate-500">Estado, Género & Acesso</dt>
                      <dd className="font-semibold text-slate-900">
                        {formatVitalStatusLabel(selectedMember.vitalStatus, selectedMember.gender)} ·{' '}
                        {formatGenderLabel(selectedMember.gender)}
                        {selectedMember.deathDate && (
                          <span className="block text-[11px] text-slate-600 font-normal tabular-nums">
                            Falecimento: {selectedMember.deathDate}
                            {selectedMember.deathPlace ? ` (${selectedMember.deathPlace})` : ''}
                          </span>
                        )}
                        {selectedMember.platformAccessStatus &&
                          selectedMember.platformAccessStatus !== 'active_user' && (
                            <span className="block text-[11px] text-amber-700 font-normal">
                              {ACCESS_STATUS_LABELS[selectedMember.platformAccessStatus]}
                            </span>
                          )}
                      </dd>
                    </div>
                    <div className="p-3 rounded-lg bg-slate-50">
                      <dt className="text-xs text-slate-500">Localização</dt>
                      <dd className="font-semibold text-slate-900">
                        {[
                          selectedMember.municipality,
                          selectedMember.provinceOrCity,
                          selectedMember.country,
                        ]
                          .filter(Boolean)
                          .join(', ')}
                      </dd>
                    </div>
                    <div className="p-3 rounded-lg bg-slate-50">
                      <dt className="text-xs text-slate-500">Aldeia de Origem</dt>
                      <dd className="font-semibold text-slate-900">
                        {selectedMember.originVillage}
                      </dd>
                    </div>
                  </dl>

                  {selectedMember.biography && (
                    <div>
                      <h3 className="text-xs font-bold text-slate-700 mb-1.5">Biografia</h3>
                      <ChronologicalTextView
                        text={selectedMember.biography}
                        fallbackDateLabel={selectedMember.birthDate}
                      />
                    </div>
                  )}

                  {selectedMember.autobiography && (
                    <div className="p-3 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5]">
                      <h3 className="text-xs font-bold text-[#0A2E6E] mb-1.5">Autobiografia</h3>
                      <ChronologicalTextView
                        text={selectedMember.autobiography}
                        fallbackDateLabel={selectedMember.birthDate}
                        compact
                      />
                    </div>
                  )}

                  {selectedMember.customFields && selectedMember.customFields.length > 0 && (
                    <div className="space-y-1.5">
                      <h3 className="text-xs font-bold text-[#0A2E6E]">
                        Campos Personalizados
                      </h3>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                        {selectedMember.customFields.map((cf) => (
                          <div key={cf.id} className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                            <span className="text-[11px] text-slate-500 block">{cf.label}</span>
                            {cf.fieldType === 'url' && isSafeHttpUrl(cf.value) ? (
                              <a
                                href={cf.value}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="font-semibold text-[#155EEF] underline break-all"
                              >
                                {cf.value}
                              </a>
                            ) : (
                              <span className="font-semibold text-slate-900">{cf.value || '—'}</span>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Genealogy, Multi-Spouses, Siblings, Children & Grandchildren */}
                  {(() => {
                    const directRel = getDirectFamilyRelations(selectedMember, members);
                    const renderRelChip = (
                      entry: { member: FamilyMember; relationLabel: string },
                      extra?: string
                    ) => (
                      <button
                        key={entry.member.id}
                        type="button"
                        onClick={() => void openMemberDetail(entry.member)}
                        className="inline-flex items-center gap-2 px-2.5 py-1.5 rounded-lg bg-slate-50 border border-slate-200 text-left hover:border-[#155EEF] transition-colors"
                      >
                        <div className="w-7 h-7 rounded-full bg-[#DCEEFF] border border-[#DCE6F5] overflow-hidden flex items-center justify-center text-[10px] font-bold text-[#0A2E6E] shrink-0">
                          {entry.member.photoUrl ? (
                            <FamilyImage
                              src={entry.member.photoUrl}
                              alt={entry.member.fullName}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            entry.member.fullName.slice(0, 2).toUpperCase()
                          )}
                        </div>
                        <div className="min-w-0">
                          <span className="font-semibold text-[#0A2E6E] block truncate">
                            {entry.member.fullName}
                          </span>
                          <span className="text-[10px] text-slate-500 block">
                            {entry.relationLabel}
                            {extra ? ` · ${extra}` : ''}
                          </span>
                        </div>
                      </button>
                    );

                    return (
                      <div className="border-t border-slate-100 pt-4 space-y-2.5 text-xs">
                        <h3 className="text-xs font-bold text-[#0A2E6E]">
                          Pais, Cônjuge(s), Irmãos/Irmãs, Filhos/Filhas & Netos/Netas
                        </h3>
                        <div className="flex items-center gap-2.5 text-slate-700">
                          {(selectedMember.fatherPhotoUrl || directRel.father?.photoUrl) && (
                            <FamilyImage
                              src={
                                selectedMember.fatherPhotoUrl ||
                                directRel.father?.photoUrl ||
                                ''
                              }
                              alt="Pai"
                              className="w-9 h-9 rounded-full object-cover border border-[#DCE6F5] shrink-0"
                            />
                          )}
                          <p className="min-w-0">
                            <span className="text-slate-500">Pai:</span>{' '}
                            <strong className="text-slate-800">
                              {directRel.fatherDisplayName || 'Não associado'}
                            </strong>
                            {selectedMember.fatherFamilyName
                              ? ` · Fam. ${selectedMember.fatherFamilyName}`
                              : ''}
                            {selectedMember.fatherVillage
                              ? ` · Aldeia ${selectedMember.fatherVillage}`
                              : ''}
                            {[
                              selectedMember.fatherMunicipality,
                              selectedMember.fatherProvince,
                              selectedMember.fatherCountry,
                            ]
                              .filter(Boolean)
                              .length > 0
                              ? ` · ${[
                                  selectedMember.fatherMunicipality,
                                  selectedMember.fatherProvince,
                                  selectedMember.fatherCountry,
                                ]
                                  .filter(Boolean)
                                  .join(', ')}`
                              : ''}
                          </p>
                        </div>
                        <div className="flex items-center gap-2.5 text-slate-700">
                          {(selectedMember.motherPhotoUrl || directRel.mother?.photoUrl) && (
                            <FamilyImage
                              src={
                                selectedMember.motherPhotoUrl ||
                                directRel.mother?.photoUrl ||
                                ''
                              }
                              alt="Mãe"
                              className="w-9 h-9 rounded-full object-cover border border-[#DCE6F5] shrink-0"
                            />
                          )}
                          <p className="min-w-0">
                            <span className="text-slate-500">Mãe:</span>{' '}
                            <strong className="text-slate-800">
                              {directRel.motherDisplayName || 'Não associada'}
                            </strong>
                            {selectedMember.motherFamilyName
                              ? ` · Fam. ${selectedMember.motherFamilyName}`
                              : ''}
                            {selectedMember.motherVillage
                              ? ` · Aldeia ${selectedMember.motherVillage}`
                              : ''}
                            {[
                              selectedMember.motherMunicipality,
                              selectedMember.motherProvince,
                              selectedMember.motherCountry,
                            ]
                              .filter(Boolean)
                              .length > 0
                              ? ` · ${[
                                  selectedMember.motherMunicipality,
                                  selectedMember.motherProvince,
                                  selectedMember.motherCountry,
                                ]
                                  .filter(Boolean)
                                  .join(', ')}`
                              : ''}
                          </p>
                        </div>
                        <p className="text-slate-700">
                          <span className="text-slate-500">Cônjuge(s):</span>{' '}
                          {directRel.spousesSummary}
                        </p>

                        <div className="text-slate-700 space-y-1.5">
                          <span className="text-slate-500 block font-semibold">
                            Irmãos / Irmãs ({directRel.siblings.length}):
                          </span>
                          {directRel.siblings.length === 0 ? (
                            <span className="text-slate-500">Sem irmãos/irmãs registados</span>
                          ) : (
                            <div className="flex flex-wrap gap-1.5">
                              {directRel.siblings.map((sib) => renderRelChip(sib))}
                            </div>
                          )}
                        </div>

                        <div className="text-slate-700 space-y-1.5">
                          <span className="text-slate-500 block font-semibold">
                            Filhos / Filhas ({directRel.children.length}):
                          </span>
                          {directRel.children.length === 0 ? (
                            <span className="text-slate-500">Sem filhos/filhas associados</span>
                          ) : (
                            <div className="flex flex-wrap gap-1.5">
                              {directRel.children.map((ch) => {
                                const child = ch.member;
                                const otherParentName =
                                  child.fatherId === selectedMember.id
                                    ? (child.motherId && membersById.get(child.motherId)?.fullName) ||
                                      child.motherName
                                    : (child.fatherId && membersById.get(child.fatherId)?.fullName) ||
                                      child.fatherName;
                                return renderRelChip(
                                  ch,
                                  otherParentName ? `c/ ${otherParentName}` : undefined
                                );
                              })}
                            </div>
                          )}
                        </div>

                        <div className="text-slate-700 space-y-1.5">
                          <span className="text-slate-500 block font-semibold">
                            Netos / Netas ({directRel.grandchildren.length}):
                          </span>
                          {directRel.grandchildren.length === 0 ? (
                            <span className="text-slate-500">Sem netos/netas registados</span>
                          ) : (
                            <div className="flex flex-wrap gap-1.5">
                              {directRel.grandchildren.map((gc) => renderRelChip(gc))}
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })()}

                    {selectedMemberKinship.length > 0 && (
                      <div className="pt-2 space-y-1.5">
                        <p className="text-[11px] font-bold text-[#155EEF]">
                          Graus de Parentesco Identificados ({selectedMemberKinship.length}):
                        </p>
                        <div className="max-h-36 overflow-y-auto space-y-1">
                          {selectedMemberKinship.map((rel) => (
                            <div
                              key={rel.targetMember.id}
                              className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-[#F2F6FC] text-[11px]"
                            >
                              <span className="font-semibold text-[#0A2E6E] truncate">
                                {rel.targetMember.fullName} ({rel.relationLabel})
                              </span>
                              <span className="font-bold text-[#155EEF] whitespace-nowrap ml-2">
                                {rel.degreeLabel}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Persisted Kinship Assertions in Drawer */}
                    {(() => {
                      const persisted = kinshipAssertions.filter(
                        (k) =>
                          k.fromMemberId === selectedMember.id ||
                          k.toMemberId === selectedMember.id
                      );
                      return (
                        <div className="pt-2 space-y-1.5">
                          {persisted.length > 0 && (
                            <div className="space-y-1">
                              <p className="text-[11px] font-bold text-[#0A2E6E]">
                                Identificações Manuais Gravadas ({persisted.length}):
                              </p>
                              {persisted.map((k) => {
                                const isFrom = k.fromMemberId === selectedMember.id;
                                const otherName = isFrom ? k.toMemberName : k.fromMemberName;
                                const rel = isFrom
                                  ? k.relationLabel
                                  : k.reverseRelationLabel || k.relationLabel;
                                return (
                                  <div
                                    key={k.id}
                                    className="flex items-center justify-between px-2.5 py-1.5 rounded-lg bg-amber-50 border border-amber-200 text-[11px]"
                                  >
                                    <span className="font-semibold text-[#0A2E6E]">
                                      {otherName} — {rel}
                                    </span>
                                    {(isElderOrAdmin || k.createdByUid === currentUid) && (
                                      <button
                                        type="button"
                                        onClick={() => void handleDeleteKinshipAssertion(k)}
                                        className="text-slate-400 hover:text-red-600"
                                      >
                                        <Trash2 className="w-3 h-3" />
                                      </button>
                                    )}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    })()}

                  {/* Personal Documents inside Member Drawer */}
                  {(() => {
                    const mDocs = memberDocuments
                      .filter(
                        (d) =>
                          d.targetMemberId === selectedMember.id ||
                          (selectedMember.linkedUid &&
                            d.scope === 'self' &&
                            d.uploadedByUid === selectedMember.linkedUid)
                      )
                      .sort((a, b) => a.docDate.localeCompare(b.docDate));
                    if (mDocs.length === 0) return null;
                    return (
                      <div className="border-t border-slate-100 pt-4 space-y-2 text-xs">
                        <h3 className="text-xs font-bold text-[#0A2E6E]">
                          Documentos Associados ({mDocs.length})
                        </h3>
                        <div className="space-y-1.5">
                          {mDocs.map((d) => (
                            <div
                              key={d.id}
                              className="p-2.5 rounded-lg bg-slate-50 border border-slate-200 flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <p className="font-semibold text-[#0A2E6E] truncate">{d.title}</p>
                                <p className="text-[11px] text-slate-500">
                                  {d.category} · {d.docDate}
                                </p>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() =>
                                    void openOrDownloadFamilyMedia(
                                      d.fileUrl,
                                      `${d.title}.${d.fileType === 'pdf' ? 'pdf' : 'jpg'}`,
                                      'open'
                                    ).catch(() => undefined)
                                  }
                                  className="px-2 py-1 rounded border border-slate-300 text-[11px] font-semibold"
                                >
                                  Abrir
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void openOrDownloadFamilyMedia(
                                      d.fileUrl,
                                      `${d.title}.${d.fileType === 'pdf' ? 'pdf' : 'jpg'}`,
                                      'download'
                                    ).catch(() => undefined)
                                  }
                                  className="px-2 py-1 rounded bg-[#155EEF] text-white text-[11px] font-semibold"
                                >
                                  Baixar
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })()}

                  {/* Isolated PII Contact Block */}
                  <div className="border-t border-slate-100 pt-4">
                    <h3 className="text-xs font-bold text-[#0A2E6E] mb-2">
                      Contactos & Identificação (Acesso Restrito)
                    </h3>
                    {loadingContact ? (
                      <p className="text-xs text-slate-500">A carregar dados privados...</p>
                    ) : selectedContact ? (
                      <div className="p-3 rounded-lg bg-slate-50 text-xs space-y-1 text-slate-700">
                        <p>
                          <strong>Documento:</strong> {selectedContact.documentType}{' '}
                          {selectedContact.documentNumber || '—'}
                        </p>
                        <p>
                          <strong>Telefone:</strong> {selectedContact.phone || '—'}
                        </p>
                        <p>
                          <strong>E-mail:</strong> {selectedContact.email || '—'}
                        </p>
                        <p>
                          <strong>Morada:</strong> {selectedContact.address || '—'}
                        </p>
                      </div>
                    ) : (
                      <p className="text-xs text-slate-500">
                        Dados privados visíveis apenas para Administração, Secretariado ou o autor do registo.
                      </p>
                    )}
                  </div>

                  {(viewerCanSeeFamilyTreasury || isOwnMemberRecord(selectedMember)) &&
                    (contributions.length > 0 || loans.length > 0) && (
                      <div className="pt-2">
                        <MemberTreasuryWaveCard
                          target={{
                            memberId: selectedMember.id,
                            linkedUid: selectedMember.linkedUid,
                            displayName: selectedMember.fullName,
                          }}
                          contributions={contributions}
                          loans={loans}
                          events={events}
                          attendancesByEvent={cachedAttendancesByEvent}
                          allMembers={members}
                          compact
                        />
                      </div>
                    )}
                </>
              )}
            </div>

            <div className="pt-5 mt-6 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => openIdentificationsForMember(selectedMember)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#F2F6FC] border border-[#DCE6F5] text-xs font-bold text-[#0A2E6E] hover:bg-blue-50"
                >
                  <AtSign className="w-3.5 h-3.5 text-[#155EEF]" />
                  <span>Ver Onde É Identificado</span>
                </button>
                <button
                  type="button"
                  onClick={() =>
                    canDownloadProtectedFiles || isOwnMemberRecord(selectedMember)
                      ? setPdfPreviewPayload({
                          kind: 'member',
                          member: selectedMember,
                          allMembers: members,
                          contact: selectedContact,
                          settings,
                          events,
                          posts,
                          stories,
                          memberDocuments,
                          kinshipAssertions,
                          contributions: viewerCanSeeFamilyTreasury || isOwnMemberRecord(selectedMember) ? contributions : [],
                          expenses: viewerCanSeeFamilyTreasury ? expenses : [],
                          loans: viewerCanSeeFamilyTreasury || isOwnMemberRecord(selectedMember) ? loans : [],
                          enterprises,
                        })
                      : onRequestFileAccess()
                  }
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold ${
                    canDownloadProtectedFiles || isOwnMemberRecord(selectedMember)
                      ? 'bg-[#155EEF] text-white hover:bg-[#0A2E6E]'
                      : 'bg-slate-100 text-[#0A2E6E] border border-[#DCE6F5] hover:bg-blue-50'
                  }`}
                >
                  {canDownloadProtectedFiles || isOwnMemberRecord(selectedMember) ? (
                    <Download className="w-3.5 h-3.5" />
                  ) : (
                    <Lock className="w-3.5 h-3.5 text-[#F4B400]" />
                  )}
                  <span>
                    {isOwnMemberRecord(selectedMember)
                      ? 'Baixar Minha História (PDF)'
                      : canDownloadProtectedFiles
                      ? 'Ficha em PDF'
                      : 'Solicitar Liberação PDF'}
                  </span>
                </button>
                {isCoreFamilyMember && (
                  <button
                    type="button"
                    onClick={() => prefillChildRegistration(selectedMember)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>+ Filho(a)</span>
                  </button>
                )}
                {isCoreFamilyMember && selectedMember.vitalStatus === 'alive' && (
                  <button
                    type="button"
                    onClick={() => {
                      setDeathReportError(null);
                      setReportDeathPlace(selectedMember.provinceOrCity || selectedMember.originVillage || '');
                      setReportingDeathMember(selectedMember);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-amber-300 bg-amber-50 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                  >
                    <Flower2 className="w-3.5 h-3.5 text-[#0A2E6E]" />
                    <span>Comunicar Falecimento</span>
                  </button>
                )}
                {isElderOrAdmin && (
                  <button
                    type="button"
                    onClick={async () => {
                      const nextVal = selectedMember.approvedForOfficialDoc === false;
                      const isOnline =
                        (typeof navigator === 'undefined' || navigator.onLine) &&
                        Boolean(auth.currentUser);
                      if (!isOnline) {
                        enqueueOfflineReplay({
                          label: `Documento oficial (${selectedMember.fullName})`,
                          collectionName: 'members',
                          docId: selectedMember.id,
                          opType: 'update',
                          payload: { approvedForOfficialDoc: nextVal },
                          timestampFields: ['updatedAt'],
                        });
                      } else {
                        await fastCommit(
                          `Documento oficial (${selectedMember.fullName})`,
                          `members/${selectedMember.id}`,
                          updateDoc(doc(db, 'members', selectedMember.id), {
                            approvedForOfficialDoc: nextVal,
                            updatedAt: serverTimestamp(),
                          })
                        );
                      }
                      applyOptimisticCollectionCache<FamilyMember>('members', (prev) =>
                        prev.map((m) =>
                          m.id === selectedMember.id
                            ? { ...m, approvedForOfficialDoc: nextVal }
                            : m
                        )
                      );
                      setSelectedMember({
                        ...selectedMember,
                        approvedForOfficialDoc: nextVal,
                      });
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-[#DCE6F5] text-xs font-semibold text-[#0A2E6E] hover:bg-blue-50"
                  >
                    <Award className="w-3.5 h-3.5 text-[#F4B400]" />
                    <span>
                      {selectedMember.approvedForOfficialDoc === false
                        ? 'Aprovar p/ Doc. Oficial'
                        : 'No Doc. Oficial'}
                    </span>
                  </button>
                )}
              </div>

              {canManageAll && (
                <button
                  type="button"
                  onClick={() => void handleDeleteMember(selectedMember)}
                  className="inline-flex items-center gap-1 px-3 py-2 rounded-lg text-xs font-semibold text-red-700 hover:bg-red-50"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Remover</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* DEATH REPORT MODAL */}
      {reportingDeathMember && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/50 p-4">
          <div className="bg-white rounded-2xl border border-[#DCE6F5] shadow-xl max-w-md w-full p-6 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-full bg-amber-50 border border-amber-200 flex items-center justify-center shrink-0">
                  <Flower2 className="w-4 h-4 text-[#0A2E6E]" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-[#0A2E6E]">
                    Comunicar Falecimento
                  </h3>
                  <p className="text-xs text-slate-600">{reportingDeathMember.fullName}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReportingDeathMember(null)}
                aria-label="Fechar"
                className="p-1 text-slate-500 hover:bg-slate-100 rounded-lg"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-slate-600 leading-relaxed bg-[#F2F6FC] p-3 rounded-lg border border-[#DCE6F5]">
              Esta comunicação será enviada ao Administrador Geral e aos Mais Velhos da Família. Após confirmação, o membro entra na História da Família e a sua conta na plataforma fica inativa.
            </p>

            {deathReportError && (
              <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                {deathReportError}
              </div>
            )}

            <form onSubmit={handleSubmitDeathReport} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Data do Falecimento *
                </label>
                <input
                  type="date"
                  value={reportDeathDate}
                  onChange={(e) => setReportDeathDate(e.target.value)}
                  required
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Local do Falecimento
                </label>
                <input
                  type="text"
                  value={reportDeathPlace}
                  onChange={(e) => setReportDeathPlace(e.target.value)}
                  maxLength={120}
                  placeholder="Ex: Luanda / Aldeia Tanga"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Notas / Nota Biográfica para a História
                </label>
                <textarea
                  rows={3}
                  value={reportDeathNotes}
                  onChange={(e) => setReportDeathNotes(e.target.value)}
                  maxLength={400}
                  placeholder="Detalhes ou mensagem de homenagem para aprovação..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setReportingDeathMember(null)}
                  className="px-3.5 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={submittingDeathReport}
                  className="px-4 py-2 rounded-lg bg-[#0A2E6E] text-white text-xs font-bold hover:bg-[#155EEF] disabled:opacity-60"
                >
                  {submittingDeathReport ? 'A enviar...' : 'Enviar para Confirmação'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      <DocumentPreviewModal
        payload={pdfPreviewPayload}
        actor={{
          uid: currentUid,
          displayName: currentUser?.displayName || 'Membro',
          role: userRole,
        }}
        onClose={() => setPdfPreviewPayload(null)}
      />
    </div>
  );
};
