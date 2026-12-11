import React, { useState } from 'react';
import { Download, Share, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'header' | 'card';
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ variant = 'header' }) => {
  const { canInstall, isInstalled, isIOS, promptInstall } = usePWAInstall();
  const [showGuideModal, setShowGuideModal] = useState(false);

  if (isInstalled) return null;

  const isAndroid =
    typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent);

  const handleClick = async () => {
    if (canInstall) {
      const outcome = await promptInstall();
      if (outcome !== 'unavailable') {
        return;
      }
    }
    setShowGuideModal(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void handleClick()}
        className={
          variant === 'header'
            ? 'inline-flex items-center gap-1.5 rounded-lg border border-amber-300/70 bg-amber-400/20 px-2.5 sm:px-3 py-2 text-xs font-bold text-[#0A2E6E] transition hover:bg-amber-400/30 whitespace-nowrap shrink-0'
            : 'inline-flex items-center gap-2 rounded-xl border border-blue-200 bg-blue-50 px-4 py-2.5 text-sm font-semibold text-blue-900 transition hover:bg-blue-100 whitespace-nowrap'
        }
        title="Instalar aplicação no dispositivo para uso offline"
      >
        <Download className="h-4 w-4 shrink-0 text-[#0A2E6E]" />
        <span className="sm:hidden">Instalar</span>
        <span className="hidden sm:inline">Instalar App</span>
      </button>

      {showGuideModal && (
        <div className="fixed inset-0 z-[130] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-900 text-amber-400 shrink-0">
                  <Smartphone className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    {isIOS
                      ? 'Instalar no iPhone / iPad'
                      : isAndroid
                      ? 'Instalar no Telemóvel Android'
                      : 'Instalar Aplicação Offline'}
                  </h3>
                  <p className="text-xs text-slate-500">
                    Acesso rápido no ecrã principal com suporte offline
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuideModal(false)}
                className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                aria-label="Fechar instruções"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {isIOS ? (
              <ol className="mt-4 space-y-2.5 text-sm text-slate-700">
                <li className="flex items-center gap-2.5 rounded-xl bg-slate-50 p-3">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-900 text-xs font-bold text-white">
                    1
                  </span>
                  <span>
                    Abra esta página no <strong>Safari</strong> e toque no botão{' '}
                    <Share className="mx-1 inline h-4 w-4 text-blue-700" />{' '}
                    <strong>Partilhar</strong>.
                  </span>
                </li>
                <li className="flex items-center gap-2.5 rounded-xl bg-slate-50 p-3">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-900 text-xs font-bold text-white">
                    2
                  </span>
                  <span>
                    Selecione <strong>&ldquo;Adicionar ao Ecrã Principal&rdquo;</strong> e toque em{' '}
                    <strong>Adicionar</strong>.
                  </span>
                </li>
              </ol>
            ) : (
              <ol className="mt-4 space-y-2.5 text-sm text-slate-700">
                <li className="flex items-center gap-2.5 rounded-xl bg-slate-50 p-3">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-900 text-xs font-bold text-white">
                    1
                  </span>
                  <span>
                    No menu do navegador (<strong>⋮</strong> no canto superior ou inferior no Chrome / Edge / Samsung), abra as opções da página.
                  </span>
                </li>
                <li className="flex items-center gap-2.5 rounded-xl bg-slate-50 p-3">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-blue-900 text-xs font-bold text-white">
                    2
                  </span>
                  <span>
                    Toque em <strong>&ldquo;Instalar aplicação&rdquo;</strong> ou{' '}
                    <strong>&ldquo;Adicionar ao ecrã inicial&rdquo;</strong> para instalar no telemóvel.
                  </span>
                </li>
              </ol>
            )}

            <button
              type="button"
              onClick={() => setShowGuideModal(false)}
              className="mt-5 w-full rounded-xl bg-blue-900 py-2.5 text-sm font-semibold text-white hover:bg-blue-800"
            >
              Entendido
            </button>
          </div>
        </div>
      )}
    </>
  );
};
