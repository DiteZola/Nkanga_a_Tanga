import React, { useState } from 'react';
import {
  doc,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import {
  Camera,
  CheckCircle2,
  Mail,
  MapPin,
  Save,
  ShieldCheck,
  User as UserIcon,
  Users,
} from 'lucide-react';
import { sanitizeField } from '../lib/antiDuplication';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { getLineageBadgeClasses, getLineageShortLabel } from '../lib/lineage';
import { cloneFileToMemory, uploadFamilyImage } from '../lib/mediaUpload';
import {
  claimOrUpdateUsernameIndex,
  isValidUsername,
  normalizeUsernameInput,
} from '../lib/usernameIndex';
import { FamilyImage } from './FamilyImage';
import {
  DocumentType,
  FAMILY_ID,
  FamilySettings,
  FIELD_LIMITS,
  MAX_IMAGE_UPLOAD_BYTES,
  UserAccount,
  UserRole,
} from '../types/family';

interface ProfileModuleProps {
  currentUser: UserAccount;
  settings: FamilySettings;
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
  onProfileUpdated,
}) => {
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

  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [photoPreview, setPhotoPreview] = useState<string | null>(
    currentUser.photoUrl || null
  );
  const [saving, setSaving] = useState(false);
  const [uploadingPhotoOnly, setUploadingPhotoOnly] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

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
        await updateDoc(doc(db, 'members', currentUser.linkedMemberId), {
          ...(finalUsername ? { username: finalUsername } : {}),
          familyName: cleanFamily,
          country: cleanCountry,
          ...(cleanCity ? { provinceOrCity: cleanCity } : {}),
          residesInAngola,
          ...(cleanFatherName ? { fatherName: cleanFatherName } : {}),
          ...(cleanFatherFamily ? { fatherFamilyName: cleanFatherFamily } : {}),
          ...(cleanMotherName ? { motherName: cleanMotherName } : {}),
          ...(cleanMotherFamily ? { motherFamilyName: cleanMotherFamily } : {}),
          ...(cleanFatherVillage ? { fatherVillage: cleanFatherVillage } : {}),
          ...(cleanMotherVillage ? { motherVillage: cleanMotherVillage } : {}),
          ...(nextPhotoUrl ? { photoUrl: nextPhotoUrl } : {}),
          updatedAt: serverTimestamp(),
        }).catch(() => undefined);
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
    </div>
  );
};
