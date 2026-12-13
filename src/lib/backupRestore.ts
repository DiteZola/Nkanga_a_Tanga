import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  Timestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import * as XLSX from 'xlsx';
import { AuditActor, recordAuditLog } from './auditLogger';
import { db } from './firebase';
import { writeOfflineSnapshot } from './offlineCache';
import { FAMILY_ID, FamilySettings, SecurityAuditLog } from '../types/family';

export const BACKUP_COLLECTIONS = [
  'members',
  'memberContacts',
  'kinshipAssertions',
  'events',
  'stories',
  'documents',
  'memberDocuments',
  'posts',
  'contributions',
  'expenses',
  'loans',
  'enterprises',
  'communications',
  'traditionalDiseases',
  'traditionalRemedies',
  'familySettings',
  'securityAuditLogs',
] as const;

export type BackupCollectionName = (typeof BACKUP_COLLECTIONS)[number];

const SHEET_LABELS: Record<BackupCollectionName, string> = {
  members: 'Membros',
  memberContacts: 'Contactos_Privados',
  kinshipAssertions: 'Parentescos',
  events: 'Eventos',
  stories: 'Historias',
  documents: 'Documentos_Oficiais',
  memberDocuments: 'Documentos_Membros',
  posts: 'Publicacoes',
  contributions: 'Contribuicoes',
  expenses: 'Despesas',
  loans: 'Emprestimos_Dividas',
  enterprises: 'Empresas',
  communications: 'Comunicacoes',
  traditionalDiseases: 'Doencas_Tradicionais',
  traditionalRemedies: 'Receitas_Tradicionais',
  familySettings: 'Configuracoes',
  securityAuditLogs: 'Auditoria',
};

const SHEET_TO_COLLECTION: Record<string, BackupCollectionName> = Object.entries(
  SHEET_LABELS
).reduce((acc, [col, label]) => {
  acc[label.toLowerCase()] = col as BackupCollectionName;
  acc[col.toLowerCase()] = col as BackupCollectionName;
  return acc;
}, {} as Record<string, BackupCollectionName>);

export interface SerializedBackupRecord {
  id: string;
  [key: string]: unknown;
}

export interface SystemBackupPayload {
  format: 'familia-ne-nkanga-backup-v2';
  exportedAt: string;
  exportedBy: string;
  familyId: string;
  familyName: string;
  collections: Partial<Record<BackupCollectionName, SerializedBackupRecord[]>>;
}

export interface ParsedBackupPreview {
  sourceFormat: 'json' | 'xlsx';
  exportedAt?: string;
  collections: Partial<Record<BackupCollectionName, SerializedBackupRecord[]>>;
  counts: Array<{ collection: BackupCollectionName; label: string; count: number }>;
  totalRecords: number;
}

function serializeValueForJson(val: unknown): unknown {
  if (val === null || val === undefined) return val;
  if (val instanceof Timestamp) {
    return { __tsMs: val.toMillis() };
  }
  if (typeof val === 'object' && val !== null) {
    if ('toMillis' in val && typeof (val as { toMillis?: unknown }).toMillis === 'function') {
      return { __tsMs: (val as { toMillis: () => number }).toMillis() };
    }
    if ('seconds' in val && typeof (val as { seconds?: unknown }).seconds === 'number') {
      const sec = (val as { seconds: number }).seconds;
      const nano =
        'nanoseconds' in val && typeof (val as { nanoseconds?: unknown }).nanoseconds === 'number'
          ? (val as { nanoseconds: number }).nanoseconds
          : 0;
      return { __tsMs: sec * 1000 + Math.floor(nano / 1e6) };
    }
    if (Array.isArray(val)) {
      return val.map(serializeValueForJson);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) {
        out[k] = serializeValueForJson(v);
      }
    }
    return out;
  }
  return val;
}

function deserializeValueForFirestore(val: unknown): unknown {
  if (val === null || val === undefined) return val;
  if (Array.isArray(val)) {
    return val.map(deserializeValueForFirestore);
  }
  if (typeof val === 'object' && val !== null) {
    if ('__tsMs' in val && typeof (val as { __tsMs?: unknown }).__tsMs === 'number') {
      return Timestamp.fromMillis((val as { __tsMs: number }).__tsMs);
    }
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) {
        out[k] = deserializeValueForFirestore(v);
      }
    }
    return out;
  }
  return val;
}

