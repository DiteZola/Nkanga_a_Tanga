import React, { useEffect, useMemo, useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  AlertTriangle,
  Award,
  AtSign,
  Calendar,
  Camera,
  CheckCircle2,
  Download,
  Eye,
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
} from 'lucide-react';
import {
  buildDocumentHash,
  buildIdentitySignature,
  DuplicateCandidate,
  findDuplicateCandidates,
  normalizeText,
  sanitizeField,
} from '../lib/antiDuplication';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  getKinshipRelationsForMember,
  getLineageBadgeClasses,
  getLineageShortLabel,
  inferLineageFromParents,
  LINEAGE_DEFINITIONS,
} from '../lib/lineage';
import { FamilyImage } from './FamilyImage';
import { cloneFileToMemory, uploadFamilyImage } from '../lib/mediaUpload';
import { isValidUsername, normalizeUsernameInput } from '../lib/usernameIndex';
import { generateMemberLineagePDF, generateMembersPDF } from '../lib/pdfGenerator';
import {
  DocumentType,
  EventAttendance,
  FAMILY_ID,
  FamilyEvent,
  FamilyMember,
  FamilySettings,
  FIELD_LIMITS,
  LineageType,
  MAX_IMAGE_UPLOAD_BYTES,
  MemberContact,
  MemberDirectoryEntry,
  PlatformAccessStatus,
  PostComment,
  SocialPost,
  UserRole,
  VitalStatus,
} from '../types/family';

