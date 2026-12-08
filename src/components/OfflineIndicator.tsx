import React from 'react';
import {
  AlertCircle,
  CheckCircle2,
  CloudUpload,
  DownloadCloud,
  RefreshCw,
  WifiOff,
  X,
} from 'lucide-react';
import { usePWAUpdate } from '../hooks/usePWAUpdate';
import { useSyncQueue } from '../lib/offlineSyncQueue';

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

export const OfflineIndicator: React.FC = () => {
  const {
    isOnline,
    syncState,
    lastSyncedAt,
    pendingCount,
    toast,
    dismissToast,
    syncNow,
  } = useSyncQueue();
  const { needRefresh, updating, remoteVersion, applyUpdate } = usePWAUpdate();

  const showOfflineBar = !isOnline || pendingCount > 0 || syncState === 'syncing';

  if (!showOfflineBar && !needRefresh && !toast) {
    return null;
  }

  const timeLabel = formatSyncTime(lastSyncedAt);

  return (
    <div className="fixed bottom-4 right-4 z-[60] flex flex-col gap-2 max-w-sm">
      {needRefresh && (
        <div
          role="alert"
          className="rounded-xl border-2 border-[#F4B400] bg-[#0A2E6E] px-3.5 py-3 text-xs font-medium text-white shadow-2xl backdrop-blur-md"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-start gap-2 min-w-0">
              <DownloadCloud className="h-4 w-4 shrink-0 text-[#F4B400] mt-0.5" />
              <div className="min-w-0">
                <p className="font-bold text-white leading-tight">
                  Nova atualização disponível!
                </p>
                <p className="text-[11px] text-blue-100 mt-0.5 leading-snug">
                  Clique para carregar a versão mais recente da plataforma
                  {remoteVersion ? ` (${remoteVersion.slice(0, 16)})` : ''}.
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={updating}
              onClick={() => void applyUpdate()}
              className="shrink-0 rounded-lg bg-[#F4B400] px-2.5 py-1.5 text-[11px] font-bold text-[#0A2E6E] hover:bg-amber-300 disabled:opacity-60"
            >
              {updating ? 'A atualizar...' : 'Atualizar'}
            </button>
          </div>
        </div>
      )}

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`rounded-xl border px-3.5 py-2.5 shadow-xl backdrop-blur-md text-xs text-white flex items-start justify-between gap-2.5 ${
            toast.variant === 'synced'
              ? 'bg-emerald-900/95 border-emerald-400/50'
              : toast.variant === 'error'
              ? 'bg-red-900/95 border-red-400/50'
              : toast.variant === 'offline'
              ? 'bg-slate-900/95 border-amber-400/60'
              : 'bg-[#0A2E6E]/95 border-blue-400/50'
          }`}
        >
          <div className="flex items-start gap-2.5 min-w-0">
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
            className="p-0.5 rounded text-white/70 hover:text-white shrink-0"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {showOfflineBar && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-xl border px-3.5 py-2.5 shadow-lg backdrop-blur-md transition-all"
          style={{
            backgroundColor: !isOnline
              ? 'rgba(15, 23, 42, 0.94)'
              : 'rgba(10, 46, 110, 0.94)',
            borderColor: !isOnline
              ? 'rgba(244, 180, 0, 0.5)'
              : 'rgba(96, 165, 250, 0.5)',
          }}
        >
          <div className="flex items-center justify-between gap-2.5 text-xs font-medium text-white">
            <div className="flex items-center gap-2.5 min-w-0">
              {!isOnline ? (
                <>
                  <WifiOff className="h-4 w-4 shrink-0 text-amber-400" />
                  <span>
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
                  <span>
                    A sincronizar {pendingCount > 0 ? `${pendingCount} registo(s)` : 'dados'} com a nuvem...
                  </span>
                </>
              )}
            </div>

            {isOnline && syncState !== 'syncing' && (
              <button
                type="button"
                onClick={() => void syncNow()}
                title="Forçar sincronização agora"
                className="shrink-0 rounded-md bg-white/15 px-2 py-1 text-[11px] font-bold text-white hover:bg-white/25 transition-colors"
              >
                Sincronizar
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