function toExcelCellValue(val: unknown): string | number | boolean {
  if (val === null || val === undefined) return '';
  if (typeof val === 'boolean' || typeof val === 'number') return val;
  if (typeof val === 'string') {
    return val.length > 32000 ? `${val.slice(0, 32000)}...` : val;
  }
  if (
    typeof val === 'object' &&
    val !== null &&
    '__tsMs' in val &&
    typeof (val as { __tsMs?: unknown }).__tsMs === 'number'
  ) {
    return `__tsMs:${(val as { __tsMs: number }).__tsMs}`;
  }
  try {
    const jsonStr = `__json:${JSON.stringify(val)}`;
    return jsonStr.length > 32000 ? jsonStr.slice(0, 32000) : jsonStr;
  } catch {
    return String(val).slice(0, 32000);
  }
}

function fromExcelCellValue(val: unknown): unknown {
  if (val === '' || val === null || val === undefined) return undefined;
  if (typeof val === 'string') {
    if (val.startsWith('__tsMs:')) {
      const ms = Number(val.slice(7));
      return Number.isFinite(ms) ? { __tsMs: ms } : undefined;
    }
    if (val.startsWith('__json:')) {
      try {
        return JSON.parse(val.slice(7));
      } catch {
        return val;
      }
    }
  }
  return val;
}

export async function collectSystemBackupData(
  settings: FamilySettings,
  actor: AuditActor
): Promise<SystemBackupPayload> {
  const collections: Partial<Record<BackupCollectionName, SerializedBackupRecord[]>> = {};

  await Promise.all(
    BACKUP_COLLECTIONS.map(async (colName) => {
      try {
        if (colName === 'familySettings') {
          const mainSnap = await getDoc(doc(db, 'familySettings', 'main'));
          if (mainSnap.exists()) {
            collections.familySettings = [
              {
                id: mainSnap.id,
                ...(serializeValueForJson(mainSnap.data()) as Record<string, unknown>),
              },
            ];
            return;
          }
        }
        const snap = await getDocs(
          query(
            collection(db, colName),
            where('familyId', '==', FAMILY_ID),
            limit(1500)
          )
        );
        collections[colName] = snap.docs.map((d) => ({
          id: d.id,
          ...(serializeValueForJson(d.data()) as Record<string, unknown>),
        }));
      } catch {
        collections[colName] = [];
      }
    })
  );

  return {
    format: 'familia-ne-nkanga-backup-v2',
    exportedAt: new Date().toISOString(),
    exportedBy: actor.displayName || 'Administrador',
    familyId: FAMILY_ID,
    familyName: settings.familyName || 'Ne Nkanga',
    collections,
  };
}

function triggerJsonDownload(filename: string, payload: unknown) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function exportSystemBackupJson(
  settings: FamilySettings,
  actor: AuditActor
): Promise<{ totalRecords: number; filename: string }> {
  const payload = await collectSystemBackupData(settings, actor);
  const totalRecords = Object.values(payload.collections).reduce(
    (sum, list) => sum + (list?.length || 0),
    0
  );
  const dateTag = new Date().toISOString().slice(0, 10);
  const filename = `Backup_Familia_Ne_Nkanga_${dateTag}.json`;
  triggerJsonDownload(filename, payload);

  void recordAuditLog(
    actor,
    'EXPORT_BACKUP_JSON',
    `Exportação de cópia de segurança JSON (${totalRecords} registos).`
  );

  return { totalRecords, filename };
}