interface MembersModuleProps {
  members: FamilyMember[];
  directory?: MemberDirectoryEntry[];
  posts?: SocialPost[];
  events?: FamilyEvent[];
  settings: FamilySettings;
  currentUid: string;
  userRole: UserRole;
  canDownloadProtectedFiles: boolean;
  onRequestFileAccess: () => void;
  initialView?: 'directory' | 'register' | 'tree' | 'identificacao';
  externalIdentifiedMemberId?: string | null;
  onClearExternalMember?: () => void;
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
  settings,
  currentUid,
  userRole,
  canDownloadProtectedFiles,
  onRequestFileAccess,
  initialView = 'directory',
  externalIdentifiedMemberId = null,
  onClearExternalMember,
}) => {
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
  const [showNameSuggestions, setShowNameSuggestions] = useState(false);
  const [memberFamilyName, setMemberFamilyName] = useState(settings.familyName || 'Ne Nkanga');
  const [fatherFamilyName, setFatherFamilyName] = useState('');
  const [motherFamilyName, setMotherFamilyName] = useState(settings.familyName || 'Ne Nkanga');
  const [gender, setGender] = useState<'M' | 'F'>('M');
  const [birthDate, setBirthDate] = useState('');
  const [vitalStatus, setVitalStatus] = useState<VitalStatus>('alive');
  const [platformAccessStatus, setPlatformAccessStatus] =
    useState<PlatformAccessStatus>('active_user');
  const [generation, setGeneration] = useState<number>(2);
  const [manualLineageType, setManualLineageType] = useState<LineageType>('familia_materna');
  const [branchName, setBranchName] = useState('Ramo Aldeia Tanga');

  // Parents & Spouse (with smart searchable suggestions + parent villages)
  const [fatherId, setFatherId] = useState('');
  const [fatherNameInput, setFatherNameInput] = useState('');
  const [fatherVillage, setFatherVillage] = useState('Tanga');
  const [showFatherSuggestions, setShowFatherSuggestions] = useState(false);

  const [motherId, setMotherId] = useState('');
  const [motherNameInput, setMotherNameInput] = useState('');
  const [motherVillage, setMotherVillage] = useState('Tanga');
  const [showMotherSuggestions, setShowMotherSuggestions] = useState(false);

  const [spouseId, setSpouseId] = useState('');
  const [spouseNameInput, setSpouseNameInput] = useState('');
  const [showSpouseSuggestions, setShowSpouseSuggestions] = useState(false);

  const [residesInAngola, setResidesInAngola] = useState(true);
  const [country, setCountry] = useState('Angola');
  const [provinceOrCity, setProvinceOrCity] = useState('Luanda');
  const [originVillage, setOriginVillage] = useState('Tanga');
  const [occupation, setOccupation] = useState('');
  const [biography, setBiography] = useState('');
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(null);

  // Inline Member Edit Drawer State
  const [editingMember, setEditingMember] = useState(false);
  const [editUsername, setEditUsername] = useState('');
  const [editFamilyName, setEditFamilyName] = useState('');
  const [editFatherFamilyName, setEditFatherFamilyName] = useState('');
  const [editMotherFamilyName, setEditMotherFamilyName] = useState('');
  const [editFatherName, setEditFatherName] = useState('');
  const [editFatherVillage, setEditFatherVillage] = useState('');
  const [editMotherName, setEditMotherName] = useState('');
  const [editMotherVillage, setEditMotherVillage] = useState('');
  const [editResidesInAngola, setEditResidesInAngola] = useState(true);
  const [editCountry, setEditCountry] = useState('Angola');
  const [editProvinceOrCity, setEditProvinceOrCity] = useState('');
  const [editOccupation, setEditOccupation] = useState('');
  const [editBiography, setEditBiography] = useState('');
  const [editVitalStatus, setEditVitalStatus] = useState<VitalStatus>('alive');
  const [editAccessStatus, setEditAccessStatus] =
    useState<PlatformAccessStatus>('active_user');
  const [editPhotoFile, setEditPhotoFile] = useState<File | null>(null);
  const [editPhotoPreview, setEditPhotoPreview] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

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

  // Tree focus state
  const [treeFocusId, setTreeFocusId] = useState<string | null>(null);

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

  const canManageAll =
    userRole === 'super_admin' || userRole === 'elder' || userRole === 'secretary';
  const isElderOrAdmin = userRole === 'super_admin' || userRole === 'elder';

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

  // Live Name Suggestions to prevent spelling mistakes & duplicate registration
  const liveNameSuggestions = useMemo(() => {
    const q = normalizeText(fullName);
    if (q.length < 2) return [];
    return members
      .filter(
        (m) =>
          m.normalizedName.includes(q) ||
          normalizeText(m.familyName || '').includes(q) ||
          normalizeText(m.originVillage).includes(q)
      )
      .slice(0, 6);
  }, [members, fullName]);

  const fatherSuggestions = useMemo(() => {
    const q = normalizeText(fatherNameInput);
    const pool = members.filter((m) => m.gender === 'M');
    if (!q) return pool.slice(0, 6);
    return pool.filter((m) => m.normalizedName.includes(q)).slice(0, 6);
  }, [members, fatherNameInput]);

  const motherSuggestions = useMemo(() => {
    const q = normalizeText(motherNameInput);
    const pool = members.filter((m) => m.gender === 'F');
    if (!q) return pool.slice(0, 6);
    return pool.filter((m) => m.normalizedName.includes(q)).slice(0, 6);
  }, [members, motherNameInput]);

  const spouseSuggestions = useMemo(() => {
    const q = normalizeText(spouseNameInput);
    if (!q) return members.slice(0, 6);
    return members.filter((m) => m.normalizedName.includes(q)).slice(0, 6);
  }, [members, spouseNameInput]);

  // Automatic Lineage Classification based on selected Mother/Father or manual link
  const recognizedLineage = useMemo(() => {
    const selectedFather = fatherId ? membersById.get(fatherId) : undefined;
    const selectedMother = motherId ? membersById.get(motherId) : undefined;
    if (selectedFather || selectedMother) {
      return inferLineageFromParents({
        motherLineage: selectedMother?.lineageType,
        fatherLineage: selectedFather?.lineageType,
        hasMotherInFamily: Boolean(selectedMother),
        hasFatherInFamily: Boolean(selectedFather),
        fallback: manualLineageType,
      });
    }
    return LINEAGE_DEFINITIONS[manualLineageType];
  }, [fatherId, motherId, membersById, manualLineageType]);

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

  const matchedPostsForMember = useMemo(() => {
    if (!identifiedMember) return [];
    const normName = normalizeText(identifiedMember.fullName);
    const linkedDir = directory.find(
      (d) => normalizeText(d.displayName) === normName || d.uid === identifiedMember.linkedUid
    );
    const targetUid = identifiedMember.linkedUid || linkedDir?.uid;

    return posts.filter((p) => {
      if (targetUid && p.authorUid === targetUid) return true;
      if (p.mentionedMemberIds?.includes(identifiedMember.id)) return true;
      if (targetUid && p.mentionedUids?.includes(targetUid)) return true;
      if (p.mentionedNames?.some((n) => normalizeText(n) === normName)) return true;
      return (
        normalizeText(p.content).includes(`@${normName}`) ||
        normalizeText(p.title || '').includes(normName)
      );
    });
  }, [identifiedMember, posts, directory]);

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
        // Scan comments on recent posts
        const commentHits: { post: SocialPost; comment: PostComment }[] = [];
        await Promise.all(
          posts.slice(0, 35).map(async (post) => {
            try {
              const snap = await getDocs(
                query(
                  collection(db, 'posts', post.id, 'comments'),
                  where('familyId', '==', FAMILY_ID),
                  limit(100)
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

        // Scan event attendances across events
        const eventHits: { event: FamilyEvent; attendance: EventAttendance }[] = [];
        await Promise.all(
          events.slice(0, 50).map(async (ev) => {
            try {
              const snap = await getDocs(
                query(
                  collection(db, 'events', ev.id, 'attendances'),
                  where('familyId', '==', FAMILY_ID),
                  limit(150)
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

  const startEditMember = (member: FamilyMember) => {
    setEditUsername(member.username || '');
    setEditFamilyName(member.familyName || settings.familyName);
    setEditFatherFamilyName(member.fatherFamilyName || '');
    setEditMotherFamilyName(member.motherFamilyName || '');
    setEditFatherName(member.fatherName || '');
    setEditFatherVillage(member.fatherVillage || '');
    setEditMotherName(member.motherName || '');
    setEditMotherVillage(member.motherVillage || '');
    setEditResidesInAngola(member.residesInAngola);
    setEditCountry(member.country || 'Angola');
    setEditProvinceOrCity(member.provinceOrCity || '');
    setEditOccupation(member.occupation || '');
    setEditBiography(member.biography || '');
    setEditVitalStatus(member.vitalStatus);
    setEditAccessStatus(member.platformAccessStatus || 'active_user');
    setEditPhotoFile(null);
    setEditPhotoPreview(member.photoUrl || null);
    setEditError(null);
    setEditingMember(true);
  };

  const handleSaveMemberEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMember) return;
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
      const cleanCountry =
        sanitizeField(editResidesInAngola ? 'Angola' : editCountry, FIELD_LIMITS.country) ||
        'Angola';
      const cleanCity =
        sanitizeField(editProvinceOrCity, FIELD_LIMITS.provinceOrCity) ||
        selectedMember.provinceOrCity;

      const patch: Record<string, unknown> = {
        familyName: sanitizeField(editFamilyName, FIELD_LIMITS.familyName) || settings.familyName,
        residesInAngola: editResidesInAngola,
        country: cleanCountry,
        provinceOrCity: cleanCity,
        vitalStatus: editVitalStatus,
        platformAccessStatus:
          editVitalStatus === 'deceased' ? 'offline_no_phone' : editAccessStatus,
        updatedAt: serverTimestamp(),
      };
      if (cleanEditUser) patch.username = cleanEditUser;
      if (editFatherFamilyName.trim()) {
        patch.fatherFamilyName = sanitizeField(editFatherFamilyName, FIELD_LIMITS.familyName);
      }
      if (editMotherFamilyName.trim()) {
        patch.motherFamilyName = sanitizeField(editMotherFamilyName, FIELD_LIMITS.familyName);
      }
      if (editFatherName.trim()) {
        patch.fatherName = sanitizeField(editFatherName, FIELD_LIMITS.fullName);
      }
      if (editFatherVillage.trim()) {
        patch.fatherVillage = sanitizeField(editFatherVillage, FIELD_LIMITS.originVillage);
      }
      if (editMotherName.trim()) {
        patch.motherName = sanitizeField(editMotherName, FIELD_LIMITS.fullName);
      }
      if (editMotherVillage.trim()) {
        patch.motherVillage = sanitizeField(editMotherVillage, FIELD_LIMITS.originVillage);
      }
      if (editOccupation.trim()) {
        patch.occupation = sanitizeField(editOccupation, FIELD_LIMITS.occupation);
      }
      if (editBiography.trim()) {
        patch.biography = sanitizeField(editBiography, FIELD_LIMITS.biography);
      }
      if (nextPhotoUrl) patch.photoUrl = nextPhotoUrl;

      await updateDoc(doc(db, 'members', selectedMember.id), patch);

      setSelectedMember({
        ...selectedMember,
        username: cleanEditUser || selectedMember.username,
        familyName: patch.familyName as string,
        fatherFamilyName: (patch.fatherFamilyName as string) || selectedMember.fatherFamilyName,
        motherFamilyName: (patch.motherFamilyName as string) || selectedMember.motherFamilyName,
        fatherName: (patch.fatherName as string) || selectedMember.fatherName,
        fatherVillage: (patch.fatherVillage as string) || selectedMember.fatherVillage,
        motherName: (patch.motherName as string) || selectedMember.motherName,
        motherVillage: (patch.motherVillage as string) || selectedMember.motherVillage,
        residesInAngola: editResidesInAngola,
        country: cleanCountry,
        provinceOrCity: cleanCity,
        occupation: (patch.occupation as string) || selectedMember.occupation,
        biography: (patch.biography as string) || selectedMember.biography,
        vitalStatus: editVitalStatus,
        platformAccessStatus: patch.platformAccessStatus as PlatformAccessStatus,
        photoUrl: nextPhotoUrl,
      });
      setEditingMember(false);
    } catch (error) {
      if (error instanceof Error && !error.message.includes('Firestore')) {
        setEditError(error.message);
      } else {
        handleFirestoreError(error, OperationType.UPDATE, `members/${selectedMember.id}`);
      }
    } finally {
      setSavingEdit(false);
    }
  };

  const openIdentificationsForMember = (member: FamilyMember) => {
    setIdentifiedMemberId(member.id);
    setIdSearchQuery(member.fullName);
    setSelectedMember(null);
    setSubView('identificacao');
  };

  const prefillChildRegistration = (parent: FamilyMember) => {
    setFormError(null);
    setFormSuccess(null);
    setOverrideSimilar(false);
    setFullName('');
    setBirthDate('');
    setDocumentNumber('');
    setGeneration(Math.min(12, parent.generation + 1));
    setBranchName(parent.branchName);
    if (parent.gender === 'M') {
      setFatherId(parent.id);
      setFatherNameInput(parent.fullName);
      setFatherVillage(parent.originVillage || 'Tanga');
      const sp = parent.spouseId ? membersById.get(parent.spouseId) : undefined;
      setMotherId(sp?.id || '');
      setMotherNameInput(sp?.fullName || '');
      setMotherVillage(sp?.originVillage || 'Tanga');
    } else {
      setMotherId(parent.id);
      setMotherNameInput(parent.fullName);
      setMotherVillage(parent.originVillage || 'Tanga');
      const sp = parent.spouseId ? membersById.get(parent.spouseId) : undefined;
      setFatherId(sp?.id || '');
      setFatherNameInput(sp?.fullName || '');
      setFatherVillage(sp?.originVillage || 'Tanga');
    }
    setSpouseId('');
    setSpouseNameInput('');
    setSelectedMember(null);
    setSubView('register');
  };

  const handleCreateMember = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFormSuccess(null);

    const cleanName = sanitizeField(fullName, FIELD_LIMITS.fullName);
    if (cleanName.length < 3) {
      setFormError('Indique o nome completo do membro (mínimo 3 caracteres).');
      return;
    }
    const cleanUsername = usernameInput.trim() ? normalizeUsernameInput(usernameInput) : '';
    if (cleanUsername && !isValidUsername(cleanUsername)) {
      setFormError(
        'O nome de utilizador deve ter 3 a 40 caracteres (letras minúsculas, números, ponto, hífen ou _).'
      );
      return;
    }
    if (!birthDate) {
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

    setSubmitting(true);
    try {
      const identitySignature = await buildIdentitySignature(cleanName, birthDate);
      const docHash = await buildDocumentHash(documentNumber);

      // Server-side atomic index verification
      const sigSnap = await getDoc(doc(db, 'memberIdentityIndex', identitySignature));
      if (sigSnap.exists()) {
        const existingInfo = sigSnap.data();
        setFormError(
          `Anti-duplicidade ativa: "${existingInfo.fullName}" (${existingInfo.provinceOrCity}, ${existingInfo.country}) já possui registo único idêntico na plataforma.`
        );
        setSubmitting(false);
        return;
      }

      if (docHash) {
        const docSnap = await getDoc(doc(db, 'memberIdentityIndex', docHash));
        if (docSnap.exists()) {
          const existingInfo = docSnap.data();
          setFormError(
            `Anti-duplicidade ativa: Este número de documento já pertence a "${existingInfo.fullName}" (${existingInfo.country}).`
          );
          setSubmitting(false);
          return;
        }
      }

      const memberId = `mem_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const nextIndex = members.length + 1;
      const memberCode = `NNK-${String(nextIndex).padStart(3, '0')}`;
      const cleanCountry =
        sanitizeField(residesInAngola ? 'Angola' : country, FIELD_LIMITS.country) || 'Angola';
      const cleanCity =
        sanitizeField(provinceOrCity, FIELD_LIMITS.provinceOrCity) || 'Aldeia Tanga';
      const cleanBranch =
        sanitizeField(branchName, FIELD_LIMITS.branchName) || 'Ramo Tanga';
      const cleanVillage =
        sanitizeField(originVillage, FIELD_LIMITS.originVillage) || 'Tanga';
      const cleanFamilyName =
        sanitizeField(memberFamilyName, FIELD_LIMITS.familyName) || settings.familyName;
      const cleanFatherFamily = sanitizeField(fatherFamilyName, FIELD_LIMITS.familyName);
      const cleanMotherFamily = sanitizeField(motherFamilyName, FIELD_LIMITS.familyName);

      const resolvedAccessStatus: PlatformAccessStatus =
        vitalStatus === 'deceased' ? 'offline_no_phone' : platformAccessStatus;

      let uploadedPhotoUrl: string | undefined;
      if (photoFile) {
        const uploaded = await uploadFamilyImage(photoFile);
        uploadedPhotoUrl = uploaded.url;
      }

      const batch = writeBatch(db);
      const now = serverTimestamp();

      batch.set(doc(db, 'members', memberId), {
        familyId: FAMILY_ID,
        memberCode,
        fullName: cleanName,
        normalizedName: normalizeText(cleanName),
        ...(cleanUsername ? { username: cleanUsername } : {}),
        familyName: cleanFamilyName,
        ...(cleanFatherFamily ? { fatherFamilyName: cleanFatherFamily } : {}),
        ...(cleanMotherFamily ? { motherFamilyName: cleanMotherFamily } : {}),
        lineageType: recognizedLineage.lineageType,
        gender,
        birthDate: birthDate.trim(),
        vitalStatus,
        platformAccessStatus: resolvedAccessStatus,
        generation: Number(generation),
        branchName: cleanBranch,
        ...(fatherId ? { fatherId } : {}),
        ...(motherId ? { motherId } : {}),
        ...(spouseId ? { spouseId } : {}),
        ...(fatherNameInput.trim()
          ? { fatherName: sanitizeField(fatherNameInput, FIELD_LIMITS.fullName) }
          : {}),
        ...(motherNameInput.trim()
          ? { motherName: sanitizeField(motherNameInput, FIELD_LIMITS.fullName) }
          : {}),
        ...(fatherVillage.trim()
          ? { fatherVillage: sanitizeField(fatherVillage, FIELD_LIMITS.originVillage) }
          : {}),
        ...(motherVillage.trim()
          ? { motherVillage: sanitizeField(motherVillage, FIELD_LIMITS.originVillage) }
          : {}),
        residesInAngola,
        country: cleanCountry,
        provinceOrCity: cleanCity,
        originVillage: cleanVillage,
        ...(occupation.trim()
          ? { occupation: sanitizeField(occupation, FIELD_LIMITS.occupation) }
          : {}),
        ...(biography.trim()
          ? { biography: sanitizeField(biography, FIELD_LIMITS.biography) }
          : {}),
        ...(uploadedPhotoUrl ? { photoUrl: uploadedPhotoUrl } : {}),
        ...(docHash ? { documentHash: docHash } : {}),
        identitySignature,
        createdBy: currentUid,
        createdAt: now,
        updatedAt: now,
      });

      batch.set(doc(db, 'memberIdentityIndex', identitySignature), {
        familyId: FAMILY_ID,
        indexType: 'signature',
        memberId,
        fullName: cleanName,
        country: cleanCountry,
        provinceOrCity: cleanCity,
        createdBy: currentUid,
        createdAt: now,
      });

      if (docHash) {
        batch.set(doc(db, 'memberIdentityIndex', docHash), {
          familyId: FAMILY_ID,
          indexType: 'document',
          memberId,
          fullName: cleanName,
          country: cleanCountry,
          provinceOrCity: cleanCity,
          createdBy: currentUid,
          createdAt: now,
        });
      }

      batch.set(doc(db, 'memberContacts', memberId), {
        familyId: FAMILY_ID,
        memberId,
        ownerUid: currentUid,
        documentType,
        ...(documentNumber.trim()
          ? { documentNumber: sanitizeField(documentNumber, FIELD_LIMITS.documentNumber) }
          : {}),
        ...(phone.trim() ? { phone: sanitizeField(phone, FIELD_LIMITS.phone) } : {}),
        ...(email.trim() ? { email: sanitizeField(email, FIELD_LIMITS.email) } : {}),
        ...(address.trim() ? { address: sanitizeField(address, FIELD_LIMITS.address) } : {}),
        updatedAt: now,
      });

      await batch.commit();

      setFormSuccess(
        `Membro "${cleanName}" registado como ${recognizedLineage.label} sob o código único ${memberCode}.`
      );
      setFullName('');
      setUsernameInput('');
      setFatherFamilyName('');
      setMotherFamilyName(settings.familyName || 'Ne Nkanga');
      setBirthDate('');
      setDocumentNumber('');
      setPhone('');
      setEmail('');
      setAddress('');
      setOccupation('');
      setBiography('');
      setFatherId('');
      setFatherNameInput('');
      setMotherId('');
      setMotherNameInput('');
      setSpouseId('');
      setSpouseNameInput('');
      setPhotoFile(null);
      setPhotoPreview(null);
      setOverrideSimilar(false);
    } catch (error) {
      if (error instanceof Error && !error.message.includes('Firestore')) {
        setFormError(error.message);
      } else {
        handleFirestoreError(error, OperationType.WRITE, 'members/createBatch');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleDeleteMember = async (member: FamilyMember) => {
    if (!canManageAll) return;
    try {
      await deleteDoc(doc(db, 'members', member.id));
      await deleteDoc(doc(db, 'memberIdentityIndex', member.identitySignature));
      if (member.documentHash) {
        await deleteDoc(doc(db, 'memberIdentityIndex', member.documentHash));
      }
      setSelectedMember(null);
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `members/${member.id}`);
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
          </div>

          <button
            type="button"
            onClick={() =>
              canDownloadProtectedFiles
                ? generateMembersPDF(
                    filteredMembers,
                    geoFilter === 'angola'
                      ? 'Residentes em Angola'
                      : geoFilter === 'diaspora'
                      ? 'Na Diáspora (Fora de Angola)'
                      : 'Todos os Membros',
                    settings
                  )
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
                  Verifique a pesquisa ou registe um novo membro (incluindo familiares sem telemóvel ou em memória).
                </p>
                <button
                  type="button"
                  onClick={() => setSubView('register')}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-semibold hover:bg-[#0A2E6E]"
                >
                  <Plus className="w-4 h-4" />
                  <span>Registar Novo Membro</span>
                </button>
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
                            <div className="w-9 h-9 rounded-full bg-[#DCEEFF] text-[#0A2E6E] font-bold text-xs flex items-center justify-center overflow-hidden shrink-0 border border-[#DCE6F5]">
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
                              <div className="text-xs text-slate-500 flex flex-wrap items-center gap-1.5">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[11px] font-semibold ${getLineageBadgeClasses(
                                    m.lineageType
                                  )}`}
                                >
                                  {getLineageShortLabel(m.lineageType)}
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
                            {m.vitalStatus === 'alive' ? 'Vivo' : 'Em Memória'}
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
                    </div>
                    <p className="text-xs text-slate-600">
                      {identifiedMember.memberCode} · Família{' '}
                      {identifiedMember.familyName || settings.familyName} · Aldeia{' '}
                      {identifiedMember.originVillage} · {identifiedMember.provinceOrCity},{' '}
                      {identifiedMember.country}
                    </p>
                    <p className="text-xs text-slate-500">
                      Pai:{' '}
                      {identifiedMember.fatherName ||
                        membersById.get(identifiedMember.fatherId || '')?.fullName ||
                        'Não indicado'}
                      {identifiedMember.fatherFamilyName
                        ? ` (Fam. ${identifiedMember.fatherFamilyName})`
                        : ''}
                      {identifiedMember.fatherVillage
                        ? ` (Aldeia ${identifiedMember.fatherVillage})`
                        : ''}
                      {' · '}
                      Mãe:{' '}
                      {identifiedMember.motherName ||
                        membersById.get(identifiedMember.motherId || '')?.fullName ||
                        'Não indicada'}
                      {identifiedMember.motherFamilyName
                        ? ` (Fam. ${identifiedMember.motherFamilyName})`
                        : ''}
                      {identifiedMember.motherVillage
                        ? ` (Aldeia ${identifiedMember.motherVillage})`
                        : ''}
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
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

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
                {/* 1. Kinship Relations & Degrees */}
                <div className="bg-white border border-[#DCE6F5] rounded-2xl p-5 space-y-3">
                  <div className="flex items-center gap-2 text-[#0A2E6E] border-b border-slate-100 pb-3">
                    <HeartHandshake className="w-4 h-4 text-[#155EEF]" />
                    <h4 className="text-sm font-bold">
                      Parentesco & Graus ({identifiedKinship.length})
                    </h4>
                  </div>

                  {identifiedKinship.length === 0 ? (
                    <p className="text-xs text-slate-500 leading-relaxed">
                      Ainda não há ligações parentais diretas registadas para este membro na árvore genealógica.
                    </p>
                  ) : (
                    <div className="space-y-2 max-h-80 overflow-y-auto">
                      {identifiedKinship.map((rel) => (
                        <button
                          key={rel.targetMember.id}
                          type="button"
                          onClick={() => openIdentificationsForMember(rel.targetMember)}
                          className="w-full text-left p-3 rounded-xl bg-[#F2F6FC] hover:bg-blue-50 border border-[#DCE6F5] transition-colors flex items-center justify-between gap-2"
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
                </div>

                {/* 2. Social Network Posts & Comments (@ Mentions) */}
                <div className="bg-white border border-[#DCE6F5] rounded-2xl p-5 space-y-3">
                  <div className="flex items-center gap-2 text-[#0A2E6E] border-b border-slate-100 pb-3">
                    <MessageSquare className="w-4 h-4 text-[#F4B400]" />
                    <h4 className="text-sm font-bold">
                      Rede Social & Menções @ (
                      {matchedPostsForMember.length + matchedComments.length})
                    </h4>
                  </div>

                  {loadingMentionsAndEvents ? (
                    <p className="text-xs text-slate-500">A pesquisar publicações e comentários...</p>
                  ) : matchedPostsForMember.length === 0 && matchedComments.length === 0 ? (
                    <p className="text-xs text-slate-500">
                      Nenhuma publicação ou comentário identificou @{identifiedMember.fullName} ainda.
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

                {/* 3. Events & Attendance History */}
                <div className="bg-white border border-[#DCE6F5] rounded-2xl p-5 space-y-3">
                  <div className="flex items-center gap-2 text-[#0A2E6E] border-b border-slate-100 pb-3">
                    <Calendar className="w-4 h-4 text-emerald-600" />
                    <h4 className="text-sm font-bold">
                      Presenças em Eventos ({matchedEventAttendances.length})
                    </h4>
                  </div>

                  {loadingMentionsAndEvents ? (
                    <p className="text-xs text-slate-500">A verificar presenças em eventos...</p>
                  ) : matchedEventAttendances.length === 0 ? (
                    <p className="text-xs text-slate-500">
                      Este membro ainda não foi marcado como presente em eventos familiares.
                    </p>
                  ) : (
                    <div className="space-y-2.5 max-h-80 overflow-y-auto">
                      {matchedEventAttendances.map(({ event, attendance }) => (
                        <div
                          key={event.id + attendance.id}
                          className="p-3 rounded-xl bg-emerald-50/60 border border-emerald-200 space-y-1 text-xs"
                        >
                          <p className="font-bold text-[#0A2E6E]">{event.title}</p>
                          <p className="text-slate-600">
                            {event.date} · {event.location}
                          </p>
                          {attendance.notes && (
                            <p className="text-slate-500 italic">{attendance.notes}</p>
                          )}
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
      {subView === 'register' && (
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
              <div className="relative">
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Nome Completo *
                </label>
                <input
                  type="text"
                  value={fullName}
                  onFocus={() => setShowNameSuggestions(true)}
                  onBlur={() => setTimeout(() => setShowNameSuggestions(false), 180)}
                  onChange={(e) => {
                    setFullName(e.target.value);
                    setOverrideSimilar(false);
                    setShowNameSuggestions(true);
                  }}
                  maxLength={FIELD_LIMITS.fullName}
                  placeholder="Ex: Manuel Kiala Ne Nkanga"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#155EEF]/30"
                  required
                />
                {showNameSuggestions && liveNameSuggestions.length > 0 && (
                  <div className="absolute left-0 right-0 top-full mt-1 z-20 bg-white border border-[#155EEF]/40 rounded-xl shadow-lg overflow-hidden">
                    <div className="px-3 py-1.5 bg-[#FFF8E6] border-b border-[#F4B400]/30 text-[11px] font-bold text-[#0A2E6E]">
                      Sugestões já registadas (evite duplicidade ou erros de escrita):
                    </div>
                    {liveNameSuggestions.map((s) => (
                      <button
                        key={s.id}
                        type="button"
                        onMouseDown={() => void openMemberDetail(s)}
                        className="w-full text-left px-3 py-2 text-xs hover:bg-blue-50 flex items-center justify-between gap-2 border-b last:border-b-0 border-slate-100"
                      >
                        <span className="font-semibold text-slate-900">{s.fullName}</span>
                        <span className="text-[11px] text-slate-500">
                          {s.memberCode} · {s.birthDate} · Ver ficha
                        </span>
                      </button>
                    ))}
                  </div>
                )}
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
                <input
                  type="text"
                  value={memberFamilyName}
                  onChange={(e) => setMemberFamilyName(e.target.value)}
                  maxLength={FIELD_LIMITS.familyName}
                  placeholder="Ex: Ne Nkanga"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#155EEF]/30"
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

              {/* Offline / Future Platform User Status */}
              {vitalStatus === 'alive' && (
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
                      Mãe é Família Ne Nkanga (Família Ne Nkanga)
                    </option>
                    <option value="filho_paterno">
                      Pai é Família Ne Nkanga (Filho/a da Família)
                    </option>
                    <option value="neto_geracao">
                      Pai é Filho da Família (Neto/a — Gerações Seguintes)
                    </option>
                    <option value="conjuge">Cônjuge / Agregado Familiar</option>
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
                  <input
                    type="text"
                    value={originVillage}
                    onChange={(e) => setOriginVillage(e.target.value)}
                    maxLength={FIELD_LIMITS.originVillage}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    required
                  />
                </div>

                {/* Smart Searchable Father Picker + Father Village */}
                <div className="relative">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Nome do Pai (Sugestão automática de registados)
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      value={fatherNameInput}
                      onFocus={() => setShowFatherSuggestions(true)}
                      onBlur={() => setTimeout(() => setShowFatherSuggestions(false), 180)}
                      onChange={(e) => {
                        setFatherNameInput(e.target.value);
                        setFatherId('');
                        setShowFatherSuggestions(true);
                      }}
                      placeholder="Escreva para procurar ou registar nome..."
                      maxLength={FIELD_LIMITS.fullName}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    />
                    {fatherId && (
                      <span className="text-[10px] font-bold text-emerald-700 mt-0.5 block">
                        Ligado a membro registado ({membersById.get(fatherId)?.memberCode})
                      </span>
                    )}
                  </div>
                  {showFatherSuggestions && fatherSuggestions.length > 0 && (
                    <div className="absolute left-0 right-0 top-full mt-1 z-20 bg-white border border-slate-200 rounded-lg shadow-lg max-h-44 overflow-y-auto">
                      {fatherSuggestions.map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onMouseDown={() => {
                            setFatherId(f.id);
                            setFatherNameInput(f.fullName);
                            setFatherVillage(f.originVillage || 'Tanga');
                            if (f.familyName) setFatherFamilyName(f.familyName);
                            setShowFatherSuggestions(false);
                          }}
                          className="w-full text-left px-3 py-2 text-xs hover:bg-blue-50 flex items-center justify-between border-b last:border-b-0 border-slate-100"
                        >
                          <span className="font-semibold text-slate-800">{f.fullName}</span>
                          <span className="text-[11px] text-slate-500">
                            {f.memberCode} · Aldeia {f.originVillage}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Família do Pai
                    </label>
                    <input
                      type="text"
                      value={fatherFamilyName}
                      onChange={(e) => setFatherFamilyName(e.target.value)}
                      placeholder="Ex: Ne Nkanga"
                      maxLength={FIELD_LIMITS.familyName}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Aldeia do Pai
                    </label>
                    <input
                      type="text"
                      value={fatherVillage}
                      onChange={(e) => setFatherVillage(e.target.value)}
                      placeholder="Ex: Tanga"
                      maxLength={FIELD_LIMITS.originVillage}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>

                {/* Smart Searchable Mother Picker + Mother Village & Family */}
                <div className="relative">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Nome da Mãe (Sugestão automática de registados)
                  </label>
                  <div className="relative">
                    <input
                      type="text"
                      value={motherNameInput}
                      onFocus={() => setShowMotherSuggestions(true)}
                      onBlur={() => setTimeout(() => setShowMotherSuggestions(false), 180)}
                      onChange={(e) => {
                        setMotherNameInput(e.target.value);
                        setMotherId('');
                        setShowMotherSuggestions(true);
                      }}
                      placeholder="Escreva para procurar ou registar nome..."
                      maxLength={FIELD_LIMITS.fullName}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    />
                    {motherId && (
                      <span className="text-[10px] font-bold text-emerald-700 mt-0.5 block">
                        Ligada a membro registado ({membersById.get(motherId)?.memberCode})
                      </span>
                    )}
                  </div>
                  {showMotherSuggestions && motherSuggestions.length > 0 && (
                    <div className="absolute left-0 right-0 top-full mt-1 z-20 bg-white border border-slate-200 rounded-lg shadow-lg max-h-44 overflow-y-auto">
                      {motherSuggestions.map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onMouseDown={() => {
                            setMotherId(m.id);
                            setMotherNameInput(m.fullName);
                            setMotherVillage(m.originVillage || 'Tanga');
                            if (m.familyName) setMotherFamilyName(m.familyName);
                            setShowMotherSuggestions(false);
                          }}
                          className="w-full text-left px-3 py-2 text-xs hover:bg-blue-50 flex items-center justify-between border-b last:border-b-0 border-slate-100"
                        >
                          <span className="font-semibold text-slate-800">{m.fullName}</span>
                          <span className="text-[11px] text-slate-500">
                            {m.memberCode} · Aldeia {m.originVillage}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Família da Mãe
                    </label>
                    <input
                      type="text"
                      value={motherFamilyName}
                      onChange={(e) => setMotherFamilyName(e.target.value)}
                      placeholder="Ex: Ne Nkanga"
                      maxLength={FIELD_LIMITS.familyName}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Aldeia da Mãe
                    </label>
                    <input
                      type="text"
                      value={motherVillage}
                      onChange={(e) => setMotherVillage(e.target.value)}
                      placeholder="Ex: Tanga"
                      maxLength={FIELD_LIMITS.originVillage}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>

                {/* Smart Searchable Spouse Picker */}
                <div className="sm:col-span-2 relative">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Cônjuge (Opcional — sugestão automática)
                  </label>
                  <input
                    type="text"
                    value={spouseNameInput}
                    onFocus={() => setShowSpouseSuggestions(true)}
                    onBlur={() => setTimeout(() => setShowSpouseSuggestions(false), 180)}
                    onChange={(e) => {
                      setSpouseNameInput(e.target.value);
                      setSpouseId('');
                      setShowSpouseSuggestions(true);
                    }}
                    placeholder="Escreva o nome do cônjuge para associar na árvore..."
                    maxLength={FIELD_LIMITS.fullName}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
                  {spouseId && (
                    <span className="text-[10px] font-bold text-emerald-700 mt-0.5 block">
                      Cônjuge associado ({membersById.get(spouseId)?.memberCode})
                    </span>
                  )}
                  {showSpouseSuggestions && spouseSuggestions.length > 0 && (
                    <div className="absolute left-0 right-0 top-full mt-1 z-20 bg-white border border-slate-200 rounded-lg shadow-lg max-h-44 overflow-y-auto">
                      {spouseSuggestions.map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          onMouseDown={() => {
                            setSpouseId(s.id);
                            setSpouseNameInput(s.fullName);
                            setShowSpouseSuggestions(false);
                          }}
                          className="w-full text-left px-3 py-2 text-xs hover:bg-blue-50 flex items-center justify-between border-b last:border-b-0 border-slate-100"
                        >
                          <span className="font-semibold text-slate-800">{s.fullName}</span>
                          <span className="text-[11px] text-slate-500">
                            {s.memberCode} · Fam. {s.familyName || settings.familyName}
                          </span>
                        </button>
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

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    País de Residência *
                  </label>
                  <input
                    type="text"
                    value={residesInAngola ? 'Angola' : country}
                    disabled={residesInAngola}
                    onChange={(e) => setCountry(e.target.value)}
                    maxLength={FIELD_LIMITS.country}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg disabled:bg-slate-100"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    {residesInAngola ? 'Província / Município *' : 'Cidade / Região *'}
                  </label>
                  <input
                    type="text"
                    value={provinceOrCity}
                    onChange={(e) => setProvinceOrCity(e.target.value)}
                    maxLength={FIELD_LIMITS.provinceOrCity}
                    placeholder={
                      residesInAngola ? 'Ex: Aldeia Tanga, Zaire ou Luanda' : 'Ex: Lisboa, Paris'
                    }
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Telefone (Privado)
                  </label>
                  <input
                    type="text"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    maxLength={FIELD_LIMITS.phone}
                    placeholder="Opcional"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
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
                    Nota Biográfica / Memória Familiar
                  </label>
                  <textarea
                    rows={2}
                    value={biography}
                    onChange={(e) => setBiography(e.target.value)}
                    maxLength={FIELD_LIMITS.biography}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                  />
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

      {/* GENEALOGICAL TREE VIEW */}
      {subView === 'tree' && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3">
              <GitBranch className="w-5 h-5 text-[#155EEF] shrink-0" />
              <div>
                <h2 className="text-base font-bold text-[#0A2E6E]">
                  Árvore Genealógica por Gerações & Grau de Parentesco
                </h2>
                <p className="text-xs text-slate-500">
                  Clique num membro para destacar as relações e ver os graus de parentesco calculados automaticamente.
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

          {generations.map((gen) => {
            const genMembers = members
              .filter((m) => m.generation === gen)
              .sort((a, b) => a.fullName.localeCompare(b.fullName));
            if (genMembers.length === 0) return null;

            const genLabel =
              gen === 1
                ? '1ª Geração — Tronco Fundador & Anciãos'
                : gen === 2
                ? '2ª Geração — Filhos'
                : gen === 3
                ? '3ª Geração — Netos'
                : `${gen}ª Geração — Descendentes`;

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
                    const father = m.fatherId ? membersById.get(m.fatherId) : undefined;
                    const mother = m.motherId ? membersById.get(m.motherId) : undefined;
                    const children = members.filter(
                      (c) => c.fatherId === m.id || c.motherId === m.id
                    );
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
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="w-9 h-9 rounded-full bg-[#DCEEFF] text-[#0A2E6E] font-bold text-xs flex items-center justify-center overflow-hidden shrink-0 border border-[#DCE6F5]">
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
                              <span className="font-mono text-xs text-[#155EEF] font-semibold">
                                {m.memberCode}
                              </span>
                              <h4 className="font-bold text-slate-900 text-sm truncate">
                                {m.fullName}
                              </h4>
                            </div>
                          </div>
                          <span className="text-xs font-medium text-slate-500 whitespace-nowrap">
                            {m.residesInAngola ? 'Angola' : m.country}
                          </span>
                        </div>

                        {relToFocused && (
                          <div className="mt-2 px-2.5 py-1 rounded-md bg-white border border-[#F4B400]/60 text-xs font-bold text-[#0A2E6E]">
                            {relToFocused.relationLabel} · {relToFocused.degreeLabel}
                          </div>
                        )}

                        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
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

                        {(father || mother || m.fatherName || m.motherName) && (
                          <p className="text-xs text-slate-500 mt-2 pt-2 border-t border-slate-100">
                            Pais:{' '}
                            {[
                              father?.fullName || m.fatherName,
                              mother?.fullName || m.motherName,
                            ]
                              .filter(Boolean)
                              .join(' & ')}
                          </p>
                        )}

                        <div className="mt-3 flex items-center justify-between text-xs pt-2 border-t border-slate-100">
                          <span className="text-slate-500 tabular-nums">
                            {children.length} {children.length === 1 ? 'filho(a)' : 'filhos'}
                          </span>
                          <div className="flex items-center gap-2">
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
                  <div className="w-14 h-14 rounded-full bg-[#DCEEFF] border-2 border-[#F4B400] text-[#0A2E6E] font-bold text-base flex items-center justify-center overflow-hidden shrink-0">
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
                      <span className="text-xs text-slate-500">
                        · Fam. {selectedMember.familyName || settings.familyName}
                      </span>
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {(canManageAll || selectedMember.createdBy === currentUid) && !editingMember && (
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
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg font-mono"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Nome da Família
                      </label>
                      <input
                        type="text"
                        value={editFamilyName}
                        onChange={(e) => setEditFamilyName(e.target.value)}
                        maxLength={FIELD_LIMITS.familyName}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Nome do Pai</label>
                      <input
                        type="text"
                        value={editFatherName}
                        onChange={(e) => setEditFatherName(e.target.value)}
                        maxLength={FIELD_LIMITS.fullName}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Família do Pai
                      </label>
                      <input
                        type="text"
                        value={editFatherFamilyName}
                        onChange={(e) => setEditFatherFamilyName(e.target.value)}
                        maxLength={FIELD_LIMITS.familyName}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Aldeia do Pai
                      </label>
                      <input
                        type="text"
                        value={editFatherVillage}
                        onChange={(e) => setEditFatherVillage(e.target.value)}
                        maxLength={FIELD_LIMITS.originVillage}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Nome da Mãe</label>
                      <input
                        type="text"
                        value={editMotherName}
                        onChange={(e) => setEditMotherName(e.target.value)}
                        maxLength={FIELD_LIMITS.fullName}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Família da Mãe
                      </label>
                      <input
                        type="text"
                        value={editMotherFamilyName}
                        onChange={(e) => setEditMotherFamilyName(e.target.value)}
                        maxLength={FIELD_LIMITS.familyName}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Aldeia da Mãe
                      </label>
                      <input
                        type="text"
                        value={editMotherVillage}
                        onChange={(e) => setEditMotherVillage(e.target.value)}
                        maxLength={FIELD_LIMITS.originVillage}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Estado Vital
                      </label>
                      <select
                        value={editVitalStatus}
                        onChange={(e) => setEditVitalStatus(e.target.value as VitalStatus)}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="alive">Vivo</option>
                        <option value="deceased">Em Memória</option>
                      </select>
                    </div>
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
                    {!editResidesInAngola && (
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">País</label>
                        <input
                          type="text"
                          value={editCountry}
                          onChange={(e) => setEditCountry(e.target.value)}
                          maxLength={FIELD_LIMITS.country}
                          className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                        />
                      </div>
                    )}
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">
                        Cidade / Província
                      </label>
                      <input
                        type="text"
                        value={editProvinceOrCity}
                        onChange={(e) => setEditProvinceOrCity(e.target.value)}
                        maxLength={FIELD_LIMITS.provinceOrCity}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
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
                      <label className="block font-semibold text-slate-700 mb-1">Biografia</label>
                      <textarea
                        rows={2}
                        value={editBiography}
                        onChange={(e) => setEditBiography(e.target.value)}
                        maxLength={FIELD_LIMITS.biography}
                        className="w-full px-2.5 py-2 border border-slate-300 rounded-lg"
                      />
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
                      <dt className="text-xs text-slate-500">Estado & Acesso</dt>
                      <dd className="font-semibold text-slate-900">
                        {selectedMember.vitalStatus === 'alive' ? 'Vivo' : 'Em Memória'}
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
                        {selectedMember.provinceOrCity}, {selectedMember.country}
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
                      <h3 className="text-xs font-bold text-slate-700 mb-1">Biografia</h3>
                      <p className="text-sm text-slate-600 leading-relaxed">
                        {selectedMember.biography}
                      </p>
                    </div>
                  )}

                  {/* Genealogy & Parent Villages */}
                  <div className="border-t border-slate-100 pt-4 space-y-2 text-xs">
                    <h3 className="text-xs font-bold text-[#0A2E6E]">
                      Pais, Famílias, Aldeias & Graus de Parentesco
                    </h3>
                    <p className="text-slate-700">
                      <span className="text-slate-500">Pai:</span>{' '}
                      {(selectedMember.fatherId &&
                        membersById.get(selectedMember.fatherId)?.fullName) ||
                        selectedMember.fatherName ||
                        'Não associado'}
                      {selectedMember.fatherFamilyName
                        ? ` · Fam. ${selectedMember.fatherFamilyName}`
                        : ''}
                      {selectedMember.fatherVillage
                        ? ` · Aldeia ${selectedMember.fatherVillage}`
                        : ''}
                    </p>
                    <p className="text-slate-700">
                      <span className="text-slate-500">Mãe:</span>{' '}
                      {(selectedMember.motherId &&
                        membersById.get(selectedMember.motherId)?.fullName) ||
                        selectedMember.motherName ||
                        'Não associada'}
                      {selectedMember.motherFamilyName
                        ? ` · Fam. ${selectedMember.motherFamilyName}`
                        : ''}
                      {selectedMember.motherVillage
                        ? ` · Aldeia ${selectedMember.motherVillage}`
                        : ''}
                    </p>
                <p className="text-slate-700">
                  <span className="text-slate-500">Filhos registados:</span>{' '}
                  {members
                    .filter(
                      (c) =>
                        c.fatherId === selectedMember.id || c.motherId === selectedMember.id
                    )
                    .map((c) => c.fullName)
                    .join(', ') || 'Nenhum filho associado'}
                </p>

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
              </div>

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
                    canDownloadProtectedFiles
                      ? generateMemberLineagePDF(
                          selectedMember,
                          members,
                          selectedContact,
                          settings
                        )
                      : onRequestFileAccess()
                  }
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold ${
                    canDownloadProtectedFiles
                      ? 'bg-[#155EEF] text-white hover:bg-[#0A2E6E]'
                      : 'bg-slate-100 text-[#0A2E6E] border border-[#DCE6F5] hover:bg-blue-50'
                  }`}
                >
                  {canDownloadProtectedFiles ? (
                    <Download className="w-3.5 h-3.5" />
                  ) : (
                    <Lock className="w-3.5 h-3.5 text-[#F4B400]" />
                  )}
                  <span>
                    {canDownloadProtectedFiles ? 'Ficha em PDF' : 'Solicitar Liberação PDF'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => prefillChildRegistration(selectedMember)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>+ Filho(a)</span>
                </button>
                {isElderOrAdmin && (
                  <button
                    type="button"
                    onClick={async () => {
                      const nextVal = selectedMember.approvedForOfficialDoc === false;
                      await updateDoc(doc(db, 'members', selectedMember.id), {
                        approvedForOfficialDoc: nextVal,
                        updatedAt: serverTimestamp(),
                      });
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
    </div>
  );
};
