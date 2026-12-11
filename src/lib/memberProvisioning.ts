import { deleteDoc, doc, getDoc, getDocFromServer, serverTimestamp, setDoc, writeBatch } from 'firebase/firestore';
import {
  buildDocumentHash,
  buildIdentitySignature,
  normalizeText,
  sanitizeField,
} from './antiDuplication';
import { auth, db } from './firebase';
import { LINEAGE_DEFINITIONS, inferLineageFromAncestry } from './lineage';
import {
  FAMILY_ID,
  FamilyMember,
  FamilySettings,
  LineageType,
  UserAccount,
} from '../types/family';

/**
 * Ensures an active core family user (including the General Admin / Elders)
 * has a linked FamilyMember record in `members` with their generation, degree,
 * and lineage so they participate in the family tree, PDFs, and autobiography/biography.
 */
export async function ensureLinkedFamilyMemberForUser(
  user: UserAccount,
  existingMembers: FamilyMember[],
  settings: FamilySettings,
  actorUid?: string
): Promise<string | null> {
  if (typeof navigator !== 'undefined' && navigator.onLine && !auth.currentUser) {
    return user.linkedMemberId || null;
  }

  const lineage: LineageType = user.lineageType || 'familia_materna';
  const category = user.profileCategory || LINEAGE_DEFINITIONS[lineage].profileCategory;

  // Amigos and Convidados are not registered as blood/core FamilyMembers unless promoted
  if (category !== 'familia') {
    return null;
  }

  // 1. Check already-loaded members by linkedMemberId, linkedUid, or exact normalized name
  const normUser = normalizeText(user.displayName || '');
  const matchedExisting = existingMembers.find(
    (m) =>
      (user.linkedMemberId && m.id === user.linkedMemberId) ||
      m.linkedUid === user.uid ||
      (normUser.length >= 3 && m.normalizedName === normUser)
  );

  if (matchedExisting) {
    if (user.linkedMemberId !== matchedExisting.id || matchedExisting.linkedUid !== user.uid) {
      const batch = writeBatch(db);
      const now = serverTimestamp();
      if (user.linkedMemberId !== matchedExisting.id) {
        batch.update(doc(db, 'users', user.uid), {
          linkedMemberId: matchedExisting.id,
          updatedAt: now,
        });
      }
      if (
        !matchedExisting.linkedUid &&
        (matchedExisting.createdBy === (actorUid || auth.currentUser?.uid || user.uid) ||
          user.role === 'super_admin' ||
          user.role === 'elder' ||
          user.role === 'secretary')
      ) {
        batch.update(doc(db, 'members', matchedExisting.id), {
          linkedUid: user.uid,
          platformAccessStatus: 'active_user',
          ...(user.username && !matchedExisting.username ? { username: user.username } : {}),
          ...(user.photoUrl && !matchedExisting.photoUrl ? { photoUrl: user.photoUrl.slice(0, 400) } : {}),
          updatedAt: now,
        });
      }
      await batch.commit().catch(() => undefined);
    }
    return matchedExisting.id;
  }

  const rawName = sanitizeField(user.displayName || 'Membro Ne Nkanga', 140);
  const cleanName = rawName.length >= 3 ? rawName : `${rawName} Ne Nkanga`.slice(0, 140);
  const cleanBirthDate =
    user.birthDate && user.birthDate.trim().length >= 4
      ? user.birthDate.trim().slice(0, 16)
      : '1980-01-01';

  const identitySignature = await buildIdentitySignature(cleanName, cleanBirthDate);
  const readIdx = async (key: string) => {
    const ref = doc(db, 'memberIdentityIndex', key);
    if (typeof navigator !== 'undefined' && navigator.onLine) {
      try {
        return await getDocFromServer(ref);
      } catch {
        return await getDoc(ref);
      }
    }
    return await getDoc(ref);
  };
  const checkMemberExists = async (mId?: string) => {
    if (!mId) return false;
    if (existingMembers.some((m) => m.id === mId)) return true;
    try {
      const snap = await getDocFromServer(doc(db, 'members', mId));
      return snap.exists();
    } catch {
      return false;
    }
  };

  const existingSigSnap = await readIdx(identitySignature);
  if (existingSigSnap.exists()) {
    const existingMemberId = existingSigSnap.data().memberId as string | undefined;
    if (existingMemberId && (await checkMemberExists(existingMemberId))) {
      const batch = writeBatch(db);
      batch.update(doc(db, 'users', user.uid), {
        linkedMemberId: existingMemberId,
        updatedAt: serverTimestamp(),
      });
      await batch.commit().catch(() => undefined);
      return existingMemberId;
    }
  }

  const docHash = user.documentNumber ? await buildDocumentHash(user.documentNumber) : '';
  if (docHash) {
    const existingDocSnap = await readIdx(docHash);
    if (existingDocSnap.exists()) {
      const existingMemberId = existingDocSnap.data().memberId as string | undefined;
      if (existingMemberId && (await checkMemberExists(existingMemberId))) {
        const batch = writeBatch(db);
        batch.update(doc(db, 'users', user.uid), {
          linkedMemberId: existingMemberId,
          updatedAt: serverTimestamp(),
        });
        await batch.commit().catch(() => undefined);
        return existingMemberId;
      }
    }
  }

  // Match parents if already registered by name
  const normFather = normalizeText(user.fatherName || '');
  const normMother = normalizeText(user.motherName || '');
  const matchedFather =
    normFather.length >= 3
      ? existingMembers.find((m) => m.normalizedName === normFather && m.gender === 'M') ||
        existingMembers.find((m) => m.normalizedName === normFather)
      : undefined;
  const matchedMother =
    normMother.length >= 3
      ? existingMembers.find((m) => m.normalizedName === normMother && m.gender === 'F') ||
        existingMembers.find((m) => m.normalizedName === normMother)
      : undefined;

  let generation = 2;
  if (matchedFather || matchedMother) {
    const parentGen = Math.max(matchedFather?.generation || 0, matchedMother?.generation || 0);
    generation = Math.min(12, Math.max(2, parentGen + 1));
  } else if (user.role === 'super_admin' || user.role === 'elder') {
    generation = 1;
  } else if (lineage === 'neto_geracao') {
    generation = 3;
  }

  const resolvedLineage =
    user.lineageType ||
    inferLineageFromAncestry({
      mother: matchedMother,
      father: matchedFather,
      fatherLineage: matchedFather?.lineageType,
      motherLineage: matchedMother?.lineageType,
      motherFamilyName: user.motherFamilyName,
      motherVillage: user.motherVillage,
      fatherFamilyName: user.fatherFamilyName,
      fatherVillage: user.fatherVillage,
      allMembers: existingMembers,
      fallback: 'familia_materna',
    }).lineageType;

  const rawCountry = sanitizeField(user.country || settings.country || 'Angola', 80);
  const cleanCountry = rawCountry.length >= 2 ? rawCountry : 'Angola';
  const residesInAngola = cleanCountry.trim().toLowerCase() === 'angola';
  const rawCity = sanitizeField(
    user.provinceOrCity || user.village || settings.region || 'Zaire',
    100
  );
  const cleanCity = rawCity.length >= 2 ? rawCity : 'Zaire';
  const rawVillage = sanitizeField(user.village || settings.village || 'Tanga', 80);
  const cleanVillage = rawVillage.length >= 2 ? rawVillage : 'Tanga';
  const cleanMunicipality = sanitizeField(user.municipality || '', 100);
  const rawFamily = sanitizeField(user.familyName || settings.familyName || 'Ne Nkanga', 80);
  const cleanFamilyName = rawFamily.length >= 2 ? rawFamily : 'Ne Nkanga';

  const memberId = `mem_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const memberCode = `NNK-${String(existingMembers.length + 1).padStart(3, '0')}`;
  const now = serverTimestamp();
  const ownerUid = actorUid || auth.currentUser?.uid || user.uid;

  const createdLockIds: string[] = [];
  await setDoc(doc(db, 'memberIdentityIndex', identitySignature), {
    familyId: FAMILY_ID,
    indexType: 'signature',
    memberId,
    fullName: cleanName,
    country: cleanCountry,
    provinceOrCity: cleanCity,
    createdBy: ownerUid,
    createdAt: serverTimestamp(),
  });
  createdLockIds.push(identitySignature);

  if (docHash) {
    await setDoc(doc(db, 'memberIdentityIndex', docHash), {
      familyId: FAMILY_ID,
      indexType: 'document',
      memberId,
      fullName: cleanName,
      country: cleanCountry,
      provinceOrCity: cleanCity,
      createdBy: ownerUid,
      createdAt: serverTimestamp(),
    });
    createdLockIds.push(docHash);
  }

  const batch = writeBatch(db);
  batch.set(doc(db, 'members', memberId), {
    familyId: FAMILY_ID,
    memberCode,
    fullName: cleanName,
    normalizedName: normalizeText(cleanName),
    ...(user.username ? { username: sanitizeField(user.username, 40) } : {}),
    familyName: cleanFamilyName,
    ...(user.fatherFamilyName
      ? { fatherFamilyName: sanitizeField(user.fatherFamilyName, 80) }
      : {}),
    ...(user.motherFamilyName
      ? { motherFamilyName: sanitizeField(user.motherFamilyName, 80) }
      : {}),
    lineageType: resolvedLineage,
    gender: user.gender === 'F' ? 'F' : 'M',
    birthDate: cleanBirthDate,
    vitalStatus: 'alive',
    platformAccessStatus: 'active_user',
    linkedUid: user.uid,
    generation,
    branchName: `Ramo Aldeia ${cleanVillage}`,
    ...(matchedFather ? { fatherId: matchedFather.id } : {}),
    ...(matchedMother ? { motherId: matchedMother.id } : {}),
    ...(user.fatherName ? { fatherName: sanitizeField(user.fatherName, 140) } : {}),
    ...(user.motherName ? { motherName: sanitizeField(user.motherName, 140) } : {}),
    ...(user.fatherVillage
      ? { fatherVillage: sanitizeField(user.fatherVillage, 80) }
      : {}),
    ...(user.motherVillage
      ? { motherVillage: sanitizeField(user.motherVillage, 80) }
      : {}),
    ...(user.fatherCountry ? { fatherCountry: sanitizeField(user.fatherCountry, 80) } : {}),
    ...(user.fatherProvince ? { fatherProvince: sanitizeField(user.fatherProvince, 100) } : {}),
    ...(user.fatherMunicipality ? { fatherMunicipality: sanitizeField(user.fatherMunicipality, 100) } : {}),
    ...(user.fatherPhotoUrl ? { fatherPhotoUrl: user.fatherPhotoUrl.slice(0, 400) } : {}),
    ...(user.motherCountry ? { motherCountry: sanitizeField(user.motherCountry, 80) } : {}),
    ...(user.motherProvince ? { motherProvince: sanitizeField(user.motherProvince, 100) } : {}),
    ...(user.motherMunicipality ? { motherMunicipality: sanitizeField(user.motherMunicipality, 100) } : {}),
    ...(user.motherPhotoUrl ? { motherPhotoUrl: user.motherPhotoUrl.slice(0, 400) } : {}),
    residesInAngola,
    country: cleanCountry,
    provinceOrCity: cleanCity,
    ...(cleanMunicipality ? { municipality: cleanMunicipality } : {}),
    originVillage: cleanVillage,
    ...(user.photoUrl ? { photoUrl: user.photoUrl.slice(0, 400) } : {}),
    ...(docHash ? { documentHash: docHash } : {}),
    identitySignature,
    approvedForOfficialDoc: true,
    createdBy: ownerUid,
    createdAt: now,
    updatedAt: now,
  });

  batch.set(doc(db, 'memberContacts', memberId), {
    familyId: FAMILY_ID,
    memberId,
    ownerUid: user.uid,
    documentType: user.documentType || 'BI',
    ...(user.documentNumber
      ? { documentNumber: sanitizeField(user.documentNumber, 40) }
      : {}),
    ...(user.phone ? { phone: user.phone.replace(/\D/g, '').slice(0, 15) } : {}),
    ...(user.email ? { email: sanitizeField(user.email, 160) } : {}),
    ...(user.address ? { address: sanitizeField(user.address, 240) } : {}),
    updatedAt: now,
  });

  batch.update(doc(db, 'users', user.uid), {
    linkedMemberId: memberId,
    lineageType: resolvedLineage,
    updatedAt: now,
  });

  try {
    await batch.commit();
  } catch (err) {
    await Promise.allSettled(
      createdLockIds.map((lId) => deleteDoc(doc(db, 'memberIdentityIndex', lId)))
    );
    throw err;
  }
  return memberId;
}