export async function exportSystemBackupExcel(
  settings: FamilySettings,
  actor: AuditActor
): Promise<{ totalRecords: number; filename: string }> {
  const payload = await collectSystemBackupData(settings, actor);
  const wb = XLSX.utils.book_new();

  const summaryRows = BACKUP_COLLECTIONS.map((col) => ({
    Colecao: col,
    Secao: SHEET_LABELS[col],
    Total_Registos: payload.collections[col]?.length || 0,
    Exportado_Em: payload.exportedAt,
    Exportado_Por: payload.exportedBy,
  }));
  const summaryWs = XLSX.utils.json_to_sheet(summaryRows);
  XLSX.utils.book_append_sheet(wb, summaryWs, 'Resumo_Backup');

  let totalRecords = 0;
  for (const col of BACKUP_COLLECTIONS) {
    const list = payload.collections[col] || [];
    totalRecords += list.length;
    const flatRows =
      list.length > 0
        ? list.map((item) => {
            const row: Record<string, string | number | boolean> = {};
            for (const [k, v] of Object.entries(item)) {
              row[k] = toExcelCellValue(v);
            }
            return row;
          })
        : [{ id: '', info: 'Sem registos neste módulo' }];
    const ws = XLSX.utils.json_to_sheet(flatRows);
    XLSX.utils.book_append_sheet(wb, ws, SHEET_LABELS[col].slice(0, 31));
  }

  const dateTag = new Date().toISOString().slice(0, 10);
  const filename = `Backup_Familia_Ne_Nkanga_${dateTag}.xlsx`;
  XLSX.writeFile(wb, filename);

  void recordAuditLog(
    actor,
    'EXPORT_BACKUP_EXCEL',
    `Exportação de cópia de segurança Excel (.xlsx) (${totalRecords} registos).`
  );

  return { totalRecords, filename };
}

export function exportAuditLogsJson(logs: SecurityAuditLog[]) {
  const clean = logs.map((l) => serializeValueForJson(l));
  const filename = `Auditoria_Ne_Nkanga_${new Date().toISOString().slice(0, 10)}.json`;
  triggerJsonDownload(filename, {
    exportedAt: new Date().toISOString(),
    total: clean.length,
    logs: clean,
  });
}

export function exportAuditLogsExcel(logs: SecurityAuditLog[]) {
  const wb = XLSX.utils.book_new();
  const rows = logs.map((l) => {
    const sec = (l.createdAt as { seconds?: number } | undefined)?.seconds;
    const tsMs = sec ? sec * 1000 : l.clientTimestampMs;
    const dateStr = tsMs ? new Date(tsMs).toLocaleString('pt-PT') : 'Recente';
    return {
      ID_Registo: l.id,
      Data_Hora: dateStr,
      Categoria: l.category || 'geral',
      Severidade: l.severity || 'info',
      Acao: l.action,
      Detalhes: l.details,
      Tipo_Alvo: l.targetType || '',
      Nome_Alvo: l.targetName || '',
      Alvo_ID: l.targetId || '',
      Responsavel: l.actorName,
      Cargo: l.actorRole,
      UID_Responsavel: l.actorUid,
      Modo_Ligacao: l.connectivity || 'online',
      Dispositivo: l.clientInfo || '',
      Metadados: l.metadata ? JSON.stringify(l.metadata) : '',
    };
  });
  const ws = XLSX.utils.json_to_sheet(rows.length > 0 ? rows : [{ Acao: 'Sem registos' }]);
  XLSX.utils.book_append_sheet(wb, ws, 'Auditoria_Sistema');
  XLSX.writeFile(wb, `Auditoria_Ne_Nkanga_${new Date().toISOString().slice(0, 10)}.xlsx`);
}

