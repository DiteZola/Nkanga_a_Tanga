import React, { useEffect, useMemo, useState } from 'react';
import {
  EmailAuthProvider,
  GoogleAuthProvider,
  linkWithCredential,
  reauthenticateWithCredential,
  reauthenticateWithPopup,
  updatePassword,
  verifyBeforeUpdateEmail,
} from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocFromServer,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import {
  AlertCircle,
  BookOpen,
  Camera,
  CheckCircle2,
  Eye,
  EyeOff,
  HeartHandshake,
  KeyRound,
  Lock,
  Mail,
  MapPin,
  Plus,
  RefreshCw,
  Save,
  Send,
  ShieldCheck,
  Trash2,
  User as UserIcon,
  UserPlus,
  Users,
} from 'lucide-react';
import {
  buildIdentitySignature,
  normalizeText,
  sanitizeField,
} from '../lib/antiDuplication';
import {
  extractUniqueFamilyNames,
  extractUniqueVillages,
  findExactMemberMatchByName,
  MemberSuggestion,
} from '../lib/familyIntelligence';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import { saveOfflineAuthCredential } from '../lib/offlineAuth';
import { MentionTextarea } from './MentionTextarea';
import {
  canEditRegisteredMemberProfile,
  getInverseKinshipLabel,
  getKinshipRelationsForMember,
  getLineageBadgeClasses,
  getLineageShortLabel,
  getMemberSpouseIds,
  inferLineageFromAncestry,
  isNkangaTangaOrigin,
} from '../lib/lineage';
import { ensureLinkedFamilyMemberForUser } from '../lib/memberProvisioning';
import { cloneFileToMemory, uploadFamilyImage } from '../lib/mediaUpload';
import {
  applyOptimisticCollectionCache,
  enqueueOfflineReplay,
  fastCommit,
} from '../lib/offlineSyncQueue';
import {
  claimOrUpdateUsernameIndex,
  isValidUsername,
  normalizeUsernameInput,
} from '../lib/usernameIndex';
import { ChronologicalMarkerBar, ChronologicalTextView } from './ChronologicalTextView';
import { FamilyImage } from './FamilyImage';
import { FamilyNameAutocomplete } from './FamilyNameAutocomplete';
import { SmartSuggestInput, SmartSuggestOption } from './SmartSuggestInput';
import { LocationCascadeSelect } from './LocationCascadeSelect';
import { recordAuditLog } from '../lib/auditLogger';
import {
  CustomFieldType,
  CustomMemberField,
  DocumentType,
  FAMILY_ID,
  FamilyMember,
  FamilySettings,
  FIELD_LIMITS,
  KinshipAssertion,
  LineageType,
  MAX_IMAGE_UPLOAD_BYTES,
  MemberDirectoryEntry,
  PasswordSupportRequest,
  PlatformAccessStatus,
  sanitizePhoneDigits,
  UserAccount,
  UserRole,
  VitalStatus,
} from '../types/family';

interface ProfileModuleProps {
  currentUser: UserAccount;
  settings: FamilySettings;
  members?: FamilyMember[];
  directory?: MemberDirectoryEntry[];
  kinshipAssertions?: KinshipAssertion[];
  passwordRequests?: PasswordSupportRequest[];
  onProfileUpdated: (updated: UserAccount) => void;
}

type RelativeRelationType = 'Pai' | 'Mãe' | 'Filho(a)' | 'Cônjuge' | 'Irmão / Irmã';

const ROLE_LABELS: Record<UserRole, string> = {
  super_admin: 'Administrador Geral',
  elder: 'Mais Velho(a) da Família',
  treasurer: 'Tesoureiro(a)',
  secretary: 'Secretário(a)',
  member: 'Membro',
};

