import React, { useEffect, useMemo, useState } from 'react';
import {
  EmailAuthProvider,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  updatePassword,
  verifyBeforeUpdateEmail,
} from 'firebase/auth';
import {
  addDoc,
  collection,
  doc,
  serverTimestamp,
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
  Users,
} from 'lucide-react';
import { sanitizeField } from '../lib/antiDuplication';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import { getLineageBadgeClasses, getLineageShortLabel } from '../lib/lineage';
import { cloneFileToMemory, uploadFamilyImage } from '../lib/mediaUpload';
import {
  claimOrUpdateUsernameIndex,
  isValidUsername,
  normalizeUsernameInput,
} from '../lib/usernameIndex';
import { FamilyImage } from './FamilyImage';
import {
  CustomFieldType,
  CustomMemberField,
  DocumentType,
  FAMILY_ID,
  FamilyMember,
  FamilySettings,
  FIELD_LIMITS,
  MAX_IMAGE_UPLOAD_BYTES,
  PasswordSupportRequest,
  UserAccount,
  UserRole,
} from '../types/family';

interface ProfileModuleProps {
  currentUser: UserAccount;
  settings: FamilySettings;
  members?: FamilyMember[];
  passwordRequests?: PasswordSupportRequest[];
  onProfileUpdated: (updated: UserAccount) => void;
}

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
  passwordRequests = [],
  onProfileUpdated,
}) => {
  const linkedMember = useMemo(
    () =>
      currentUser.linkedMemberId
        ? members.find((m) => m.id === currentUser.linkedMemberId)
        : undefined,
    [members, currentUser.linkedMemberId]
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
  const [motherName, setMotherName] = useState(currentUser.motherName || '');
  const [motherFamilyName, setMotherFamilyName] = useState(
    currentUser.motherFamilyName || ''
  );
  const [motherVillage, setMotherVillage] = useState(currentUser.motherVillage || '');
  const [country, setCountry] = useState(currentUser.country || 'Angola');
  const [provinceOrCity, setProvinceOrCity] = useState(
    currentUser.provinceOrCity || 'Luanda'
  );
  const [phone, setPhone] = useState(currentUser.phone || '');
  const [address, setAddress] = useState(currentUser.address || '');
  const [documentType, setDocumentType] = useState<DocumentType>(
    currentUser.documentType || 'BI'
  );
  const [documentNumber, setDocumentNumber] = useState(
    currentUser.documentNumber || ''
  );

  const [occupation, setOccupation] = useState(linkedMember?.occupation || '');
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
    setAutobiography(linkedMember.autobiography || '');
    setCustomFields(linkedMember.customFields || []);
  }, [linkedMember?.id, linkedMember?.occupation, linkedMember?.autobiography, linkedMember?.customFields]);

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
  const [sendingSelfReset, setSendingSelfReset] = useState(false);

  const [adminHelpReason, setAdminHelpReason] = useState('');
  const [sendingAdminHelp, setSendingAdminHelp] = useState(false);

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

    // Also allow immediate photo save for convenience
    setUploadingPhotoOnly(true);
    try {
      const uploaded = await uploadFamilyImage(bufferedFile);
      const now = serverTimestamp();
      const batch = writeBatch(db);
      batch.update(doc(db, 'users', currentUser.uid), {
        photoUrl: uploaded.url,
        updatedAt: now,
      });
      batch.set(
        doc(db, 'memberDirectory', currentUser.uid),
        {
          uid: currentUser.uid,
          familyId: FAMILY_ID,
          displayName: currentUser.displayName,
          role: currentUser.role,
          profileCategory: currentUser.profileCategory || 'familia',
          lineageType: currentUser.lineageType || 'familia_materna',
          ...(currentUser.familyName ? { familyName: currentUser.familyName } : {}),
          village: currentUser.village,
          ...(currentUser.country ? { country: currentUser.country } : {}),
          ...(currentUser.provinceOrCity
            ? { provinceOrCity: currentUser.provinceOrCity }
            : {}),
          photoUrl: uploaded.url,
          status: 'active',
          updatedAt: now,
        },
        { merge: true }
      );
      await batch.commit();

      if (currentUser.linkedMemberId) {
        await updateDoc(doc(db, 'members', currentUser.linkedMemberId), {
          photoUrl: uploaded.url,
          updatedAt: serverTimestamp(),
        }).catch(() => undefined);
      }

      const updated: UserAccount = {
        ...currentUser,
        photoUrl: uploaded.url,
      };
      setPhotoFile(null);
      setPhotoPreview(uploaded.url);
      onProfileUpdated(updated);
      setSuccess('Fotografia de perfil atualizada com sucesso!');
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

    setSaving(true);
    try {
      let nextPhotoUrl = currentUser.photoUrl;
      if (photoFile) {
        const uploaded = await uploadFamilyImage(photoFile);
        nextPhotoUrl = uploaded.url;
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
        finalUsername = await claimOrUpdateUsernameIndex({
          uid: currentUser.uid,
          email: currentUser.email,
          username: cleanUsernameRaw,
          previousUsername: currentUser.username,
        });
      }

      const cleanCountry = sanitizeField(country, FIELD_LIMITS.country) || 'Angola';
      const cleanCity = sanitizeField(provinceOrCity, FIELD_LIMITS.provinceOrCity);
      const cleanFatherName = sanitizeField(fatherName, FIELD_LIMITS.fullName);
      const cleanFatherFamily = sanitizeField(fatherFamilyName, FIELD_LIMITS.familyName);
      const cleanMotherName = sanitizeField(motherName, FIELD_LIMITS.fullName);
      const cleanMotherFamily = sanitizeField(motherFamilyName, FIELD_LIMITS.familyName);
      const cleanFatherVillage = sanitizeField(fatherVillage, FIELD_LIMITS.originVillage);
      const cleanMotherVillage = sanitizeField(motherVillage, FIELD_LIMITS.originVillage);
      const cleanPhone = sanitizeField(phone, FIELD_LIMITS.phone);
      const cleanAddress = sanitizeField(address, FIELD_LIMITS.address);
      const cleanDocNum = sanitizeField(documentNumber, FIELD_LIMITS.documentNumber);
      const cleanBirth = birthDate.trim().slice(0, 16);

      const now = serverTimestamp();
      const userUpdate: Record<string, unknown> = {
        ...(finalUsername ? { username: finalUsername } : {}),
        displayName: cleanName,
        familyName: cleanFamily,
        village: cleanVillage,
        gender,
        country: cleanCountry,
        documentType,
        updatedAt: now,
      };
      if (cleanCity) userUpdate.provinceOrCity = cleanCity;
      if (cleanBirth) userUpdate.birthDate = cleanBirth;
      if (cleanFatherName) userUpdate.fatherName = cleanFatherName;
      if (cleanFatherFamily) userUpdate.fatherFamilyName = cleanFatherFamily;
      if (cleanMotherName) userUpdate.motherName = cleanMotherName;
      if (cleanMotherFamily) userUpdate.motherFamilyName = cleanMotherFamily;
      if (cleanFatherVillage) userUpdate.fatherVillage = cleanFatherVillage;
      if (cleanMotherVillage) userUpdate.motherVillage = cleanMotherVillage;
      if (cleanPhone) userUpdate.phone = cleanPhone;
      if (cleanAddress) userUpdate.address = cleanAddress;
      if (cleanDocNum) userUpdate.documentNumber = cleanDocNum;
      if (nextPhotoUrl) userUpdate.photoUrl = nextPhotoUrl;

      const batch = writeBatch(db);
      batch.update(doc(db, 'users', currentUser.uid), userUpdate);
      batch.set(
        doc(db, 'memberDirectory', currentUser.uid),
        {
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
          updatedAt: now,
        },
        { merge: true }
      );
      await batch.commit();

      if (currentUser.linkedMemberId) {
        const residesInAngola = cleanCountry.toLowerCase() === 'angola';
        const cleanOccupation = sanitizeField(occupation, 120);
        const cleanAutobio = sanitizeField(autobiography, FIELD_LIMITS.biography);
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

        const canEditFullMemberDoc =
          ['super_admin', 'elder', 'secretary'].includes(currentUser.role) ||
          linkedMember?.createdBy === currentUser.uid;

        const memberUpdatePayload: Record<string, unknown> = {
          country: cleanCountry,
          ...(cleanCity ? { provinceOrCity: cleanCity } : {}),
          residesInAngola,
          ...(cleanOccupation ? { occupation: cleanOccupation } : {}),
          ...(cleanAutobio ? { autobiography: cleanAutobio } : {}),
          customFields: sanitizedCustomFields,
          ...(nextPhotoUrl ? { photoUrl: nextPhotoUrl } : {}),
          updatedAt: serverTimestamp(),
          ...(canEditFullMemberDoc
            ? {
                ...(finalUsername ? { username: finalUsername } : {}),
                familyName: cleanFamily,
                ...(cleanFatherName ? { fatherName: cleanFatherName } : {}),
                ...(cleanFatherFamily ? { fatherFamilyName: cleanFatherFamily } : {}),
                ...(cleanMotherName ? { motherName: cleanMotherName } : {}),
                ...(cleanMotherFamily ? { motherFamilyName: cleanMotherFamily } : {}),
                ...(cleanFatherVillage ? { fatherVillage: cleanFatherVillage } : {}),
                ...(cleanMotherVillage ? { motherVillage: cleanMotherVillage } : {}),
              }
            : {}),
        };

        await updateDoc(
          doc(db, 'members', currentUser.linkedMemberId),
          memberUpdatePayload
        ).catch(() => undefined);
      }

      const updatedAccount: UserAccount = {
        ...currentUser,
        ...(finalUsername ? { username: finalUsername } : {}),
        displayName: cleanName,
        familyName: cleanFamily,
        village: cleanVillage,
        gender,
        country: cleanCountry,
        ...(cleanCity ? { provinceOrCity: cleanCity } : {}),
        ...(cleanBirth ? { birthDate: cleanBirth } : {}),
        ...(cleanFatherName ? { fatherName: cleanFatherName } : {}),
        ...(cleanFatherFamily ? { fatherFamilyName: cleanFatherFamily } : {}),
        ...(cleanMotherName ? { motherName: cleanMotherName } : {}),
        ...(cleanMotherFamily ? { motherFamilyName: cleanMotherFamily } : {}),
        ...(cleanFatherVillage ? { fatherVillage: cleanFatherVillage } : {}),
        ...(cleanMotherVillage ? { motherVillage: cleanMotherVillage } : {}),
        ...(cleanPhone ? { phone: cleanPhone } : {}),
        ...(cleanAddress ? { address: cleanAddress } : {}),
        documentType,
        ...(cleanDocNum ? { documentNumber: cleanDocNum } : {}),
        ...(nextPhotoUrl ? { photoUrl: nextPhotoUrl } : {}),
      };

      setPhotoFile(null);
      if (nextPhotoUrl) setPhotoPreview(nextPhotoUrl);
      if (finalUsername) setUsername(finalUsername);
      onProfileUpdated(updatedAccount);
      setSuccess('Informações do perfil atualizadas com sucesso!');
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

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    setSecError(null);
    setSecSuccess(null);

    if (!authUser || !authUser.email) {
      setSecError('Sessão de autenticação indisponível. Inicie sessão novamente.');
      return;
    }
    if (!currentPwd) {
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
      const cred = EmailAuthProvider.credential(authUser.email, currentPwd);
      await reauthenticateWithCredential(authUser, cred);
      await updatePassword(authUser, newPwd);
      setCurrentPwd('');
      setNewPwd('');
      setConfirmNewPwd('');
      setSecSuccess('Palavra-passe atualizada com sucesso!');
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/wrong-password' || code === 'auth/invalid-credential') {
        setSecError('A palavra-passe atual está incorreta.');
      } else if (code === 'auth/weak-password') {
        setSecError('Escolha uma palavra-passe mais forte (mínimo 6 caracteres).');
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
        `Link de confirmação enviado para ${cleanNewEmail}. Após confirmar na sua caixa de entrada, use "Sincronizar E-mail" ou volte a entrar.`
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

  const handleSendSelfResetLink = async () => {
    setSecError(null);
    setSecSuccess(null);
    setSendingSelfReset(true);
    try {
      await sendPasswordResetEmail(auth, currentUser.email);
      setSecSuccess(
        `Enviámos um link oficial de redefinição de palavra-passe para ${currentUser.email}.`
      );
    } catch (err) {
      setSecError(
        err instanceof Error
          ? err.message
          : 'Não foi possível enviar o link de redefinição.'
      );
    } finally {
      setSendingSelfReset(false);
    }
  };

  const handleRequestAdminPasswordHelp = async (e: React.FormEvent) => {
    e.preventDefault();
    setSecError(null);
    setSecSuccess(null);
    const cleanReason =
      sanitizeField(adminHelpReason, 400) ||
      'Solicito apoio do Administrador Geral para redefinir a minha palavra-passe.';

    setSendingAdminHelp(true);
    try {
      await addDoc(collection(db, 'passwordSupportRequests'), {
        familyId: FAMILY_ID,
        requesterUid: currentUser.uid,
        requesterName: currentUser.displayName,
        requesterEmail: currentUser.email,
        ...(currentUser.username ? { username: currentUser.username } : {}),
        reason: cleanReason,
        status: 'pending',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setAdminHelpReason('');
      setSecSuccess(
        'Pedido enviado ao Administrador Geral! Assim que for tratado, receberá o link de troca de senha no seu e-mail.'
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
          Atualize a sua fotografia de perfil, contactos, residência e dados familiares na plataforma.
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
                currentUser.lineageType
              )}`}
            >
              {getLineageShortLabel(currentUser.lineageType, currentUser.profileCategory)}
            </span>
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

      {/* Editable Information Form */}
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
              <input
                type="text"
                value={familyName}
                onChange={(e) => setFamilyName(e.target.value)}
                maxLength={FIELD_LIMITS.familyName}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#155EEF]/30"
                required
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Aldeia de Origem *
              </label>
              <input
                type="text"
                value={village}
                onChange={(e) => setVillage(e.target.value)}
                maxLength={FIELD_LIMITS.originVillage}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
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

        <div className="pt-3 border-t border-slate-100">
          <h3 className="text-sm font-bold text-[#0A2E6E] mb-3">
            Filiação, Família & Aldeia dos Pais
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Nome do Pai
              </label>
              <input
                type="text"
                value={fatherName}
                onChange={(e) => setFatherName(e.target.value)}
                maxLength={FIELD_LIMITS.fullName}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Nome da Família do Pai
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
                maxLength={FIELD_LIMITS.originVillage}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Nome da Mãe
              </label>
              <input
                type="text"
                value={motherName}
                onChange={(e) => setMotherName(e.target.value)}
                maxLength={FIELD_LIMITS.fullName}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Nome da Família da Mãe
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
                maxLength={FIELD_LIMITS.originVillage}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
          </div>
        </div>

        <div className="pt-3 border-t border-slate-100">
          <h3 className="text-sm font-bold text-[#0A2E6E] mb-3">
            Residência, Contactos & Identificação Pessoal
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                País de Residência
              </label>
              <input
                type="text"
                value={country}
                onChange={(e) => setCountry(e.target.value)}
                maxLength={FIELD_LIMITS.country}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Província / Cidade Atual
              </label>
              <input
                type="text"
                value={provinceOrCity}
                onChange={(e) => setProvinceOrCity(e.target.value)}
                maxLength={FIELD_LIMITS.provinceOrCity}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Telefone / WhatsApp
              </label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                maxLength={FIELD_LIMITS.phone}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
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

        {currentUser.linkedMemberId && (
          <div className="pt-4 border-t border-slate-100 space-y-4">
            <div>
              <h3 className="text-sm font-bold text-[#0A2E6E] flex items-center gap-2">
                <BookOpen className="w-4 h-4 text-[#155EEF]" />
                <span>Minha Autobiografia, Profissão & Dados Adicionais</span>
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Estes dados ficam gravados no seu registo familiar e constam automaticamente nos ficheiros PDF da sua história pessoal e familiar.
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

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Minha Autobiografia (História de Vida)
                </label>
                <textarea
                  rows={4}
                  value={autobiography}
                  onChange={(e) => setAutobiography(e.target.value)}
                  maxLength={FIELD_LIMITS.biography}
                  placeholder="Escreva a sua trajetória, infância, memórias familiares, formação e legado para as próximas gerações..."
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
            </div>

            <div className="p-4 rounded-xl bg-[#FAFCFF] border border-[#DCE6F5] space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-xs font-bold text-[#0A2E6E]">
                  Campos Personalizados (para Autobiografia e Histórico em PDF)
                </h4>
                <span className="text-[11px] text-slate-500">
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

      {/* Account Security: Email, Password & Admin Assistance */}
      <div className="bg-white border border-[#DCE6F5] rounded-2xl p-6 space-y-5">
        <div className="border-b border-slate-100 pb-3">
          <h2 className="text-base font-bold text-[#0A2E6E] flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#155EEF]" />
            <span>Segurança de Acesso: E-mail & Palavra-passe</span>
          </h2>
          <p className="text-xs text-slate-500 mt-1">
            Altere o seu e-mail, troque a palavra-passe ou peça apoio ao Administrador Geral. Por segurança, as senhas são encriptadas e nunca são armazenadas ou mostradas em texto simples.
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
              Novo e-mail detetado na autenticação (<strong>{authUser?.email}</strong>). Sincronize o perfil após confirmar o link enviado.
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
          {/* Change Password Form */}
          <form
            onSubmit={handleChangePassword}
            className="p-4 rounded-xl bg-[#FAFCFF] border border-[#DCE6F5] space-y-3"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-[#0A2E6E] flex items-center gap-1.5">
                <Lock className="w-3.5 h-3.5 text-[#155EEF]" />
                <span>Alterar Palavra-passe</span>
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
              <>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Palavra-passe Atual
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
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Nova Palavra-passe (mín. 6 caracteres)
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
                    Confirmar Nova Palavra-passe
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
                  className="w-full py-2 rounded-lg bg-[#0A2E6E] text-white text-xs font-bold hover:bg-[#155EEF] disabled:opacity-60"
                >
                  {updatingPwd ? 'A atualizar...' : 'Guardar Nova Palavra-passe'}
                </button>
              </>
            ) : (
              <p className="text-xs text-slate-600 leading-relaxed">
                A sua conta utiliza início de sessão com Google ou e-mail externo. Pode definir ou redefinir uma palavra-passe enviando o link abaixo para o seu e-mail.
              </p>
            )}

            <button
              type="button"
              disabled={sendingSelfReset}
              onClick={() => void handleSendSelfResetLink()}
              className="w-full py-2 rounded-lg border border-[#DCE6F5] bg-white text-[#0A2E6E] text-xs font-semibold hover:bg-blue-50 disabled:opacity-60"
            >
              {sendingSelfReset
                ? 'A enviar link...'
                : 'Enviar Link de Troca de Senha para o Meu E-mail'}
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
              {updatingEmail ? 'A enviar verificação...' : 'Enviar Confirmação para Novo E-mail'}
            </button>
          </form>
        </div>

        {/* Ask General Admin for Password Support */}
        <div className="p-4 rounded-xl bg-[#FFF8E6] border border-[#F4B400]/40 space-y-3">
          <div>
            <h3 className="text-xs font-bold text-[#0A2E6E]">
              Pedir Apoio ao Administrador Geral (Troca / Recuperação de Senha)
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Se tiver dificuldades em alterar a sua palavra-passe, peça ao Administrador Geral. Por motivos de segurança e encriptação, o Administrador não consegue ver a sua senha antiga, mas pode enviar um link oficial de redefinição diretamente para o seu e-mail.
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