export async function parseBackupFile(file: File): Promise<ParsedBackupPreview> {
  const nameLower = file.name.toLowerCase();

  if (nameLower.endsWith('.json')) {
    const text = await file.text();
    const raw = JSON.parse(text) as Partial<SystemBackupPayload>;
    const rawCollections =
      raw.collections && typeof raw.collections === 'object'
        ? raw.collections
        : (raw as Partial<Record<BackupCollectionName, SerializedBackupRecord[]>>);

    const parsedCollections: Partial<Record<BackupCollectionName, SerializedBackupRecord[]>> = {};
    for (const col of BACKUP_COLLECTIONS) {
      const list = rawCollections[col];
      if (Array.isArray(list)) {
        parsedCollections[col] = list.filter(
          (item): item is SerializedBackupRecord =>
            Boolean(item && typeof item === 'object' && typeof item.id === 'string' && item.id.trim())
        );
      }
    }

    const counts = BACKUP_COLLECTIONS.map((col) => ({
      collection: col,
      label: SHEET_LABELS[col],
      count: parsedCollections[col]?.length || 0,
    })).filter((c) => c.count > 0);

    return {
      sourceFormat: 'json',
      exportedAt: typeof raw.exportedAt === 'string' ? raw.exportedAt : undefined,
      collections: parsedCollections,
      counts,
      totalRecords: counts.reduce((sum, c) => sum + c.count, 0),
    };
  }

  if (nameLower.endsWith('.xlsx') || nameLower.endsWith('.xls')) {
    const buffer = await file.arrayBuffer();
    const wb = XLSX.read(buffer, { type: 'array' });
    const parsedCollections: Partial<Record<BackupCollectionName, SerializedBackupRecord[]>> = {};

    for (const sheetName of wb.SheetNames) {
      const col = SHEET_TO_COLLECTION[sheetName.trim().toLowerCase()];
      if (!col) continue;
      const ws = wb.Sheets[sheetName];
      const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '' });
      const items: SerializedBackupRecord[] = [];
      for (const r of rows) {
        const rawId = typeof r.id === 'string' ? r.id.trim() : String(r.id || '').trim();
        if (!rawId) continue;
        const record: SerializedBackupRecord = { id: rawId };
        for (const [k, v] of Object.entries(r)) {
          if (k === 'id' || k === 'info') continue;
          const decoded = fromExcelCellValue(v);
          if (decoded !== undefined) {
            record[k] = decoded;
          }
        }
        items.push(record);
      }
      if (items.length > 0) {
        parsedCollections[col] = items;
      }
    }

    const counts = BACKUP_COLLECTIONS.map((col) => ({
      collection: col,
      label: SHEET_LABELS[col],
      count: parsedCollections[col]?.length || 0,
    })).filter((c) => c.count > 0);

    return {
      sourceFormat: 'xlsx',
      collections: parsedCollections,
      counts,
      totalRecords: counts.reduce((sum, c) => sum + c.count, 0),
    };
  }

  throw new Error('Formato não suportado. Selecione um ficheiro .json ou .xlsx válido.');
}