export const ProfileModule: React.FC<ProfileModuleProps> = ({
  currentUser,
  settings,
  members = [],
  directory = [],
  kinshipAssertions = [],
  passwordRequests = [],
  onProfileUpdated,
}) => {
  const linkedMember = useMemo(
    () =>
      (currentUser.linkedMemberId
        ? members.find((m) => m.id === currentUser.linkedMemberId)
        : undefined) || members.find((m) => m.linkedUid === currentUser.uid),
    [members, currentUser.linkedMemberId, currentUser.uid]
  );

  const isCoreFamily =
    currentUser.role === 'super_admin' ||
    currentUser.role === 'elder' ||
    (currentUser.profileCategory !== 'amigo' &&
      currentUser.profileCategory !== 'convidado' &&
      currentUser.lineageType !== 'amigo' &&
      currentUser.lineageType !== 'convidado');

  const isPrivilegedManager =
    isCoreFamily &&
    (currentUser.role === 'super_admin' ||
      currentUser.role === 'elder' ||
      currentUser.role === 'secretary');

  const canEditMemberDoc = (target?: FamilyMember | null) =>
    canEditRegisteredMemberProfile(target, {
      uid: currentUser.uid,
      role: currentUser.role,
      isCoreFamily,
    });

  const auditActor = {
    uid: currentUser.uid,
    displayName: currentUser.displayName || 'Membro Familiar',
    role: currentUser.role,
  };

  const familySuggestions = useMemo(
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

  type ProfilePersonSuggest = {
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

  const allRegisteredPersonOptions: SmartSuggestOption<ProfilePersonSuggest>[] = useMemo(() => {
    const items: SmartSuggestOption<ProfilePersonSuggest>[] = [];
    const seen = new Set<string>();
    const ownId = linkedMember?.id;
    for (const m of members) {
      if (ownId && m.id === ownId) continue;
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
      if (!k || seen.has(k) || d.uid === currentUser.uid) continue;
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
  }, [members, directory, settings.familyName, linkedMember?.id, currentUser.uid]);

  const fatherPersonOptions = useMemo(
    () => allRegisteredPersonOptions.filter((opt) => opt.data?.gender !== 'F'),
    [allRegisteredPersonOptions]
  );

  const motherPersonOptions = useMemo(
    () => allRegisteredPersonOptions.filter((opt) => opt.data?.gender !== 'M'),
    [allRegisteredPersonOptions]
  );

  const [username, setUsername] = useState(currentUser.username || '');
  const [displayName, setDisplayName] = useState(currentUser.displayName || '');
  const [familyName, setFamilyName] = useState(
    currentUser.familyName || settings.familyName || 'Ne Nkanga'
  );
  const [village, setVillage] = useState(currentUser.village || 'Tanga');
  const [birthDate, setBirthDate] = useState(currentUser.birthDate || '');
  const [gender, setGender] = useState<'M' | 'F'>(currentUser.gender || 'M');
  const [fatherName, setFatherName] = useState(currentUser.fatherName || '');
  const [fatherFamilyName, setFatherFamilyName] = useState(
    currentUser.fatherFamilyName || ''
  );
  const [fatherVillage, setFatherVillage] = useState(currentUser.fatherVillage || '');
  const [fatherCountry, setFatherCountry] = useState(
    currentUser.fatherCountry || linkedMember?.fatherCountry || 'Angola'
  );
  const [fatherProvince, setFatherProvince] = useState(
    currentUser.fatherProvince || linkedMember?.fatherProvince || 'Zaire'
  );
  const [fatherMunicipality, setFatherMunicipality] = useState(
    currentUser.fatherMunicipality || linkedMember?.fatherMunicipality || ''
  );
  const [fatherPhotoFile, setFatherPhotoFile] = useState<File | null>(null);
  const [fatherPhotoPreview, setFatherPhotoPreview] = useState<string | null>(
    currentUser.fatherPhotoUrl || linkedMember?.fatherPhotoUrl || null
  );
  const [fatherId, setFatherId] = useState(linkedMember?.fatherId || '');

  const [motherName, setMotherName] = useState(currentUser.motherName || '');
  const [motherFamilyName, setMotherFamilyName] = useState(
    currentUser.motherFamilyName || ''
  );
  const [motherVillage, setMotherVillage] = useState(currentUser.motherVillage || '');
  const [motherCountry, setMotherCountry] = useState(
    currentUser.motherCountry || linkedMember?.motherCountry || 'Angola'
  );
  const [motherProvince, setMotherProvince] = useState(
    currentUser.motherProvince || linkedMember?.motherProvince || 'Zaire'
  );
  const [motherMunicipality, setMotherMunicipality] = useState(
    currentUser.motherMunicipality || linkedMember?.motherMunicipality || ''
  );
  const [motherPhotoFile, setMotherPhotoFile] = useState<File | null>(null);
  const [motherPhotoPreview, setMotherPhotoPreview] = useState<string | null>(
    currentUser.motherPhotoUrl || linkedMember?.motherPhotoUrl || null
  );
  const [motherId, setMotherId] = useState(linkedMember?.motherId || '');

  const [country, setCountry] = useState(currentUser.country || 'Angola');
  const [provinceOrCity, setProvinceOrCity] = useState(
    currentUser.provinceOrCity || 'Luanda'
  );
  const [municipality, setMunicipality] = useState(
    currentUser.municipality || linkedMember?.municipality || ''
  );
  const [phone, setPhone] = useState(sanitizePhoneDigits(currentUser.phone || ''));
  const [address, setAddress] = useState(currentUser.address || '');
  const [documentType, setDocumentType] = useState<DocumentType>(
    currentUser.documentType || 'BI'
  );
  const [documentNumber, setDocumentNumber] = useState(
    currentUser.documentNumber || ''
  );

  const [occupation, setOccupation] = useState(linkedMember?.occupation || '');
  const [biography, setBiography] = useState(linkedMember?.biography || '');
  const [autobiography, setAutobiography] = useState(linkedMember?.autobiography || '');
  const [customFields, setCustomFields] = useState<CustomMemberField[]>(
    linkedMember?.customFields || []
  );
  const [newFieldLabel, setNewFieldLabel] = useState('');
  const [newFieldType, setNewFieldType] = useState<CustomFieldType>('text');
  const [newFieldValue, setNewFieldValue] = useState('');

  useEffect(() => {
    if (!linkedMember) return;
    setOccupation(linkedMember.occupation || '');
    setBiography(linkedMember.biography || '');
    setAutobiography(linkedMember.autobiography || '');
    setCustomFields(linkedMember.customFields || []);
    if (linkedMember.fatherId) setFatherId(linkedMember.fatherId);
    if (linkedMember.motherId) setMotherId(linkedMember.motherId);
  }, [
    linkedMember?.id,
    linkedMember?.occupation,
    linkedMember?.biography,
    linkedMember?.autobiography,
    linkedMember?.customFields,
    linkedMember?.fatherId,
    linkedMember?.motherId,
  ]);

  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(
    currentUser.photoUrl || null
  );
  const [saving, setSaving] = useState(false);
  const [uploadingPhotoOnly, setUploadingPhotoOnly] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Security & Credentials State
  const [secError, setSecError] = useState<string | null>(null);
  const [secSuccess, setSecSuccess] = useState<string | null>(null);
  const [newEmailInput, setNewEmailInput] = useState('');
  const [emailConfirmPassword, setEmailConfirmPassword] = useState('');
  const [updatingEmail, setUpdatingEmail] = useState(false);

  const [currentPwd, setCurrentPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmNewPwd, setConfirmNewPwd] = useState('');
  const [showPwdFields, setShowPwdFields] = useState(false);
  const [updatingPwd, setUpdatingPwd] = useState(false);

  const [adminHelpReason, setAdminHelpReason] = useState('');
  const [sendingAdminHelp, setSendingAdminHelp] = useState(false);

  // Add / Link Related Person Inside Profile State
  const [relType, setRelType] = useState<RelativeRelationType>('Filho(a)');
  const [relNameInput, setRelNameInput] = useState('');
  const [relMatchedMemberId, setRelMatchedMemberId] = useState<string>('');
  const [relMatchedNote, setRelMatchedNote] = useState<string | null>(null);
  const [relFamilyName, setRelFamilyName] = useState(
    settings.familyName || 'Ne Nkanga'
  );
  const [relVillage, setRelVillage] = useState(settings.village || 'Tanga');
  const [relGender, setRelGender] = useState<'M' | 'F'>('M');
  const [relBirthDate, setRelBirthDate] = useState('');
  const [relCountry, setRelCountry] = useState('Angola');
  const [relCity, setRelCity] = useState('Luanda');
  const [relMunicipality, setRelMunicipality] = useState('Luanda');
  const [relVitalStatus, setRelVitalStatus] = useState<VitalStatus>('alive');
  const [relNotes, setRelNotes] = useState('');
  const [relPhotoFile, setRelPhotoFile] = useState<File | null>(null);
  const [relPhotoPreview, setRelPhotoPreview] = useState<string | null>(null);
  const [relFatherName, setRelFatherName] = useState('');
  const [relFatherFamilyName, setRelFatherFamilyName] = useState('');
  const [relFatherVillage, setRelFatherVillage] = useState('Tanga');
  const [relFatherCountry, setRelFatherCountry] = useState('Angola');
  const [relFatherProvince, setRelFatherProvince] = useState('Zaire');
  const [relFatherMunicipality, setRelFatherMunicipality] = useState('Nóqui');
  const [relFatherPhotoFile, setRelFatherPhotoFile] = useState<File | null>(null);
  const [relFatherPhotoPreview, setRelFatherPhotoPreview] = useState<string | null>(null);
  const [relMotherName, setRelMotherName] = useState('');
  const [relMotherFamilyName, setRelMotherFamilyName] = useState('');
  const [relMotherVillage, setRelMotherVillage] = useState('Tanga');
  const [relMotherCountry, setRelMotherCountry] = useState('Angola');
  const [relMotherProvince, setRelMotherProvince] = useState('Zaire');
  const [relMotherMunicipality, setRelMotherMunicipality] = useState('Nóqui');
  const [relMotherPhotoFile, setRelMotherPhotoFile] = useState<File | null>(null);
  const [relMotherPhotoPreview, setRelMotherPhotoPreview] = useState<string | null>(null);
  const [savingRelative, setSavingRelative] = useState(false);
  const [relError, setRelError] = useState<string | null>(null);
  const [relSuccess, setRelSuccess] = useState<string | null>(null);

  const myComputedKinships = useMemo(() => {
    if (!linkedMember) return [];
    return getKinshipRelationsForMember(linkedMember.id, members, 3);
  }, [linkedMember, members]);

  const myPersistedKinships = useMemo(() => {
    if (!linkedMember) return [];
    return kinshipAssertions.filter(
      (k) => k.fromMemberId === linkedMember.id || k.toMemberId === linkedMember.id
    );
  }, [linkedMember, kinshipAssertions]);

  const authUser = auth.currentUser;
  const hasPasswordProvider = Boolean(
    authUser?.providerData.some((p) => p.providerId === 'password')
  );
  const authEmailDiffers = Boolean(
    authUser?.email &&
      authUser.email.toLowerCase() !== currentUser.email.toLowerCase()
  );
  const myPasswordRequests = passwordRequests.filter(
    (r) => r.requesterUid === currentUser.uid
  );

  const handlePhotoFileSelected = async (rawFile: File | undefined) => {
    setError(null);
    setSuccess(null);
    if (!rawFile) return;
    if (rawFile.size > MAX_IMAGE_UPLOAD_BYTES) {
      setError('A fotografia de perfil excede o limite máximo de 15 MB.');
      return;
    }

    let bufferedFile: File;
    try {
      bufferedFile = await cloneFileToMemory(rawFile);
    } catch {
      setError('Não foi possível ler os dados da fotografia selecionada.');
      return;
    }

    setPhotoFile(bufferedFile);
    setPhotoPreview(URL.createObjectURL(bufferedFile));

    setUploadingPhotoOnly(true);
    try {
      const uploaded = await uploadFamilyImage(bufferedFile);
      const isLiveOnline = Boolean(navigator.onLine && auth.currentUser);
      const targetMemberObj =
        linkedMember ||
        (currentUser.linkedMemberId
          ? members.find((m) => m.id === currentUser.linkedMemberId)
          : undefined);
      const memberIdTarget =
        targetMemberObj && canEditMemberDoc(targetMemberObj) ? targetMemberObj.id : undefined;
      const dirPayload = {
        uid: currentUser.uid,
        familyId: FAMILY_ID,
        displayName: currentUser.displayName,
        role: currentUser.role,
        profileCategory: currentUser.profileCategory || 'familia',
        lineageType: currentUser.lineageType || 'familia_materna',
        ...(currentUser.familyName ? { familyName: currentUser.familyName } : {}),
        village: currentUser.village,
        ...(currentUser.country ? { country: currentUser.country } : {}),
        ...(currentUser.provinceOrCity ? { provinceOrCity: currentUser.provinceOrCity } : {}),
        photoUrl: uploaded.url,
        status: 'active' as const,
      };

      if (!isLiveOnline) {
        enqueueOfflineReplay({
          label: 'Atualização da fotografia de perfil',
          collectionName: 'users',
          docId: currentUser.uid,
          opType: 'update',
          payload: { photoUrl: uploaded.url },
          timestampFields: ['updatedAt'],
        });
        enqueueOfflineReplay({
          label: 'Fotografia no diretório familiar',
          collectionName: 'memberDirectory',
          docId: currentUser.uid,
          opType: 'set',
          merge: true,
          payload: dirPayload,
          timestampFields: ['updatedAt'],
        }, { silentToast: true });
        if (memberIdTarget) {
          enqueueOfflineReplay({
            label: 'Fotografia na ficha familiar',
            collectionName: 'members',
            docId: memberIdTarget,
            opType: 'update',
            payload: { photoUrl: uploaded.url },
            timestampFields: ['updatedAt'],
          }, { silentToast: true });
        }
      } else {
        const now = serverTimestamp();
        const batch = writeBatch(db);
        batch.update(doc(db, 'users', currentUser.uid), {
          photoUrl: uploaded.url,
          updatedAt: now,
        });
        batch.set(
          doc(db, 'memberDirectory', currentUser.uid),
          { ...dirPayload, updatedAt: now },
          { merge: true }
        );
        await fastCommit(
          'Atualização da fotografia de perfil',
          `users/${currentUser.uid}`,
          batch.commit()
        );

        if (memberIdTarget) {
          await fastCommit(
            'Sincronização da foto na ficha familiar',
            `members/${memberIdTarget}`,
            updateDoc(doc(db, 'members', memberIdTarget), {
              photoUrl: uploaded.url,
              updatedAt: serverTimestamp(),
            })
          );
        }
      }

      if (memberIdTarget) {
        applyOptimisticCollectionCache<FamilyMember>('members', (prev) =>
          prev.map((m) => (m.id === memberIdTarget ? { ...m, photoUrl: uploaded.url } : m))
        );
      }

      void recordAuditLog(
        auditActor,
        'ATUALIZAR_FOTO_PERFIL',
        `Fotografia de perfil atualizada (${currentUser.displayName}).`,
        currentUser.uid,
        {
          category: 'membros',
          severity: 'info',
          targetType: 'user',
          targetName: currentUser.displayName,
        }
      );

      const updated: UserAccount = {
        ...currentUser,
        photoUrl: uploaded.url,
      };
      setPhotoFile(null);
      setPhotoPreview(uploaded.url);
      onProfileUpdated(updated);
      setSuccess(
        isLiveOnline
          ? 'Fotografia de perfil atualizada com sucesso!'
          : 'Fotografia guardada localmente e colocada na fila para sincronização automática.'
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Não foi possível atualizar a fotografia de perfil.'
      );
    } finally {
      setUploadingPhotoOnly(false);
    }
  };

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSuccess(null);

    const cleanName = sanitizeField(displayName, 120);
    const cleanFamily = sanitizeField(familyName, FIELD_LIMITS.familyName);
    const cleanVillage = sanitizeField(village, FIELD_LIMITS.originVillage);

    if (cleanName.length < 2) {
      setError('O nome completo deve ter pelo menos 2 caracteres.');
      return;
    }
    if (cleanFamily.length < 2) {
      setError('Indique o nome da família.');
      return;
    }
    if (cleanVillage.length < 2) {
      setError('Indique a aldeia de origem.');
      return;
    }

    const isLiveOnline = Boolean(navigator.onLine && auth.currentUser);
    setSaving(true);
    try {
      let nextPhotoUrl = currentUser.photoUrl ? currentUser.photoUrl.slice(0, 400) : undefined;
      if (photoFile) {
        const uploaded = await uploadFamilyImage(photoFile);
        nextPhotoUrl = uploaded.url.slice(0, 400);
      }
      let nextFatherPhotoUrl = (currentUser.fatherPhotoUrl || linkedMember?.fatherPhotoUrl)?.slice(0, 400);
      if (fatherPhotoFile) {
        const uploadedF = await uploadFamilyImage(fatherPhotoFile);
        nextFatherPhotoUrl = uploadedF.url.slice(0, 400);
      }
      let nextMotherPhotoUrl = (currentUser.motherPhotoUrl || linkedMember?.motherPhotoUrl)?.slice(0, 400);
      if (motherPhotoFile) {
        const uploadedM = await uploadFamilyImage(motherPhotoFile);
        nextMotherPhotoUrl = uploadedM.url.slice(0, 400);
      }

      const cleanUsernameRaw = normalizeUsernameInput(username);
      let finalUsername = currentUser.username || '';
      if (cleanUsernameRaw) {
        if (!isValidUsername(cleanUsernameRaw)) {
          setError(
            'O nome de utilizador deve ter 3 a 40 caracteres (letras minúsculas, números, ".", "_" ou "-").'
          );
          setSaving(false);
          return;
        }
        if (isLiveOnline) {
          finalUsername = await claimOrUpdateUsernameIndex({
            uid: currentUser.uid,
            email: currentUser.email,
            username: cleanUsernameRaw,
            previousUsername: currentUser.username,
          });
        } else {
          finalUsername = cleanUsernameRaw;
        }
      }

      const cleanCountry = sanitizeField(country, FIELD_LIMITS.country) || 'Angola';
      const cleanCity = sanitizeField(provinceOrCity, FIELD_LIMITS.provinceOrCity);
      const cleanMunicipality = sanitizeField(municipality, FIELD_LIMITS.municipality);
      const cleanFatherName = sanitizeField(fatherName, FIELD_LIMITS.fullName);
      const cleanFatherFamily = sanitizeField(fatherFamilyName, FIELD_LIMITS.familyName);
      const cleanMotherName = sanitizeField(motherName, FIELD_LIMITS.fullName);
      const cleanMotherFamily = sanitizeField(motherFamilyName, FIELD_LIMITS.familyName);
      const cleanFatherVillage = sanitizeField(fatherVillage, FIELD_LIMITS.originVillage);
      const cleanMotherVillage = sanitizeField(motherVillage, FIELD_LIMITS.originVillage);
      const cleanFatherCountry = sanitizeField(fatherCountry, FIELD_LIMITS.country);
      const cleanFatherProvince = sanitizeField(fatherProvince, FIELD_LIMITS.provinceOrCity);
      const cleanFatherMunicipality = sanitizeField(fatherMunicipality, FIELD_LIMITS.municipality);
      const cleanMotherCountry = sanitizeField(motherCountry, FIELD_LIMITS.country);
      const cleanMotherProvince = sanitizeField(motherProvince, FIELD_LIMITS.provinceOrCity);
      const cleanMotherMunicipality = sanitizeField(motherMunicipality, FIELD_LIMITS.municipality);
      const cleanPhone = sanitizePhoneDigits(phone);
      const cleanAddress = sanitizeField(address, FIELD_LIMITS.address);
      const cleanDocNum = sanitizeField(documentNumber, FIELD_LIMITS.documentNumber);
      const cleanBirth = birthDate.trim().slice(0, 16);

      // Auto-resolve parent IDs by name when typed directly
      const resolvedFatherId =
        fatherId ||
        (cleanFatherName
          ? findExactMemberMatchByName(cleanFatherName, members, 'M', linkedMember?.id)?.id || ''
          : '');
      const resolvedMotherId =
        motherId ||
        (cleanMotherName
          ? findExactMemberMatchByName(cleanMotherName, members, 'F', linkedMember?.id)?.id || ''
          : '');

      const userUpdatePlain: Record<string, unknown> = {
        ...(finalUsername ? { username: finalUsername } : {}),
        displayName: cleanName,
        familyName: cleanFamily,
        village: cleanVillage,
        gender,
        country: cleanCountry,
        documentType,
      };
      if (cleanCity) userUpdatePlain.provinceOrCity = cleanCity;
      if (cleanMunicipality) userUpdatePlain.municipality = cleanMunicipality;
      if (cleanBirth) userUpdatePlain.birthDate = cleanBirth;
      if (cleanFatherName) userUpdatePlain.fatherName = cleanFatherName;
      if (cleanFatherFamily) userUpdatePlain.fatherFamilyName = cleanFatherFamily;
      if (cleanMotherName) userUpdatePlain.motherName = cleanMotherName;
      if (cleanMotherFamily) userUpdatePlain.motherFamilyName = cleanMotherFamily;
      if (cleanFatherVillage) userUpdatePlain.fatherVillage = cleanFatherVillage;
      if (cleanMotherVillage) userUpdatePlain.motherVillage = cleanMotherVillage;
      if (cleanFatherCountry) userUpdatePlain.fatherCountry = cleanFatherCountry;
      if (cleanFatherProvince) userUpdatePlain.fatherProvince = cleanFatherProvince;
      if (cleanFatherMunicipality) userUpdatePlain.fatherMunicipality = cleanFatherMunicipality;
      if (nextFatherPhotoUrl) userUpdatePlain.fatherPhotoUrl = nextFatherPhotoUrl;
      if (cleanMotherCountry) userUpdatePlain.motherCountry = cleanMotherCountry;
      if (cleanMotherProvince) userUpdatePlain.motherProvince = cleanMotherProvince;
      if (cleanMotherMunicipality) userUpdatePlain.motherMunicipality = cleanMotherMunicipality;
      if (nextMotherPhotoUrl) userUpdatePlain.motherPhotoUrl = nextMotherPhotoUrl;
      if (cleanPhone) userUpdatePlain.phone = cleanPhone;
      if (cleanAddress) userUpdatePlain.address = cleanAddress;
      if (cleanDocNum) userUpdatePlain.documentNumber = cleanDocNum;
      if (nextPhotoUrl) userUpdatePlain.photoUrl = nextPhotoUrl;

      const dirUpdatePlain: Record<string, unknown> = {
        uid: currentUser.uid,
        familyId: FAMILY_ID,
        ...(finalUsername ? { username: finalUsername } : {}),
        displayName: cleanName,
        role: currentUser.role,
        profileCategory: currentUser.profileCategory || 'familia',
        lineageType: currentUser.lineageType || 'familia_materna',
        familyName: cleanFamily,
        village: cleanVillage,
        country: cleanCountry,
        ...(cleanCity ? { provinceOrCity: cleanCity } : {}),
        ...(nextPhotoUrl ? { photoUrl: nextPhotoUrl } : {}),
        status: 'active',
      };

      let effectiveMemberId = linkedMember?.id || currentUser.linkedMemberId || null;

      if (!isLiveOnline) {
        enqueueOfflineReplay({
          label: 'Atualização do meu perfil',
          collectionName: 'users',
          docId: currentUser.uid,
          opType: 'update',
          payload: userUpdatePlain,
          timestampFields: ['updatedAt'],
        });
        enqueueOfflineReplay({
          label: 'Diretório do meu perfil',
          collectionName: 'memberDirectory',
          docId: currentUser.uid,
          opType: 'set',
          merge: true,
          payload: dirUpdatePlain,
          timestampFields: ['updatedAt'],
        }, { silentToast: true });
      } else {
        const now = serverTimestamp();
        const batch = writeBatch(db);
        batch.update(doc(db, 'users', currentUser.uid), {
          ...userUpdatePlain,
          updatedAt: now,
        });
        batch.set(
          doc(db, 'memberDirectory', currentUser.uid),
          { ...dirUpdatePlain, updatedAt: now },
          { merge: true }
        );
        await fastCommit('Atualização do meu perfil', `users/${currentUser.uid}`, batch.commit(), {
          toastOnSuccess: true,
        });

        if (!effectiveMemberId && isCoreFamily) {
          effectiveMemberId = await ensureLinkedFamilyMemberForUser(
            {
              ...currentUser,
              displayName: cleanName,
              familyName: cleanFamily,
              village: cleanVillage,
              gender,
              country: cleanCountry,
              ...(cleanCity ? { provinceOrCity: cleanCity } : {}),
              ...(cleanMunicipality ? { municipality: cleanMunicipality } : {}),
              ...(cleanBirth ? { birthDate: cleanBirth } : {}),
              ...(cleanFatherName ? { fatherName: cleanFatherName } : {}),
              ...(cleanFatherFamily ? { fatherFamilyName: cleanFatherFamily } : {}),
              ...(cleanMotherName ? { motherName: cleanMotherName } : {}),
              ...(cleanMotherFamily ? { motherFamilyName: cleanMotherFamily } : {}),
              ...(cleanFatherVillage ? { fatherVillage: cleanFatherVillage } : {}),
              ...(cleanMotherVillage ? { motherVillage: cleanMotherVillage } : {}),
              ...(cleanFatherCountry ? { fatherCountry: cleanFatherCountry } : {}),
              ...(cleanFatherProvince ? { fatherProvince: cleanFatherProvince } : {}),
              ...(cleanFatherMunicipality ? { fatherMunicipality: cleanFatherMunicipality } : {}),
              ...(nextFatherPhotoUrl ? { fatherPhotoUrl: nextFatherPhotoUrl } : {}),
              ...(cleanMotherCountry ? { motherCountry: cleanMotherCountry } : {}),
              ...(cleanMotherProvince ? { motherProvince: cleanMotherProvince } : {}),
              ...(cleanMotherMunicipality ? { motherMunicipality: cleanMotherMunicipality } : {}),
              ...(nextMotherPhotoUrl ? { motherPhotoUrl: nextMotherPhotoUrl } : {}),
              ...(finalUsername ? { username: finalUsername } : {}),
              ...(nextPhotoUrl ? { photoUrl: nextPhotoUrl } : {}),
            },
            members,
            settings
          );
        }
      }

      const effectiveMemberObj =
        (effectiveMemberId ? members.find((m) => m.id === effectiveMemberId) : undefined) ||
        linkedMember;
      if (effectiveMemberId && (!effectiveMemberObj || canEditMemberDoc(effectiveMemberObj))) {
        const residesInAngola = cleanCountry.toLowerCase() === 'angola';
        const cleanOccupation = sanitizeField(occupation, 120);
        const cleanBio = sanitizeField(biography, FIELD_LIMITS.biography);
        const cleanAutobio = sanitizeField(autobiography, FIELD_LIMITS.autobiography);
        const sanitizedCustomFields: CustomMemberField[] = customFields
          .map((cf, idx) => ({
            id: sanitizeField(cf.id || `cf_${idx + 1}`, 64) || `cf_${idx + 1}`,
            label: sanitizeField(cf.label, 80),
            fieldType: cf.fieldType,
            value: sanitizeField(cf.value, 400),
          }))
          .filter((cf) => {
            if (!cf.label) return false;
            if (cf.fieldType === 'url' && cf.value) {
              return /^https?:\/\//i.test(cf.value);
            }
            return true;
          })
          .slice(0, 25);

        const memberUpdatePlain: Record<string, unknown> = {
          country: cleanCountry,
          ...(cleanCity ? { provinceOrCity: cleanCity } : {}),
          ...(cleanMunicipality ? { municipality: cleanMunicipality } : {}),
          residesInAngola,
          familyName: cleanFamily,
          ...(finalUsername ? { username: finalUsername } : {}),
          ...(resolvedFatherId ? { fatherId: resolvedFatherId } : {}),
          ...(resolvedMotherId ? { motherId: resolvedMotherId } : {}),
          ...(cleanFatherName ? { fatherName: cleanFatherName } : {}),
          ...(cleanFatherFamily ? { fatherFamilyName: cleanFatherFamily } : {}),
          ...(cleanMotherName ? { motherName: cleanMotherName } : {}),
          ...(cleanMotherFamily ? { motherFamilyName: cleanMotherFamily } : {}),
          ...(cleanFatherVillage ? { fatherVillage: cleanFatherVillage } : {}),
          ...(cleanMotherVillage ? { motherVillage: cleanMotherVillage } : {}),
          ...(cleanFatherCountry ? { fatherCountry: cleanFatherCountry } : {}),
          ...(cleanFatherProvince ? { fatherProvince: cleanFatherProvince } : {}),
          ...(cleanFatherMunicipality ? { fatherMunicipality: cleanFatherMunicipality } : {}),
          ...(nextFatherPhotoUrl ? { fatherPhotoUrl: nextFatherPhotoUrl } : {}),
          ...(cleanMotherCountry ? { motherCountry: cleanMotherCountry } : {}),
          ...(cleanMotherProvince ? { motherProvince: cleanMotherProvince } : {}),
          ...(cleanMotherMunicipality ? { motherMunicipality: cleanMotherMunicipality } : {}),
          ...(nextMotherPhotoUrl ? { motherPhotoUrl: nextMotherPhotoUrl } : {}),
          occupation: cleanOccupation,
          biography: cleanBio,
          autobiography: cleanAutobio,
          customFields: sanitizedCustomFields,
          ...(nextPhotoUrl ? { photoUrl: nextPhotoUrl } : {}),
        };

        if (!isLiveOnline) {
          enqueueOfflineReplay({
            label: `Biografia e ficha familiar (${cleanName})`,
            collectionName: 'members',
            docId: effectiveMemberId,
            opType: 'update',
            payload: memberUpdatePlain,
            timestampFields: ['updatedAt'],
          }, { silentToast: true });
        } else {
          await fastCommit(
            'Sincronização da ficha familiar',
            `members/${effectiveMemberId}`,
            updateDoc(doc(db, 'members', effectiveMemberId), {
              ...memberUpdatePlain,
              updatedAt: serverTimestamp(),
            }),
            { toastOnSuccess: true }
          );
        }

        applyOptimisticCollectionCache<FamilyMember>('members', (prev) =>
          prev.map((m) =>
            m.id === effectiveMemberId
              ? ({ ...m, ...memberUpdatePlain } as FamilyMember)
              : m
          )
        );
      }

      applyOptimisticCollectionCache<MemberDirectoryEntry>('memberDirectory', (prev) => {
        const idx = prev.findIndex((d) => d.uid === currentUser.uid);
        if (idx === -1) return prev;
        const copy = [...prev];
        copy[idx] = { ...copy[idx], ...(dirUpdatePlain as Partial<MemberDirectoryEntry>) };
        return copy;
      });

      const updatedAccount: UserAccount = {
        ...currentUser,
        ...(effectiveMemberId ? { linkedMemberId: effectiveMemberId } : {}),
        ...(finalUsername ? { username: finalUsername } : {}),
        displayName: cleanName,
        familyName: cleanFamily,
        village: cleanVillage,
        gender,
        country: cleanCountry,
        ...(cleanCity ? { provinceOrCity: cleanCity } : {}),
        ...(cleanMunicipality ? { municipality: cleanMunicipality } : {}),
        ...(cleanBirth ? { birthDate: cleanBirth } : {}),
        ...(cleanFatherName ? { fatherName: cleanFatherName } : {}),
        ...(cleanFatherFamily ? { fatherFamilyName: cleanFatherFamily } : {}),
        ...(cleanMotherName ? { motherName: cleanMotherName } : {}),
        ...(cleanMotherFamily ? { motherFamilyName: cleanMotherFamily } : {}),
        ...(cleanFatherVillage ? { fatherVillage: cleanFatherVillage } : {}),
        ...(cleanMotherVillage ? { motherVillage: cleanMotherVillage } : {}),
        ...(cleanFatherCountry ? { fatherCountry: cleanFatherCountry } : {}),
        ...(cleanFatherProvince ? { fatherProvince: cleanFatherProvince } : {}),
        ...(cleanFatherMunicipality ? { fatherMunicipality: cleanFatherMunicipality } : {}),
        ...(nextFatherPhotoUrl ? { fatherPhotoUrl: nextFatherPhotoUrl } : {}),
        ...(cleanMotherCountry ? { motherCountry: cleanMotherCountry } : {}),
        ...(cleanMotherProvince ? { motherProvince: cleanMotherProvince } : {}),
        ...(cleanMotherMunicipality ? { motherMunicipality: cleanMotherMunicipality } : {}),
        ...(nextMotherPhotoUrl ? { motherPhotoUrl: nextMotherPhotoUrl } : {}),
        ...(cleanPhone ? { phone: cleanPhone } : {}),
        ...(cleanAddress ? { address: cleanAddress } : {}),
        documentType,
        ...(cleanDocNum ? { documentNumber: cleanDocNum } : {}),
        ...(nextPhotoUrl ? { photoUrl: nextPhotoUrl } : {}),
      };

      setPhotoFile(null);
      setFatherPhotoFile(null);
      setMotherPhotoFile(null);
      if (nextPhotoUrl) setPhotoPreview(nextPhotoUrl);
      if (nextFatherPhotoUrl) setFatherPhotoPreview(nextFatherPhotoUrl);
      if (nextMotherPhotoUrl) setMotherPhotoPreview(nextMotherPhotoUrl);
      if (finalUsername) setUsername(finalUsername);
      onProfileUpdated(updatedAccount);
      void recordAuditLog(
        auditActor,
        'UPDATE_PROFILE',
        `Perfil pessoal, filiação e biografia de ${cleanName} atualizados.`,
        currentUser.uid,
        {
          category: 'membros',
          severity: 'warning',
          targetType: 'user',
          targetName: cleanName,
          metadata: {
            village: cleanVillage,
            country: cleanCountry,
            residesInAngola: cleanCountry.toLowerCase() === 'angola',
            hasBiography: Boolean(biography.trim() || autobiography.trim()),
          },
        }
      );
      setSuccess(
        isLiveOnline
          ? 'Perfil, filiação, biografia e história sincronizados com sucesso!'
          : 'Perfil e biografia guardados no dispositivo e colocados na fila de sincronização automática!'
      );
    } catch (err) {
      if (err instanceof Error && !err.message.includes('Firestore')) {
        setError(err.message);
      } else {
        handleFirestoreError(err, OperationType.UPDATE, `users/${currentUser.uid}`);
      }
    } finally {
      setSaving(false);
    }
  };

  // Handle adding / linking a related person right from Meu Perfil
  const handleSelectRelativeSuggestion = (s: MemberSuggestion) => {
    const fullMember = s.memberId ? members.find((m) => m.id === s.memberId) : undefined;
    setRelNameInput(s.fullName);
    setRelFamilyName(s.familyName || settings.familyName || 'Ne Nkanga');
    setRelVillage(s.originVillage || 'Tanga');
    setRelGender(
      relType === 'Pai' ? 'M' : relType === 'Mãe' ? 'F' : s.gender
    );
    if (s.birthDate) setRelBirthDate(s.birthDate);
    if (s.country) setRelCountry(s.country);
    if (s.provinceOrCity) setRelCity(s.provinceOrCity);
    if (fullMember?.municipality) setRelMunicipality(fullMember.municipality);
    if (fullMember?.photoUrl) setRelPhotoPreview(fullMember.photoUrl);
    if (fullMember?.fatherName) setRelFatherName(fullMember.fatherName);
    if (fullMember?.fatherFamilyName) setRelFatherFamilyName(fullMember.fatherFamilyName);
    if (fullMember?.fatherVillage) setRelFatherVillage(fullMember.fatherVillage);
    if (fullMember?.fatherCountry) setRelFatherCountry(fullMember.fatherCountry);
    if (fullMember?.fatherProvince) setRelFatherProvince(fullMember.fatherProvince);
    if (fullMember?.fatherMunicipality) setRelFatherMunicipality(fullMember.fatherMunicipality);
    if (fullMember?.fatherPhotoUrl) setRelFatherPhotoPreview(fullMember.fatherPhotoUrl);
    if (fullMember?.motherName) setRelMotherName(fullMember.motherName);
    if (fullMember?.motherFamilyName) setRelMotherFamilyName(fullMember.motherFamilyName);
    if (fullMember?.motherVillage) setRelMotherVillage(fullMember.motherVillage);
    if (fullMember?.motherCountry) setRelMotherCountry(fullMember.motherCountry);
    if (fullMember?.motherProvince) setRelMotherProvince(fullMember.motherProvince);
    if (fullMember?.motherMunicipality) setRelMotherMunicipality(fullMember.motherMunicipality);
    if (fullMember?.motherPhotoUrl) setRelMotherPhotoPreview(fullMember.motherPhotoUrl);
    setRelVitalStatus(s.vitalStatus || 'alive');
    setRelMatchedMemberId(s.memberId || '');
    setRelMatchedNote(
      s.memberId
        ? `Membro já cadastrado (${s.memberCode || 'Ficha existente'}) — todos os dados foram preenchidos automaticamente.`
        : 'Utilizador registado na plataforma — dados preenchidos automaticamente.'
    );
  };

  const handleSaveRelatedPerson = async (e: React.FormEvent) => {
    e.preventDefault();
    setRelError(null);
    setRelSuccess(null);

    if (!isCoreFamily) {
      setRelError('Contas de Amigo ou Convidado não podem cadastrar novos familiares.');
      return;
    }

    const cleanRelName = sanitizeField(relNameInput, FIELD_LIMITS.fullName);
    if (cleanRelName.length < 3 || normalizeText(cleanRelName).length < 3) {
      setRelError('Indique o nome completo do familiar (mínimo 3 letras).');
      return;
    }

    const isLiveOnline = Boolean(navigator.onLine && auth.currentUser);
    const effectiveActorUid = auth.currentUser?.uid || currentUser.uid;
    setSavingRelative(true);
    try {

      // 1. Ensure current user has a linked FamilyMember document
      let myMemberId = linkedMember?.id || currentUser.linkedMemberId || null;
      if (!myMemberId && isLiveOnline) {
        myMemberId = await ensureLinkedFamilyMemberForUser(currentUser, members, settings);
      }
      if (!myMemberId) {
        setRelError('Não foi possível vincular a sua ficha familiar neste momento.');
        setSavingRelative(false);
        return;
      }

      const myMemberObj = members.find((m) => m.id === myMemberId);
      const myGen = myMemberObj?.generation || 2;
      const resolvedGender: 'M' | 'F' =
        relType === 'Pai' ? 'M' : relType === 'Mãe' ? 'F' : relGender;

      // 2. Try matching an existing member by ID or exact name
      let targetMember = relMatchedMemberId
        ? members.find((m) => m.id === relMatchedMemberId)
        : undefined;
      if (!targetMember) {
        targetMember = findExactMemberMatchByName(
          cleanRelName,
          members,
          relType === 'Pai' ? 'M' : relType === 'Mãe' ? 'F' : undefined,
          myMemberId
        );
      }

      const rawRelFamily = sanitizeField(relFamilyName, FIELD_LIMITS.familyName);
      const cleanRelFamily =
        rawRelFamily.length >= 2 ? rawRelFamily : settings.familyName || 'Ne Nkanga';
      const rawRelVillage = sanitizeField(relVillage, FIELD_LIMITS.originVillage);
      const cleanRelVillage =
        rawRelVillage.length >= 2 ? rawRelVillage : settings.village || 'Tanga';
      const rawRelCountry = sanitizeField(relCountry, FIELD_LIMITS.country);
      const cleanRelCountry = rawRelCountry.length >= 2 ? rawRelCountry : 'Angola';
      const rawRelCity = sanitizeField(relCity, FIELD_LIMITS.provinceOrCity);
      const cleanRelCity = rawRelCity.length >= 2 ? rawRelCity : cleanRelVillage;
      const cleanRelMunicipality = sanitizeField(relMunicipality, FIELD_LIMITS.municipality);
      const rawRelBirth = relBirthDate.trim().slice(0, 16);
      const cleanRelBirth = rawRelBirth.length >= 4 ? rawRelBirth : '1980-01-01';
      const cleanNote = sanitizeField(relNotes, FIELD_LIMITS.notes);

      let uploadedRelPhotoUrl: string | undefined;
      if (relPhotoFile) {
        const up = await uploadFamilyImage(relPhotoFile);
        uploadedRelPhotoUrl = up.url;
      }
      let uploadedRelFatherPhotoUrl: string | undefined;
      if (relFatherPhotoFile) {
        const upF = await uploadFamilyImage(relFatherPhotoFile);
        uploadedRelFatherPhotoUrl = upF.url;
      }
      let uploadedRelMotherPhotoUrl: string | undefined;
      if (relMotherPhotoFile) {
        const upM = await uploadFamilyImage(relMotherPhotoFile);
        uploadedRelMotherPhotoUrl = upM.url;
      }

      const cleanRelFatherName = sanitizeField(relFatherName, FIELD_LIMITS.fullName);
      const cleanRelFatherFamily = sanitizeField(relFatherFamilyName, FIELD_LIMITS.familyName);
      const cleanRelFatherVillage = sanitizeField(relFatherVillage, FIELD_LIMITS.originVillage);
      const cleanRelFatherCountry = sanitizeField(relFatherCountry, FIELD_LIMITS.country);
      const cleanRelFatherProvince = sanitizeField(relFatherProvince, FIELD_LIMITS.provinceOrCity);
      const cleanRelFatherMunicipality = sanitizeField(relFatherMunicipality, FIELD_LIMITS.municipality);
      const cleanRelMotherName = sanitizeField(relMotherName, FIELD_LIMITS.fullName);
      const cleanRelMotherFamily = sanitizeField(relMotherFamilyName, FIELD_LIMITS.familyName);
      const cleanRelMotherVillage = sanitizeField(relMotherVillage, FIELD_LIMITS.originVillage);
      const cleanRelMotherCountry = sanitizeField(relMotherCountry, FIELD_LIMITS.country);
      const cleanRelMotherProvince = sanitizeField(relMotherProvince, FIELD_LIMITS.provinceOrCity);
      const cleanRelMotherMunicipality = sanitizeField(relMotherMunicipality, FIELD_LIMITS.municipality);

      // 3. If not found in loaded members, create a brand-new member (or link identitySignature if it already exists in Firestore)
      let finalTargetId = targetMember?.id || '';
      let finalTargetName = targetMember?.fullName || cleanRelName;
      let createdNewMember = false;

      if (!finalTargetId) {
        const sig = await buildIdentitySignature(cleanRelName, cleanRelBirth);
        let existingSigSnap = null;
        if (navigator.onLine) {
          try {
            existingSigSnap = await getDocFromServer(doc(db, 'memberIdentityIndex', sig));
          } catch {
            try {
              existingSigSnap = await getDoc(doc(db, 'memberIdentityIndex', sig));
            } catch (sigErr: unknown) {
              const code = (sigErr as { code?: string })?.code || '';
              if (code !== 'unavailable' && code !== 'failed-precondition') {
                throw sigErr;
              }
            }
          }
        }
        const sigMemberId = existingSigSnap?.exists()
          ? (existingSigSnap.data().memberId as string | undefined)
          : undefined;
        let sigMemberExists = false;
        if (sigMemberId) {
          if (members.some((m) => m.id === sigMemberId)) {
            sigMemberExists = true;
          } else if (navigator.onLine) {
            try {
              const mSnap = await getDocFromServer(doc(db, 'members', sigMemberId));
              sigMemberExists = mSnap.exists();
            } catch (err: unknown) {
              const code = (err as { code?: string })?.code || '';
              sigMemberExists = code !== 'unavailable' && code !== 'failed-precondition';
            }
          }
        }
        if (sigMemberId && sigMemberExists && existingSigSnap?.exists()) {
          finalTargetId = sigMemberId;
          finalTargetName = (existingSigSnap.data().fullName as string) || cleanRelName;
        } else {
          const newId = `mem_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          const newCode = `NNK-${String(members.length + 1).padStart(3, '0')}`;
          const targetGen =
            relType === 'Pai' || relType === 'Mãe'
              ? Math.max(1, myGen - 1)
              : relType === 'Filho(a)'
              ? Math.min(12, myGen + 1)
              : myGen;

          let targetLineage: LineageType = 'familia_materna';
          if (relType === 'Cônjuge') {
            targetLineage = 'conjuge';
          } else if (relType === 'Filho(a)' && myMemberObj) {
            targetLineage = inferLineageFromAncestry({
              mother: myMemberObj.gender === 'F' ? myMemberObj : undefined,
              father: myMemberObj.gender === 'M' ? myMemberObj : undefined,
              fatherLineage: myMemberObj.gender === 'M' ? myMemberObj.lineageType : undefined,
              motherLineage: myMemberObj.gender === 'F' ? myMemberObj.lineageType : undefined,
              motherFamilyName:
                myMemberObj.gender === 'F'
                  ? currentUser.familyName || settings.familyName
                  : cleanRelMotherFamily,
              motherVillage:
                myMemberObj.gender === 'F'
                  ? currentUser.village || 'Tanga'
                  : cleanRelMotherVillage,
              fatherFamilyName:
                myMemberObj.gender === 'M'
                  ? currentUser.familyName || settings.familyName
                  : cleanRelFatherFamily,
              fatherVillage:
                myMemberObj.gender === 'M'
                  ? currentUser.village || 'Tanga'
                  : cleanRelFatherVillage,
              allMembers: members,
              fallback: myMemberObj.lineageType || 'familia_materna',
            }).lineageType;
          } else if (relType === 'Irmão / Irmã' && myMemberObj) {
            targetLineage = myMemberObj.lineageType || 'familia_materna';
          } else if (relType === 'Pai' || relType === 'Mãe') {
            targetLineage = isNkangaTangaOrigin(cleanRelFamily, cleanRelVillage)
              ? 'familia_materna'
              : 'conjuge';
          }

          const now = serverTimestamp();
          const childParentLinks: Record<string, unknown> = {};
          if (cleanRelFatherName) childParentLinks.fatherName = cleanRelFatherName;
          if (cleanRelFatherFamily) childParentLinks.fatherFamilyName = cleanRelFatherFamily;
          if (cleanRelFatherVillage) childParentLinks.fatherVillage = cleanRelFatherVillage;
          if (cleanRelFatherCountry) childParentLinks.fatherCountry = cleanRelFatherCountry;
          if (cleanRelFatherProvince) childParentLinks.fatherProvince = cleanRelFatherProvince;
          if (cleanRelFatherMunicipality) childParentLinks.fatherMunicipality = cleanRelFatherMunicipality;
          if (uploadedRelFatherPhotoUrl) childParentLinks.fatherPhotoUrl = uploadedRelFatherPhotoUrl.slice(0, 400);
          if (cleanRelMotherName) childParentLinks.motherName = cleanRelMotherName;
          if (cleanRelMotherFamily) childParentLinks.motherFamilyName = cleanRelMotherFamily;
          if (cleanRelMotherVillage) childParentLinks.motherVillage = cleanRelMotherVillage;
          if (cleanRelMotherCountry) childParentLinks.motherCountry = cleanRelMotherCountry;
          if (cleanRelMotherProvince) childParentLinks.motherProvince = cleanRelMotherProvince;
          if (cleanRelMotherMunicipality) childParentLinks.motherMunicipality = cleanRelMotherMunicipality;
          if (uploadedRelMotherPhotoUrl) childParentLinks.motherPhotoUrl = uploadedRelMotherPhotoUrl.slice(0, 400);

          if (relType === 'Filho(a)') {
            if (currentUser.gender === 'F') {
              childParentLinks.motherId = myMemberId;
              childParentLinks.motherName = currentUser.displayName;
              childParentLinks.motherFamilyName = currentUser.familyName || settings.familyName;
              childParentLinks.motherVillage = currentUser.village || 'Tanga';
            } else {
              childParentLinks.fatherId = myMemberId;
              childParentLinks.fatherName = currentUser.displayName;
              childParentLinks.fatherFamilyName = currentUser.familyName || settings.familyName;
              childParentLinks.fatherVillage = currentUser.village || 'Tanga';
            }
          } else if (relType === 'Irmão / Irmã' && myMemberObj) {
            if (myMemberObj.fatherId) childParentLinks.fatherId = myMemberObj.fatherId;
            if (myMemberObj.motherId) childParentLinks.motherId = myMemberObj.motherId;
            if (myMemberObj.fatherName && !childParentLinks.fatherName) {
              childParentLinks.fatherName = myMemberObj.fatherName;
            }
            if (myMemberObj.motherName && !childParentLinks.motherName) {
              childParentLinks.motherName = myMemberObj.motherName;
            }
          } else if (relType === 'Cônjuge') {
            childParentLinks.spouseId = myMemberId;
            childParentLinks.spouseIds = [myMemberId];
            childParentLinks.spouseNames = [currentUser.displayName];
          }

          const newMemberPlain: Record<string, unknown> = {
            familyId: FAMILY_ID,
            memberCode: newCode,
            fullName: cleanRelName,
            normalizedName: normalizeText(cleanRelName),
            familyName: cleanRelFamily,
            lineageType: targetLineage,
            gender: resolvedGender,
            birthDate: cleanRelBirth,
            vitalStatus: relVitalStatus,
            platformAccessStatus:
              relVitalStatus === 'deceased' ? 'offline_no_phone' : 'not_registered_yet',
            generation: targetGen,
            branchName: `Ramo Aldeia ${cleanRelVillage}`,
            ...childParentLinks,
            residesInAngola: cleanRelCountry.toLowerCase() === 'angola',
            country: cleanRelCountry,
            provinceOrCity: cleanRelCity,
            ...(cleanRelMunicipality ? { municipality: cleanRelMunicipality } : {}),
            originVillage: cleanRelVillage,
            ...(uploadedRelPhotoUrl ? { photoUrl: uploadedRelPhotoUrl.slice(0, 400) } : {}),
            identitySignature: sig,
            ...(relVitalStatus === 'deceased' ? { approvedForOfficialDoc: true } : {}),
            createdBy: effectiveActorUid,
          };

          const sigPlain: Record<string, unknown> = {
            familyId: FAMILY_ID,
            indexType: 'signature',
            memberId: newId,
            fullName: cleanRelName,
            country: cleanRelCountry,
            provinceOrCity: cleanRelCity,
            createdBy: effectiveActorUid,
          };

          const contactPlain: Record<string, unknown> = {
            familyId: FAMILY_ID,
            memberId: newId,
            ownerUid: effectiveActorUid,
            documentType: 'BI',
          };

          if (!isLiveOnline) {
            enqueueOfflineReplay({
              label: `Índice de identidade (${cleanRelName})`,
              collectionName: 'memberIdentityIndex',
              docId: sig,
              opType: 'set',
              payload: sigPlain,
              timestampFields: ['createdAt'],
            }, { silentToast: true });
            enqueueOfflineReplay({
              label: `Cadastro de familiar (${cleanRelName})`,
              collectionName: 'members',
              docId: newId,
              opType: 'set',
              payload: newMemberPlain,
              timestampFields: ['createdAt', 'updatedAt'],
            });
            enqueueOfflineReplay({
              label: `Contacto inicial (${cleanRelName})`,
              collectionName: 'memberContacts',
              docId: newId,
              opType: 'set',
              payload: contactPlain,
              timestampFields: ['updatedAt'],
            }, { silentToast: true });
          } else {
            const createAtomicRelative = async () => {
              const writeNow = serverTimestamp();
              const batch = writeBatch(db);
              batch.set(doc(db, 'memberIdentityIndex', sig), {
                ...sigPlain,
                createdAt: writeNow,
              });
              batch.set(doc(db, 'members', newId), {
                ...newMemberPlain,
                createdAt: writeNow,
                updatedAt: writeNow,
              });
              batch.set(doc(db, 'memberContacts', newId), {
                ...contactPlain,
                updatedAt: writeNow,
              });
              await batch.commit();
            };

            await fastCommit(
              `Cadastro de familiar (${cleanRelName})`,
              `members/${newId}`,
              createAtomicRelative(),
              { toastOnSuccess: true }
            );
          }

          applyOptimisticCollectionCache<FamilyMember>('members', (prev) => [
            {
              id: newId,
              ...(newMemberPlain as Omit<FamilyMember, 'id'>),
              createdAt: { seconds: Math.floor(Date.now() / 1000) },
            },
            ...prev.filter((m) => m.id !== newId),
          ]);

          finalTargetId = newId;
          finalTargetName = cleanRelName;
          createdNewMember = true;
        }
      }

      // 4. Persist kinship assertion + update structural parent/spouse links
      const relationPreset =
        relType === 'Cônjuge' ? 'Cônjuge (Esposo/Esposa)' : relType;
      const inversePreset = getInverseKinshipLabel(relationPreset);

      const alreadyRecorded = kinshipAssertions.some(
        (k) =>
          ((k.fromMemberId === myMemberId && k.toMemberId === finalTargetId) ||
            (k.fromMemberId === finalTargetId && k.toMemberId === myMemberId)) &&
          k.relationLabel.toLowerCase() === relationPreset.toLowerCase()
      );

      if (!alreadyRecorded && finalTargetId) {
        const kinshipId = `kin_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const kinshipPlain: Record<string, unknown> = {
          familyId: FAMILY_ID,
          fromMemberId: myMemberId,
          fromMemberName: sanitizeField(currentUser.displayName, FIELD_LIMITS.fullName),
          toMemberId: finalTargetId,
          toMemberName: sanitizeField(finalTargetName, FIELD_LIMITS.fullName),
          relationLabel: relationPreset,
          reverseRelationLabel: inversePreset,
          ...(cleanNote ? { notes: cleanNote } : {}),
          createdByUid: effectiveActorUid,
          createdByName:
            sanitizeField(currentUser.displayName || 'Familiar', 120).length >= 2
              ? sanitizeField(currentUser.displayName || 'Familiar', 120)
              : 'Familiar',
        };
        if (!isLiveOnline) {
          enqueueOfflineReplay({
            label: `Ligação de parentesco (${finalTargetName})`,
            collectionName: 'kinshipAssertions',
            docId: kinshipId,
            opType: 'set',
            payload: kinshipPlain,
            timestampFields: ['createdAt'],
          }, { silentToast: true });
        } else {
          await fastCommit(
            'Ligação de parentesco',
            'kinshipAssertions',
            addDoc(collection(db, 'kinshipAssertions'), {
              ...kinshipPlain,
              createdAt: serverTimestamp(),
            })
          );
        }
        applyOptimisticCollectionCache<KinshipAssertion>('kinshipAssertions', (prev) => [
          {
            id: kinshipId,
            ...(kinshipPlain as Omit<KinshipAssertion, 'id'>),
            createdAt: { seconds: Math.floor(Date.now() / 1000) },
          },
          ...prev,
        ]);
      }

      // Update structural link on current user's FamilyMember record if authorized
      if (myMemberObj && canEditMemberDoc(myMemberObj) && finalTargetId) {
        if (relType === 'Pai') {
          setFatherId(finalTargetId);
          setFatherName(finalTargetName);
          setFatherFamilyName(cleanRelFamily);
          setFatherVillage(cleanRelVillage);
          if (cleanRelCountry) setFatherCountry(cleanRelCountry);
          if (cleanRelCity) setFatherProvince(cleanRelCity);
          if (cleanRelMunicipality) setFatherMunicipality(cleanRelMunicipality);
          if (uploadedRelPhotoUrl) setFatherPhotoPreview(uploadedRelPhotoUrl);
          const patch = {
            fatherId: finalTargetId,
            fatherName: finalTargetName,
            fatherFamilyName: cleanRelFamily,
            fatherVillage: cleanRelVillage,
            ...(cleanRelCountry ? { fatherCountry: cleanRelCountry } : {}),
            ...(cleanRelCity ? { fatherProvince: cleanRelCity } : {}),
            ...(cleanRelMunicipality ? { fatherMunicipality: cleanRelMunicipality } : {}),
            ...(uploadedRelPhotoUrl ? { fatherPhotoUrl: uploadedRelPhotoUrl } : {}),
          };
          if (!isLiveOnline) {
            enqueueOfflineReplay({
              label: 'Vínculo de Pai',
              collectionName: 'members',
              docId: myMemberId,
              opType: 'update',
              payload: patch,
              timestampFields: ['updatedAt'],
            }, { silentToast: true });
          } else {
            await fastCommit(
              'Vínculo de Pai',
              `members/${myMemberId}`,
              updateDoc(doc(db, 'members', myMemberId), {
                ...patch,
                updatedAt: serverTimestamp(),
              })
            );
          }
        } else if (relType === 'Mãe') {
          setMotherId(finalTargetId);
          setMotherName(finalTargetName);
          setMotherFamilyName(cleanRelFamily);
          setMotherVillage(cleanRelVillage);
          if (cleanRelCountry) setMotherCountry(cleanRelCountry);
          if (cleanRelCity) setMotherProvince(cleanRelCity);
          if (cleanRelMunicipality) setMotherMunicipality(cleanRelMunicipality);
          if (uploadedRelPhotoUrl) setMotherPhotoPreview(uploadedRelPhotoUrl);
          const patch = {
            motherId: finalTargetId,
            motherName: finalTargetName,
            motherFamilyName: cleanRelFamily,
            motherVillage: cleanRelVillage,
            ...(cleanRelCountry ? { motherCountry: cleanRelCountry } : {}),
            ...(cleanRelCity ? { motherProvince: cleanRelCity } : {}),
            ...(cleanRelMunicipality ? { motherMunicipality: cleanRelMunicipality } : {}),
            ...(uploadedRelPhotoUrl ? { motherPhotoUrl: uploadedRelPhotoUrl } : {}),
          };
          if (!isLiveOnline) {
            enqueueOfflineReplay({
              label: 'Vínculo de Mãe',
              collectionName: 'members',
              docId: myMemberId,
              opType: 'update',
              payload: patch,
              timestampFields: ['updatedAt'],
            }, { silentToast: true });
          } else {
            await fastCommit(
              'Vínculo de Mãe',
              `members/${myMemberId}`,
              updateDoc(doc(db, 'members', myMemberId), {
                ...patch,
                updatedAt: serverTimestamp(),
              })
            );
          }
        } else if (relType === 'Cônjuge') {
          const existingSpouseIds = getMemberSpouseIds(myMemberObj);
          const nextSpouseIds = Array.from(new Set([...existingSpouseIds, finalTargetId])).slice(0, 10);
          const nextSpouseNames = Array.from(
            new Set([...(myMemberObj.spouseNames || []), finalTargetName])
          ).slice(0, 10);
          const patch = {
            spouseId: nextSpouseIds[0],
            spouseIds: nextSpouseIds,
            spouseNames: nextSpouseNames,
          };
          if (!isLiveOnline) {
            enqueueOfflineReplay({
              label: 'Vínculo Conjugal',
              collectionName: 'members',
              docId: myMemberId,
              opType: 'update',
              payload: patch,
              timestampFields: ['updatedAt'],
            }, { silentToast: true });
          } else {
            await fastCommit(
              'Vínculo Conjugal',
              `members/${myMemberId}`,
              updateDoc(doc(db, 'members', myMemberId), {
                ...patch,
                updatedAt: serverTimestamp(),
              })
            );
          }
        }
      }

      // If existing child was linked and user has permission to edit child's doc, link fatherId/motherId on the child too
      if (!createdNewMember && targetMember && relType === 'Filho(a)') {
        const canEditTarget = canEditMemberDoc(targetMember);
        if (canEditTarget) {
          const patch =
            currentUser.gender === 'F'
              ? { motherId: myMemberId, motherName: currentUser.displayName }
              : { fatherId: myMemberId, fatherName: currentUser.displayName };
          if (!isLiveOnline) {
            enqueueOfflineReplay({
              label: 'Vínculo Parental do Filho(a)',
              collectionName: 'members',
              docId: targetMember.id,
              opType: 'update',
              payload: patch,
              timestampFields: ['updatedAt'],
            }, { silentToast: true });
          } else {
            await fastCommit(
              'Vínculo Parental do Filho(a)',
              `members/${targetMember.id}`,
              updateDoc(doc(db, 'members', targetMember.id), {
                ...patch,
                updatedAt: serverTimestamp(),
              })
            );
          }
        }
      }

      void recordAuditLog(
        auditActor,
        createdNewMember ? 'CREATE_RELATIVE_MEMBER' : 'LINK_RELATIVE',
        createdNewMember
          ? `${finalTargetName} cadastrado(a) como ${relType} de ${currentUser.displayName}.`
          : `${finalTargetName} ligado(a) como ${relType} de ${currentUser.displayName}.`,
        finalTargetId || myMemberId
      );

      setRelSuccess(
        createdNewMember
          ? `${finalTargetName} cadastrado(a) como ${relType} e ligado(a) à sua árvore e documentos PDF.`
          : `${finalTargetName} ligado(a) como ${relType} e gravado(a) no histórico de parentesco.`
      );
      setRelNameInput('');
      setRelMatchedMemberId('');
      setRelMatchedNote(null);
      setRelBirthDate('');
      setRelNotes('');
      setRelPhotoFile(null);
      setRelPhotoPreview(null);
      setRelFatherName('');
      setRelFatherFamilyName('');
      setRelFatherPhotoFile(null);
      setRelFatherPhotoPreview(null);
      setRelMotherName('');
      setRelMotherFamilyName('');
      setRelMotherPhotoFile(null);
      setRelMotherPhotoPreview(null);
    } catch (err) {
      if (err instanceof Error && !err.message.includes('Firestore')) {
        setRelError(err.message);
      } else {
        handleFirestoreError(err, OperationType.WRITE, 'members/relative');
      }
    } finally {
      setSavingRelative(false);
    }
  };

  // Direct password update inside Meu Perfil (supports Email/Password AND Google accounts without sending a link)
  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setSecError(null);
    setSecSuccess(null);

    if (!authUser || !authUser.email) {
      setSecError('Sessão de autenticação indisponível. Inicie sessão novamente.');
      return;
    }
    if (hasPasswordProvider && !currentPwd) {
      setSecError('Introduza a sua palavra-passe atual para confirmar.');
      return;
    }
    if (newPwd.length < 6) {
      setSecError('A nova palavra-passe deve ter pelo menos 6 caracteres.');
      return;
    }
    if (newPwd !== confirmNewPwd) {
      setSecError('A confirmação da nova palavra-passe não coincide.');
      return;
    }

    setUpdatingPwd(true);
    try {
      if (hasPasswordProvider) {
        const cred = EmailAuthProvider.credential(authUser.email, currentPwd);
        await reauthenticateWithCredential(authUser, cred);
        await updatePassword(authUser, newPwd);
      } else {
        await reauthenticateWithPopup(authUser, new GoogleAuthProvider());
        const emailCred = EmailAuthProvider.credential(authUser.email, newPwd);
        await linkWithCredential(authUser, emailCred);
      }
      await saveOfflineAuthCredential(
        authUser.email,
        newPwd,
        currentUser.username,
        currentUser.uid
      );
      setCurrentPwd('');
      setNewPwd('');
      setConfirmNewPwd('');
      setSecSuccess('Palavra-passe atualizada diretamente no seu perfil com sucesso!');
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
        setSecError('A palavra-passe atual está incorreta.');
      } else if (code === 'auth/weak-password') {
        setSecError('Escolha uma palavra-passe mais forte (mínimo 6 caracteres).');
      } else if (code === 'auth/popup-closed-by-user') {
        setSecError('A confirmação Google foi cancelada antes de guardar a nova senha.');
      } else if (code === 'auth/requires-recent-login') {
        setSecError(
          'Por segurança, saia e volte a entrar na sua conta antes de alterar a palavra-passe.'
        );
      } else {
        setSecError(
          err instanceof Error
            ? err.message
            : 'Não foi possível alterar a palavra-passe.'
        );
      }
    } finally {
      setUpdatingPwd(false);
    }
  };

  const handleRequestEmailChange = async (e: React.FormEvent) => {
    e.preventDefault();
    setSecError(null);
    setSecSuccess(null);

    const cleanNewEmail = newEmailInput.trim().toLowerCase();
    if (!cleanNewEmail || !cleanNewEmail.includes('@')) {
      setSecError('Introduza um novo endereço de e-mail válido.');
      return;
    }
    if (!authUser || !authUser.email) {
      setSecError('Sessão de autenticação indisponível.');
      return;
    }
    if (cleanNewEmail === authUser.email.toLowerCase()) {
      setSecError('O novo e-mail é igual ao e-mail atual.');
      return;
    }
    if (hasPasswordProvider && !emailConfirmPassword) {
      setSecError('Introduza a sua palavra-passe atual para autorizar a alteração do e-mail.');
      return;
    }

    setUpdatingEmail(true);
    try {
      if (hasPasswordProvider && emailConfirmPassword) {
        const cred = EmailAuthProvider.credential(authUser.email, emailConfirmPassword);
        await reauthenticateWithCredential(authUser, cred);
      }
      await verifyBeforeUpdateEmail(authUser, cleanNewEmail);
      setNewEmailInput('');
      setEmailConfirmPassword('');
      setSecSuccess(
        `Confirmação enviada para ${cleanNewEmail}. Após validar, clique em "Sincronizar E-mail".`
      );
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
        setSecError('A palavra-passe atual está incorreta.');
      } else if (code === 'auth/email-already-in-use') {
        setSecError('Esse endereço de e-mail já está a ser utilizado noutra conta.');
      } else if (code === 'auth/requires-recent-login') {
        setSecError('Saia e volte a entrar para confirmar a alteração do e-mail.');
      } else {
        setSecError(
          err instanceof Error ? err.message : 'Não foi possível solicitar a alteração de e-mail.'
        );
      }
    } finally {
      setUpdatingEmail(false);
    }
  };

  const handleSyncAuthEmail = async () => {
    if (!authUser) return;
    setSecError(null);
    setSecSuccess(null);
    try {
      await authUser.reload();
      const verifiedAuthEmail = authUser.email;
      if (!verifiedAuthEmail) return;
      await updateDoc(doc(db, 'users', currentUser.uid), {
        email: verifiedAuthEmail,
        updatedAt: serverTimestamp(),
      });
      onProfileUpdated({
        ...currentUser,
        email: verifiedAuthEmail,
      });
      setSecSuccess(`E-mail do perfil sincronizado para ${verifiedAuthEmail}.`);
    } catch (err) {
      setSecError(
        err instanceof Error ? err.message : 'Ainda não foi possível sincronizar o e-mail.'
      );
    }
  };

  const handleRequestAdminPasswordHelp = async (e: React.FormEvent) => {
    e.preventDefault();
    setSecError(null);
    setSecSuccess(null);
    const cleanReason =
      sanitizeField(adminHelpReason, 400) ||
      'Solicito apoio do Administrador Geral para tratar da minha palavra-passe.';

    setSendingAdminHelp(true);
    try {
      const reqId = `pwreq_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const safeName = sanitizeField(currentUser.displayName, 120);
      const basePayload = {
        familyId: FAMILY_ID,
        requesterUid: currentUser.uid,
        requesterName: safeName.length >= 2 ? safeName : 'Membro Familiar',
        requesterEmail: currentUser.email,
        ...(currentUser.username ? { username: currentUser.username } : {}),
        reason: cleanReason,
        status: 'pending' as const,
      };
      const isOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isOnline) {
        enqueueOfflineReplay({
          label: 'Pedido de apoio de palavra-passe',
          collectionName: 'passwordSupportRequests',
          docId: reqId,
          opType: 'set',
          payload: basePayload,
          timestampFields: ['createdAt', 'updatedAt'],
        });
      } else {
        await fastCommit(
          'Pedido de apoio de palavra-passe',
          `passwordSupportRequests/${reqId}`,
          setDoc(doc(db, 'passwordSupportRequests', reqId), {
            ...basePayload,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
      }
      const nowSec = Math.floor(Date.now() / 1000);
      applyOptimisticCollectionCache<PasswordSupportRequest>('passwordSupportRequests', (prev) => [
        {
          id: reqId,
          ...basePayload,
          createdAt: { seconds: nowSec },
          updatedAt: { seconds: nowSec },
        },
        ...prev.filter((r) => r.id !== reqId),
      ]);
      setAdminHelpReason('');
      void recordAuditLog(
        auditActor,
        'SOLICITAR_APOIO_SENHA',
        `Pedido de apoio de palavra-passe enviado ao Administrador: ${cleanReason}`,
        reqId,
        {
          category: 'seguranca',
          severity: 'critical',
          targetType: 'user',
          targetName: currentUser.email,
          metadata: { requesterEmail: currentUser.email },
        }
      );
      setSecSuccess(
        !isOnline
          ? 'Pedido guardado offline no dispositivo. Será enviado ao Administrador assim que ficar online.'
          : 'Pedido enviado ao Administrador Geral!'
      );
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, 'passwordSupportRequests');
    } finally {
      setSendingAdminHelp(false);
    }
  };

  return (
    <div className="space-y-6 max-w-4xl">

      <div>
        <h1 className="text-2xl font-bold text-[#0A2E6E]">Meu Perfil</h1>
        <p className="text-sm text-slate-600 mt-1">
          Atualize a sua fotografia de perfil, biografia, autobiografia, parentes relacionados e credenciais de acesso.
        </p>
      </div>

      {/* Profile Header Card + Instant Avatar Change */}
      <div className="bg-white border border-[#DCE6F5] rounded-2xl p-6 flex flex-col sm:flex-row items-center sm:items-start gap-6">
        <div className="relative shrink-0">
          <div className="w-24 h-24 rounded-full bg-[#DCEEFF] border-2 border-[#F4B400] overflow-hidden flex items-center justify-center text-[#0A2E6E] font-extrabold text-xl">
            {photoPreview ? (
              <FamilyImage
                src={photoPreview}
                alt={currentUser.displayName}
                className="w-full h-full object-cover"
              />
            ) : (
              <UserIcon className="w-10 h-10 text-[#155EEF]" />
            )}
          </div>
          <label
            title="Alterar fotografia de perfil (até 15 MB)"
            className="absolute -bottom-1 -right-1 w-9 h-9 rounded-full bg-[#155EEF] text-white flex items-center justify-center border-2 border-white shadow cursor-pointer hover:bg-[#0A2E6E]"
          >
            <Camera className="w-4 h-4" />
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              disabled={uploadingPhotoOnly}
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                void handlePhotoFileSelected(file);
              }}
              className="hidden"
            />
          </label>
        </div>

        <div className="flex-1 text-center sm:text-left space-y-2 min-w-0">
          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2">
            <h2 className="text-xl font-extrabold text-[#0A2E6E]">
              {currentUser.displayName}
            </h2>
            {currentUser.username && (
              <span className="px-2 py-0.5 rounded bg-[#F2F6FC] border border-[#DCE6F5] text-xs font-bold text-[#155EEF]">
                @{currentUser.username}
              </span>
            )}
            <span
              className={`px-2.5 py-0.5 rounded text-xs font-bold ${getLineageBadgeClasses(
                linkedMember?.lineageType || currentUser.lineageType
              )}`}
            >
              {getLineageShortLabel(
                linkedMember?.lineageType || currentUser.lineageType,
                currentUser.profileCategory
              )}
            </span>
            {linkedMember && (
              <span className="px-2 py-0.5 rounded bg-[#DCEEFF] text-[#0A2E6E] text-xs font-bold tabular-nums">
                {linkedMember.memberCode} · {linkedMember.generation}ª Geração
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-4 text-xs text-slate-600">
            <span className="inline-flex items-center gap-1.5 font-semibold text-[#155EEF]">
              <ShieldCheck className="w-3.5 h-3.5" />
              {ROLE_LABELS[currentUser.role]}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Mail className="w-3.5 h-3.5 text-slate-400" />
              {currentUser.email}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <MapPin className="w-3.5 h-3.5 text-slate-400" />
              {currentUser.provinceOrCity || currentUser.village},{' '}
              {currentUser.country || 'Angola'}
            </span>
          </div>

          <div className="pt-1">
            <label className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg bg-[#F2F6FC] border border-[#DCE6F5] text-xs font-bold text-[#0A2E6E] hover:bg-blue-50 cursor-pointer">
              <Camera className="w-3.5 h-3.5 text-[#155EEF]" />
              <span>
                {uploadingPhotoOnly
                  ? 'A carregar fotografia...'
                  : 'Alterar Fotografia de Perfil (até 15 MB)'}
              </span>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                disabled={uploadingPhotoOnly}
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  void handlePhotoFileSelected(file);
                }}
                className="hidden"
              />
            </label>
          </div>
        </div>
      </div>

      {/* Editable Information, Biography & Autobiography Form */}
      <form
        onSubmit={handleSaveProfile}
        className="bg-white border border-[#DCE6F5] rounded-2xl p-6 space-y-5"
      >
        {error && (
          <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
            {error}
          </div>
        )}
        {success && (
          <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 font-semibold flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{success}</span>
          </div>
        )}

        <div>
          <h3 className="text-sm font-bold text-[#0A2E6E] flex items-center gap-2 mb-3">
            <Users className="w-4 h-4 text-[#155EEF]" />
            <span>Identificação Pessoal & Familiar</span>
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Nome Completo *
              </label>
              <input
                type="text"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                maxLength={120}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#155EEF]/30"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Nome de Utilizador (para Login)
              </label>
              <div className="relative">
                <span className="text-slate-400 text-xs font-bold absolute left-3 top-1/2 -translate-y-1/2">
                  @
                </span>
                <input
                  type="text"
                  value={username}
                  onChange={(e) => setUsername(normalizeUsernameInput(e.target.value))}
                  placeholder="ex: ngonga.manuel"
                  maxLength={FIELD_LIMITS.username}
                  className="w-full pl-7 pr-3 py-2 text-sm border border-slate-300 rounded-lg lowercase focus:outline-none focus:ring-2 focus:ring-[#155EEF]/30"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Nome da Família *
              </label>
              <FamilyNameAutocomplete
                value={familyName}
                onChange={setFamilyName}
                suggestions={familySuggestions}
                maxLength={FIELD_LIMITS.familyName}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-[#155EEF]/30"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Aldeia de Origem *
              </label>
              <SmartSuggestInput
                value={village}
                onChange={setVillage}
                options={villageSuggestOptions}
                maxLength={FIELD_LIMITS.originVillage}
                placeholder="Ex: Tanga"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                required
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5 sm:col-span-2">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Nascimento
                </label>
                <input
                  type="text"
                  value={birthDate}
                  onChange={(e) => setBirthDate(e.target.value)}
                  placeholder="AAAA-MM-DD"
                  maxLength={16}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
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
            </div>
          </div>
        </div>

        <div className="pt-3 border-t border-slate-100 space-y-4">
          <h3 className="text-sm font-bold text-[#0A2E6E]">
            Filiação, Fotografias & Origem dos Pais (com sugestão automática)
          </h3>

          {/* Pai */}
          <div className="p-3.5 rounded-xl bg-[#FAFCFF] border border-[#DCE6F5] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-full bg-white border border-[#155EEF]/40 overflow-hidden flex items-center justify-center shrink-0">
                  {fatherPhotoPreview ? (
                    <FamilyImage src={fatherPhotoPreview} alt="Pai" className="w-full h-full object-cover" />
                  ) : (
                    <UserIcon className="w-4 h-4 text-[#155EEF]" />
                  )}
                </div>
                <span className="text-xs font-bold text-[#0A2E6E]">Dados do Pai</span>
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
                      setError('A fotografia do pai excede 15 MB.');
                      return;
                    }
                    try {
                      const buf = await cloneFileToMemory(f);
                      e.target.value = '';
                      setFatherPhotoFile(buf);
                      setFatherPhotoPreview(URL.createObjectURL(buf));
                    } catch {
                      setError('Não foi possível ler a imagem selecionada.');
                    }
                  }}
                />
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Nome do Pai
                </label>
                <SmartSuggestInput
                  value={fatherName}
                  onChange={(val) => {
                    setFatherName(val);
                    setFatherId('');
                  }}
                  options={fatherPersonOptions}
                  onSelectOption={(opt) => {
                    const d = opt.data;
                    if (!d) return;
                    setFatherName(d.fullName);
                    setFatherFamilyName(d.familyName || settings.familyName);
                    setFatherVillage(d.originVillage || 'Tanga');
                    if (d.country) setFatherCountry(d.country);
                    if (d.provinceOrCity) setFatherProvince(d.provinceOrCity);
                    if (d.municipality) setFatherMunicipality(d.municipality);
                    if (d.photoUrl) setFatherPhotoPreview(d.photoUrl);
                    if (d.member?.id) setFatherId(d.member.id);
                  }}
                  maxLength={FIELD_LIMITS.fullName}
                  placeholder="Escreva para sugerir..."
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Nome da Família do Pai
                </label>
                <FamilyNameAutocomplete
                  value={fatherFamilyName}
                  onChange={setFatherFamilyName}
                  suggestions={familySuggestions}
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
                  maxLength={FIELD_LIMITS.originVillage}
                  placeholder="Ex: Tanga"
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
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

          {/* Mãe */}
          <div className="p-3.5 rounded-xl bg-[#FAFCFF] border border-[#DCE6F5] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-full bg-white border border-[#155EEF]/40 overflow-hidden flex items-center justify-center shrink-0">
                  {motherPhotoPreview ? (
                    <FamilyImage src={motherPhotoPreview} alt="Mãe" className="w-full h-full object-cover" />
                  ) : (
                    <UserIcon className="w-4 h-4 text-[#155EEF]" />
                  )}
                </div>
                <span className="text-xs font-bold text-[#0A2E6E]">Dados da Mãe</span>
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
                      setError('A fotografia da mãe excede 15 MB.');
                      return;
                    }
                    try {
                      const buf = await cloneFileToMemory(f);
                      e.target.value = '';
                      setMotherPhotoFile(buf);
                      setMotherPhotoPreview(URL.createObjectURL(buf));
                    } catch {
                      setError('Não foi possível ler a imagem selecionada.');
                    }
                  }}
                />
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Nome da Mãe
                </label>
                <SmartSuggestInput
                  value={motherName}
                  onChange={(val) => {
                    setMotherName(val);
                    setMotherId('');
                  }}
                  options={motherPersonOptions}
                  onSelectOption={(opt) => {
                    const d = opt.data;
                    if (!d) return;
                    setMotherName(d.fullName);
                    setMotherFamilyName(d.familyName || settings.familyName);
                    setMotherVillage(d.originVillage || 'Tanga');
                    if (d.country) setMotherCountry(d.country);
                    if (d.provinceOrCity) setMotherProvince(d.provinceOrCity);
                    if (d.municipality) setMotherMunicipality(d.municipality);
                    if (d.photoUrl) setMotherPhotoPreview(d.photoUrl);
                    if (d.member?.id) setMotherId(d.member.id);
                  }}
                  maxLength={FIELD_LIMITS.fullName}
                  placeholder="Escreva para sugerir..."
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Nome da Família da Mãe
                </label>
                <FamilyNameAutocomplete
                  value={motherFamilyName}
                  onChange={setMotherFamilyName}
                  suggestions={familySuggestions}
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
                  maxLength={FIELD_LIMITS.originVillage}
                  placeholder="Ex: Tanga"
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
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
        </div>

        <div className="pt-3 border-t border-slate-100 space-y-4">
          <h3 className="text-sm font-bold text-[#0A2E6E]">
            Residência, Contactos & Identificação Pessoal
          </h3>
          <LocationCascadeSelect
            country={country}
            province={provinceOrCity}
            municipality={municipality}
            onCountryChange={setCountry}
            onProvinceChange={setProvinceOrCity}
            onMunicipalityChange={setMunicipality}
            labels={{
              country: 'País de Residência',
              province: 'Província / Cidade Atual',
              municipality: 'Município / Localidade',
            }}
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Telefone / WhatsApp (só números, máx. 15 dígitos)
              </label>
              <input
                type="tel"
                inputMode="numeric"
                pattern="[0-9]*"
                value={phone}
                onChange={(e) => setPhone(sanitizePhoneDigits(e.target.value))}
                placeholder="244923000000"
                maxLength={15}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Morada Atual
              </label>
              <input
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                maxLength={FIELD_LIMITS.address}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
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
                Nº do Documento
              </label>
              <input
                type="text"
                value={documentNumber}
                onChange={(e) => setDocumentNumber(e.target.value)}
                maxLength={FIELD_LIMITS.documentNumber}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
          </div>
        </div>

        {/* Always visible Biography, Autobiography, Profession & Custom Fields for Core Family Members */}
        {isCoreFamily && (
          <div className="pt-4 border-t border-slate-100 space-y-4">
            <div>
              <h3 className="text-sm font-bold text-[#0A2E6E] flex items-center gap-2">
                <BookOpen className="w-4 h-4 text-[#155EEF]" />
                <span>Biografia, Autobiografia, Profissão & Dados Adicionais</span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Estes textos e campos personalizados ficam gravados na sua ficha familiar e entram nos documentos PDF individuais e da família.
              </p>
            </div>

            <div className="grid grid-cols-1 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Profissão / Ocupação Atual
                </label>
                <input
                  type="text"
                  value={occupation}
                  onChange={(e) => setOccupation(e.target.value)}
                  maxLength={120}
                  placeholder="Ex: Engenheiro(a), Professor(a), Comerciante, Estudante..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="block text-xs font-semibold text-slate-700">
                    Biografia Familiar (Nota Biográfica · use @1980 ou @12/04/2001 para ordenar por datas)
                  </label>
                </div>
                <ChronologicalMarkerBar value={biography} onChange={setBiography} />
                <MentionTextarea
                  rows={4}
                  value={biography}
                  onValueChange={setBiography}
                  members={members}
                  directory={directory}
                  maxLength={FIELD_LIMITS.biography}
                  placeholder="Ex: @1968 Nasceu na Aldeia Tanga.&#10;@1986 Iniciou estudos com @NomeDoFamiliar..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
                {biography.trim() && (
                  <div className="p-3 rounded-xl bg-[#F8FAFC] border border-[#DCE6F5]">
                    <ChronologicalTextView
                      text={biography}
                      title="Pré-visualização Cronológica da Biografia"
                      compact
                    />
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="block text-xs font-semibold text-slate-700">
                    Minha Autobiografia (História de Vida · organizada automaticamente do mais antigo ao mais novo)
                  </label>
                </div>
                <ChronologicalMarkerBar value={autobiography} onChange={setAutobiography} />
                <MentionTextarea
                  rows={5}
                  value={autobiography}
                  onValueChange={setAutobiography}
                  members={members}
                  directory={directory}
                  maxLength={FIELD_LIMITS.autobiography}
                  placeholder="Ex: @1975 A minha infância em Tanga com @Pai...&#10;@12/04/2001 Formação e união familiar..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
                {autobiography.trim() && (
                  <div className="p-3 rounded-xl bg-[#F8FAFC] border border-[#DCE6F5]">
                    <ChronologicalTextView
                      text={autobiography}
                      title="Pré-visualização Cronológica da Autobiografia"
                      compact
                    />
                  </div>
                )}
              </div>
            </div>

            <div className="p-4 rounded-xl bg-[#FAFCFF] border border-[#DCE6F5] space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-bold text-[#0A2E6E]">
                  Campos Personalizados (para Biografia / Autobiografia e PDF)
                </h4>
                <span className="text-[11px] text-slate-500 tabular-nums">
                  {customFields.length}/25 campos
                </span>
              </div>

              {customFields.length > 0 && (
                <div className="space-y-2">
                  {customFields.map((cf) => (
                    <div
                      key={cf.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-white border border-slate-200 text-xs"
                    >
                      <div className="min-w-0">
                        <span className="font-bold text-[#0A2E6E]">{cf.label}:</span>{' '}
                        <span className="text-slate-700 break-words">{cf.value || '—'}</span>
                        <span className="ml-2 px-1.5 py-0.5 rounded bg-slate-100 text-[10px] text-slate-500">
                          {cf.fieldType === 'text'
                            ? 'Texto'
                            : cf.fieldType === 'number'
                            ? 'Número'
                            : cf.fieldType === 'date'
                            ? 'Data'
                            : 'Ligação URL'}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setCustomFields((prev) => prev.filter((item) => item.id !== cf.id))
                        }
                        className="p-1 text-red-600 hover:bg-red-50 rounded"
                        title="Remover campo"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
                <div className="sm:col-span-4">
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Nome do Campo
                  </label>
                  <input
                    type="text"
                    value={newFieldLabel}
                    onChange={(e) => setNewFieldLabel(e.target.value)}
                    maxLength={80}
                    placeholder="Ex: Formação, Batismo, Título..."
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Tipo de Dados
                  </label>
                  <select
                    value={newFieldType}
                    onChange={(e) => setNewFieldType(e.target.value as CustomFieldType)}
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="text">Texto</option>
                    <option value="number">Número</option>
                    <option value="date">Data</option>
                    <option value="url">Ligação (URL)</option>
                  </select>
                </div>
                <div className="sm:col-span-4">
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Valor
                  </label>
                  <input
                    type={
                      newFieldType === 'number'
                        ? 'number'
                        : newFieldType === 'date'
                        ? 'date'
                        : newFieldType === 'url'
                        ? 'url'
                        : 'text'
                    }
                    value={newFieldValue}
                    onChange={(e) => setNewFieldValue(e.target.value)}
                    maxLength={400}
                    placeholder={newFieldType === 'url' ? 'https://...' : 'Valor...'}
                    className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                  />
                </div>
                <div className="sm:col-span-1">
                  <button
                    type="button"
                    disabled={customFields.length >= 25}
                    onClick={() => {
                      const cleanLabel = sanitizeField(newFieldLabel, 80);
                      const cleanVal = sanitizeField(newFieldValue, 400);
                      if (!cleanLabel) return;
                      if (
                        newFieldType === 'url' &&
                        cleanVal &&
                        !/^https?:\/\//i.test(cleanVal)
                      ) {
                        setError('Ligações URL devem começar por https:// ou http://.');
                        return;
                      }
                      setError(null);
                      setCustomFields((prev) => [
                        ...prev,
                        {
                          id: `cf_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
                          label: cleanLabel,
                          fieldType: newFieldType,
                          value: cleanVal,
                        },
                      ]);
                      setNewFieldLabel('');
                      setNewFieldValue('');
                    }}
                    className="w-full inline-flex items-center justify-center p-2 rounded-lg bg-[#0A2E6E] text-white hover:bg-[#155EEF] disabled:opacity-50"
                    title="Adicionar campo personalizado"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        <div className="pt-3 border-t border-slate-100 flex justify-end">
          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#155EEF] text-white text-sm font-bold hover:bg-[#0A2E6E] disabled:opacity-60 transition-colors"
          >
            <Save className="w-4 h-4" />
            <span>{saving ? 'A guardar alterações...' : 'Guardar Meu Perfil'}</span>
          </button>
        </div>
      </form>

      {/* Register & Link Related Family Members Directly Inside Profile */}
      {!isCoreFamily && (
        <div className="bg-amber-50/70 border border-amber-200 rounded-2xl p-5 flex items-start gap-3 text-xs text-amber-900">
          <Lock className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">Acesso Limitado (Amigo / Convidado)</p>
            <p className="mt-0.5 text-amber-800">
              Contas classificadas como Amigo ou Convidado não podem cadastrar ou ligar novos membros familiares nem consultar o arquivo documental.
            </p>
          </div>
        </div>
      )}
      {isCoreFamily && (
        <div className="bg-white border border-[#DCE6F5] rounded-2xl p-6 space-y-5">
          <div className="border-b border-slate-100 pb-3">
            <h2 className="text-base font-bold text-[#0A2E6E] flex items-center gap-2">
              <HeartHandshake className="w-4 h-4 text-[#155EEF]" />
              <span>Cadastrar ou Ligar Pessoas Relacionadas (Pai, Mãe, Filhos, Cônjuges e Irmãos)</span>
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Escreva o início do nome: se a pessoa já estiver cadastrada no sistema, clique na sugestão para preencher todos os dados e fazer a ligação automática nos documentos PDF.
            </p>
          </div>

          {relError && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
              {relError}
            </div>
          )}
          {relSuccess && (
            <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 font-semibold flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              <span>{relSuccess}</span>
            </div>
          )}

          <form
            onSubmit={handleSaveRelatedPerson}
            className="p-4 rounded-xl bg-[#FAFCFF] border border-[#DCE6F5] space-y-4"
          >
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Grau de Parentesco *
                </label>
                <select
                  value={relType}
                  onChange={(e) => {
                    const nextType = e.target.value as RelativeRelationType;
                    setRelType(nextType);
                    if (nextType === 'Pai') setRelGender('M');
                    if (nextType === 'Mãe') setRelGender('F');
                  }}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="Pai">Pai</option>
                  <option value="Mãe">Mãe</option>
                  <option value="Filho(a)">Filho(a)</option>
                  <option value="Cônjuge">Cônjuge (Esposo / Esposa)</option>
                  <option value="Irmão / Irmã">Irmão / Irmã</option>
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Nome Completo (com sugestão automática) *
                </label>
                <SmartSuggestInput
                  value={relNameInput}
                  onChange={(val) => {
                    setRelNameInput(val);
                    setRelMatchedMemberId('');
                    setRelMatchedNote(null);
                  }}
                  options={allRegisteredPersonOptions}
                  onSelectOption={(opt) => {
                    const d = opt.data;
                    if (!d) return;
                    handleSelectRelativeSuggestion({
                      uid: d.directoryEntry?.uid,
                      memberId: d.member?.id,
                      memberCode: d.memberCode,
                      fullName: d.fullName,
                      familyName: d.familyName,
                      originVillage: d.originVillage,
                      country: d.country || 'Angola',
                      provinceOrCity: d.provinceOrCity || 'Luanda',
                      birthDate: d.member?.birthDate || '',
                      gender: d.gender || 'M',
                      vitalStatus: d.member?.vitalStatus || 'alive',
                      generation: d.member?.generation || (d.directoryEntry?.lineageType === 'neto_geracao' ? 3 : 2),
                      lineageType: d.member?.lineageType || d.directoryEntry?.lineageType || 'familia_materna',
                      photoUrl: d.photoUrl,
                    });
                  }}
                  placeholder="Escreva o início do nome..."
                  maxLength={FIELD_LIMITS.fullName}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  required
                />
              </div>
            </div>

            {relMatchedNote && (
              <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 font-semibold flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                <span>{relMatchedNote}</span>
              </div>
            )}

            {/* Foto do Familiar */}
            <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl bg-white border border-slate-200">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 rounded-full bg-[#DCEEFF] border border-[#155EEF]/40 overflow-hidden flex items-center justify-center shrink-0">
                  {relPhotoPreview ? (
                    <FamilyImage src={relPhotoPreview} alt="Familiar" className="w-full h-full object-cover" />
                  ) : (
                    <Camera className="w-4 h-4 text-[#155EEF]" />
                  )}
                </div>
                <div>
                  <p className="text-xs font-bold text-[#0A2E6E]">Fotografia do Familiar</p>
                  <p className="text-[11px] text-slate-500">Opcional — aparece na árvore e nos PDFs</p>
                </div>
              </div>
              <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#F2F6FC] border border-slate-300 text-xs font-semibold text-[#0A2E6E] cursor-pointer hover:border-[#155EEF]">
                <Camera className="w-3.5 h-3.5 text-[#155EEF]" />
                <span>{relPhotoPreview ? 'Alterar Foto' : 'Carregar Foto'}</span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  className="hidden"
                  onChange={async (e) => {
                    const f = e.target.files?.[0];
                    if (!f) return;
                    if (f.size > MAX_IMAGE_UPLOAD_BYTES) {
                      setRelError('A fotografia excede 15 MB.');
                      return;
                    }
                    try {
                      const buf = await cloneFileToMemory(f);
                      e.target.value = '';
                      setRelPhotoFile(buf);
                      setRelPhotoPreview(URL.createObjectURL(buf));
                    } catch {
                      setRelError('Não foi possível ler a imagem selecionada.');
                    }
                  }}
                />
              </label>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Família do Familiar
                </label>
                <FamilyNameAutocomplete
                  value={relFamilyName}
                  onChange={setRelFamilyName}
                  suggestions={familySuggestions}
                  maxLength={FIELD_LIMITS.familyName}
                  className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Aldeia de Origem
                </label>
                <SmartSuggestInput
                  value={relVillage}
                  onChange={setRelVillage}
                  options={villageSuggestOptions}
                  maxLength={FIELD_LIMITS.originVillage}
                  placeholder="Ex: Tanga"
                  className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Data de Nascimento
                </label>
                <input
                  type="date"
                  value={relBirthDate}
                  onChange={(e) => setRelBirthDate(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Género
                </label>
                <select
                  value={relGender}
                  disabled={relType === 'Pai' || relType === 'Mãe'}
                  onChange={(e) => setRelGender(e.target.value as 'M' | 'F')}
                  className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg disabled:bg-slate-100"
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
                  value={relVitalStatus}
                  onChange={(e) => setRelVitalStatus(e.target.value as VitalStatus)}
                  className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
                >
                  <option value="alive">Vivo(a)</option>
                  <option value="deceased">Em Memória (Falecido)</option>
                </select>
              </div>
            </div>

            <LocationCascadeSelect
              compact
              country={relCountry}
              province={relCity}
              municipality={relMunicipality}
              onCountryChange={setRelCountry}
              onProvinceChange={setRelCity}
              onMunicipalityChange={setRelMunicipality}
              labels={{
                country: 'País Atual do Familiar',
                province: 'Província / Cidade',
                municipality: 'Município / Localidade',
              }}
            />

            {/* Filiação (Pai & Mãe) do Familiar */}
            {!relMatchedMemberId && (
              <div className="p-3 rounded-xl bg-white border border-slate-200 space-y-3">
                <p className="text-xs font-bold text-[#0A2E6E]">
                  Filiação do Familiar (Pai & Mãe — com fotos, família, aldeia e localidade)
                </p>

                <div className="space-y-2 pb-2 border-b border-slate-100">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-slate-700">Pai do Familiar</span>
                    <label className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-50 border border-slate-300 text-[11px] font-semibold text-[#0A2E6E] cursor-pointer">
                      <Camera className="w-3 h-3 text-[#155EEF]" />
                      <span>{relFatherPhotoPreview ? 'Alterar Foto do Pai' : 'Foto do Pai'}</span>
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
                            setRelFatherPhotoFile(buf);
                            setRelFatherPhotoPreview(URL.createObjectURL(buf));
                          } catch {
                            setRelError('Não foi possível ler a imagem selecionada.');
                          }
                        }}
                      />
                    </label>
                  </div>
                  <div className="flex items-center gap-2">
                    {relFatherPhotoPreview && (
                      <img src={relFatherPhotoPreview} alt="Pai" className="w-9 h-9 rounded-full object-cover border border-[#155EEF] shrink-0" />
                    )}
                    <div className="flex-1 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <SmartSuggestInput
                        value={relFatherName}
                        onChange={setRelFatherName}
                        options={fatherPersonOptions}
                        onSelectOption={(opt) => {
                          const d = opt.data;
                          if (!d) return;
                          setRelFatherName(d.fullName);
                          setRelFatherFamilyName(d.familyName || settings.familyName);
                          setRelFatherVillage(d.originVillage || 'Tanga');
                          if (d.country) setRelFatherCountry(d.country);
                          if (d.provinceOrCity) setRelFatherProvince(d.provinceOrCity);
                          if (d.municipality) setRelFatherMunicipality(d.municipality);
                          if (d.photoUrl) setRelFatherPhotoPreview(d.photoUrl);
                        }}
                        placeholder="Nome do pai"
                        maxLength={FIELD_LIMITS.fullName}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                      />
                      <FamilyNameAutocomplete
                        value={relFatherFamilyName}
                        onChange={setRelFatherFamilyName}
                        suggestions={familySuggestions}
                        placeholder="Família do pai"
                        maxLength={FIELD_LIMITS.familyName}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                      />
                      <SmartSuggestInput
                        value={relFatherVillage}
                        onChange={setRelFatherVillage}
                        options={villageSuggestOptions}
                        placeholder="Aldeia do pai"
                        maxLength={FIELD_LIMITS.originVillage}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                      />
                    </div>
                  </div>
                  <LocationCascadeSelect
                    compact
                    country={relFatherCountry}
                    province={relFatherProvince}
                    municipality={relFatherMunicipality}
                    onCountryChange={setRelFatherCountry}
                    onProvinceChange={setRelFatherProvince}
                    onMunicipalityChange={setRelFatherMunicipality}
                    labels={{
                      country: 'País do Pai',
                      province: 'Província do Pai',
                      municipality: 'Município do Pai',
                    }}
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-slate-700">Mãe do Familiar</span>
                    <label className="inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-50 border border-slate-300 text-[11px] font-semibold text-[#0A2E6E] cursor-pointer">
                      <Camera className="w-3 h-3 text-[#155EEF]" />
                      <span>{relMotherPhotoPreview ? 'Alterar Foto da Mãe' : 'Foto da Mãe'}</span>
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
                            setRelMotherPhotoFile(buf);
                            setRelMotherPhotoPreview(URL.createObjectURL(buf));
                          } catch {
                            setRelError('Não foi possível ler a imagem selecionada.');
                          }
                        }}
                      />
                    </label>
                  </div>
                  <div className="flex items-center gap-2">
                    {relMotherPhotoPreview && (
                      <img src={relMotherPhotoPreview} alt="Mãe" className="w-9 h-9 rounded-full object-cover border border-[#155EEF] shrink-0" />
                    )}
                    <div className="flex-1 grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <SmartSuggestInput
                        value={relMotherName}
                        onChange={setRelMotherName}
                        options={motherPersonOptions}
                        onSelectOption={(opt) => {
                          const d = opt.data;
                          if (!d) return;
                          setRelMotherName(d.fullName);
                          setRelMotherFamilyName(d.familyName || settings.familyName);
                          setRelMotherVillage(d.originVillage || 'Tanga');
                          if (d.country) setRelMotherCountry(d.country);
                          if (d.provinceOrCity) setRelMotherProvince(d.provinceOrCity);
                          if (d.municipality) setRelMotherMunicipality(d.municipality);
                          if (d.photoUrl) setRelMotherPhotoPreview(d.photoUrl);
                        }}
                        placeholder="Nome da mãe"
                        maxLength={FIELD_LIMITS.fullName}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                      />
                      <FamilyNameAutocomplete
                        value={relMotherFamilyName}
                        onChange={setRelMotherFamilyName}
                        suggestions={familySuggestions}
                        placeholder="Família da mãe"
                        maxLength={FIELD_LIMITS.familyName}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                      />
                      <SmartSuggestInput
                        value={relMotherVillage}
                        onChange={setRelMotherVillage}
                        options={villageSuggestOptions}
                        placeholder="Aldeia da mãe"
                        maxLength={FIELD_LIMITS.originVillage}
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                      />
                    </div>
                  </div>
                  <LocationCascadeSelect
                    compact
                    country={relMotherCountry}
                    province={relMotherProvince}
                    municipality={relMotherMunicipality}
                    onCountryChange={setRelMotherCountry}
                    onProvinceChange={setRelMotherProvince}
                    onMunicipalityChange={setRelMotherMunicipality}
                    labels={{
                      country: 'País da Mãe',
                      province: 'Província da Mãe',
                      municipality: 'Município da Mãe',
                    }}
                  />
                </div>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Nota sobre o Parentesco (Opcional — consta no PDF)
              </label>
              <input
                type="text"
                value={relNotes}
                onChange={(e) => setRelNotes(e.target.value)}
                maxLength={FIELD_LIMITS.notes}
                placeholder="Ex: Irmão mais velho pelo lado materno / Casamento tradicional..."
                className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
              />
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={savingRelative}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0A2E6E] text-white text-xs font-bold hover:bg-[#155EEF] disabled:opacity-60"
              >
                <UserPlus className="w-3.5 h-3.5 text-[#F4B400]" />
                <span>
                  {savingRelative
                    ? 'A ligar parentesco...'
                    : relMatchedMemberId
                    ? `Ligar ${relType} à Minha Ficha`
                    : `Cadastrar & Ligar ${relType}`}
                </span>
              </button>
            </div>
          </form>

          {(myComputedKinships.length > 0 || myPersistedKinships.length > 0) && (
            <div className="space-y-2">
              <h3 className="text-xs font-bold text-[#0A2E6E]">
                Pessoas Relacionadas Ligadas à Minha Ficha ({myComputedKinships.length + myPersistedKinships.length})
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {myComputedKinships.map((rel) => (
                  <div
                    key={`comp_${rel.targetMember.id}`}
                    className="p-2.5 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5] flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-full bg-white border border-[#DCE6F5] overflow-hidden flex items-center justify-center font-bold text-[11px] text-[#0A2E6E] shrink-0">
                        {rel.targetMember.photoUrl ? (
                          <FamilyImage
                            src={rel.targetMember.photoUrl}
                            alt={rel.targetMember.fullName}
                            className="w-full h-full object-cover"
                          />
                        ) : (
                          rel.targetMember.fullName.slice(0, 2).toUpperCase()
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="font-bold text-[#0A2E6E] truncate">
                          {rel.targetMember.fullName}
                        </p>
                        <p className="text-[11px] text-slate-600 truncate">
                          {rel.relationLabel} · {rel.targetMember.generation}ª Geração
                        </p>
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded bg-white text-[#155EEF] font-bold text-[10px] whitespace-nowrap">
                      {rel.degreeLabel}
                    </span>
                  </div>
                ))}

                {myPersistedKinships.map((k) => {
                  const isFrom = k.fromMemberId === linkedMember?.id;
                  const otherName = isFrom ? k.toMemberName : k.fromMemberName;
                  const label = isFrom
                    ? k.relationLabel
                    : k.reverseRelationLabel || k.relationLabel;
                  return (
                    <div
                      key={`kin_${k.id}`}
                      className="p-2.5 rounded-xl bg-amber-50/70 border border-amber-200 flex items-center justify-between gap-2 text-xs"
                    >
                      <div className="min-w-0">
                        <p className="font-bold text-[#0A2E6E] truncate">{otherName}</p>
                        <p className="text-[11px] text-slate-700 truncate">
                          {label}
                          {k.notes ? ` · ${k.notes}` : ''}
                        </p>
                      </div>
                      {(k.createdByUid === currentUser.uid || isPrivilegedManager) && (
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              const isOnline =
                                (typeof navigator === 'undefined' || navigator.onLine) &&
                                Boolean(auth.currentUser);
                              if (!isOnline) {
                                enqueueOfflineReplay({
                                  label: 'Remover ligação de parentesco',
                                  collectionName: 'kinshipAssertions',
                                  docId: k.id,
                                  opType: 'delete',
                                });
                              } else {
                                await fastCommit(
                                  'Remover ligação de parentesco',
                                  `kinshipAssertions/${k.id}`,
                                  deleteDoc(doc(db, 'kinshipAssertions', k.id))
                                );
                              }
                              applyOptimisticCollectionCache<KinshipAssertion>(
                                'kinshipAssertions',
                                (prev) => prev.filter((item) => item.id !== k.id)
                              );
                            } catch (err) {
                              handleFirestoreError(
                                err,
                                OperationType.DELETE,
                                `kinshipAssertions/${k.id}`
                              );
                            }
                          }}
                          aria-label="Remover ligação"
                          className="text-slate-400 hover:text-red-600 shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Account Security: Direct Password Change, Email & Admin Assistance */}
      <div className="bg-white border border-[#DCE6F5] rounded-2xl p-6 space-y-5">
        <div className="border-b border-slate-100 pb-3">
          <h2 className="text-base font-bold text-[#0A2E6E] flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#155EEF]" />
            <span>Segurança de Acesso: E-mail & Palavra-passe</span>
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            Altere a sua palavra-passe diretamente aqui no perfil ou atualize o seu e-mail de acesso.
          </p>
        </div>

        {secError && (
          <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{secError}</span>
          </div>
        )}
        {secSuccess && (
          <div className="p-3 rounded-lg bg-emerald-50 border border-emerald-200 text-xs text-emerald-800 font-semibold flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{secSuccess}</span>
          </div>
        )}

        {authEmailDiffers && (
          <div className="p-3.5 rounded-xl bg-amber-50 border border-amber-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <span className="text-amber-900">
              Novo e-mail detetado na autenticação (<strong>{authUser?.email}</strong>). Sincronize o perfil após validar.
            </span>
            <button
              type="button"
              onClick={() => void handleSyncAuthEmail()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0A2E6E] text-white font-bold hover:bg-[#155EEF] self-start sm:self-auto"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Sincronizar E-mail</span>
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Direct Change Password Form (No Link) */}
          <form
            onSubmit={handleChangePassword}
            className="p-4 rounded-xl bg-[#FAFCFF] border border-[#DCE6F5] space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-[#0A2E6E] flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-[#155EEF]" />
                <span>Alterar Palavra-passe Diretamente</span>
              </h3>
              <button
                type="button"
                onClick={() => setShowPwdFields((v) => !v)}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#155EEF] hover:underline"
              >
                {showPwdFields ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                <span>{showPwdFields ? 'Ocultar' : 'Mostrar'}</span>
              </button>
            </div>

            {hasPasswordProvider ? (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Palavra-passe Atual *
                </label>
                <input
                  type={showPwdFields ? 'text' : 'password'}
                  value={currentPwd}
                  onChange={(e) => setCurrentPwd(e.target.value)}
                  placeholder="Introduza a senha atual"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  required
                />
              </div>
            ) : (
              <p className="text-[11px] text-slate-600 leading-relaxed">
                Conta associada ao Google: defina a sua nova palavra-passe abaixo para entrar também com nome de utilizador/e-mail e senha.
              </p>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Nova Palavra-passe (mín. 6 caracteres) *
              </label>
              <input
                type={showPwdFields ? 'text' : 'password'}
                value={newPwd}
                onChange={(e) => setNewPwd(e.target.value)}
                minLength={6}
                placeholder="Nova palavra-passe"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Confirmar Nova Palavra-passe *
              </label>
              <input
                type={showPwdFields ? 'text' : 'password'}
                value={confirmNewPwd}
                onChange={(e) => setConfirmNewPwd(e.target.value)}
                minLength={6}
                placeholder="Repita a nova senha"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                required
              />
            </div>

            <button
              type="submit"
              disabled={updatingPwd}
              className="w-full py-2.5 rounded-lg bg-[#0A2E6E] text-white text-xs font-bold hover:bg-[#155EEF] disabled:opacity-60"
            >
              {updatingPwd ? 'A guardar...' : 'Guardar Nova Palavra-passe'}
            </button>
          </form>

          {/* Change Email Form */}
          <form
            onSubmit={handleRequestEmailChange}
            className="p-4 rounded-xl bg-[#FAFCFF] border border-[#DCE6F5] space-y-3"
          >
            <h3 className="text-xs font-bold text-[#0A2E6E] flex items-center gap-1.5">
              <Mail className="w-3.5 h-3.5 text-[#155EEF]" />
              <span>Alterar E-mail de Acesso</span>
            </h3>
            <p className="text-xs text-slate-600">
              E-mail atual: <strong className="text-[#0A2E6E]">{currentUser.email}</strong>
            </p>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Novo Endereço de E-mail
              </label>
              <input
                type="email"
                value={newEmailInput}
                onChange={(e) => setNewEmailInput(e.target.value)}
                placeholder="novo.email@exemplo.com"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                required
              />
            </div>
            {hasPasswordProvider && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Confirme com a Sua Palavra-passe Atual
                </label>
                <input
                  type="password"
                  value={emailConfirmPassword}
                  onChange={(e) => setEmailConfirmPassword(e.target.value)}
                  placeholder="Palavra-passe atual"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                  required
                />
              </div>
            )}
            <button
              type="submit"
              disabled={updatingEmail}
              className="w-full py-2 rounded-lg bg-[#155EEF] text-white text-xs font-bold hover:bg-[#0A2E6E] disabled:opacity-60"
            >
              {updatingEmail ? 'A enviar verificação...' : 'Atualizar E-mail de Acesso'}
            </button>
          </form>
        </div>

        {/* Ask General Admin for Password Support */}
        <div className="p-4 rounded-xl bg-[#FFF8E6] border border-[#F4B400]/40 space-y-3">
          <div>
            <h3 className="text-xs font-bold text-[#0A2E6E]">
              Pedir Apoio ao Administrador Geral (Recuperação / Troca de Senha)
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Caso tenha esquecido a sua palavra-passe atual, solicite apoio ao Administrador Geral. Por segurança, as senhas ficam encriptadas e não são exibidas em texto simples.
            </p>
          </div>
          <form
            onSubmit={handleRequestAdminPasswordHelp}
            className="flex flex-col sm:flex-row gap-2"
          >
            <input
              type="text"
              value={adminHelpReason}
              onChange={(e) => setAdminHelpReason(e.target.value)}
              maxLength={400}
              placeholder="Descreva o motivo (ex.: Esqueci a senha atual / Preciso de apoio para trocar a senha)"
              className="flex-1 px-3 py-2 text-xs border border-amber-300 rounded-lg bg-white"
            />
            <button
              type="submit"
              disabled={sendingAdminHelp}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-[#0A2E6E] text-white text-xs font-bold hover:bg-[#155EEF] disabled:opacity-60 whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5 text-[#F4B400]" />
              <span>{sendingAdminHelp ? 'A enviar...' : 'Pedir Apoio ao Administrador'}</span>
            </button>
          </form>

          {myPasswordRequests.length > 0 && (
            <div className="pt-2 border-t border-amber-200/70 space-y-1.5">
              <p className="text-[11px] font-bold text-[#0A2E6E]">Os meus pedidos enviados:</p>
              {myPasswordRequests.slice(0, 5).map((req) => (
                <div
                  key={req.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 px-3 py-2 rounded-lg bg-white/80 text-xs"
                >
                  <span className="text-slate-700">{req.reason}</span>
                  <span
                    className={`font-bold whitespace-nowrap ${
                      req.status === 'resolved' ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    {req.status === 'resolved' ? 'Resolvido' : 'Aguardando Administrador'}
                    {req.adminNote ? ` · ${req.adminNote}` : ''}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
