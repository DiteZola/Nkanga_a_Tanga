import React, { useState } from 'react';
import {
  deleteDoc,
  doc,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import {
  Award,
  BookOpen,
  CheckCircle2,
  Clock,
  Download,
  ExternalLink,
  FileText,
  Lock,
  Plus,
  ShieldCheck,
  Trash2,
  Unlock,
  Upload,
  XCircle,
} from 'lucide-react';
import { normalizeText, sanitizeField } from '../lib/antiDuplication';
import { recordAuditLog } from '../lib/auditLogger';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import { openOrDownloadFamilyMedia } from '../lib/mediaResolver';
import { cloneFileToMemory, uploadFamilyDocument } from '../lib/mediaUpload';
import {
  applyOptimisticCollectionCache,
  enqueueOfflineReplay,
  fastCommit,
} from '../lib/offlineSyncQueue';
import { buildUnifiedNameSuggestions } from '../lib/familyIntelligence';
import { PdfPreviewSourcePayload } from '../lib/pdfPreviewTypes';
import { DocumentPreviewModal } from './DocumentPreviewModal';
import { MentionTextarea } from './MentionTextarea';
import { SmartSuggestInput, SmartSuggestOption } from './SmartSuggestInput';
import {
  Contribution,
  DocumentCategory,
  Expense,
  FAMILY_ID,
  FamilyDocument,
  FamilyEnterprise,
  FamilyEvent,
  FamilyLoan,
  FamilyMember,
  FamilySettings,
  FamilyStory,
  FIELD_LIMITS,
  FileDownloadReason,
  FileDownloadRequest,
  FileDownloadScope,
  KinshipAssertion,
  MAX_IMAGE_UPLOAD_BYTES,
  MemberDocumentCategory,
  MemberDocumentScope,
  MemberUploadedDocument,
  SocialPost,
  UserAccount,
} from '../types/family';

interface DocumentsModuleProps {
  members: FamilyMember[];
  contributions: Contribution[];
  expenses: Expense[];
  loans?: FamilyLoan[];
  enterprises: FamilyEnterprise[];
  events: FamilyEvent[];
  stories?: FamilyStory[];
  documents: FamilyDocument[];
  memberDocuments?: MemberUploadedDocument[];
  kinshipAssertions?: KinshipAssertion[];
  posts: SocialPost[];
  settings: FamilySettings;
  currentUser: UserAccount;
  canDownloadProtectedFiles: boolean;
  isCoreFamilyMember: boolean;
  fileRequests: FileDownloadRequest[];
  activeReleaseExpiresAt?: number | null;
}

export const DocumentsModule: React.FC<DocumentsModuleProps> = ({
  members,
  contributions,
  expenses,
  loans = [],
  enterprises,
  events,
  stories = [],
  documents,
  memberDocuments = [],
  kinshipAssertions = [],
  posts,
  settings,
  currentUser,
  canDownloadProtectedFiles,
  isCoreFamilyMember,
  fileRequests,
  activeReleaseExpiresAt,
}) => {
  const [selectedMemberId, setSelectedMemberId] = useState<string>(members[0]?.id || '');
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState('');
  const [category, setCategory] = useState<DocumentCategory>('Ata');
  const [referenceCode, setReferenceCode] = useState('');
  const [issueDate, setIssueDate] = useState(new Date().toISOString().slice(0, 10));
  const [summary, setSummary] = useState('');
  const [saving, setSaving] = useState(false);

  // Member/Personal Upload Form (Images or PDF up to 15 MB)
  const [showMemberDocForm, setShowMemberDocForm] = useState(false);
  const [mDocTitle, setMDocTitle] = useState('');
  const [mDocCategory, setMDocCategory] = useState<MemberDocumentCategory>('Biografia');
  const [mDocScope, setMDocScope] = useState<MemberDocumentScope>(
    isCoreFamilyMember ? 'self' : 'self'
  );
  const [mDocTargetMemberId, setMDocTargetMemberId] = useState(
    currentUser.linkedMemberId || members[0]?.id || ''
  );
  const [mDocDate, setMDocDate] = useState(new Date().toISOString().slice(0, 10));
  const [mDocSummary, setMDocSummary] = useState('');
  const [mDocFile, setMDocFile] = useState<File | null>(null);
  const [uploadingMemberDoc, setUploadingMemberDoc] = useState(false);
  const [mDocError, setMDocError] = useState<string | null>(null);
  const [mDocFeedback, setMDocFeedback] = useState<string | null>(null);
  const [mDocFilter, setMDocFilter] = useState<'all' | 'family' | 'member'>('all');
  const [bioSearch, setBioSearch] = useState('');

  // Protected File Download Request Form
  const [showRequestForm, setShowRequestForm] = useState(false);
  const [reqScope, setReqScope] = useState<FileDownloadScope>('todos');
  const [reqReason, setReqReason] = useState<FileDownloadReason>('Festa / Cerimonia Familiar');
  const [reqDetails, setReqDetails] = useState('');
  const [submittingReq, setSubmittingReq] = useState(false);
  const [reqFeedback, setReqFeedback] = useState<string | null>(null);
  const [pdfPreviewPayload, setPdfPreviewPayload] =
    useState<PdfPreviewSourcePayload | null>(null);

  const isElderOrAdmin =
    currentUser.role === 'super_admin' || currentUser.role === 'elder';
  const canManageDocs = isElderOrAdmin || currentUser.role === 'secretary';

  const isOnlineSession = () =>
    (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);

  const handleSubmitDownloadRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isCoreFamilyMember) return;
    setSubmittingReq(true);
    setReqFeedback(null);
    try {
      const reqId = `freq_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const safeReqName = sanitizeField(currentUser.displayName, 120);
      const basePayload = {
        familyId: FAMILY_ID,
        requesterUid: currentUser.uid,
        requesterName: safeReqName.length >= 2 ? safeReqName : 'Membro Familiar',
        requesterRole: currentUser.role,
        fileScope: reqScope,
        reason: reqReason,
        ...(reqDetails.trim()
          ? { purposeDetails: sanitizeField(reqDetails, 400) }
          : {}),
        status: 'pending' as const,
      };
      const nowSec = Math.floor(Date.now() / 1000);
      applyOptimisticCollectionCache<FileDownloadRequest>('fileDownloadRequests', (prev) => [
        {
          id: reqId,
          ...basePayload,
          createdAt: { seconds: nowSec },
          updatedAt: { seconds: nowSec },
        },
        ...prev.filter((r) => r.id !== reqId),
      ]);
      if (!isOnlineSession()) {
        enqueueOfflineReplay({
          label: 'Pedido de liberação de ficheiro PDF',
          collectionName: 'fileDownloadRequests',
          docId: reqId,
          opType: 'set',
          payload: basePayload,
          timestampFields: ['createdAt', 'updatedAt'],
        });
      } else {
        const now = serverTimestamp();
        await fastCommit(
          'Pedido de liberação de ficheiro PDF',
          `fileDownloadRequests/${reqId}`,
          setDoc(doc(db, 'fileDownloadRequests', reqId), {
            ...basePayload,
            createdAt: now,
            updatedAt: now,
          }),
          {
            fallbackReplay: {
              label: 'Pedido de liberação de ficheiro PDF',
              collectionName: 'fileDownloadRequests',
              docId: reqId,
              opType: 'set',
              payload: basePayload,
              timestampFields: ['createdAt', 'updatedAt'],
            },
          }
        );
      }
      setShowRequestForm(false);
      setReqDetails('');
      setReqFeedback(
        !isOnlineSession()
          ? 'Pedido guardado offline no dispositivo. Será sincronizado assim que voltar a ficar online.'
          : 'Pedido enviado aos Mais Velhos e ao Administrador. Assim que for liberado, poderá descarregar os ficheiros PDF.'
      );
    } catch (error) {
      console.error('Erro ao submeter pedido de ficheiro:', error);
      const errMsg = error instanceof Error ? error.message : String(error);
      setReqFeedback(
        /permission|insufficient/i.test(errMsg)
          ? 'Permissão recusada ao enviar pedido. Contacte o Administrador.'
          : 'Não foi possível enviar o pedido neste momento.'
      );
    } finally {
      setSubmittingReq(false);
    }
  };

  const handleReleaseDecision = async (
    req: FileDownloadRequest,
    decision: 'approved' | 'rejected' | 'revoked',
    durationHours = 24
  ) => {
    if (!isElderOrAdmin) return;
    try {
      const expiresAtMs =
        decision === 'approved' ? Date.now() + durationHours * 3600 * 1000 : 0;
      const safeActorName = sanitizeField(currentUser.displayName, 120);
      const actorName = safeActorName.length >= 2 ? safeActorName : 'Conselho';
      const updatePayload = {
        status: decision,
        approvedByUid: currentUser.uid,
        approvedByName: actorName,
        ...(decision === 'approved' ? { expiresAtMs } : {}),
      };
      const logId = `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const logPayload = {
        familyId: FAMILY_ID,
        actorUid: currentUser.uid,
        actorName,
        actorRole: currentUser.role,
        action:
          decision === 'approved'
            ? 'LIBERAR_FICHEIRO_PDF'
            : decision === 'revoked'
            ? 'REVOGAR_FICHEIRO_PDF'
            : 'RECUSAR_FICHEIRO_PDF',
        category: 'documentos' as const,
        severity: decision === 'approved' ? ('warning' as const) : ('critical' as const),
        targetType: 'file_request',
        targetName: req.requesterName,
        targetId: req.requesterUid,
        connectivity: isOnlineSession() ? ('online' as const) : ('offline' as const),
        clientTimestampMs: Date.now(),
        metadata: {
          requestId: req.id,
          decision,
          durationHours: decision === 'approved' ? durationHours : 0,
          scope: req.fileScope,
        },
        details: sanitizeField(
          `${req.requesterName} — ${req.reason} (${
            decision === 'approved' ? `${durationHours}h` : decision
          })`,
          600
        ),
      };

      const nowSec = Math.floor(Date.now() / 1000);
      applyOptimisticCollectionCache<FileDownloadRequest>('fileDownloadRequests', (prev) =>
        prev.map((item) =>
          item.id === req.id
            ? {
                ...item,
                ...updatePayload,
                updatedAt: { seconds: nowSec },
              }
            : item
        )
      );

      const reqReplay = {
        label: `Decisão de ficheiro (${req.requesterName})`,
        collectionName: 'fileDownloadRequests' as const,
        docId: req.id,
        opType: 'update' as const,
        payload: updatePayload,
        timestampFields: ['updatedAt'],
      };
      const logReplay = {
        label: 'Registo de auditoria',
        collectionName: 'securityAuditLogs' as const,
        docId: logId,
        opType: 'set' as const,
        payload: logPayload,
        timestampFields: ['createdAt'],
      };

      if (!isOnlineSession()) {
        enqueueOfflineReplay(reqReplay);
        enqueueOfflineReplay(logReplay, { silentToast: true });
      } else {
        const now = serverTimestamp();
        const batch = writeBatch(db);
        batch.update(doc(db, 'fileDownloadRequests', req.id), {
          ...updatePayload,
          updatedAt: now,
        });
        batch.set(doc(db, 'securityAuditLogs', logId), {
          ...logPayload,
          createdAt: now,
        });
        await fastCommit(
          `Decisão de ficheiro (${req.requesterName})`,
          `fileDownloadRequests/${req.id}`,
          batch.commit(),
          {
            fallbackReplays: [reqReplay, logReplay],
          }
        );
      }
    } catch (error) {
      console.error('Erro ao decidir pedido de ficheiro:', error);
      const errMsg = error instanceof Error ? error.message : String(error);
      setReqFeedback(
        /permission|insufficient/i.test(errMsg)
          ? 'Permissão recusada ao atualizar o pedido.'
          : 'Não foi possível atualizar a decisão do pedido.'
      );
    }
  };

  const guardedDownload = (fn: () => void | Promise<void>) => {
    if (!isCoreFamilyMember) return;
    if (!canDownloadProtectedFiles) {
      setShowRequestForm(true);
      setReqFeedback(
        'O ficheiro da família está protegido. Envie um pedido abaixo para que um Mais Velho ou Administrador libere a transferência.'
      );
      return;
    }
    void Promise.resolve(fn()).catch(() => undefined);
  };

  const handleCreateDocument = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = sanitizeField(title, 160);
    const cleanSummary = sanitizeField(summary, 1500);
    const rawAuthor = sanitizeField(currentUser.displayName || 'Membro Familiar', 120);
    const safeAuthor = rawAuthor.length >= 2 ? rawAuthor : 'Membro Familiar';
    if (!canManageDocs || cleanTitle.length < 3 || cleanSummary.length < 5) return;
    setSaving(true);
    try {
      const docId = `doc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const cleanRef = referenceCode.trim() ? sanitizeField(referenceCode, 40) : '';
      const cleanIssueDate = issueDate.trim().slice(0, 20) || new Date().toISOString().slice(0, 10);
      const basePayload = {
        familyId: FAMILY_ID,
        title: cleanTitle,
        category,
        ...(cleanRef ? { referenceCode: cleanRef } : {}),
        issueDate: cleanIssueDate,
        summary: cleanSummary,
        approvedByElders: isElderOrAdmin,
        authorName: safeAuthor,
        createdBy: currentUser.uid,
      };
      applyOptimisticCollectionCache<FamilyDocument>('documents', (prev) => [
        {
          id: docId,
          ...basePayload,
          createdAt: { seconds: Math.floor(Date.now() / 1000) },
        },
        ...prev.filter((d) => d.id !== docId),
      ]);
      const docReplay = {
        label: `Documento oficial: ${cleanTitle}`,
        collectionName: 'documents' as const,
        docId,
        opType: 'set' as const,
        payload: basePayload,
        timestampFields: ['createdAt'],
      };
      if (!isOnlineSession()) {
        enqueueOfflineReplay(docReplay);
      } else {
        await fastCommit(
          `Documento oficial: ${cleanTitle}`,
          `documents/${docId}`,
          setDoc(doc(db, 'documents', docId), {
            ...basePayload,
            createdAt: serverTimestamp(),
          }),
          { fallbackReplay: docReplay }
        );
      }
      void recordAuditLog(
        { uid: currentUser.uid, displayName: safeAuthor, role: currentUser.role },
        'CRIAR_DOCUMENTO_OFICIAL',
        `Ata/Documento registado: "${cleanTitle.slice(0, 120)}" (${category})`,
        docId
      );
      setShowForm(false);
      setTitle('');
      setReferenceCode('');
      setSummary('');
    } catch (error) {
      console.error('Erro ao criar documento oficial:', error);
      const errMsg = error instanceof Error ? error.message : String(error);
      setMDocError(
        /permission|insufficient/i.test(errMsg)
          ? 'Permissão recusada ao registar documento oficial.'
          : 'Não foi possível registar o documento oficial.'
      );
    } finally {
      setSaving(false);
    }
  };

  const handleToggleElderApproval = async (d: FamilyDocument) => {
    if (!isElderOrAdmin) return;
    try {
      const next = !d.approvedByElders;
      applyOptimisticCollectionCache<FamilyDocument>('documents', (prev) =>
        prev.map((item) =>
          item.id === d.id ? { ...item, approvedByElders: next } : item
        )
      );
      const approvalReplay = {
        label: `${next ? 'Aprovar' : 'Desaprovar'} documento (${d.title})`,
        collectionName: 'documents' as const,
        docId: d.id,
        opType: 'update' as const,
        payload: { approvedByElders: next },
        timestampFields: [] as string[],
      };
      if (!isOnlineSession()) {
        enqueueOfflineReplay(approvalReplay);
      } else {
        await fastCommit(
          approvalReplay.label,
          `documents/${d.id}`,
          updateDoc(doc(db, 'documents', d.id), {
            approvedByElders: next,
          }),
          { fallbackReplay: approvalReplay }
        );
      }
      void recordAuditLog(
        { uid: currentUser.uid, displayName: currentUser.displayName, role: currentUser.role },
        next ? 'APROVAR_DOCUMENTO' : 'DESAPROVAR_DOCUMENTO',
        `Documento "${d.title}" ${next ? 'aprovado pelos Mais Velhos' : 'retirado de aprovação'}.`,
        d.id
      );
    } catch (error) {
      console.error('Erro ao atualizar aprovação do documento:', error);
      setMDocError('Não foi possível atualizar a aprovação do documento.');
    }
  };

  const handleDeleteDoc = async (id: string) => {
    if (!canManageDocs) return;
    try {
      applyOptimisticCollectionCache<FamilyDocument>('documents', (prev) =>
        prev.filter((item) => item.id !== id)
      );
      const delReplay = {
        label: 'Eliminar documento oficial',
        collectionName: 'documents' as const,
        docId: id,
        opType: 'delete' as const,
      };
      if (!isOnlineSession()) {
        enqueueOfflineReplay(delReplay);
      } else {
        await fastCommit(
          'Eliminar documento oficial',
          `documents/${id}`,
          deleteDoc(doc(db, 'documents', id)),
          { fallbackReplay: delReplay }
        );
      }
      void recordAuditLog(
        { uid: currentUser.uid, displayName: currentUser.displayName, role: currentUser.role },
        'ELIMINAR_DOCUMENTO_OFICIAL',
        `Documento oficial eliminado.`,
        id
      );
    } catch (error) {
      console.error('Erro ao eliminar documento oficial:', error);
      setMDocError('Não foi possível eliminar o documento oficial.');
    }
  };

  const handleUploadMemberDoc = async (e: React.FormEvent) => {
    e.preventDefault();
    setMDocError(null);
    setMDocFeedback(null);

    const cleanTitle = sanitizeField(mDocTitle, FIELD_LIMITS.title);
    if (cleanTitle.length < 2) {
      setMDocError('Indique um título com pelo menos 2 caracteres.');
      return;
    }
    if (!mDocFile) {
      setMDocError('Selecione um ficheiro de imagem ou PDF (até 15 MB).');
      return;
    }
    if (!mDocDate || mDocDate.length < 4) {
      setMDocError('Indique a data do documento.');
      return;
    }

    const effectiveScope: MemberDocumentScope = isCoreFamilyMember ? mDocScope : 'self';
    const linkedSelfMember = currentUser.linkedMemberId
      ? members.find((m) => m.id === currentUser.linkedMemberId)
      : undefined;
    const chosenTarget =
      effectiveScope === 'member'
        ? members.find((m) => m.id === mDocTargetMemberId)
        : effectiveScope === 'self'
        ? linkedSelfMember
        : undefined;

    if (effectiveScope === 'member' && !chosenTarget) {
      setMDocError('Selecione o membro a quem pertence este documento.');
      return;
    }

    setUploadingMemberDoc(true);
    try {
      const uploaded = await uploadFamilyDocument(mDocFile, { isPublic: false });
      const docId = `mdoc_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const cleanSummary = sanitizeField(mDocSummary, FIELD_LIMITS.summary);
      const rawUploader = sanitizeField(currentUser.displayName, 120);
      const safeUploaderName = rawUploader.length >= 2 ? rawUploader : 'Membro Familiar';
      const basePayload = {
        familyId: FAMILY_ID,
        title: cleanTitle,
        category: mDocCategory,
        fileType: uploaded.fileType,
        mimeType: uploaded.mimeType,
        fileUrl: uploaded.url,
        fileSizeBytes: uploaded.sizeBytes,
        scope: effectiveScope,
        ...(chosenTarget
          ? {
              targetMemberId: chosenTarget.id,
              targetMemberName: chosenTarget.fullName,
            }
          : effectiveScope === 'self'
          ? { targetMemberName: safeUploaderName }
          : {}),
        docDate: mDocDate.slice(0, 20),
        ...(cleanSummary ? { summary: cleanSummary } : {}),
        approvedForOfficialDoc: effectiveScope === 'family' && isElderOrAdmin,
        uploadedByUid: currentUser.uid,
        uploadedByName: safeUploaderName,
      };

      const nowSec = Math.floor(Date.now() / 1000);
      applyOptimisticCollectionCache<MemberUploadedDocument>('memberDocuments', (prev) => [
        {
          id: docId,
          ...basePayload,
          createdAt: { seconds: nowSec },
          updatedAt: { seconds: nowSec },
        },
        ...prev.filter((d) => d.id !== docId),
      ]);

      const mDocReplay = {
        label: `Anexo carregado: ${cleanTitle}`,
        collectionName: 'memberDocuments' as const,
        docId,
        opType: 'set' as const,
        payload: basePayload,
        timestampFields: ['createdAt', 'updatedAt'],
      };

      if (!isOnlineSession()) {
        enqueueOfflineReplay(mDocReplay);
      } else {
        const now = serverTimestamp();
        await fastCommit(
          `Anexo carregado: ${cleanTitle}`,
          `memberDocuments/${docId}`,
          setDoc(doc(db, 'memberDocuments', docId), {
            ...basePayload,
            createdAt: now,
            updatedAt: now,
          }),
          { fallbackReplay: mDocReplay }
        );
      }

      void recordAuditLog(
        { uid: currentUser.uid, displayName: safeUploaderName, role: currentUser.role },
        'CARREGAR_ANEXO_MEMBRO',
        `Anexo carregado: "${cleanTitle}" (${mDocCategory}, âmbito: ${effectiveScope})`,
        docId
      );
      setMDocTitle('');
      setMDocSummary('');
      setMDocFile(null);
      setShowMemberDocForm(false);
      setMDocFeedback(
        !isOnlineSession()
          ? 'Documento guardado offline no dispositivo. Será sincronizado automaticamente quando voltar a ficar online.'
          : effectiveScope === 'family'
          ? 'Documento carregado e integrado no arquivo documental da família.'
          : 'Documento carregado e associado ao histórico pessoal correspondente.'
      );
    } catch (error) {
      setMDocError(
        error instanceof Error
          ? error.message
          : 'Não foi possível carregar o documento. Tente novamente.'
      );
    } finally {
      setUploadingMemberDoc(false);
    }
  };

  const handleToggleMemberDocOfficial = async (d: MemberUploadedDocument) => {
    if (!isElderOrAdmin) return;
    try {
      const next = !d.approvedForOfficialDoc;
      applyOptimisticCollectionCache<MemberUploadedDocument>('memberDocuments', (prev) =>
        prev.map((item) =>
          item.id === d.id
            ? {
                ...item,
                approvedForOfficialDoc: next,
                updatedAt: { seconds: Math.floor(Date.now() / 1000) },
              }
            : item
        )
      );
      const toggleReplay = {
        label: `${next ? 'Aprovar' : 'Remover'} anexo oficial (${d.title})`,
        collectionName: 'memberDocuments' as const,
        docId: d.id,
        opType: 'update' as const,
        payload: { approvedForOfficialDoc: next },
        timestampFields: ['updatedAt'],
      };
      if (!isOnlineSession()) {
        enqueueOfflineReplay(toggleReplay);
      } else {
        await fastCommit(
          toggleReplay.label,
          `memberDocuments/${d.id}`,
          updateDoc(doc(db, 'memberDocuments', d.id), {
            approvedForOfficialDoc: next,
            updatedAt: serverTimestamp(),
          }),
          { fallbackReplay: toggleReplay }
        );
      }
      void recordAuditLog(
        { uid: currentUser.uid, displayName: currentUser.displayName, role: currentUser.role },
        next ? 'APROVAR_ANEXO_OFICIAL' : 'REMOVER_ANEXO_OFICIAL',
        `Anexo "${d.title}" ${next ? 'aprovado para o Dossiê Oficial' : 'removido do Dossiê Oficial'}.`,
        d.id
      );
    } catch (error) {
      console.error('Erro ao atualizar anexo oficial:', error);
      setMDocError('Não foi possível atualizar o estado do anexo.');
    }
  };

  const handleDeleteMemberDoc = async (d: MemberUploadedDocument) => {
    if (!isElderOrAdmin && d.uploadedByUid !== currentUser.uid) return;
    try {
      applyOptimisticCollectionCache<MemberUploadedDocument>('memberDocuments', (prev) =>
        prev.filter((item) => item.id !== d.id)
      );
      const delReplay = {
        label: `Eliminar anexo (${d.title})`,
        collectionName: 'memberDocuments' as const,
        docId: d.id,
        opType: 'delete' as const,
      };
      if (!isOnlineSession()) {
        enqueueOfflineReplay(delReplay);
      } else {
        await fastCommit(
          delReplay.label,
          `memberDocuments/${d.id}`,
          deleteDoc(doc(db, 'memberDocuments', d.id)),
          { fallbackReplay: delReplay }
        );
      }
      void recordAuditLog(
        { uid: currentUser.uid, displayName: currentUser.displayName, role: currentUser.role },
        'ELIMINAR_ANEXO_MEMBRO',
        `Anexo "${d.title}" eliminado.`,
        d.id
      );
    } catch (error) {
      console.error('Erro ao eliminar anexo:', error);
      setMDocError('Não foi possível eliminar o anexo.');
    }
  };

  const handleOpenOrDownloadMemberDoc = async (
    d: MemberUploadedDocument,
    mode: 'open' | 'download'
  ) => {
    setMDocError(null);
    try {
      const ext = d.fileType === 'pdf' ? 'pdf' : 'jpg';
      const safeName = `${d.title.replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 50) || 'documento'}.${ext}`;
      await openOrDownloadFamilyMedia(d.fileUrl, safeName, mode);
    } catch (err) {
      setMDocError(
        err instanceof Error ? err.message : 'Não foi possível abrir o documento selecionado.'
      );
    }
  };

  const chosenMember = members.find((m) => m.id === selectedMemberId) || members[0];
  const isOwnMemberRecord = (m?: FamilyMember) =>
    Boolean(
      m &&
        ((currentUser.linkedMemberId && m.id === currentUser.linkedMemberId) ||
          m.linkedUid === currentUser.uid)
    );
  const ownMemberRecord = members.find((m) => isOwnMemberRecord(m));
  const isOwnSelectedMember = isOwnMemberRecord(chosenMember);
  const pendingRequests = fileRequests.filter((r) => r.status === 'pending');

  const sortedMemberDocs = [...memberDocuments].sort((a, b) =>
    a.docDate.localeCompare(b.docDate)
  );
  const filteredMemberDocs = sortedMemberDocs.filter((d) => {
    if (mDocFilter === 'family') return d.scope === 'family';
    if (mDocFilter === 'member') return d.scope === 'self' || d.scope === 'member';
    return true;
  });

  const bioMembers = [...members]
    .filter(
      (m) =>
        Boolean(m.biography?.trim()) ||
        Boolean(m.autobiography?.trim()) ||
        (m.customFields && m.customFields.length > 0)
    )
    .filter((m) => {
      const q = normalizeText(bioSearch);
      if (!q) return true;
      return (
        normalizeText(m.fullName).includes(q) ||
        normalizeText(m.biography || '').includes(q) ||
        normalizeText(m.autobiography || '').includes(q)
      );
    })
    .sort(
      (a, b) =>
        a.generation - b.generation ||
        (a.birthDate || '9999-99-99').localeCompare(b.birthDate || '9999-99-99')
    );

  const sortedDocuments = [...documents].sort((a, b) =>
    (a.issueDate || '9999-99-99').localeCompare(b.issueDate || '9999-99-99')
  );

  const renderMemberDocUploadPanel = () => (
    <form
      onSubmit={handleUploadMemberDoc}
      className="bg-white border border-[#DCE6F5] rounded-2xl p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4"
    >
      <div className="sm:col-span-2 lg:col-span-3 flex items-center justify-between border-b border-slate-100 pb-3">
        <div>
          <h3 className="text-sm font-bold text-[#0A2E6E]">
            Carregar Documento Pessoal ou Familiar (Imagem ou PDF até 15 MB)
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            {isCoreFamilyMember
              ? 'Documentos sobre si ou outro membro ficam no respetivo histórico; documentos da família ficam no arquivo geral.'
              : 'Os documentos carregados ficam guardados no seu histórico pessoal da plataforma.'}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowMemberDocForm(false)}
          className="text-xs font-semibold text-slate-500 hover:text-slate-800"
        >
          Fechar
        </button>
      </div>

      {mDocError && (
        <div className="sm:col-span-2 lg:col-span-3 p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
          {mDocError}
        </div>
      )}

      <div>
        <label className="block text-xs font-semibold text-slate-700 mb-1">
          Título do Documento *
        </label>
        <input
          type="text"
          value={mDocTitle}
          onChange={(e) => setMDocTitle(e.target.value)}
          maxLength={FIELD_LIMITS.title}
          placeholder="Ex: Certidão de Nascimento / Autobiografia"
          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
          required
        />
      </div>

      <div>
        <label className="block text-xs font-semibold text-slate-700 mb-1">
          Categoria
        </label>
        <select
          value={mDocCategory}
          onChange={(e) => setMDocCategory(e.target.value as MemberDocumentCategory)}
          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
        >
          <option value="Biografia">Biografia</option>
          <option value="Autobiografia">Autobiografia</option>
          <option value="Certidao">Certidão</option>
          <option value="Identificacao">Identificação</option>
          <option value="Memoria">Memória</option>
          <option value="Historia Familiar">História Familiar</option>
          <option value="Comprovativo">Comprovativo</option>
          <option value="Outro">Outro</option>
        </select>
      </div>

      <div>
        <label className="block text-xs font-semibold text-slate-700 mb-1">
          Data do Documento *
        </label>
        <input
          type="date"
          value={mDocDate}
          onChange={(e) => setMDocDate(e.target.value)}
          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
          required
        />
      </div>

      {isCoreFamilyMember && (
        <>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Destino / Histórico
            </label>
            <select
              value={mDocScope}
              onChange={(e) => setMDocScope(e.target.value as MemberDocumentScope)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="self">Sobre mim (Meu histórico pessoal)</option>
              <option value="member">Sobre outro membro (incluindo sem conta / em memória)</option>
              <option value="family">Sobre a Família Ne Nkanga (Arquivo Familiar)</option>
            </select>
          </div>

          {mDocScope === 'member' && (
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Membro Destinatário *
              </label>
              <select
                value={mDocTargetMemberId}
                onChange={(e) => setMDocTargetMemberId(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                required
              >
                <option value="">Selecione um membro...</option>
                {members.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.memberCode} — {m.fullName}
                    {m.vitalStatus === 'deceased' ? ' (Em Memória)' : ''}
                  </option>
                ))}
              </select>
            </div>
          )}
        </>
      )}

      <div className="sm:col-span-2 lg:col-span-3">
        <label className="block text-xs font-semibold text-slate-700 mb-1">
          Ficheiro (Imagem JPG/PNG/WEBP/GIF ou PDF até 15 MB) *
        </label>
        <label className="flex items-center justify-center gap-2 px-4 py-3 rounded-xl border border-dashed border-[#155EEF]/50 bg-[#F2F6FC] text-xs font-semibold text-[#0A2E6E] cursor-pointer hover:bg-blue-50">
          <Upload className="w-4 h-4 text-[#155EEF]" />
          <span>
            {mDocFile
              ? `${mDocFile.name} (${(mDocFile.size / (1024 * 1024)).toFixed(2)} MB)`
              : 'Selecionar imagem ou documento PDF'}
          </span>
          <input
            type="file"
            accept="image/jpeg,image/png,image/webp,image/gif,application/pdf"
            className="hidden"
            onChange={async (e) => {
              setMDocError(null);
              const raw = e.target.files?.[0];
              if (!raw) return;
              if (raw.size > MAX_IMAGE_UPLOAD_BYTES) {
                setMDocError('O ficheiro excede o limite máximo de 15 MB.');
                e.target.value = '';
                return;
              }
              try {
                const buffered = await cloneFileToMemory(raw);
                setMDocFile(buffered);
              } catch {
                setMDocError('Não foi possível ler os dados do ficheiro selecionado.');
              } finally {
                e.target.value = '';
              }
            }}
          />
        </label>
      </div>

      <div className="sm:col-span-2 lg:col-span-3">
        <label className="block text-xs font-semibold text-slate-700 mb-1">
          Descrição / Notas Biográficas (Opcional)
        </label>
        <MentionTextarea
          rows={2}
          value={mDocSummary}
          onValueChange={setMDocSummary}
          members={members}
          maxLength={FIELD_LIMITS.summary}
          placeholder="Contexto histórico, data exata ou @nome de membros mencionados..."
          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
        />
      </div>

      <div className="sm:col-span-2 lg:col-span-3 flex justify-end gap-2">
        <button
          type="button"
          onClick={() => setShowMemberDocForm(false)}
          className="px-4 py-2 text-xs font-medium text-slate-600 rounded-lg hover:bg-slate-100"
        >
          Cancelar
        </button>
        <button
          type="submit"
          disabled={uploadingMemberDoc}
          className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-bold bg-[#155EEF] text-white rounded-lg hover:bg-[#0A2E6E] disabled:opacity-60"
        >
          <Upload className="w-3.5 h-3.5" />
          <span>{uploadingMemberDoc ? 'A carregar...' : 'Guardar Documento'}</span>
        </button>
      </div>
    </form>
  );

  if (!isCoreFamilyMember) {
    return (
      <div className="bg-white border border-[#DCE6F5] rounded-2xl p-8 text-center space-y-3 max-w-xl mx-auto">
        <div className="w-12 h-12 rounded-full bg-[#DCEEFF] text-[#0A2E6E] flex items-center justify-center mx-auto">
          <Lock className="w-6 h-6" />
        </div>
        <h2 className="text-lg font-bold text-[#0A2E6E]">
          Área de Documentos Restrita à Família
        </h2>
        <p className="text-sm text-slate-600 leading-relaxed">
          O acesso aos documentos e dossiês familiares é exclusivo dos membros da linhagem Ne Nkanga. Contas de Amigo ou Convidado apenas podem ver e reagir às publicações da Rede Social ou submeter publicações para aprovação.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#0A2E6E]">
            Documentos Oficiais & Ficheiro Protegido
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Transferências de ficheiros protegidas: acesso livre para Administrador e Mais Velhos; membros solicitam liberação (ex: festas ou eventos).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {ownMemberRecord && (
            <button
              type="button"
              onClick={() =>
                setPdfPreviewPayload({
                  kind: 'member',
                  member: ownMemberRecord,
                  allMembers: members,
                  contact: null,
                  settings,
                  events,
                  posts,
                  stories,
                  memberDocuments,
                  kinshipAssertions,
                  contributions,
                  expenses,
                  loans,
                  enterprises,
                })
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#F4B400] text-[#0A2E6E] text-xs font-extrabold hover:bg-[#E0A300] whitespace-nowrap"
            >
              <Download className="w-4 h-4" />
              <span>Baixar Minha História (PDF)</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowMemberDocForm(!showMemberDocForm)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#0A2E6E] text-white text-xs font-bold hover:bg-[#155EEF] whitespace-nowrap"
          >
            <Upload className="w-4 h-4 text-[#F4B400]" />
            <span>Carregar Documento (Imagem / PDF)</span>
          </button>
          {canManageDocs && (
            <button
              type="button"
              onClick={() => setShowForm(!showForm)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-bold hover:bg-[#0A2E6E] whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              <span>Registar Ata / Documento</span>
            </button>
          )}
        </div>
      </div>

      {mDocFeedback && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 font-semibold">
          {mDocFeedback}
        </div>
      )}
      {mDocError && !showMemberDocForm && (
        <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700">
          {mDocError}
        </div>
      )}

      {showMemberDocForm && renderMemberDocUploadPanel()}

      {/* Protection & Release Status Banner */}
      <div
        className={`rounded-2xl p-5 border flex flex-col sm:flex-row sm:items-center justify-between gap-4 ${
          canDownloadProtectedFiles
            ? 'bg-emerald-50 border-emerald-200'
            : 'bg-[#FFF8E6] border-[#F4B400]/60'
        }`}
      >
        <div className="flex items-start gap-3">
          {canDownloadProtectedFiles ? (
            <Unlock className="w-5 h-5 text-emerald-700 mt-0.5 shrink-0" />
          ) : (
            <Lock className="w-5 h-5 text-[#0A2E6E] mt-0.5 shrink-0" />
          )}
          <div className="text-xs sm:text-sm">
            {isElderOrAdmin ? (
              <>
                <p className="font-bold text-emerald-900">
                  Acesso Direto Autorizado (Administrador / Mais Velho)
                </p>
                <p className="text-emerald-800 mt-0.5">
                  Pode descarregar todos os ficheiros PDF e liberar pedidos de outros membros para festas ou assuntos familiares.
                </p>
              </>
            ) : canDownloadProtectedFiles ? (
              <>
                <p className="font-bold text-emerald-900">
                  Liberação de Ficheiro Ativa
                </p>
                <p className="text-emerald-800 mt-0.5">
                  Os Mais Velhos / Administração aprovaram o seu pedido de transferência
                  {activeReleaseExpiresAt
                    ? ` até ${new Date(activeReleaseExpiresAt).toLocaleString('pt-PT')}.`
                    : '.'}
                </p>
              </>
            ) : (
              <>
                <p className="font-bold text-[#0A2E6E]">
                  Ficheiro da Família Protegido — Pedido Necessário
                </p>
                <p className="text-slate-700 mt-0.5">
                  Para baixar o dossiê da família, listas de membros ou relatórios (ex: para festas e cerimónias), peça autorização aos Mais Velhos ou Administrador.
                </p>
              </>
            )}
          </div>
        </div>

        {!isElderOrAdmin && !canDownloadProtectedFiles && (
          <button
            type="button"
            onClick={() => setShowRequestForm(!showRequestForm)}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-[#0A2E6E] text-white text-xs font-bold hover:bg-[#155EEF] whitespace-nowrap shrink-0"
          >
            <ShieldCheck className="w-4 h-4 text-[#F4B400]" />
            <span>Pedir Liberação de Ficheiro</span>
          </button>
        )}
      </div>

      {reqFeedback && (
        <div className="p-3.5 rounded-xl bg-blue-50 border border-blue-200 text-xs text-[#0A2E6E] font-medium">
          {reqFeedback}
        </div>
      )}

      {/* Member File Release Request Form */}
      {showRequestForm && !isElderOrAdmin && (
        <form
          onSubmit={handleSubmitDownloadRequest}
          className="bg-white border border-[#DCE6F5] rounded-2xl p-5 grid grid-cols-1 sm:grid-cols-2 gap-4"
        >
          <div className="sm:col-span-2 flex items-center justify-between border-b border-slate-100 pb-3">
            <h3 className="text-sm font-bold text-[#0A2E6E]">
              Pedido de Liberação do Ficheiro da Família
            </h3>
            <span className="text-xs text-slate-500">Aprovação pelos Mais Velhos / Admin</span>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Motivo do Pedido *
            </label>
            <select
              value={reqReason}
              onChange={(e) => setReqReason(e.target.value as FileDownloadReason)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="Festa / Cerimonia Familiar">Festa / Cerimónia Familiar</option>
              <option value="Registo Pessoal">Registo Pessoal</option>
              <option value="Consulta Genealogica">Consulta Genealógica</option>
              <option value="Assunto Oficial">Assunto Oficial</option>
              <option value="Outro">Outro</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Ficheiro Solicitado
            </label>
            <select
              value={reqScope}
              onChange={(e) => setReqScope(e.target.value as FileDownloadScope)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="todos">Pacote Completo da Família</option>
              <option value="membros">Lista Geral de Membros</option>
              <option value="eventos">Histórico & Eventos</option>
              <option value="documentos">Documento Oficial dos Mais Velhos</option>
              <option value="tesouraria">Relatório da Caixa</option>
            </select>
          </div>

          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Detalhes / Justificação (Opcional)
            </label>
            <input
              type="text"
              value={reqDetails}
              onChange={(e) => setReqDetails(e.target.value)}
              placeholder="Ex: Organização da festa anual da família em Luanda"
              maxLength={400}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>

          <div className="sm:col-span-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowRequestForm(false)}
              className="px-4 py-2 text-xs font-medium text-slate-600 rounded-lg hover:bg-slate-100"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={submittingReq}
              className="px-5 py-2 text-xs font-bold bg-[#155EEF] text-white rounded-lg hover:bg-[#0A2E6E]"
            >
              {submittingReq ? 'A enviar...' : 'Enviar Pedido aos Mais Velhos'}
            </button>
          </div>
        </form>
      )}

      {/* Elder/Admin Approval Queue for Protected File Downloads */}
      {isElderOrAdmin && fileRequests.length > 0 && (
        <div className="bg-white border border-[#DCE6F5] rounded-2xl overflow-hidden">
          <div className="px-5 py-3.5 bg-[#F2F6FC] border-b border-[#DCE6F5] flex items-center justify-between">
            <h2 className="text-sm font-bold text-[#0A2E6E]">
              Pedidos de Liberação de Ficheiros ({pendingRequests.length} pendentes)
            </h2>
          </div>
          <div className="divide-y divide-slate-100">
            {fileRequests.slice(0, 20).map((req) => (
              <div
                key={req.id}
                className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
              >
                <div className="space-y-0.5">
                  <p className="font-bold text-sm text-[#0A2E6E]">
                    {req.requesterName} · <span className="text-[#155EEF]">{req.reason}</span>
                  </p>
                  <p className="text-slate-600">
                    Âmbito: {req.fileScope}
                    {req.purposeDetails ? ` · "${req.purposeDetails}"` : ''}
                  </p>
                  <p className="text-slate-500">
                    Estado:{' '}
                    <strong
                      className={
                        req.status === 'approved'
                          ? 'text-emerald-700'
                          : req.status === 'pending'
                          ? 'text-amber-700'
                          : 'text-red-700'
                      }
                    >
                      {req.status === 'approved'
                        ? 'Liberado'
                        : req.status === 'pending'
                        ? 'Aguardando'
                        : req.status === 'revoked'
                        ? 'Revogado'
                        : 'Recusado'}
                    </strong>
                    {req.approvedByName ? ` · Por ${req.approvedByName}` : ''}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {req.status === 'pending' && (
                    <>
                      <button
                        type="button"
                        onClick={() => void handleReleaseDecision(req, 'approved', 24)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-600 text-white font-bold hover:bg-emerald-700"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Liberar 24h</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleReleaseDecision(req, 'approved', 168)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#155EEF] text-white font-bold hover:bg-[#0A2E6E]"
                      >
                        <Clock className="w-3.5 h-3.5" />
                        <span>Liberar Festa (7 dias)</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleReleaseDecision(req, 'rejected')}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-red-200 text-red-700 font-semibold hover:bg-red-50"
                      >
                        <XCircle className="w-3.5 h-3.5" />
                        <span>Recusar</span>
                      </button>
                    </>
                  )}
                  {req.status === 'approved' && (
                    <button
                      type="button"
                      onClick={() => void handleReleaseDecision(req, 'revoked')}
                      className="px-3 py-1.5 rounded-lg border border-red-200 text-red-700 font-semibold hover:bg-red-50"
                    >
                      Revogar Acesso
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Featured Official Elder & Admin Dossier PDF */}
      <div className="bg-[#0A2E6E] text-white rounded-2xl p-6 flex flex-col md:flex-row md:items-center justify-between gap-5 border-b-4 border-[#F4B400]">
        <div className="space-y-1.5 max-w-2xl">
          <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[#F4B400]">
            <Award className="w-4 h-4" />
            <span>Aprovado pelo Administrador e pelos Mais Velhos</span>
          </div>
          <h2 className="text-lg font-bold">
            Documento Oficial Consolidado da Família Ne Nkanga
          </h2>
          <p className="text-xs sm:text-sm text-blue-100 leading-relaxed">
            Focado em <strong>conteúdo textual oficial</strong>: atas, sínteses, eventos, histórias, publicações aprovadas, comentários e árvore genealógica — exibindo <strong>apenas as 2 primeiras fotografias</strong> de cada publicação/evento para manter o documento formal e conciso.
          </p>
        </div>
        <button
          type="button"
          onClick={() =>
            guardedDownload(() =>
              setPdfPreviewPayload({
                kind: 'dossier',
                members,
                posts,
                events,
                documents,
                settings,
                stories,
                memberDocuments,
                kinshipAssertions,
                contributions,
                expenses,
                loans,
                enterprises,
              })
            )
          }
          className="inline-flex items-center gap-2 px-5 py-3 rounded-lg bg-[#F4B400] text-[#0A2E6E] text-xs sm:text-sm font-extrabold hover:bg-[#E0A300] whitespace-nowrap shrink-0"
        >
          {canDownloadProtectedFiles ? (
            <Download className="w-4 h-4" />
          ) : (
            <Lock className="w-4 h-4" />
          )}
          <span>
            {canDownloadProtectedFiles
              ? 'Baixar Documento Oficial (PDF)'
              : 'Pedir Liberação (PDF)'}
          </span>
        </button>
      </div>

      {/* Organized Official PDF Export Center */}
      <div className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-1 px-0.5">
          <div>
            <h3 className="text-sm font-extrabold uppercase tracking-wide text-[#0A2E6E]">
              Relatórios Oficiais por Categoria (PDF)
            </h3>
            <p className="text-xs text-slate-500">
              Escolha um documento específico abaixo para pré-visualizar ou descarregar.
            </p>
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="bg-white border border-[#DCE6F5] rounded-2xl p-5 flex flex-col justify-between gap-4">
          <div>
            <h3 className="text-base font-bold text-[#0A2E6E]">
              1. Registo Geral de Membros (Angola & Diáspora)
            </h3>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              Tabela completa por geração, linhagem, códigos únicos anti-duplicidade e localização.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() =>
                guardedDownload(() =>
                  setPdfPreviewPayload({
                    kind: 'members',
                    members,
                    filterLabel: 'Todos os Membros',
                    settings,
                  })
                )
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-semibold hover:bg-[#0A2E6E]"
            >
              {canDownloadProtectedFiles ? (
                <Download className="w-3.5 h-3.5" />
              ) : (
                <Lock className="w-3.5 h-3.5" />
              )}
              <span>PDF Completo ({members.length})</span>
            </button>
            <button
              type="button"
              onClick={() =>
                guardedDownload(() =>
                  setPdfPreviewPayload({
                    kind: 'members',
                    members: members.filter((m) => m.residesInAngola),
                    filterLabel: 'Membros Residentes em Angola',
                    settings,
                  })
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <span>Só Angola</span>
            </button>
            <button
              type="button"
              onClick={() =>
                guardedDownload(() =>
                  setPdfPreviewPayload({
                    kind: 'members',
                    members: members.filter((m) => !m.residesInAngola),
                    filterLabel: 'Membros na Diáspora',
                    settings,
                  })
                )
              }
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <span>Só Diáspora</span>
            </button>
          </div>
        </div>

        <div className="bg-white border border-[#DCE6F5] rounded-2xl p-5 flex flex-col justify-between gap-4">
          <div>
            <h3 className="text-base font-bold text-[#0A2E6E]">
              2. Relatório Financeiro da Caixa da Família
            </h3>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              Saldo consolidado em Kwanzas, tabela de contribuições, despesas e empresas familiares.
            </p>
          </div>
          <div>
            <button
              type="button"
              onClick={() =>
                guardedDownload(() =>
                  setPdfPreviewPayload({
                    kind: 'treasury',
                    contributions,
                    expenses,
                    enterprises,
                    settings,
                    loans,
                  })
                )
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#F4B400] text-[#0A2E6E] text-xs font-extrabold hover:bg-[#E0A300]"
            >
              {canDownloadProtectedFiles ? (
                <Download className="w-3.5 h-3.5" />
              ) : (
                <Lock className="w-3.5 h-3.5" />
              )}
              <span>Baixar Relatório da Caixa (PDF)</span>
            </button>
          </div>
        </div>

        <div className="bg-white border border-[#DCE6F5] rounded-2xl p-5 flex flex-col justify-between gap-4">
          <div>
            <h3 className="text-base font-bold text-[#0A2E6E]">
              3. Dossiê Histórico Completo (Tudo + Todas as Fotos)
            </h3>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              Arquivo integral do mais antigo para o mais novo com <strong>todas as informações, publicações aprovadas, eventos, histórias, comentários, atas e todas as fotografias</strong> sem limite.
            </p>
          </div>
          <div>
            <button
              type="button"
              onClick={() =>
                guardedDownload(() =>
                  setPdfPreviewPayload({
                    kind: 'history',
                    events,
                    documents,
                    settings,
                    members,
                    posts,
                    stories,
                    memberDocuments,
                    kinshipAssertions,
                    contributions,
                    expenses,
                    loans,
                    enterprises,
                  })
                )
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-semibold hover:bg-[#0A2E6E]"
            >
              {canDownloadProtectedFiles ? (
                <Download className="w-3.5 h-3.5" />
              ) : (
                <Lock className="w-3.5 h-3.5" />
              )}
              <span>Baixar Dossiê Histórico (PDF)</span>
            </button>
          </div>
        </div>

        <div className="bg-white border border-[#DCE6F5] rounded-2xl p-5 flex flex-col justify-between gap-4">
          <div>
            <h3 className="text-base font-bold text-[#0A2E6E]">
              4. Ficha Individual & Linhagem Genealógica
            </h3>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              Certificado individual em PDF com dados biográficos, pais, cônjuge(s), filhos, histórias, documentos e linha do tempo cronológica. A sua própria história pode ser descarregada livremente sem autorização.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={chosenMember?.id || ''}
              onChange={(e) => setSelectedMemberId(e.target.value)}
              aria-label="Escolher membro para ficha PDF"
              className="flex-1 min-w-[180px] px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
            >
              {[...members]
                .sort(
                  (a, b) =>
                    a.generation - b.generation ||
                    (a.birthDate || '9999-99-99').localeCompare(b.birthDate || '9999-99-99')
                )
                .map((m) => (
                <option key={m.id} value={m.id}>
                  {m.memberCode} — {m.fullName}
                  {isOwnMemberRecord(m) ? ' (Minha História — Livre)' : ''}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!chosenMember}
              onClick={() => {
                if (!chosenMember) return;
                const run = () =>
                  setPdfPreviewPayload({
                    kind: 'member',
                    member: chosenMember,
                    allMembers: members,
                    contact: null,
                    settings,
                    events,
                    posts,
                    stories,
                    memberDocuments,
                    kinshipAssertions,
                    contributions,
                    expenses,
                    loans,
                    enterprises,
                  });
                if (isOwnSelectedMember || canDownloadProtectedFiles) {
                  run();
                } else {
                  guardedDownload(run);
                }
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-semibold hover:bg-[#0A2E6E] disabled:opacity-50 whitespace-nowrap"
            >
              {canDownloadProtectedFiles || isOwnSelectedMember ? (
                <Download className="w-3.5 h-3.5" />
              ) : (
                <Lock className="w-3.5 h-3.5" />
              )}
              <span>
                {isOwnSelectedMember
                  ? 'Baixar Minha História (PDF)'
                  : canDownloadProtectedFiles
                  ? 'Gerar Ficha PDF'
                  : 'Pedir Liberação PDF'}
              </span>
            </button>
          </div>
        </div>
        </div>
      </div>

      {/* Add Official Document Form */}
      {showForm && canManageDocs && (
        <form
          onSubmit={handleCreateDocument}
          className="bg-white border border-[#DCE6F5] rounded-2xl p-5 grid grid-cols-1 sm:grid-cols-3 gap-4"
        >
          <div className="sm:col-span-2">
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Título do Documento / Ata *
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={160}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              required
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Categoria
            </label>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as DocumentCategory)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
            >
              <option value="Ata">Ata de Assembleia</option>
              <option value="Estatuto">Estatuto</option>
              <option value="Certidao">Certidão</option>
              <option value="Relatorio Financeiro">Relatório Financeiro</option>
              <option value="Historia">História</option>
              <option value="Outro">Outro</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Código de Referência
            </label>
            <input
              type="text"
              value={referenceCode}
              onChange={(e) => setReferenceCode(e.target.value)}
              placeholder="ATA-2026-02"
              maxLength={40}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Data de Emissão *
            </label>
            <input
              type="date"
              value={issueDate}
              onChange={(e) => setIssueDate(e.target.value)}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              required
            />
          </div>
          <div className="sm:col-span-3">
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Resumo / Conteúdo *
            </label>
            <MentionTextarea
              rows={3}
              value={summary}
              onValueChange={setSummary}
              members={members}
              maxLength={1500}
              placeholder="Resumo oficial da ata ou documento (use @nome para identificar membros)..."
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              required
            />
          </div>
          <div className="sm:col-span-3 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="px-4 py-2 text-xs font-medium text-slate-600 rounded-lg hover:bg-slate-100"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 text-xs font-bold bg-[#155EEF] text-white rounded-lg hover:bg-[#0A2E6E]"
            >
              {saving ? 'A guardar...' : 'Publicar Documento'}
            </button>
          </div>
        </form>
      )}

      {/* Documents Archive List */}
      <div className="bg-white border border-[#DCE6F5] rounded-2xl divide-y divide-slate-100">
        <div className="px-5 py-3.5 bg-[#F2F6FC] rounded-t-2xl border-b border-[#DCE6F5]">
          <h3 className="text-sm font-bold text-[#0A2E6E]">
            Arquivo Documental da Família ({sortedDocuments.length})
          </h3>
          <p className="text-[11px] text-slate-500">
            Ordenado cronologicamente do mais antigo para o mais novo.
          </p>
        </div>
        {sortedDocuments.map((d) => (
          <div key={d.id} className="p-5 flex items-start justify-between gap-4">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                <span className="inline-flex items-center gap-1 font-semibold text-[#155EEF]">
                  <FileText className="w-3.5 h-3.5" />
                  {d.category}
                </span>
                {d.referenceCode && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono">{d.referenceCode}</span>
                  </>
                )}
                <span aria-hidden="true">·</span>
                <span className="font-mono tabular-nums">{d.issueDate}</span>
                <span aria-hidden="true">·</span>
                <span>Por {d.authorName}</span>
                <span aria-hidden="true">·</span>
                <span
                  className={
                    d.approvedByElders !== false
                      ? 'font-semibold text-emerald-700'
                      : 'font-semibold text-amber-700'
                  }
                >
                  {d.approvedByElders !== false
                    ? 'Aprovado p/ Doc. Oficial'
                    : 'Aguarda Mais Velhos'}
                </span>
              </div>
              <h4 className="font-bold text-slate-900 text-sm">{d.title}</h4>
              <p className="text-sm text-slate-600 leading-relaxed">{d.summary}</p>
            </div>
            <div className="flex items-center gap-1 shrink-0">
              {isElderOrAdmin && (
                <button
                  type="button"
                  onClick={() => void handleToggleElderApproval(d)}
                  title="Aprovar/Retirar do Documento Oficial"
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#DCE6F5] text-xs font-semibold text-[#0A2E6E] hover:bg-blue-50"
                >
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                  <span>{d.approvedByElders !== false ? 'Aprovado' : 'Aprovar'}</span>
                </button>
              )}
              {canManageDocs && (
                <button
                  type="button"
                  onClick={() => void handleDeleteDoc(d.id)}
                  aria-label="Eliminar documento"
                  className="p-2 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        ))}
        {documents.length === 0 && (
          <div className="p-8 text-center text-sm text-slate-500">
            Nenhum documento ou ata arquivada ainda.
          </div>
        )}
      </div>

      {/* Uploaded Personal & Family Documents (Images & PDFs) */}
      <div className="bg-white border border-[#DCE6F5] rounded-2xl overflow-hidden">
        <div className="px-5 py-3.5 bg-[#F2F6FC] border-b border-[#DCE6F5] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-[#0A2E6E]">
              Documentos Carregados por Membros & Família ({filteredMemberDocs.length})
            </h3>
            <p className="text-[11px] text-slate-500">
              Ordenados cronologicamente do mais antigo para o mais novo.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { id: 'all', label: `Todos (${sortedMemberDocs.length})` },
              {
                id: 'family',
                label: `Da Família (${sortedMemberDocs.filter((d) => d.scope === 'family').length})`,
              },
              {
                id: 'member',
                label: `De Membros (${
                  sortedMemberDocs.filter((d) => d.scope === 'self' || d.scope === 'member').length
                })`,
              },
            ].map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setMDocFilter(item.id as typeof mDocFilter)}
                className={`px-3 py-1 rounded-lg text-xs font-bold ${
                  mDocFilter === item.id
                    ? 'bg-[#155EEF] text-white'
                    : 'bg-white text-slate-600 border border-[#DCE6F5]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <div className="divide-y divide-slate-100">
          {filteredMemberDocs.map((d) => (
            <div
              key={d.id}
              className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span className="font-bold text-[#155EEF]">{d.category}</span>
                  <span>·</span>
                  <span className="font-mono tabular-nums">{d.docDate}</span>
                  <span>·</span>
                  <span className="uppercase text-[11px] font-semibold">
                    {d.fileType === 'pdf' ? 'PDF' : 'Imagem'}
                  </span>
                  <span>·</span>
                  <span className="text-[#0A2E6E] font-medium">
                    {d.scope === 'family'
                      ? 'Arquivo Familiar'
                      : d.targetMemberName
                      ? `Membro: ${d.targetMemberName}`
                      : `Pessoal (${d.uploadedByName})`}
                  </span>
                  {d.approvedForOfficialDoc && (
                    <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 font-semibold text-[10px]">
                      No Doc. Oficial
                    </span>
                  )}
                </div>
                <h4 className="font-bold text-sm text-slate-900">{d.title}</h4>
                {d.summary && (
                  <p className="text-xs text-slate-600 leading-relaxed">{d.summary}</p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleOpenOrDownloadMemberDoc(d, 'open')}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#DCE6F5] text-xs font-semibold text-[#0A2E6E] hover:bg-blue-50"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Abrir</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleOpenOrDownloadMemberDoc(d, 'download')}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#155EEF] text-white text-xs font-semibold hover:bg-[#0A2E6E]"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Baixar</span>
                </button>
                {isElderOrAdmin && (
                  <button
                    type="button"
                    onClick={() => void handleToggleMemberDocOfficial(d)}
                    className="px-2.5 py-1.5 rounded-lg border border-[#DCE6F5] text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    {d.approvedForOfficialDoc ? 'Retirar Oficial' : 'Aprovar Oficial'}
                  </button>
                )}
                {(isElderOrAdmin || d.uploadedByUid === currentUser.uid) && (
                  <button
                    type="button"
                    onClick={() => void handleDeleteMemberDoc(d)}
                    aria-label="Eliminar documento carregado"
                    className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          ))}
          {filteredMemberDocs.length === 0 && (
            <div className="p-8 text-center text-xs text-slate-500">
              Nenhum documento pessoal ou familiar carregado neste filtro.
            </div>
          )}
        </div>
      </div>

      {/* Biographies, Autobiographies & Custom Biographical Fields Compilation */}
      <div className="bg-white border border-[#DCE6F5] rounded-2xl overflow-hidden">
        <div className="px-5 py-4 bg-[#F2F6FC] border-b border-[#DCE6F5] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <BookOpen className="w-4 h-4 text-[#155EEF]" />
            <div>
              <h3 className="text-sm font-bold text-[#0A2E6E]">
                Biografias, Autobiografias & Registos Pessoais ({bioMembers.length})
              </h3>
              <p className="text-[11px] text-slate-500">
                Memórias pessoais e familiares integradas nos documentos e relatórios PDF.
              </p>
            </div>
          </div>
          <div className="sm:w-64">
            <SmartSuggestInput
              value={bioSearch}
              onChange={setBioSearch}
              options={buildUnifiedNameSuggestions({
                members,
                extraNames: [
                  ...memberDocuments.map((d) => ({
                    name: d.targetMemberName,
                    source: 'other' as const,
                    subtitle: 'Nome em documento',
                  })),
                  ...memberDocuments.map((d) => ({
                    name: d.uploadedByName,
                    source: 'other' as const,
                    subtitle: 'Autor de documento',
                  })),
                ],
              }).map(
                (item): SmartSuggestOption => ({
                  value: item.name,
                  subtitle: item.subtitle,
                  badge: item.badge,
                  photoUrl: item.photoUrl,
                })
              )}
              headerLabel="Membros e nomes registados"
              placeholder="Pesquisar biografia ou membro..."
              className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg"
            />
          </div>
        </div>
        <div className="divide-y divide-slate-100">
          {bioMembers.map((m) => {
            const memberKinCount = kinshipAssertions.filter(
              (k) => k.fromMemberId === m.id || k.toMemberId === m.id
            ).length;
            return (
              <div key={m.id} className="p-5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="font-bold text-sm text-[#0A2E6E]">
                      {m.fullName}{' '}
                      <span className="font-mono text-xs text-[#155EEF]">({m.memberCode})</span>
                    </h4>
                    <p className="text-[11px] text-slate-500">
                      Nascimento: {m.birthDate} · Aldeia {m.originVillage} ·{' '}
                      {m.provinceOrCity}, {m.country}
                      {memberKinCount > 0 ? ` · ${memberKinCount} parentesco(s) identificados` : ''}
                    </p>
                  </div>
                </div>
                {m.biography && (
                  <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-700 space-y-1">
                    <p className="font-bold text-[#0A2E6E]">Biografia</p>
                    <p className="leading-relaxed whitespace-pre-line">{m.biography}</p>
                  </div>
                )}
                {m.autobiography && (
                  <div className="p-3 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5] text-xs text-slate-700 space-y-1">
                    <p className="font-bold text-[#0A2E6E]">Autobiografia</p>
                    <p className="leading-relaxed whitespace-pre-line">{m.autobiography}</p>
                  </div>
                )}
                {m.customFields && m.customFields.length > 0 && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {m.customFields.map((cf) => (
                      <span
                        key={cf.id}
                        className="px-2.5 py-1 rounded-lg bg-white border border-slate-200 text-[11px] text-slate-700"
                      >
                        <strong className="text-[#0A2E6E]">{cf.label}:</strong> {cf.value}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          {bioMembers.length === 0 && (
            <div className="p-8 text-center text-xs text-slate-500">
              Nenhuma biografia ou autobiografia registada ainda. Edite qualquer ficha no separador Membros ou no Meu Perfil.
            </div>
          )}
        </div>
      </div>

      <DocumentPreviewModal
        payload={pdfPreviewPayload}
        actor={{
          uid: currentUser.uid,
          displayName: currentUser.displayName,
          role: currentUser.role,
        }}
        onClose={() => setPdfPreviewPayload(null)}
      />
    </div>
  );
};