export async function restoreBackupToFirestore(
  preview: ParsedBackupPreview,
  actor: AuditActor
): Promise<{ restoredCount: number; skippedAuditCount: number }> {
  let restoredCount = 0;

  const collectionsWithUpdatedAt = new Set<BackupCollectionName>([
    'members',
    'memberContacts',
    'events',
    'stories',
    'memberDocuments',
    'posts',
    'contributions',
    'expenses',
    'loans',
    'enterprises',
    'traditionalDiseases',
    'traditionalRemedies',
    'familySettings',
  ]);
  const createOnlyCollections = new Set<BackupCollectionName>([
    'documents',
    'communications',
    'kinshipAssertions',
  ]);

  const restorableCollections: BackupCollectionName[] = BACKUP_COLLECTIONS.filter(
    (col) => col !== 'securityAuditLogs'
  );

  for (const col of restorableCollections) {
    const items = preview.collections[col] || [];
    if (items.length === 0) continue;

    for (let i = 0; i < items.length; i += 120) {
      const chunk = items.slice(i, i + 120);
      const existenceChecks = await Promise.all(
        chunk.map(async (item) => {
          const cleanDocId = String(item.id || '').trim();
          if (!cleanDocId) return { item, cleanDocId: '', exists: false };
          try {
            const snap = await getDoc(doc(db, col, cleanDocId));
            return { item, cleanDocId, exists: snap.exists() };
          } catch {
            return { item, cleanDocId, exists: false };
          }
        })
      );

      const lockBatch = writeBatch(db);
      let lockOpsInBatch = 0;
      const batch = writeBatch(db);
      let opsInBatch = 0;
      const now = serverTimestamp();

      for (const { item, cleanDocId, exists } of existenceChecks) {
        if (!cleanDocId) continue;
        if (exists && createOnlyCollections.has(col)) {
          continue;
        }

        const { id: _ignoreId, ...rest } = item;
        void _ignoreId;
        const converted = deserializeValueForFirestore(rest) as Record<string, unknown>;
        const payload: Record<string, unknown> = {
          ...converted,
          familyId: FAMILY_ID,
        };

        if (exists) {
          // Preserve immutable fields on existing records
          delete payload.createdAt;
          delete payload.createdBy;
          delete payload.recordedBy;
          delete payload.authorUid;
          delete payload.uploadedByUid;
          delete payload.createdByUid;
          if (col === 'memberContacts') {
            delete payload.ownerUid;
            delete payload.memberId;
          }
        } else {
          // Fresh creation must satisfy temporal & creator identity invariants
          if (col !== 'memberContacts' && col !== 'familySettings') {
            payload.createdAt = now;
          }
          if (
            col === 'members' ||
            col === 'events' ||
            col === 'stories' ||
            col === 'documents' ||
            col === 'enterprises' ||
            col === 'traditionalDiseases' ||
            col === 'traditionalRemedies'
          ) {
            payload.createdBy = actor.uid;
          } else if (
            col === 'contributions' ||
            col === 'expenses' ||
            col === 'loans'
          ) {
            payload.recordedBy = actor.uid;
          } else if (col === 'posts' || col === 'communications') {
            payload.authorUid = actor.uid;
          } else if (col === 'memberDocuments') {
            payload.uploadedByUid = actor.uid;
          } else if (col === 'kinshipAssertions') {
            payload.createdByUid = actor.uid;
          } else if (col === 'memberContacts') {
            payload.memberId = cleanDocId;
            if (!payload.ownerUid || typeof payload.ownerUid !== 'string') {
              payload.ownerUid = actor.uid;
            }
          }

          // Uniqueness index requirement when restoring missing members (committed first in lockBatch)
          if (col === 'members') {
            const sig = typeof payload.identitySignature === 'string' ? payload.identitySignature : '';
            const fullNameStr =
              typeof payload.fullName === 'string' && payload.fullName.length >= 3
                ? payload.fullName
                : 'Membro Familiar';
            const countryStr =
              typeof payload.country === 'string' && payload.country.length >= 2
                ? payload.country
                : 'Angola';
            const cityStr =
              typeof payload.provinceOrCity === 'string' && payload.provinceOrCity.length >= 2
                ? payload.provinceOrCity
                : 'Zaire';
            if (sig) {
              lockBatch.set(
                doc(db, 'memberIdentityIndex', sig),
                {
                  familyId: FAMILY_ID,
                  indexType: 'signature',
                  memberId: cleanDocId,
                  fullName: fullNameStr.slice(0, 140),
                  country: countryStr.slice(0, 80),
                  provinceOrCity: cityStr.slice(0, 100),
                  createdBy: actor.uid,
                  createdAt: now,
                },
                { merge: true }
              );
              lockOpsInBatch += 1;
            }
            const docHash =
              typeof payload.documentHash === 'string' ? payload.documentHash : '';
            if (docHash) {
              lockBatch.set(
                doc(db, 'memberIdentityIndex', docHash),
                {
                  familyId: FAMILY_ID,
                  indexType: 'document',
                  memberId: cleanDocId,
                  fullName: fullNameStr.slice(0, 140),
                  country: countryStr.slice(0, 80),
                  provinceOrCity: cityStr.slice(0, 100),
                  createdBy: actor.uid,
                  createdAt: now,
                },
                { merge: true }
              );
              lockOpsInBatch += 1;
            }
          }
        }

        if (collectionsWithUpdatedAt.has(col)) {
          payload.updatedAt = now;
        }
        if (col === 'familySettings') {
          payload.updatedBy = actor.uid;
        }

        batch.set(doc(db, col, cleanDocId), payload, { merge: true });
        opsInBatch += 1;
        restoredCount += 1;
      }

      if (lockOpsInBatch > 0) {
        await lockBatch.commit();
      }
      if (opsInBatch > 0) {
        await batch.commit();
      }
    }

    // Refresh local offline snapshots immediately so restored data is available offline too
    if (
      col === 'members' ||
      col === 'events' ||
      col === 'stories' ||
      col === 'documents' ||
      col === 'memberDocuments' ||
      col === 'posts' ||
      col === 'contributions' ||
      col === 'expenses' ||
      col === 'loans' ||
      col === 'enterprises' ||
      col === 'kinshipAssertions' ||
      col === 'communications' ||
      col === 'traditionalDiseases' ||
      col === 'traditionalRemedies'
    ) {
      writeOfflineSnapshot(col, items);
    }
  }

  const skippedAuditCount = preview.collections.securityAuditLogs?.length || 0;

  void recordAuditLog(
    actor,
    'RESTORE_BACKUP',
    `Restauração de backup (${preview.sourceFormat.toUpperCase()}): ${restoredCount} registos restaurados.`
  );

  return { restoredCount, skippedAuditCount };
}
