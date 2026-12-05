import React, { useEffect, useState } from 'react';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  Activity,
  Camera,
  CheckCircle2,
  Clock,
  FileLock2,
  MapPin,
  Phone,
  RotateCcw,
  Save,
  Shield,
  ShieldAlert,
  Unlock,
  UserCheck,
  Users,
  XCircle,
} from 'lucide-react';
import {
  buildDocumentHash,
  buildIdentitySignature,
  normalizeText,
  sanitizeField,
} from '../lib/antiDuplication';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  getLineageBadgeClasses,
  getLineageShortLabel,
  LINEAGE_DEFINITIONS,
} from '../lib/lineage';
import { FamilyImage } from './FamilyImage';
import { cloneFileToMemory, uploadFamilyImage } from '../lib/mediaUpload';
import {
  AccountStatus,
  FAMILY_ID,
  FamilySettings,
  FileDownloadRequest,
  LineageType,
  MAX_IMAGE_UPLOAD_BYTES,
  SecurityAuditLog,
  UserAccount,
  UserRole,
} from '../types/family';

interface SettingsAdminModuleProps {
  settings: FamilySettings;
  currentUserAccount: UserAccount;
  fileRequests?: FileDownloadRequest[];
  membersCount?: number;
}

const ROLE_LABELS: Record<UserRole, string> = {
  super_admin: 'Administrador do Sistema',
  elder: 'Mais Velho(a) da Família',
  treasurer: 'Tesoureiro(a)',
  secretary: 'Secretário(a) / Cronista',
  member: 'Membro Familiar',
};

