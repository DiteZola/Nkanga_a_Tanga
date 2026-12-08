import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Cloud,
  CloudOff,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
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
    syncNow,
    clearCompleted,
  } = useSyncQueue();

  const [open, setOpen] = useState(false);
  const [syncingManual, setSyncingManual] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, []);

  const isWorking = syncState === 'syncing' || syncingManual;

  const handleManualSync = async () => {
    setSyncingManual(true);
    try {
      await syncNow();
    } finally {
      setSyncingManual(false);
    }
  };

  let buttonLabel = 'Sincronizado';
  let buttonClasses =
    'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100';

  if (!isOnline) {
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
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title="Estado da sincronização offline/online e fila de dados"
        className={`inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg border text-xs font-bold transition-colors whitespace-nowrap ${buttonClasses}`}
      >
        {!isOnline ? (
          <CloudOff className="w-3.5 h-3.5 text-amber-600 shrink-0" />
        ) : isWorking || pendingCount > 0 ? (
          <RefreshCw className="w-3.5 h-3.5 text-[#155EEF] animate-spin shrink-0" />
        ) : errorCount > 0 ? (
          <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
        ) : (
          <Cloud className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
        )}
        <span className="hidden sm:inline">{buttonLabel}</span>
        {pendingCount > 0 && (
          <span className="sm:hidden font-mono text-[11px]">{pendingCount}</span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Estado de Sincronização"
          className="absolute right-0 top-full mt-2 w-80 sm:w-96 bg-white border border-[#DCE6F5] rounded-2xl shadow-xl z-50 overflow-hidden"
        >
          <div className="px-4 py-3 bg-[#F2F6FC] border-b border-[#DCE6F5] flex items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-extrabold text-[#0A2E6E]">
                Sincronização e Fila Offline
              </h3>
              <p className="text-[11px] text-slate-600 mt-0.5">
                {isOnline
                  ? `Ligado à internet · Última sinc.: ${formatClock(lastSyncedAt)}`
                  : 'Sem internet · Dados guardados neste dispositivo'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="Fechar janela de sincronização"
              className="p-1 rounded-lg text-slate-500 hover:bg-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="p-3 border-b border-slate-100 flex items-center justify-between gap-2 bg-white">
            <div className="text-xs text-slate-700">
              {pendingCount > 0 ? (
                <span className="font-semibold text-amber-800">
                  {pendingCount}{' '}
                  {pendingCount === 1
                    ? 'operação pendente na fila'
                    : 'operações pendentes na fila'}
                </span>
              ) : (
                <span className="font-semibold text-emerald-700 inline-flex items-center gap-1">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Tudo sincronizado com a nuvem</span>
                </span>
              )}
            </div>

            <button
              type="button"
              disabled={!isOnline || isWorking}
              onClick={() => void handleManualSync()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#155EEF] text-white text-[11px] font-bold hover:bg-[#0A2E6E] disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`w-3 h-3 ${isWorking ? 'animate-spin' : ''}`} />
              <span>Sincronizar Agora</span>
            </button>
          </div>

          <div className="max-h-64 overflow-y-auto divide-y divide-slate-100">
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
                      ? 'Sincronizado'
                      : item.status === 'syncing'
                      ? 'A enviar...'
                      : item.status === 'error'
                      ? 'Erro'
                      : 'Na fila'}
                  </span>
                </div>
              ))
            )}
          </div>

          {items.some((i) => i.status === 'synced' || i.status === 'error') && (
            <div className="px-4 py-2 bg-slate-50 border-t border-slate-100 flex justify-end">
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
        </div>
      )}
    </div>
  );
};
