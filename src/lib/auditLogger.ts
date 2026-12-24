import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { sanitizeField } from './antiDuplication';
import { auth, db } from './firebase';
import { applyOptimisticCollectionCache, enqueueOfflineReplay } from './offlineSyncQueue';
import {
  AuditCategory,
  AuditSeverity,
  FAMILY_ID,
  SecurityAuditLog,
  UserAccount,
} from '../types/family';

export interface AuditActor {
  uid: string;
  displayName: string;
  role: UserAccount['role'];
}

export interface AuditLogOptions {
  category?: AuditCategory;
  severity?: AuditSeverity;
  targetType?: string;
  targetName?: string;
  metadata?: Record<string, string | number | boolean | undefined | null>;
}

export function inferAuditCategory(action: string): AuditCategory {
  const upper = action.toUpperCase();
  if (
    upper.includes('LOGIN') ||
    upper.includes('LOGOUT') ||
    upper.includes('SESSAO') ||
    upper.includes('EMAIL')
  ) {
    return 'autenticacao';
  }
  if (upper.includes('SINCRONIZ') || upper.includes('OFFLINE_SYNC')) {
    return 'sincronizacao';
  }
  if (upper.includes('KINSHIP') || upper.includes('PARENTESCO') || upper.includes('SPOUSE')) {
    return 'parentesco';
  }
  if (
    upper.includes('MEMBER') ||
    upper.includes('MEMBRO') ||
    upper.includes('DEATH') ||
    upper.includes('FALEC') ||
    upper.includes('LINEAGE') ||
    upper.includes('GENERATION') ||
    upper.includes('PROFILE') ||
    upper.includes('PERFIL') ||
    upper.includes('RELATIVE')
  ) {
    return 'membros';
  }
  if (
    upper.includes('PUBLICACAO') ||
    upper.includes('POST') ||
    upper.includes('DESTAQUE') ||
    upper.includes('CHAT') ||
    upper.includes('COMUNICADO') ||
    upper.includes('COMENTARIO_REDE')
  ) {
    return 'rede_social';
  }
  if (
    upper.includes('CONTRIB') ||
    upper.includes('EXPENSE') ||
    upper.includes('DESPESA') ||
    upper.includes('LOAN') ||
    upper.includes('EMPREST') ||
    upper.includes('ENTERPRISE') ||
    upper.includes('EMPREEND') ||
    upper.includes('DIVIDA') ||
    upper.includes('LIQUID') ||
    upper.includes('TESOUR')
  ) {
    return 'financas';
  }
  if (
    upper.includes('DOCUMENT') ||
    upper.includes('ANEXO') ||
    upper.includes('FICHEIRO') ||
    upper.includes('FILE_') ||
    upper.includes('DOWNLOAD')
  ) {
    return 'documentos';
  }
  if (upper.includes('HISTORIA') || upper.includes('STORY')) {
    return 'historias';
  }
  if (upper.includes('EVENTO') || upper.includes('PRESENCA') || upper.includes('EVENT')) {
    return 'eventos';
  }
  if (upper.includes('REMEDIO') || upper.includes('DOENCA') || upper.includes('RECEITA')) {
    return 'remedios';
  }
  if (
    upper.includes('BACKUP') ||
    upper.includes('RESTORE') ||
    upper.includes('SENHA') ||
    upper.includes('PASSWORD') ||
    upper.includes('ROLE') ||
    upper.includes('APPROVE') ||
    upper.includes('REJECT') ||
    upper.includes('SUSPEND') ||
    upper.includes('ADMIN')
  ) {
    return 'seguranca';
  }
  if (
    upper.includes('SETTING') ||
    upper.includes('HERO') ||
    upper.includes('LOGO') ||
    upper.includes('CONFIG')
  ) {
    return 'administracao';
  }
  return 'administracao';
}