export const SettingsAdminModule: React.FC<SettingsAdminModuleProps> = ({
  settings,
  currentUserAccount,
  fileRequests = [],
  membersCount = 0,
}) => {
  const isSuperAdmin = currentUserAccount.role === 'super_admin';
  const isElderOrAdmin =
    currentUserAccount.role === 'super_admin' || currentUserAccount.role === 'elder';
  const canEditFamily =
    isElderOrAdmin || currentUserAccount.role === 'secretary';

  const [familyName, setFamilyName] = useState(settings.familyName);
  const [village, setVillage] = useState(settings.village);
  const [region, setRegion] = useState(settings.region);
  const [country, setCountry] = useState(settings.country);
  const [motto, setMotto] = useState(settings.motto);
  const [mission, setMission] = useState(settings.mission);
  const [heroImageUrl, setHeroImageUrl] = useState(settings.heroImageUrl || '');
  const [uploadingHero, setUploadingHero] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

  const [usersList, setUsersList] = useState<UserAccount[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(false);
  const [lineageOverrides, setLineageOverrides] = useState<Record<string, LineageType>>({});
  const [auditLogs, setAuditLogs] = useState<SecurityAuditLog[]>([]);
  const [actionNotice, setActionNotice] = useState<string | null>(null);

  useEffect(() => {
    setFamilyName(settings.familyName);
    setVillage(settings.village);
    setRegion(settings.region);
    setCountry(settings.country);
    setMotto(settings.motto);
    setMission(settings.mission);
    setHeroImageUrl(settings.heroImageUrl || '');
  }, [settings]);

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
              limit(30)
            )
          ).catch(() =>
            getDocs(
              query(
                collection(db, 'securityAuditLogs'),
                where('familyId', '==', FAMILY_ID),
                limit(30)
              )
            )
          ),
        ]);
        if (!cancelled) {
          setUsersList(usersSnap.docs.slice(0, 150).map((d) => d.data() as UserAccount));
          setAuditLogs(
            auditSnap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<SecurityAuditLog, 'id'>),
            }))
          );
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, 'users');
      } finally {
        if (!cancelled) setLoadingUsers(false);
      }
    }
    void loadGovernanceData();
    return () => {
      cancelled = true;
    };
  }, [isElderOrAdmin]);

  const appendAuditLog = async (action: string, details: string, targetId?: string) => {
    try {
      const ref = await addDoc(collection(db, 'securityAuditLogs'), {
        familyId: FAMILY_ID,
        actorUid: currentUserAccount.uid,
        actorName: currentUserAccount.displayName,
        actorRole: currentUserAccount.role,
        action,
        ...(targetId ? { targetId } : {}),
        details: sanitizeField(details, 400),
        createdAt: serverTimestamp(),
      });
      setAuditLogs((prev) => [
        {
          id: ref.id,
          familyId: FAMILY_ID,
          actorUid: currentUserAccount.uid,
          actorName: currentUserAccount.displayName,
          actorRole: currentUserAccount.role,
          action,
          targetId,
          details,
        },
        ...prev.slice(0, 29),
      ]);
    } catch {
      // Non-blocking log
    }
  };

  const handleHeroPhotoUpload = async (file: File) => {
    if (!isElderOrAdmin) return;
    if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
      setActionNotice('A fotografia principal excede o limite de 15 MB.');
      return;
    }
    setUploadingHero(true);
    setActionNotice(null);
    try {
      const uploaded = await uploadFamilyImage(file, { isPublic: true });
      await setDoc(doc(db, 'familySettings', 'main'), {
        familyId: FAMILY_ID,
        familyName: sanitizeField(familyName, 80),
        village: sanitizeField(village, 80),
        region: sanitizeField(region, 80),
        country: sanitizeField(country, 80),
        motto: sanitizeField(motto, 240),
        mission: sanitizeField(mission, 500),
        currency: settings.currency || 'AOA',
        heroImageUrl: uploaded.url,
        updatedBy: currentUserAccount.uid,
        updatedAt: serverTimestamp(),
      });
      setHeroImageUrl(uploaded.url);
      setActionNotice('Fotografia principal da Página Inicial atualizada com sucesso.');
      await appendAuditLog('UPDATE_HERO_PHOTO', 'Fotografia principal da família atualizada.', 'main');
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

  const handleResetHeroPhoto = async () => {
    if (!isElderOrAdmin) return;
    setUploadingHero(true);
    try {
      await setDoc(doc(db, 'familySettings', 'main'), {
        familyId: FAMILY_ID,
        familyName: sanitizeField(familyName, 80),
        village: sanitizeField(village, 80),
        region: sanitizeField(region, 80),
        country: sanitizeField(country, 80),
        motto: sanitizeField(motto, 240),
        mission: sanitizeField(mission, 500),
        currency: settings.currency || 'AOA',
        updatedBy: currentUserAccount.uid,
        updatedAt: serverTimestamp(),
      });
      setHeroImageUrl('');
      setActionNotice('Fotografia principal restaurada para a imagem padrão da família.');
      await appendAuditLog('RESET_HERO_PHOTO', 'Fotografia principal restaurada para o padrão.', 'main');
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'familySettings/main');
    } finally {
      setUploadingHero(false);
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEditFamily) return;
    setSavingSettings(true);
    setSavedNotice(false);
    try {
      await setDoc(doc(db, 'familySettings', 'main'), {
        familyId: FAMILY_ID,
        familyName: sanitizeField(familyName, 80),
        village: sanitizeField(village, 80),
        region: sanitizeField(region, 80),
        country: sanitizeField(country, 80),
        motto: sanitizeField(motto, 240),
        mission: sanitizeField(mission, 500),
        currency: settings.currency || 'AOA',
        ...(heroImageUrl.trim() ? { heroImageUrl: heroImageUrl.trim() } : {}),
        updatedBy: currentUserAccount.uid,
        updatedAt: serverTimestamp(),
      });
      setSavedNotice(true);
      await appendAuditLog('UPDATE_SETTINGS', 'Identidade da família atualizada.', 'main');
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
        !linkedMemberId &&
        target.birthDate
      ) {
        const identitySignature = await buildIdentitySignature(
          target.displayName,
          target.birthDate
        );
        const existingSigSnap = await getDoc(
          doc(db, 'memberIdentityIndex', identitySignature)
        );

        if (existingSigSnap.exists()) {
          const existingMemberId = existingSigSnap.data().memberId as string | undefined;
          if (existingMemberId) {
            linkedMemberId = existingMemberId;
            batch.update(doc(db, 'members', existingMemberId), {
              platformAccessStatus: 'active_user',
              linkedUid: target.uid,
              ...(target.username ? { username: target.username } : {}),
              ...(target.fatherFamilyName
                ? { fatherFamilyName: target.fatherFamilyName }
                : {}),
              ...(target.motherFamilyName
                ? { motherFamilyName: target.motherFamilyName }
                : {}),
              ...(target.photoUrl ? { photoUrl: target.photoUrl } : {}),
              updatedAt: now,
            });
          }
        } else {
          const docHash = target.documentNumber
            ? await buildDocumentHash(target.documentNumber)
            : '';
          const existingDocSnap = docHash
            ? await getDoc(doc(db, 'memberIdentityIndex', docHash))
            : null;

          if (existingDocSnap?.exists()) {
            const existingMemberId = existingDocSnap.data().memberId as string | undefined;
            if (existingMemberId) {
              linkedMemberId = existingMemberId;
              batch.update(doc(db, 'members', existingMemberId), {
                platformAccessStatus: 'active_user',
                linkedUid: target.uid,
                ...(target.username ? { username: target.username } : {}),
                ...(target.fatherFamilyName
                  ? { fatherFamilyName: target.fatherFamilyName }
                  : {}),
                ...(target.motherFamilyName
                  ? { motherFamilyName: target.motherFamilyName }
                  : {}),
                ...(target.photoUrl ? { photoUrl: target.photoUrl } : {}),
                updatedAt: now,
              });
            }
          } else {
            const memberId = `mem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
            const memberCode = `NNK-${String(membersCount + 1).padStart(3, '0')}`;
            const residesInAngola =
              (target.country || 'Angola').trim().toLowerCase() === 'angola';
            const cleanCountry = target.country || 'Angola';
            const cleanCity = target.provinceOrCity || target.village || 'Tanga';

            batch.set(doc(db, 'members', memberId), {
              familyId: FAMILY_ID,
              memberCode,
              fullName: target.displayName,
              normalizedName: normalizeText(target.displayName),
              ...(target.username ? { username: target.username } : {}),
              familyName: target.familyName || settings.familyName,
              ...(target.fatherFamilyName
                ? { fatherFamilyName: target.fatherFamilyName }
                : {}),
              ...(target.motherFamilyName
                ? { motherFamilyName: target.motherFamilyName }
                : {}),
              lineageType: chosenLineage,
              gender: target.gender || 'M',
              birthDate: target.birthDate,
              vitalStatus: 'alive',
              platformAccessStatus: 'active_user',
              linkedUid: target.uid,
              generation: chosenLineage === 'neto_geracao' ? 3 : 2,
              branchName: `Ramo Aldeia ${target.village || settings.village}`,
              ...(target.fatherName ? { fatherName: target.fatherName } : {}),
              ...(target.motherName ? { motherName: target.motherName } : {}),
              ...(target.fatherVillage ? { fatherVillage: target.fatherVillage } : {}),
              ...(target.motherVillage ? { motherVillage: target.motherVillage } : {}),
              residesInAngola,
              country: cleanCountry,
              provinceOrCity: cleanCity,
              originVillage: target.village || settings.village,
              ...(target.photoUrl ? { photoUrl: target.photoUrl } : {}),
              ...(docHash ? { documentHash: docHash } : {}),
              identitySignature,
              approvedForOfficialDoc: true,
              createdBy: currentUserAccount.uid,
              createdAt: now,
              updatedAt: now,
            });

            batch.set(doc(db, 'memberIdentityIndex', identitySignature), {
              familyId: FAMILY_ID,
              indexType: 'signature',
              memberId,
              fullName: target.displayName,
              country: cleanCountry,
              provinceOrCity: cleanCity,
              createdBy: currentUserAccount.uid,
              createdAt: now,
            });

            if (docHash) {
              batch.set(doc(db, 'memberIdentityIndex', docHash), {
                familyId: FAMILY_ID,
                indexType: 'document',
                memberId,
                fullName: target.displayName,
                country: cleanCountry,
                provinceOrCity: cleanCity,
                createdBy: currentUserAccount.uid,
                createdAt: now,
              });
            }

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
    if (!isSuperAdmin) return;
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

      setUsersList((prev) =>
        prev.map((u) => (u.uid === target.uid ? { ...u, role: newRole } : u))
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
    if (!isSuperAdmin) return;
    try {
      const now = serverTimestamp();
      const batch = writeBatch(db);
      batch.update(doc(db, 'users', target.uid), {
        status: newStatus,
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
            updatedAt: now,
          },
          { merge: true }
        );
      }
      await batch.commit();
      setUsersList((prev) =>
        prev.map((u) => (u.uid === target.uid ? { ...u, status: newStatus } : u))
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
            lineageType: newLineage,
            profileCategory: newCat,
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
  const eldersCount = usersList.filter((u) => u.role === 'elder' && u.status === 'active').length;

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

      {/* Governance Metrics Strip for Elders & Admins */}
      {isElderOrAdmin && (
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
              {usersList.filter((u) => u.status === 'active').length}
            </p>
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

      {/* Super Admin: Designate Elders, Lineage & Roles */}
      {isSuperAdmin && (
        <div className="bg-white border border-[#DCE6F5] rounded-2xl overflow-hidden">
          <div className="px-5 py-4 bg-[#F2F6FC] border-b border-[#DCE6F5] flex items-center gap-2">
            <Users className="w-4 h-4 text-[#155EEF]" />
            <h2 className="text-sm font-bold text-[#0A2E6E]">
              Indicação dos Mais Velhos da Família, Perfis & Níveis de Acesso
            </h2>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-semibold text-slate-600 bg-slate-50/50">
                  <th className="py-3 px-4">Utilizador</th>
                  <th className="py-3 px-4">Linhagem / Perfil</th>
                  <th className="py-3 px-4">Cargo Familiar</th>
                  <th className="py-3 px-4">Estado</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {usersList.map((u) => (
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
                        onChange={(e) =>
                          void handleUserLineageUpdate(u, e.target.value as LineageType)
                        }
                        aria-label={`Linhagem de ${u.displayName}`}
                        className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white font-medium"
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
                      <select
                        value={u.role}
                        onChange={(e) =>
                          void handleRoleChange(u, e.target.value as UserRole)
                        }
                        aria-label={`Cargo de ${u.displayName}`}
                        className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white font-medium"
                      >
                        <option value="super_admin">Administrador do Sistema</option>
                        <option value="elder">Mais Velho(a) da Família</option>
                        <option value="treasurer">Tesoureiro(a)</option>
                        <option value="secretary">Secretário(a)</option>
                        <option value="member">Membro Familiar</option>
                      </select>
                    </td>
                    <td className="py-3 px-4">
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
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Security & Protection Audit Log (Super Admin & Elders) */}
      {isElderOrAdmin && (
        <div className="bg-white border border-[#DCE6F5] rounded-2xl overflow-hidden">
          <div className="px-5 py-4 bg-[#F2F6FC] border-b border-[#DCE6F5] flex items-center justify-between">
            <div className="flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-[#0A2E6E]" />
              <h2 className="text-sm font-bold text-[#0A2E6E]">
                Registo Imutável de Auditoria & Segurança
              </h2>
            </div>
            <span className="text-xs text-slate-500">Últimos {auditLogs.length} eventos</span>
          </div>
          {auditLogs.length === 0 ? (
            <div className="p-6 text-sm text-slate-500">
              Sem ações administrativas registadas nesta sessão ainda.
            </div>
          ) : (
            <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
              {auditLogs.map((log) => (
                <div key={log.id} className="px-5 py-3 flex items-start justify-between gap-3 text-xs">
                  <div className="flex items-start gap-2.5">
                    <Activity className="w-3.5 h-3.5 text-[#155EEF] mt-0.5 shrink-0" />
                    <div>
                      <span className="font-bold text-[#0A2E6E]">{log.action}</span>
                      <span className="mx-1.5 text-slate-400">·</span>
                      <span className="text-slate-700">{log.details}</span>
                    </div>
                  </div>
                  <span className="text-slate-500 whitespace-nowrap shrink-0">
                    Por {log.actorName}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Institutional Settings Form + Hero Photo Control */}
      <form
        onSubmit={handleSaveSettings}
        className="bg-white border border-[#DCE6F5] rounded-2xl p-6 space-y-5"
      >
        <div className="flex items-center justify-between border-b border-slate-100 pb-3">
          <h2 className="text-base font-bold text-[#0A2E6E]">
            Identidade Pública da Família (Página Principal)
          </h2>
          {savedNotice && (
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
              <CheckCircle2 className="w-4 h-4" />
              Alterações guardadas
            </span>
          )}
        </div>

        {/* Hero Photo Management (Super Admin & Elders Only) */}
        <div className="p-4 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5] flex flex-col md:flex-row md:items-center gap-4">
          <div className="w-full md:w-52 h-32 rounded-xl overflow-hidden border-2 border-[#F4B400]/70 bg-white shrink-0">
            <FamilyImage
              src={heroImageUrl || '/src/assets/images/hero_nkanga_family_1796459162147.jpg'}
              alt="Fotografia principal da família"
              className="w-full h-full object-cover"
            />
          </div>
          <div className="flex-1 space-y-2">
            <h3 className="text-xs font-bold text-[#0A2E6E]">
              Fotografia Principal da Família (Página Inicial & Painel)
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              Apenas o Administrador Geral e os Mais Velhos da Família podem alterar a fotografia principal exibida na entrada da plataforma.
            </p>
            {isElderOrAdmin && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <label className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-bold hover:bg-[#0A2E6E] cursor-pointer">
                  <Camera className="w-3.5 h-3.5 text-[#F4B400]" />
                  <span>{uploadingHero ? 'A enviar foto...' : 'Alterar Foto Principal'}</span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/gif"
                    disabled={uploadingHero}
                    onChange={async (e) => {
                      const f = e.target.files?.[0];
                      if (!f) return;
                      try {
                        const buffered = await cloneFileToMemory(f);
                        e.target.value = '';
                        void handleHeroPhotoUpload(buffered);
                      } catch (err) {
                        setActionNotice(
                          err instanceof Error ? err.message : 'Não foi possível ler a imagem.'
                        );
                      }
                    }}
                    className="hidden"
                  />
                </label>
                {heroImageUrl && (
                  <button
                    type="button"
                    disabled={uploadingHero}
                    onClick={() => void handleResetHeroPhoto()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Restaurar Padrão</span>
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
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
