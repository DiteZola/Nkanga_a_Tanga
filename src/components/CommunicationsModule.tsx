import React, { useMemo, useState } from 'react';
import { deleteDoc, doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { AlertCircle, Lock, MessageSquare, Send, Trash2 } from 'lucide-react';
import { sanitizeField } from '../lib/antiDuplication';
import { auth, db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  applyOptimisticCollectionCache,
  enqueueOfflineReplay,
  fastCommit,
} from '../lib/offlineSyncQueue';
import {
  CommunicationChannel,
  FAMILY_ID,
  FamilyCommunication,
  UserRole,
} from '../types/family';

interface CommunicationsModuleProps {
  communications: FamilyCommunication[];
  currentUid: string;
  authorName: string;
  userRole: UserRole;
  isCoreFamilyMember?: boolean;
}

export const CommunicationsModule: React.FC<CommunicationsModuleProps> = ({
  communications,
  currentUid,
  authorName,
  userRole,
  isCoreFamilyMember = true,
}) => {
  const [channelFilter, setChannelFilter] = useState<'all' | CommunicationChannel>('all');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [channel, setChannel] = useState<CommunicationChannel>('Geral');
  const [priority, setPriority] = useState<'normal' | 'important'>('normal');
  const [location, setLocation] = useState('');
  const [sending, setSending] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const isSecretaryOrAdmin =
    userRole === 'super_admin' || userRole === 'elder' || userRole === 'secretary';
  const canPublish = isCoreFamilyMember;

  const filtered = useMemo(() => {
    if (channelFilter === 'all') return communications;
    return communications.filter((c) => c.channel === channelFilter);
  }, [communications, channelFilter]);

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canPublish) {
      setFormError('Apenas membros da família têm permissão para publicar comunicados.');
      return;
    }
    setFormError(null);
    const cleanTitle = sanitizeField(title, 160);
    const cleanBody = sanitizeField(body, 1500);
    if (cleanTitle.length < 2 || cleanBody.length < 2) {
      setFormError('Indique um assunto e mensagem com pelo menos 2 caracteres.');
      return;
    }
    const rawAuthor = sanitizeField(authorName, 120);
    const safeAuthor = rawAuthor.length >= 2 ? rawAuthor : 'Membro Familiar';
    const cleanLocation = location.trim() ? sanitizeField(location, 100) : '';
    setSending(true);
    try {
      const safeChannel =
        channel === 'Comunicado Oficial' && !isSecretaryOrAdmin ? 'Geral' : channel;
      const commId = `comm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const basePayload = {
        familyId: FAMILY_ID,
        title: cleanTitle,
        body: cleanBody,
        channel: safeChannel,
        priority,
        authorUid: currentUid,
        authorName: safeAuthor,
        ...(cleanLocation ? { authorLocation: cleanLocation } : {}),
      };

      applyOptimisticCollectionCache<FamilyCommunication>('communications', (prev) => [
        {
          id: commId,
          ...basePayload,
          createdAt: { seconds: Math.floor(Date.now() / 1000) },
        },
        ...prev.filter((item) => item.id !== commId),
      ]);

      const commReplay = {
        label: `Comunicado: ${cleanTitle}`,
        collectionName: 'communications' as const,
        docId: commId,
        opType: 'set' as const,
        payload: basePayload,
        timestampFields: ['createdAt'],
      };

      const isLiveOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isLiveOnline) {
        enqueueOfflineReplay(commReplay);
      } else {
        await fastCommit(
          `Comunicado: ${cleanTitle}`,
          `communications/${commId}`,
          setDoc(doc(db, 'communications', commId), {
            ...basePayload,
            createdAt: serverTimestamp(),
          }),
          { fallbackReplay: commReplay }
        );
      }

      setTitle('');
      setBody('');
      setPriority('normal');
    } catch (error) {
      console.error('Erro ao enviar comunicado:', error);
      const errMsg = error instanceof Error ? error.message : String(error);
      setFormError(
        /permission|insufficient/i.test(errMsg)
          ? 'Permissão recusada ao enviar o comunicado.'
          : 'Não foi possível enviar o comunicado neste momento.'
      );
    } finally {
      setSending(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      applyOptimisticCollectionCache<FamilyCommunication>('communications', (prev) =>
        prev.filter((item) => item.id !== id)
      );
      const delReplay = {
        label: 'Remover comunicado',
        collectionName: 'communications' as const,
        docId: id,
        opType: 'delete' as const,
      };
      const isLiveOnline =
        (typeof navigator === 'undefined' || navigator.onLine) && Boolean(auth.currentUser);
      if (!isLiveOnline) {
        enqueueOfflineReplay(delReplay);
      } else {
        await fastCommit(
          'Remover comunicado',
          `communications/${id}`,
          deleteDoc(doc(db, 'communications', id)),
          { fallbackReplay: delReplay }
        );
      }
    } catch (error) {
      console.error('Erro ao remover comunicado:', error);
      setFormError('Não foi possível remover o comunicado.');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-[#0A2E6E]">
          Comunicações entre Familiares
        </h1>
        <p className="text-sm text-slate-500 mt-1">
          Mural de avisos oficiais e diálogo direto entre familiares em Angola e na Diáspora.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Compose Message */}
        {canPublish ? (
        <form
          onSubmit={handleSend}
          className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-4"
        >
          <div className="flex items-center gap-2 text-[#0A2E6E] pb-3 border-b border-slate-100">
            <MessageSquare className="w-5 h-5" />
            <h2 className="text-base font-bold">Nova Mensagem ou Comunicado</h2>
          </div>

          {formError && (
            <div className="p-2.5 rounded-lg border border-red-200 bg-red-50 text-xs text-red-700 flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{formError}</span>
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Assunto *
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={160}
              placeholder="Ex: Encontro de Natal da Família"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              required
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Canal
              </label>
              <select
                value={channel}
                onChange={(e) => setChannel(e.target.value as CommunicationChannel)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="Geral">Geral (Todos)</option>
                <option value="Angola">Núcleo Angola</option>
                <option value="Diaspora">Núcleo Diáspora</option>
                {isSecretaryOrAdmin && (
                  <option value="Comunicado Oficial">Comunicado Oficial</option>
                )}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Prioridade
              </label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value as 'normal' | 'important')}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="normal">Normal</option>
                <option value="important">Importante / Urgente</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Cidade / País onde se encontra
            </label>
            <input
              type="text"
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              maxLength={100}
              placeholder="Ex: Luanda, Angola ou Lisboa, Portugal"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Mensagem *
            </label>
            <textarea
              rows={4}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              maxLength={1500}
              placeholder="Escreva a sua mensagem para os familiares..."
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              required
            />
          </div>

          <button
            type="submit"
            disabled={sending}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-[#155EEF] text-white text-sm font-semibold hover:bg-[#0A2E6E] disabled:opacity-60"
          >
            <Send className="w-4 h-4" />
            <span>{sending ? 'A enviar...' : 'Publicar no Mural Familiar'}</span>
          </button>
        </form>
        ) : (
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-5 space-y-2 text-sm text-slate-600">
            <div className="flex items-center gap-2 text-[#0A2E6E] font-bold">
              <Lock className="w-4 h-4" />
              <span>Leitura de Comunicados</span>
            </div>
            <p className="text-xs leading-relaxed">
              Contas de Amigo ou Convidado podem acompanhar os avisos publicados pela família, mas não publicam comunicados neste mural.
            </p>
          </div>
        )}

        {/* Feed */}
        <div className="lg:col-span-7 space-y-4">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200 w-fit">
            {(['all', 'Comunicado Oficial', 'Angola', 'Diaspora', 'Geral'] as const).map(
              (ch) => (
                <button
                  key={ch}
                  type="button"
                  onClick={() => setChannelFilter(ch)}
                  className={`px-3 py-1.5 text-xs font-semibold rounded-md whitespace-nowrap ${
                    channelFilter === ch
                      ? 'bg-white text-[#0A2E6E] shadow-sm'
                      : 'text-slate-600'
                  }`}
                >
                  {ch === 'all' ? 'Todos' : ch}
                </button>
              )
            )}
          </div>

          <div className="space-y-3">
            {filtered.map((msg) => (
              <div
                key={msg.id}
                className="bg-white border border-slate-200 rounded-xl p-5 space-y-2"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                      <span className="font-semibold text-[#155EEF]">{msg.channel}</span>
                      {msg.priority === 'important' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="inline-flex items-center gap-1 font-semibold text-amber-700">
                            <AlertCircle className="w-3.5 h-3.5" />
                            Prioritário
                          </span>
                        </>
                      )}
                      <span aria-hidden="true">·</span>
                      <span>Por {msg.authorName}</span>
                      {msg.authorLocation && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{msg.authorLocation}</span>
                        </>
                      )}
                    </div>
                    <h3 className="text-base font-bold text-slate-900 mt-1">
                      {msg.title}
                    </h3>
                  </div>

                  {(isSecretaryOrAdmin || msg.authorUid === currentUid) && (
                    <button
                      type="button"
                      onClick={() => void handleDelete(msg.id)}
                      aria-label="Apagar mensagem"
                      className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>

                <p className="text-sm text-slate-600 leading-relaxed whitespace-pre-line">
                  {msg.body}
                </p>
              </div>
            ))}

            {filtered.length === 0 && (
              <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
                Nenhuma comunicação publicada neste canal ainda.
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
