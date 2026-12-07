import React from 'react';
import { CheckCircle2, DownloadCloud, RefreshCw, WifiOff } from 'lucide-react';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { usePWAUpdate } from '../hooks/usePWAUpdate';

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
  const { isOnline, syncState, lastSyncedAt, syncNow } = useOnlineStatus();
  const { needRefresh, offlineReady, updating, applyUpdate } = usePWAUpdate();

  const showNetworkBanner = !isOnline || syncState !== 'idle' || offlineReady;

  if (!showNetworkBanner && !needRefresh) {
    return null;
  }

  const timeLabel = formatSyncTime(lastSyncedAt);

  return (
    <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm">
      {needRefresh && (
        <div
          role="alert"
          className="rounded-xl border border-[#F4B400] bg-[#0A2E6E] px-3.5 py-2.5 text-xs font-medium text-white shadow-xl backdrop-blur-md"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <DownloadCloud className="h-4 w-4 shrink-0 text-[#F4B400]" />
              <span>Nova versão da plataforma disponível.</span>
            </div>
            <button
              type="button"
              disabled={updating}
              onClick={() => void applyUpdate()}
              className="shrink-0 rounded-lg bg-[#F4B400] px-2.5 py-1 text-[11px] font-bold text-[#0A2E6E] hover:bg-amber-300 disabled:opacity-60"
            >
              {updating ? 'A atualizar...' : 'Atualizar agora'}
            </button>
          </div>
        </div>
      )}

      {showNetworkBanner && (
        <div
          role="status"
          aria-live="polite"
          className="rounded-xl border px-3.5 py-2.5 shadow-lg backdrop-blur-md transition-all"
          style={{
            backgroundColor: !isOnline
              ? 'rgba(15, 23, 42, 0.94)'
              : syncState === 'syncing'
                ? 'rgba(10, 46, 110, 0.94)'
                : 'rgba(6, 78, 59, 0.94)',
            borderColor: !isOnline
              ? 'rgba(244, 180, 0, 0.45)'
              : syncState === 'syncing'
                ? 'rgba(96, 165, 250, 0.45)'
                : 'rgba(52, 211, 153, 0.45)',
          }}
        >
          <div className="flex items-center justify-between gap-2.5 text-xs font-medium text-white">
            <div className="flex items-center gap-2.5 min-w-0">
              {!isOnline ? (
                <>
                  <WifiOff className="h-4 w-4 shrink-0 text-amber-400" />
                  <span>
                    Modo offline ativo — dados guardados localmente
                    {timeLabel ? ` (últ. sinc. ${timeLabel})` : ''}.
                  </span>
                </>
              ) : syncState === 'syncing' ? (
                <>
                  <RefreshCw className="h-4 w-4 shrink-0 animate-spin text-blue-300" />
                  <span>Ligação restabelecida — a sincronizar dados...</span>
                </>
              ) : offlineReady && syncState === 'idle' ? (
                <>
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-300" />
                  <span>Plataforma pronta para utilização offline.</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-300" />
                  <span>
                    Dados sincronizados com a nuvem
                    {timeLabel ? ` às ${timeLabel}` : ''}.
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
