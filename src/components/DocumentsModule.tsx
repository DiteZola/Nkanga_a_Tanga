import React, { useState } from 'react';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  serverTimestamp,
  setDoc,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import {
  Award,
  CheckCircle2,
  Clock,
  Download,
  FileText,
  Lock,
  Plus,
  ShieldCheck,
  Trash2,
  Unlock,
  XCircle,
} from 'lucide-react';
import { sanitizeField } from '../lib/antiDuplication';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  generateHistoryEventsPDF,
  generateMemberLineagePDF,
  generateMembersPDF,
  generateOfficialElderDossierPDF,
  generateTreasuryPDF,
} from '../lib/pdfGenerator';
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
  FileDownloadReason,
  FileDownloadRequest,
  FileDownloadScope,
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
  documents: FamilyDocument[];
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
  documents,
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

  // Protected File Download Request Form
  const [showRequestForm, setShowRequestForm] = useState(false);
  const [reqScope, setReqScope] = useState<FileDownloadScope>('todos');
  const [reqReason, setReqReason] = useState<FileDownloadReason>('Festa / Cerimonia Familiar');
  const [reqDetails, setReqDetails] = useState('');
  const [submittingReq, setSubmittingReq] = useState(false);
  const [reqFeedback, setReqFeedback] = useState<string | null>(null);

  const isElderOrAdmin =
    currentUser.role === 'super_admin' || currentUser.role === 'elder';
  const canManageDocs = isElderOrAdmin || currentUser.role === 'secretary';

  const handleSubmitDownloadRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isCoreFamilyMember) return;
    setSubmittingReq(true);
    setReqFeedback(null);
    try {
      const reqId = `freq_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const now = serverTimestamp();
      await setDoc(doc(db, 'fileDownloadRequests', reqId), {
        familyId: FAMILY_ID,
        requesterUid: currentUser.uid,
        requesterName: currentUser.displayName,
        requesterRole: currentUser.role,
        fileScope: reqScope,
        reason: reqReason,
        ...(reqDetails.trim()
          ? { purposeDetails: sanitizeField(reqDetails, 400) }
          : {}),
        status: 'pending',
        createdAt: now,
        updatedAt: now,
      });
      setShowRequestForm(false);
      setReqDetails('');
      setReqFeedback(
        'Pedido enviado aos Mais Velhos e ao Administrador. Assim que for liberado, poderá descarregar os ficheiros PDF.'
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'fileDownloadRequests');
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
      const now = serverTimestamp();
      const batch = writeBatch(db);
      const expiresAtMs =
        decision === 'approved' ? Date.now() + durationHours * 3600 * 1000 : 0;

      batch.update(doc(db, 'fileDownloadRequests', req.id), {
        status: decision,
        approvedByUid: currentUser.uid,
        approvedByName: currentUser.displayName,
        ...(decision === 'approved' ? { expiresAtMs } : {}),
        updatedAt: now,
      });

      const logId = `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      batch.set(doc(db, 'securityAuditLogs', logId), {
        familyId: FAMILY_ID,
        actorUid: currentUser.uid,
        actorName: currentUser.displayName,
        actorRole: currentUser.role,
        action:
          decision === 'approved'
            ? 'LIBERAR_FICHEIRO_PDF'
            : decision === 'revoked'
            ? 'REVOGAR_FICHEIRO_PDF'
            : 'RECUSAR_FICHEIRO_PDF',
        targetId: req.requesterUid,
        details: sanitizeField(
          `${req.requesterName} — ${req.reason} (${
            decision === 'approved' ? `${durationHours}h` : decision
          })`,
          400
        ),
        createdAt: now,
      });

      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `fileDownloadRequests/${req.id}`);
    }
  };

  const guardedDownload = (fn: () => void) => {
    if (!isCoreFamilyMember) return;
    if (!canDownloadProtectedFiles) {
      setShowRequestForm(true);
      setReqFeedback(
        'O ficheiro da família está protegido. Envie um pedido abaixo para que um Mais Velho ou Administrador libere a transferência.'
      );
      return;
    }
    fn();
  };

  const handleCreateDocument = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canManageDocs || !title.trim() || !summary.trim()) return;
    setSaving(true);
    try {
      await addDoc(collection(db, 'documents'), {
        familyId: FAMILY_ID,
        title: sanitizeField(title, 160),
        category,
        ...(referenceCode.trim() ? { referenceCode: sanitizeField(referenceCode, 40) } : {}),
        issueDate,
        summary: sanitizeField(summary, 1500),
        approvedByElders: isElderOrAdmin,
        authorName: sanitizeField(currentUser.displayName, 120),
        createdBy: currentUser.uid,
        createdAt: serverTimestamp(),
      });
      setShowForm(false);
      setTitle('');
      setReferenceCode('');
      setSummary('');
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'documents');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleElderApproval = async (d: FamilyDocument) => {
    if (!isElderOrAdmin) return;
    try {
      await updateDoc(doc(db, 'documents', d.id), {
        approvedByElders: !d.approvedByElders,
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `documents/${d.id}`);
    }
  };

  const handleDeleteDoc = async (id: string) => {
    if (!canManageDocs) return;
    try {
      await deleteDoc(doc(db, 'documents', id));
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `documents/${id}`);
    }
  };

  const chosenMember = members.find((m) => m.id === selectedMemberId) || members[0];
  const pendingRequests = fileRequests.filter((r) => r.status === 'pending');

  if (!isCoreFamilyMember) {
    return (
      <div className="bg-white border border-[#DCE6F5] rounded-2xl p-8 text-center space-y-3">
        <Lock className="w-10 h-10 text-[#0A2E6E] mx-auto" />
        <h2 className="text-lg font-bold text-[#0A2E6E]">
          Arquivo Protegido da Família Ne Nkanga
        </h2>
        <p className="text-sm text-slate-600 max-w-md mx-auto leading-relaxed">
          Os documentos oficiais, atas e ficheiros em PDF estão reservados aos membros da linhagem familiar, Mais Velhos e Administração.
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
        {canManageDocs && (
          <button
            type="button"
            onClick={() => setShowForm(!showForm)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-bold hover:bg-[#0A2E6E] whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>Registar Ata / Documento</span>
          </button>
        )}
      </div>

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
            Reúne os registos, eventos, publicações e atas aprovados pelos Mais Velhos da Família e pelo Administrador do sistema.
          </p>
        </div>
        <button
          type="button"
          onClick={() =>
            guardedDownload(() =>
              generateOfficialElderDossierPDF(members, posts, events, documents, settings)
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
                  generateMembersPDF(members, 'Todos os Membros', settings)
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
                  generateMembersPDF(
                    members.filter((m) => m.residesInAngola),
                    'Membros Residentes em Angola',
                    settings
                  )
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
                  generateMembersPDF(
                    members.filter((m) => !m.residesInAngola),
                    'Membros na Diáspora',
                    settings
                  )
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
                  generateTreasuryPDF(contributions, expenses, enterprises, settings, loans)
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
              3. Dossiê Histórico, Eventos & Atas
            </h3>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              Linha do tempo histórica desde a fundação na Aldeia Tanga e eventos recentes.
            </p>
          </div>
          <div>
            <button
              type="button"
              onClick={() =>
                guardedDownload(() => generateHistoryEventsPDF(events, documents, settings))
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
              Certificado individual em PDF com dados biográficos, pais, cônjuge, filhos e netos.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={chosenMember?.id || ''}
              onChange={(e) => setSelectedMemberId(e.target.value)}
              aria-label="Escolher membro para ficha PDF"
              className="flex-1 min-w-[180px] px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
            >
              {members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.memberCode} — {m.fullName}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={!chosenMember}
              onClick={() =>
                chosenMember &&
                guardedDownload(() =>
                  generateMemberLineagePDF(chosenMember, members, null, settings)
                )
              }
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-semibold hover:bg-[#0A2E6E] disabled:opacity-50 whitespace-nowrap"
            >
              {canDownloadProtectedFiles ? (
                <Download className="w-3.5 h-3.5" />
              ) : (
                <Lock className="w-3.5 h-3.5" />
              )}
              <span>Gerar Ficha PDF</span>
            </button>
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
            <textarea
              rows={3}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              maxLength={1500}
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
            Arquivo Documental da Família ({documents.length})
          </h3>
        </div>
        {documents.map((d) => (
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
    </div>
  );
};
