import React, { useEffect, useRef, useState } from 'react';
import {
  Bell,
  CheckCheck,
  MessageSquare,
  Trash2,
  UserCheck,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  isNotificationSoundMuted,
  setNotificationSoundMuted,
} from '../lib/notificationSound';

export interface AppNotificationItem {
  id: string;
  type: 'message' | 'online';
  title: string;
  body: string;
  timestamp: number;
  read: boolean;
  peerUid?: string;
}

interface NotificationsBellProps {
  notifications: AppNotificationItem[];
  onMarkAllRead: () => void;
  onClearAll: () => void;
  onSelectNotification: (item: AppNotificationItem) => void;
}

function formatNotifTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString('pt-PT', {
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export const NotificationsBell: React.FC<NotificationsBellProps> = ({
  notifications,
  onMarkAllRead,
  onClearAll,
  onSelectNotification,
}) => {
  const [open, setOpen] = useState(false);
  const [muted, setMuted] = useState(() => isNotificationSoundMuted());
  const containerRef = useRef<HTMLDivElement>(null);

  const unreadCount = notifications.filter((n) => !n.read).length;

  useEffect(() => {
    const onOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, []);

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    setNotificationSoundMuted(next);
  };

  return (
    <div ref={containerRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => {
          const next = !open;
          setOpen(next);
          if (next && unreadCount > 0) {
            onMarkAllRead();
          }
        }}
        aria-label={`Notificações (${unreadCount} por ler)`}
        title="Notificações de mensagens e membros online"
        className="relative p-2 rounded-lg border border-[#DCE6F5] bg-white text-[#0A2E6E] hover:bg-[#F2F6FC] transition-colors"
      >
        <Bell className="w-4 h-4" />
        {unreadCount > 0 && (
          <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[10px] font-extrabold flex items-center justify-center border-2 border-white tabular-nums">
            {unreadCount > 9 ? '9+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Centro de Notificações"
          className="absolute right-0 top-full mt-2 w-80 sm:w-96 bg-white border border-[#DCE6F5] rounded-2xl shadow-xl z-50 overflow-hidden"
        >
          <div className="px-4 py-3 bg-[#F2F6FC] border-b border-[#DCE6F5] flex items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-extrabold text-[#0A2E6E]">
                Notificações da Família
              </h3>
              <p className="text-[11px] text-slate-600 mt-0.5">
                Novas mensagens e membros que ficam online
              </p>
            </div>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={toggleMute}
                title={muted ? 'Ativar som de notificações' : 'Silenciar som de notificações'}
                className="p-1.5 rounded-lg bg-white border border-[#DCE6F5] text-slate-700 hover:text-[#155EEF]"
              >
                {muted ? <VolumeX className="w-3.5 h-3.5 text-slate-400" /> : <Volume2 className="w-3.5 h-3.5 text-[#155EEF]" />}
              </button>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Fechar notificações"
                className="p-1 rounded-lg text-slate-500 hover:bg-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
            {notifications.length === 0 ? (
              <div className="p-6 text-center space-y-1.5">
                <Bell className="w-7 h-7 text-slate-300 mx-auto" />
                <p className="text-xs font-semibold text-slate-700">
                  Sem notificações recentes
                </p>
                <p className="text-[11px] text-slate-500">
                  Receberá um aviso sonoro sempre que chegar uma nova mensagem ou um familiar entrar na plataforma.
                </p>
              </div>
            ) : (
              notifications.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    onSelectNotification(item);
                    setOpen(false);
                  }}
                  className={`w-full text-left px-4 py-3 flex items-start gap-3 hover:bg-blue-50/70 transition-colors ${
                    !item.read ? 'bg-[#F2F6FC]/70' : 'bg-white'
                  }`}
                >
                  <div
                    className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${
                      item.type === 'message'
                        ? 'bg-[#DCEEFF] text-[#155EEF]'
                        : 'bg-emerald-50 text-emerald-700'
                    }`}
                  >
                    {item.type === 'message' ? (
                      <MessageSquare className="w-4 h-4" />
                    ) : (
                      <UserCheck className="w-4 h-4" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-bold text-[#0A2E6E] truncate">
                        {item.title}
                      </p>
                      <span className="text-[10px] text-slate-400 tabular-nums shrink-0">
                        {formatNotifTime(item.timestamp)}
                      </span>
                    </div>
                    <p className="text-xs text-slate-600 mt-0.5 line-clamp-2 break-words">
                      {item.body}
                    </p>
                  </div>
                </button>
              ))
            )}
          </div>

          {notifications.length > 0 && (
            <div className="px-4 py-2 bg-slate-50 border-t border-slate-100 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={onMarkAllRead}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#155EEF] hover:underline"
              >
                <CheckCheck className="w-3.5 h-3.5" />
                <span>Marcar todas lidas</span>
              </button>
              <button
                type="button"
                onClick={onClearAll}
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600 hover:text-red-600"
              >
                <Trash2 className="w-3 h-3" />
                <span>Limpar</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