export function inferAuditSeverity(action: string): AuditSeverity {
  const upper = action.toUpperCase();
  if (
    upper.includes('DELETE') ||
    upper.includes('ELIMINAR') ||
    upper.includes('REMOVER') ||
    upper.includes('RECUSAR') ||
    upper.includes('REJECT') ||
    upper.includes('SUSPEND') ||
    upper.includes('RESTORE') ||
    upper.includes('CONFIRM_DEATH') ||
    upper.includes('GRANT_ADMIN') ||
    upper.includes('REVOKE') ||
    upper.includes('ROLE') ||
    upper.includes('PASSWORD') ||
    upper.includes('SENHA') ||
    upper.includes('ERRO') ||
    upper.includes('DENIED')
  ) {
    return 'critical';
  }
  if (
    upper.includes('EDIT') ||
    upper.includes('UPDATE') ||
    upper.includes('ATUALIZ') ||
    upper.includes('FIX_') ||
    upper.includes('APROVAR') ||
    upper.includes('APPROVE') ||
    upper.includes('SETTLE') ||
    upper.includes('LIQUID') ||
    upper.includes('RESET') ||
    upper.includes('PENDENTE')
  ) {
    return 'warning';
  }
  return 'info';
}

export function inferTargetType(category: AuditCategory, action: string): string {
  const upper = action.toUpperCase();
  if (upper.includes('USER') || upper.includes('ROLE') || upper.includes('SENHA')) return 'user';
  if (upper.includes('BACKUP') || upper.includes('RESTORE')) return 'backup';
  if (upper.includes('LOGO') || upper.includes('HERO') || upper.includes('SETTING')) return 'settings';
  if (upper.includes('LOGIN') || upper.includes('LOGOUT') || upper.includes('SESSAO')) return 'session';
  if (upper.includes('SINCRONIZ')) return 'sync_queue';
  switch (category) {
    case 'membros':
      return 'member';
    case 'parentesco':
      return 'kinship';
    case 'rede_social':
      return 'post';
    case 'financas':
      return 'finance';
    case 'documentos':
      return 'document';
    case 'historias':
      return 'story';
    case 'eventos':
      return 'event';
    case 'remedios':
      return 'remedy';
    case 'seguranca':
      return 'security';
    default:
      return 'system';
  }
}

export function getAuditClientSummary(): string {
  if (typeof navigator === 'undefined') return 'Servidor';
  const ua = navigator.userAgent || '';
  const browser = ua.includes('Edg/')
    ? 'Edge'
    : ua.includes('Chrome/')
    ? 'Chrome'
    : ua.includes('Firefox/')
    ? 'Firefox'
    : ua.includes('Safari/')
    ? 'Safari'
    : 'Navegador';
  const os = ua.includes('Android')
    ? 'Android'
    : ua.includes('iPhone') || ua.includes('iPad')
    ? 'iOS'
    : ua.includes('Windows')
    ? 'Windows'
    : ua.includes('Mac')
    ? 'macOS'
    : ua.includes('Linux')
    ? 'Linux'
    : 'Dispositivo';
  const isStandalone =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches;
  const mode = isStandalone ? 'PWA Instalada' : 'Web';
  return `${browser} · ${os} · ${mode}`.slice(0, 80);
}

function sanitizeAuditMetadata(
  raw?: Record<string, string | number | boolean | undefined | null>
): Record<string, string | number | boolean> | undefined {
  if (!raw) return undefined;
  const cleaned: Record<string, string | number | boolean> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (count >= 12) break;
    if (v === undefined || v === null || v === '') continue;
    const key = sanitizeField(k, 40);
    if (!key) continue;
    if (typeof v === 'string') {
      const sv = sanitizeField(v, 180);
      if (sv) {
        cleaned[key] = sv;
        count += 1;
      }
    } else if (typeof v === 'number' && Number.isFinite(v)) {
      cleaned[key] = v;
      count += 1;
    } else if (typeof v === 'boolean') {
      cleaned[key] = v;
      count += 1;
    }
  }
  return count > 0 ? cleaned : undefined;
}

