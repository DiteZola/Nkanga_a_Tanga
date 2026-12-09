import { addDoc, collection, serverTimestamp } from 'firebase/firestore';
import { sanitizeField } from './antiDuplication';
import { db } from './firebase';
import { FAMILY_ID, UserAccount } from '../types/family';

export interface AuditActor {
  uid: string;
  displayName: string;
  role: UserAccount['role'];
}

export async function recordAuditLog(
  actor: AuditActor | null | undefined,
  action: string,
  details: string,
  targetId?: string
): Promise<void> {
  if (!actor || !actor.uid) return;
  const cleanAction = sanitizeField(action, 80) || 'ACAO_SISTEMA';
  const cleanDetails = sanitizeField(details, 390) || cleanAction;
  const cleanName = sanitizeField(actor.displayName || 'Membro', 120) || 'Membro';

  try {
    await addDoc(collection(db, 'securityAuditLogs'), {
      familyId: FAMILY_ID,
      actorUid: actor.uid,
      actorName: cleanName,
      actorRole: actor.role || 'member',
      action: cleanAction.length >= 2 ? cleanAction : `${cleanAction}_OK`,
      ...(targetId ? { targetId: targetId.slice(0, 128) } : {}),
      details: cleanDetails.length >= 2 ? cleanDetails : `${cleanAction} executada`,
      createdAt: serverTimestamp(),
    });
  } catch {
    // Audit logging must remain non-blocking even offline or prior to rules propagation
  }
}
