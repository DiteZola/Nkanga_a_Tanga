import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  CloudUpload,
  DownloadCloud,
  GripVertical,
  RefreshCw,
  RotateCcw,
  WifiOff,
  X,
} from 'lucide-react';
import { usePWAUpdate } from '../hooks/usePWAUpdate';
import { useSyncQueue } from '../lib/offlineSyncQueue';
import { formatDisplayVersion } from '../lib/securityGuard';

const WIDGET_POS_KEY = 'nkanga_offline_widget_pos_v1';

interface WidgetPosition {
  x: number;
  y: number;
}

function formatSyncTime(ts: number | null): string {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleTimeString('pt-PT', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

function readSavedPosition(): WidgetPosition | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(WIDGET_POS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<WidgetPosition>;
    if (typeof parsed.x === 'number' && typeof parsed.y === 'number') {
      return { x: parsed.x, y: parsed.y };
    }
    return null;
  } catch {
    return null;
  }
}

function clampToViewport(pos: WidgetPosition, width: number, height: number): WidgetPosition {
  if (typeof window === 'undefined') return pos;
  const maxX = Math.max(8, window.innerWidth - width - 8);
  const maxY = Math.max(8, window.innerHeight - height - 8);
  return {
    x: Math.min(Math.max(8, pos.x), maxX),
    y: Math.min(Math.max(8, pos.y), maxY),
  };
}

export const OfflineIndicator: React.FC = () => {
  const {
    isOnline,
    syncState,
    lastSyncedAt,
    pendingCount,
    batchTotal,
    batchDone,
    progressPercent,
    currentItemLabel,
    isWeakNetwork,
    toast,
    dismissToast,
  } = useSyncQueue();
  const {
    needRefresh,
    updating,
    localVersion,
    remoteVersion,
    remoteBuiltAt,
    applyUpdate,
  } = usePWAUpdate();

  const [offlineBarDismissed, setOfflineBarDismissed] = useState(false);
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState(false);
  const [deferredUpdateKey, setDeferredUpdateKey] = useState<string | null>(null);
  const [position, setPosition] = useState<WidgetPosition | null>(() => readSavedPosition());
  const [isDragging, setIsDragging] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    width: number;
    height: number;
  } | null>(null);
  const prevOnlineRef = useRef(isOnline);
  const prevPendingRef = useRef(pendingCount);

  // Re-open offline notice if connectivity drops again or new pending items arrive while offline
  useEffect(() => {
    if (prevOnlineRef.current && !isOnline) {
      setOfflineBarDismissed(false);
    }
    if (!isOnline && pendingCount > prevPendingRef.current) {
      setOfflineBarDismissed(false);
    }
    if (isOnline && pendingCount === 0 && syncState !== 'syncing') {
      setOfflineBarDismissed(false);
    }
    prevOnlineRef.current = isOnline;
    prevPendingRef.current = pendingCount;
  }, [isOnline, pendingCount, syncState]);

  useEffect(() => {
    if (!needRefresh) {
      setUpdateBannerDismissed(false);
      setDeferredUpdateKey(null);
    } else {
      setUpdateBannerDismissed(false);
    }
  }, [needRefresh, remoteVersion]);

  // Keep custom position clamped inside viewport on window resize
  useEffect(() => {
    if (!position || typeof window === 'undefined') return;
    const handleResize = () => {
      const rect = containerRef.current?.getBoundingClientRect();
      const width = rect?.width || 340;
      const height = rect?.height || 80;
      setPosition((prev) => (prev ? clampToViewport(prev, width, height) : null));
    };
    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [position !== null]);

  const handleDragPointerDown = useCallback((e: React.PointerEvent<HTMLElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, a, input')) return;

    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    e.preventDefault();
    dragStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: rect.left,
      originY: rect.top,
      width: rect.width,
      height: rect.height,
    };
    setIsDragging(true);
  }, []);

  useEffect(() => {
    if (!isDragging) return;

    const handlePointerMove = (e: PointerEvent) => {
      const drag = dragStateRef.current;
      if (!drag || e.pointerId !== drag.pointerId) return;
      const dx = e.clientX - drag.startX;
      const dy = e.clientY - drag.startY;
      const next = clampToViewport(
        { x: drag.originX + dx, y: drag.originY + dy },
        drag.width,
        drag.height
      );
      setPosition(next);
    };

    const handlePointerUp = (e: PointerEvent) => {
      const drag = dragStateRef.current;
      if (!drag || e.pointerId !== drag.pointerId) return;
      dragStateRef.current = null;
      setIsDragging(false);
      setPosition((current) => {
        if (current) {
          try {
            localStorage.setItem(WIDGET_POS_KEY, JSON.stringify(current));
          } catch {
            // Ignore storage errors
          }
        }
        return current;
      });
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [isDragging]);

  const resetPosition = () => {
    setPosition(null);
    try {
      localStorage.removeItem(WIDGET_POS_KEY);
    } catch {
      // Ignore
    }
  };

  const activeUpdateKey = remoteVersion || '__sw_update__';
  const showUpdateConfirmModal = needRefresh && deferredUpdateKey !== activeUpdateKey;
  const showOfflineBar =
    !offlineBarDismissed && (!isOnline || pendingCount > 0 || syncState === 'syncing');
  const showUpdateBanner = needRefresh && !updateBannerDismissed && !showUpdateConfirmModal;

  if (!showUpdateConfirmModal && !showOfflineBar && !showUpdateBanner && !toast) {
    return null;
  }

  const timeLabel = formatSyncTime(lastSyncedAt);
  const formattedRemoteDate = remoteBuiltAt
    ? (() => {
        try {
          return new Date(remoteBuiltAt).toLocaleString('pt-PT', {
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          });
        } catch {
          return '';
        }
      })()
    : '';

  return (
    <>
      {showUpdateConfirmModal && (
        <div
          className="fixed inset-0 z-[140] bg-slate-950/65 backdrop-blur-xs flex items-center justify-center p-4"
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="pwa-update-modal-title"
          aria-describedby="pwa-update-modal-desc"
        >
          <div className="bg-white border-2 border-[#F4B400] rounded-2xl w-full max-w-md shadow-2xl overflow-hidden">
            <div className="px-5 py-4 bg-[#0A2E6E] text-white flex items-center justify-between gap-3 border-b-4 border-[#F4B400]">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="p-2 rounded-xl bg-[#F4B400] text-[#0A2E6E] shrink-0">
                  <DownloadCloud className="w-5 h-5" />
                </div>
                <div className="min-w-0">
                  <p className="text-[10px] font-extrabold uppercase tracking-wider text-amber-300">
                    Atualização da Plataforma
                  </p>
                  <h2
                    id="pwa-update-modal-title"
                    className="text-base font-extrabold text-white leading-tight"
                  >
                    Nova Versão Publicada Disponível
                  </h2>
                </div>
              </div>
              <button
                type="button"
                disabled={updating}
                onClick={() => setDeferredUpdateKey(activeUpdateKey)}
                aria-label="Lembrar mais tarde"
                className="p-1.5 rounded-lg text-blue-200 hover:text-white hover:bg-white/10 disabled:opacity-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <p id="pwa-update-modal-desc" className="text-sm text-slate-700 leading-relaxed">
                Uma nova versão do aplicativo da <strong>Família Ne Nkanga</strong> foi publicada. Confirme abaixo para aplicar as melhorias, correções e proteções de segurança mais recentes.
              </p>

              <div className="rounded-xl bg-[#F2F6FC] border border-[#DCE6F5] p-3 text-xs space-y-1">
                {localVersion && (
                  <p className="text-slate-600">
                    Versão instalada:{' '}
                    <span className="font-mono font-bold text-[#0A2E6E]">
                      {formatDisplayVersion(localVersion)}
                    </span>
                  </p>
                )}
                {remoteVersion && (
                  <p className="text-slate-700">
                    Nova versão publicada:{' '}
                    <span className="font-mono font-extrabold text-emerald-700">
                      {formatDisplayVersion(remoteVersion)}
                    </span>
                  </p>
                )}
                {formattedRemoteDate && (
                  <p className="text-slate-500">Publicada em: {formattedRemoteDate}</p>
                )}
              </div>

              {!isOnline && (
                <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs text-amber-900 font-medium">
                  Está sem internet neste momento. Assim que restabelecer a ligação, clique em confirmar para atualizar.
                </div>
              )}

              <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={updating}
                  onClick={() => setDeferredUpdateKey(activeUpdateKey)}
                  className="px-4 py-2.5 rounded-xl border border-slate-300 bg-white text-slate-700 text-xs font-bold hover:bg-slate-50 disabled:opacity-50"
                >
                  Mais tarde
                </button>
                <button
                  type="button"
                  disabled={updating || !isOnline}
                  onClick={() => void applyUpdate()}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#155EEF] text-white text-xs font-extrabold hover:bg-[#0A2E6E] disabled:opacity-50 shadow-sm"
                >
                  {updating ? (
                    <RefreshCw className="w-4 h-4 animate-spin" />
                  ) : (
                    <DownloadCloud className="w-4 h-4" />
                  )}
                  <span>
                    {updating ? 'A atualizar aplicativo...' : 'Confirmar e Atualizar Agora'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {(showOfflineBar || showUpdateBanner || toast) && (
        <div
          ref={containerRef}
          style={
            position
              ? {
                  left: `${position.x}px`,
                  top: `${position.y}px`,
                  right: 'auto',
                  bottom: 'auto',
                }
              : undefined
          }
          className={`fixed z-[60] flex flex-col gap-2 w-[calc(100vw-1.5rem)] max-w-sm select-none ${
            position ? '' : 'bottom-4 right-4'
          } ${isDragging ? 'cursor-grabbing' : ''}`}
        >
          {showUpdateBanner && (
            <div
              role="alert"
              onPointerDown={handleDragPointerDown}
              className="rounded-xl border-2 border-[#F4B400] bg-[#0A2E6E] px-3 py-2.5 text-xs font-medium text-white shadow-2xl backdrop-blur-md cursor-grab active:cursor-grabbing touch-none"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  <GripVertical className="h-4 w-4 shrink-0 text-blue-200/70 mt-0.5" />
                  <DownloadCloud className="h-4 w-4 shrink-0 text-[#F4B400] mt-0.5" />
                  <div className="min-w-0">
                    <p className="font-bold text-white leading-tight">
                      Nova atualização disponível!
                    </p>
                    <p className="text-[11px] text-blue-100 mt-0.5 leading-snug">
                      Confirme para carregar a versão mais recente da plataforma
                      {remoteVersion ? ` (${formatDisplayVersion(remoteVersion)})` : ''}.
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={updating || !isOnline}
                    onClick={() => void applyUpdate()}
                    className="rounded-lg bg-[#F4B400] px-2.5 py-1.5 text-[11px] font-bold text-[#0A2E6E] hover:bg-amber-300 disabled:opacity-60"
                  >
                    {updating ? 'A atualizar...' : 'Atualizar'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setUpdateBannerDismissed(true)}
                    aria-label="Fechar aviso de atualização"
                    title="Fechar aviso"
                    className="p-1 rounded text-blue-200 hover:text-white hover:bg-white/10"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>
          )}

      {toast && (
        <div
          role="status"
          aria-live="polite"
          onPointerDown={handleDragPointerDown}
          className={`rounded-xl border px-3 py-2.5 shadow-xl backdrop-blur-md text-xs text-white flex items-start justify-between gap-2 cursor-grab active:cursor-grabbing touch-none ${
            toast.variant === 'synced'
              ? 'bg-emerald-900/95 border-emerald-400/50'
              : toast.variant === 'error'
              ? 'bg-red-900/95 border-red-400/50'
              : toast.variant === 'offline'
              ? 'bg-slate-900/95 border-amber-400/60'
              : 'bg-[#0A2E6E]/95 border-blue-400/50'
          }`}
        >
          <div className="flex items-start gap-2 min-w-0">
            <GripVertical className="w-3.5 h-3.5 text-white/50 shrink-0 mt-0.5" />
            {toast.variant === 'synced' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-300 shrink-0 mt-0.5" />
            ) : toast.variant === 'error' ? (
              <AlertCircle className="w-4 h-4 text-red-300 shrink-0 mt-0.5" />
            ) : toast.variant === 'offline' ? (
              <WifiOff className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
            ) : (
              <CloudUpload className="w-4 h-4 text-blue-300 shrink-0 mt-0.5" />
            )}
            <div className="min-w-0">
              <p className="font-bold leading-tight">{toast.title}</p>
              <p className="text-[11px] text-white/85 mt-0.5 leading-snug">{toast.detail}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={dismissToast}
            aria-label="Fechar aviso"
            title="Fechar aviso"
            className="p-1 rounded text-white/70 hover:text-white hover:bg-white/10 shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {showOfflineBar && (
        <div
          role="status"
          aria-live="polite"
          onPointerDown={handleDragPointerDown}
          title="Arraste para mover esta mensagem para qualquer parte do ecrã"
          className="rounded-xl border px-3 py-2.5 shadow-lg backdrop-blur-md transition-shadow cursor-grab active:cursor-grabbing touch-none"
          style={{
            backgroundColor: !isOnline
              ? 'rgba(15, 23, 42, 0.94)'
              : 'rgba(10, 46, 110, 0.94)',
            borderColor: !isOnline
              ? 'rgba(244, 180, 0, 0.5)'
              : 'rgba(96, 165, 250, 0.5)',
          }}
        >
          <div className="flex items-center justify-between gap-2 text-xs font-medium text-white">
            <div className="flex items-center gap-2 min-w-0">
              <GripVertical className="h-4 w-4 shrink-0 text-white/55" />
              {!isOnline ? (
                <>
                  <WifiOff className="h-4 w-4 shrink-0 text-amber-400" />
                  <span className="leading-snug">
                    Modo offline ativo ·{' '}
                    {pendingCount > 0
                      ? `${pendingCount} na fila de sincronização`
                      : `dados locais guardados${timeLabel ? ` (${timeLabel})` : ''}`}
                    .
                  </span>
                </>
              ) : (
                <>
                  <RefreshCw className="h-4 w-4 shrink-0 animate-spin text-blue-300" />
                  <span className="leading-snug tabular-nums">
                    {isWeakNetwork && pendingCount > 0
                      ? `Rede fraca · ${pendingCount} protegido(s) na fila`
                      : batchTotal > 0
                      ? `A guardar no Firebase: ${batchDone}/${batchTotal} · faltam ${pendingCount}`
                      : `A sincronizar ${pendingCount > 0 ? `${pendingCount} registo(s)` : 'dados'}...`}
                  </span>
                </>
              )}
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {position && (
                <button
                  type="button"
                  onClick={resetPosition}
                  aria-label="Repor posição original"
                  title="Repor posição original"
                  className="p-1 rounded text-white/65 hover:text-white hover:bg-white/10 transition-colors"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={() => setOfflineBarDismissed(true)}
                aria-label="Fechar mensagem offline"
                title="Fechar mensagem"
                className="p-1 rounded text-white/75 hover:text-white hover:bg-white/10 transition-colors"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {(pendingCount > 0 || batchTotal > 0 || syncState === 'syncing') && (
            <div className="mt-2 space-y-1">
              {isOnline && currentItemLabel && (
                <p className="text-[10px] text-blue-200/90 truncate pl-6">
                  {currentItemLabel}
                </p>
              )}
              <div className="w-full h-1.5 rounded-full bg-white/15 overflow-hidden">
                <div
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={batchTotal > 0 ? progressPercent : pendingCount === 0 ? 100 : 8}
                  className={`h-full rounded-full transition-[width] duration-300 ease-out ${
                    !isOnline || isWeakNetwork
                      ? 'bg-amber-400'
                      : pendingCount === 0 && batchTotal > 0
                      ? 'bg-emerald-400'
                      : 'bg-cyan-400'
                  }`}
                  style={{
                    width: `${
                      batchTotal > 0
                        ? Math.max(pendingCount === 0 ? 100 : 6, progressPercent)
                        : syncState === 'syncing'
                        ? 30
                        : 8
                    }%`,
                  }}
                />
              </div>
            </div>
          )}
        </div>
      )}
        </div>
      )}
    </>
  );
};