export async function recordAuditLog(
  actor: AuditActor | null | undefined,
  action: string,
  details: string,
  targetId?: string,
  options?: AuditLogOptions
): Promise<void> {
  if (!actor || !actor.uid) return;
  const cleanAction = sanitizeField(action, 80) || 'ACAO_SISTEMA';
  const cleanDetails = sanitizeField(details, 600) || cleanAction;
  const cleanName = sanitizeField(actor.displayName || 'Membro', 120) || 'Membro';
  const category = options?.category || inferAuditCategory(cleanAction);
  const severity = options?.severity || inferAuditSeverity(cleanAction);
  const targetType = sanitizeField(
    options?.targetType || inferTargetType(category, cleanAction),
    40
  );
  const targetName = options?.targetName ? sanitizeField(options.targetName, 140) : undefined;
  const connectivity: 'online' | 'offline' =
    typeof navigator !== 'undefined' && !navigator.onLine ? 'offline' : 'online';
  const clientInfo = getAuditClientSummary();
  const clientTimestampMs = Date.now();
  const metadata = sanitizeAuditMetadata(options?.metadata);

  const auditId = `aud_${clientTimestampMs}_${Math.random().toString(36).slice(2, 7)}`;
  const payload = {
    familyId: FAMILY_ID,
    actorUid: actor.uid,
    actorName: cleanName,
    actorRole: actor.role || 'member',
    action: cleanAction.length >= 2 ? cleanAction : `${cleanAction}_OK`,
    category,
    severity,
    ...(targetType ? { targetType } : {}),
    ...(targetName ? { targetName } : {}),
    ...(targetId ? { targetId: targetId.slice(0, 128) } : {}),
    details: cleanDetails.length >= 2 ? cleanDetails : `${cleanAction} executada`,
    connectivity,
    clientInfo,
    clientTimestampMs,
    ...(metadata ? { metadata } : {}),
  };

  const localEntry: SecurityAuditLog = {
    id: auditId,
    ...(payload as Omit<SecurityAuditLog, 'id'>),
    createdAt: { seconds: Math.floor(clientTimestampMs / 1000) },
  };
  applyOptimisticCollectionCache<SecurityAuditLog>('securityAuditLogs', (prev) => [
    localEntry,
    ...prev.filter((item) => item.id !== auditId).slice(0, 499),
  ]);

  const canWriteOnline =
    (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);

  if (!canWriteOnline) {
    enqueueOfflineReplay(
      {
        label: `Auditoria: ${cleanAction}`,
        collectionName: 'securityAuditLogs',
        docId: auditId,
        opType: 'set',
        payload,
        timestampFields: ['createdAt'],
      },
      { silentToast: true }
    );
    return;
  }

  try {
    let timer: ReturnType<typeof setTimeout> | null = null;
    await Promise.race([
      setDoc(doc(db, 'securityAuditLogs', auditId), {
        ...payload,
        createdAt: serverTimestamp(),
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('audit_write_timeout')), 8000);
      }),
    ]).finally(() => {
      if (timer) clearTimeout(timer);
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isPermDenied =
      /permission[-_ ]denied|insufficient permissions/i.test(msg) ||
      (typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        String((err as { code?: unknown }).code || '') === 'permission-denied');
    // Queue on ANY transient / weak-network / timeout failure (even if navigator.onLine is true)
    if (!isPermDenied) {
      enqueueOfflineReplay(
        {
          label: `Auditoria: ${cleanAction}`,
          collectionName: 'securityAuditLogs',
          docId: auditId,
          opType: 'set',
          payload,
          timestampFields: ['createdAt'],
        },
        { silentToast: true }
      );
    }
  }
}

/**
 * Emits a durable audit entry when an offline sync batch finishes or hits permanent failures.
 */
export function recordSyncBatchAudit(
  actor: AuditActor | null | undefined,
  syncedCount: number,
  errorCount: number,
  remainingCount: number,
  lastError?: string
): void {
  if (!actor?.uid || (syncedCount <= 0 && errorCount <= 0)) return;
  const action = errorCount > 0 ? 'OFFLINE_SYNC_ERRO' : 'OFFLINE_SYNC_CONCLUIDA';
  const details =
    errorCount > 0
      ? `Sincronização offline: ${syncedCount} guardado(s), ${errorCount} falha(s), ${remainingCount} pendente(s).${lastError ? ` Erro: ${lastError.slice(0, 140)}` : ''}`
      : `Sincronização offline concluída: ${syncedCount} registo(s) confirmado(s) no Firebase.${remainingCount > 0 ? ` (${remainingCount} ainda na fila)` : ''}`;
  void recordAuditLog(actor, action, details, undefined, {
    category: 'sincronizacao',
    severity: errorCount > 0 ? 'critical' : 'info',
    targetType: 'sync_queue',
    metadata: {
      syncedCount,
      errorCount,
      remainingCount,
    },
  });
}

