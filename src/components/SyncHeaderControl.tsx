import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  CloudOff,
  DownloadCloud,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import { usePWAUpdate } from '../hooks/usePWAUpdate';
import { useSyncQueue } from '../lib/offlineSyncQueue';

function formatClock(ts: number | null): string {
  if (!ts) return '—';
  try {
    return new Date(ts).toLocaleTimeString('pt-PT', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '—';
  }
}

export const SyncHeaderControl: React.FC = () => {
  const {
    items,
    pendingCount,
    errorCount,
    isOnline,
    syncState,
    lastSyncedAt,
    batchTotal,
    batchDone,
    progressPercent,
    currentItemLabel,
    isWeakNetwork,
    syncNow,
    retryFailed,
    clearCompleted,
    discardFailed,
  } = useSyncQueue();
  const {
    needRefresh,
    updating,
    localVersion,
    remoteVersion,
    applyUpdate,
    checkForUpdatesNow,
  } = usePWAUpdate();

  const [open, setOpen] = useState(false);
  const [syncingManual, setSyncingManual] = useState(false);
  const [checkingVersion, setCheckingVersion] = useState(false);
  const [versionFeedback, setVersionFeedback] = useState<string | null>(null);
  const [popoverCoords, setPopoverCoords] = useState<{
    top: number;
    left: number;
    width: number;
    maxHeight: number;
  }>({ top: 64, left: 12, width: 340, maxHeight: 420 });

  const buttonRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const recalculatePosition = useCallback(() => {
    if (!buttonRef.current || typeof window === 'undefined') return;
    const rect = buttonRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const desiredWidth = Math.min(384, vw - 24);
    const idealLeft = rect.right - desiredWidth;
    const clampedLeft = Math.max(12, Math.min(idealLeft, vw - desiredWidth - 12));
    const clampedTop = Math.max(12, Math.min(rect.bottom + 8, vh - 220));
    const maxHeight = Math.max(200, vh - clampedTop - 16);
    setPopoverCoords({
      top: clampedTop,
      left: clampedLeft,
      width: desiredWidth,
      maxHeight,
    });
  }, []);

  useEffect(() => {
    if (!open) return;
    recalculatePosition();
    const handleResizeOrScroll = () => recalculatePosition();
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        buttonRef.current &&
        !buttonRef.current.contains(target) &&
        popoverRef.current &&
        !popoverRef.current.contains(target)
      ) {
        setOpen(false);
      }
    };
    window.addEventListener('resize', handleResizeOrScroll);
    window.addEventListener('scroll', handleResizeOrScroll, true);
    document.addEventListener('mousedown', handleOutside);
    return () => {
      window.removeEventListener('resize', handleResizeOrScroll);
      window.removeEventListener('scroll', handleResizeOrScroll, true);
      document.removeEventListener('mousedown', handleOutside);
    };
  }, [open, recalculatePosition]);

  const isWorking = syncState === 'syncing' || syncingManual;

  const handleManualSync = async () => {
    setSyncingManual(true);
    try {
      await syncNow();
    } finally {
      setSyncingManual(false);
    }
  };

  const handleRetryFailed = async () => {
    setSyncingManual(true);
    try {
      await retryFailed();
    } finally {
      setSyncingManual(false);
    }
  };

  const handleCheckVersion = async () => {
    setCheckingVersion(true);
    setVersionFeedback(null);
    try {
      const hasUpdate = await checkForUpdatesNow();
      setVersionFeedback(
        hasUpdate
          ? 'Nova versão encontrada! Clique em "Atualizar Agora".'
          : `Sistema atualizado (v${(localVersion || 'atual').slice(0, 14)}).`
      );
    } finally {
      setCheckingVersion(false);
    }
  };

  let buttonLabel = 'Sincronizado';
  let buttonClasses =
    'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100';

  if (needRefresh) {
    buttonLabel = 'Nova Versão!';
    buttonClasses =
      'bg-[#FFF8E6] text-[#0A2E6E] border-[#F4B400] hover:bg-amber-100';
  } else if (!isOnline) {
    buttonLabel = pendingCount > 0 ? `Offline (${pendingCount})` : 'Offline';
    buttonClasses =
      'bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100';
  } else if (isWorking || pendingCount > 0) {
    buttonLabel = pendingCount > 0 ? `A sincronizar (${pendingCount})` : 'A sincronizar...';
    buttonClasses = 'bg-blue-50 text-[#0A2E6E] border-blue-200 hover:bg-blue-100';
  } else if (errorCount > 0) {
    buttonLabel = `Atenção (${errorCount})`;
    buttonClasses = 'bg-red-50 text-red-700 border-red-200 hover:bg-red-100';
  }

  return (
    <div className="relative shrink-0">
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="Estado da sincronização offline/online, fila de dados e atualizações"
        className={`relative overflow-hidden inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg border text-xs font-bold transition-colors whitespace-nowrap ${buttonClasses}`}
      >
        {!isOnline ? (
          <CloudOff className="w-3.5 h-3.5 text-amber-600 shrink-0" />
        ) : isWorking || pendingCount > 0 ? (
          <RefreshCw className="w-3.5 h-3.5 text-[#155EEF] animate-spin shrink-0" />
        ) : errorCount > 0 ? (
          <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
        ) : needRefresh ? (
          <DownloadCloud className="w-3.5 h-3.5 text-[#D97706] shrink-0" />
        ) : (
          <Cloud className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
        )}
        <span className="hidden sm:inline tabular-nums">{buttonLabel}</span>
        {pendingCount > 0 && (
          <span className="sm:hidden font-mono text-[11px] tabular-nums">{pendingCount}</span>
        )}
        {needRefresh && (
          <span className="w-2 h-2 rounded-full bg-[#D97706] shrink-0" />
        )}
        {(isWorking || pendingCount > 0) && (
          <span
            aria-hidden="true"
            className="absolute inset-x-0 bottom-0 h-[2.5px] bg-blue-200/70 overflow-hidden"
          >
            <span
              className={`block h-full transition-[width] duration-300 ease-out ${
                !isOnline || isWeakNetwork ? 'bg-amber-500' : 'bg-[#155EEF]'
              }`}
              style={{
                width: `${batchTotal > 0 ? Math.max(8, progressPercent) : isWorking ? 35 : 0}%`,
              }}
            />
          </span>
        )}
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            role="dialog"
            aria-label="Estado de Sincronização"
            style={{
              position: 'fixed',
              top: popoverCoords.top,
              left: popoverCoords.left,
              width: popoverCoords.width,
              maxHeight: popoverCoords.maxHeight,
            }}
            className="bg-white border border-[#DCE6F5] rounded-2xl shadow-2xl z-[120] overflow-hidden flex flex-col"
          >
            <div className="px-4 py-3 bg-[#F2F6FC] border-b border-[#DCE6F5] flex items-center justify-between gap-2 shrink-0">
              <div className="min-w-0">
                <h3 className="text-xs font-extrabold text-[#0A2E6E] truncate">
                  Sincronização, Fila Offline & Versão
                </h3>
                <p className="text-[11px] text-slate-600 mt-0.5 truncate">
                  {isOnline
                    ? `Ligado à internet · Última sinc.: ${formatClock(lastSyncedAt)}`
                    : 'Sem internet · Dados guardados neste dispositivo'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Fechar janela de sincronização"
                className="p-1 rounded-lg text-slate-500 hover:bg-white shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {needRefresh && (
              <div className="px-4 py-2.5 bg-[#FFF8E6] border-b border-[#F4B400]/50 flex items-center justify-between gap-2 shrink-0">
                <div className="min-w-0">
                  <p className="text-xs font-bold text-[#0A2E6E]">
                    Nova atualização disponível!
                  </p>
                  <p className="text-[11px] text-slate-600 truncate">
                    Versão {remoteVersion?.slice(0, 14) || 'nova'} pronta para carregar.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={updating}
                  onClick={() => void applyUpdate()}
                  className="px-2.5 py-1.5 rounded-lg bg-[#0A2E6E] text-white text-[11px] font-bold hover:bg-[#155EEF] whitespace-nowrap shrink-0"
                >
                  {updating ? 'A atualizar...' : 'Atualizar Agora'}
                </button>
              </div>
            )}

            {(isWorking || pendingCount > 0 || batchTotal > 0) && (
              <div className="px-4 py-2 bg-[#F8FAFF] border-b border-[#DCE6F5] space-y-1.5 shrink-0">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <span className="font-bold text-[#0A2E6E] truncate">
                    {!isOnline
                      ? 'Aguardar internet para confirmar no Firebase'
                      : isWeakNetwork && pendingCount > 0
                      ? 'Rede fraca — dados protegidos na fila'
                      : currentItemLabel
                      ? `A guardar: ${currentItemLabel}`
                      : pendingCount > 0
                      ? `Faltam ${pendingCount} registo(s) na fila`
                      : 'Confirmado no Firebase'}
                  </span>
                  <span className="font-mono font-bold text-[#155EEF] tabular-nums shrink-0">
                    {batchTotal > 0
                      ? `${batchDone}/${batchTotal} · ${progressPercent}%`
                      : pendingCount > 0
                      ? `${pendingCount} pend.`
                      : '100%'}
                  </span>
                </div>
                <div className="w-full h-1.5 rounded-full bg-slate-200 overflow-hidden">
                  <div
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={batchTotal > 0 ? progressPercent : pendingCount === 0 ? 100 : 12}
                    className={`h-full rounded-full transition-[width] duration-300 ease-out ${
                      !isOnline || isWeakNetwork
                        ? 'bg-amber-500'
                        : pendingCount === 0 && batchTotal > 0
                        ? 'bg-emerald-500'
                        : 'bg-[#155EEF]'
                    }`}
                    style={{
                      width: `${
                        batchTotal > 0
                          ? Math.max(pendingCount === 0 ? 100 : 6, progressPercent)
                          : pendingCount === 0
                          ? 100
                          : isWorking
                          ? 30
                          : 8
                      }%`,
                    }}
                  />
                </div>
              </div>
            )}

            <div className="p-3 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 bg-white shrink-0">
              <div className="text-xs text-slate-700 tabular-nums">
                {pendingCount > 0 ? (
                  <span className="font-semibold text-amber-800">
                    {pendingCount}{' '}
                    {pendingCount === 1
                      ? 'registo na fila (sai após confirmação no Firebase)'
                      : 'registos na fila (saem após confirmação no Firebase)'}
                  </span>
                ) : (
                  <span className="font-semibold text-emerald-700 inline-flex items-center gap-1">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span>Tudo confirmado no Firebase</span>
                  </span>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={!isOnline || checkingVersion}
                  onClick={() => void handleCheckVersion()}
                  className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border border-slate-200 text-slate-700 text-[11px] font-semibold hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                >
                  <DownloadCloud className="w-3 h-3" />
                  <span>{checkingVersion ? 'A ver...' : 'Versão'}</span>
                </button>
                {errorCount > 0 && (
                  <button
                    type="button"
                    disabled={!isOnline || isWorking}
                    onClick={() => void handleRetryFailed()}
                    className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-red-600 text-white text-[11px] font-bold hover:bg-red-700 disabled:opacity-50 whitespace-nowrap"
                  >
                    <RefreshCw className={`w-3 h-3 ${isWorking ? 'animate-spin' : ''}`} />
                    <span>Tentar novamente</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={!isOnline || isWorking}
                  onClick={() => void handleManualSync()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#155EEF] text-white text-[11px] font-bold hover:bg-[#0A2E6E] disabled:opacity-50 whitespace-nowrap"
                >
                  <RefreshCw className={`w-3 h-3 ${isWorking ? 'animate-spin' : ''}`} />
                  <span>Sincronizar</span>
                </button>
              </div>
            </div>

            {versionFeedback && (
              <div className="px-4 py-1.5 bg-blue-50/70 border-b border-blue-100 text-[11px] font-medium text-[#0A2E6E] shrink-0">
                {versionFeedback}
              </div>
            )}

            <div className="flex-1 overflow-y-auto divide-y divide-slate-100 min-h-[80px]">
              {items.length === 0 ? (
                <div className="p-5 text-center text-xs text-slate-500">
                  Todas as gravações recentes foram guardadas no dispositivo e enviadas para o Firebase.
                </div>
              ) : (
                items.slice(0, 15).map((item) => (
                  <div
                    key={item.id}
                    className="px-4 py-2.5 flex items-start justify-between gap-2.5 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-slate-800 truncate">{item.label}</p>
                      <p className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                        {formatClock(item.updatedAt)} · {item.target}
                      </p>
                      {item.error && (
                        <p className="text-[11px] text-red-600 mt-0.5 break-words">
                          {item.error}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span
                        className={`text-[11px] font-bold whitespace-nowrap ${
                          item.status === 'synced'
                            ? 'text-emerald-700'
                            : item.status === 'error'
                            ? 'text-red-600'
                            : 'text-amber-700'
                        }`}
                      >
                        {item.status === 'synced'
                          ? 'Confirmado'
                          : item.status === 'syncing'
                          ? 'A enviar...'
                          : item.status === 'error'
                          ? 'Erro'
                          : 'Na fila'}
                      </span>
                      {item.status === 'error' && (
                        <button
                          type="button"
                          onClick={() => discardFailed(item.id)}
                          title="Descartar este item com erro permanente"
                          aria-label="Descartar item com erro"
                          className="p-1 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>

            {items.some((i) => i.status === 'synced' || i.status === 'error') && (
              <div className="px-4 py-2 bg-slate-50 border-t border-slate-100 flex justify-between items-center shrink-0">
                <span className="text-[10px] text-slate-500 font-mono">
                  v{(localVersion || 'local').slice(0, 12)}
                </span>
                <button
                  type="button"
                  onClick={clearCompleted}
                  className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 hover:text-[#0A2E6E]"
                >
                  <Trash2 className="w-3 h-3" />
                  <span>Limpar histórico</span>
                </button>
              </div>
            )}
          </div>,
          document.body
        )}
    </div>
  );
};
