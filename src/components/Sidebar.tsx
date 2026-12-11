import React from 'react';
import {
  BookOpen,
  Calendar,
  FileText,
  GitBranch,
  Home,
  Landmark,
  Leaf,
  LogOut,
  MessageSquare,
  Settings,
  Sparkles,
  UserCircle2,
  Users,
  X,
} from 'lucide-react';
import { defaultEmblemImg } from '../lib/defaultAssets';
import { NavSection } from '../types/family';
import { FamilyImage } from './FamilyImage';

interface SidebarProps {
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  onSignOut: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  familyName: string;
  village: string;
  logoImageUrl?: string;
  isCoreFamilyMember?: boolean;
  hasPersonalDebts?: boolean;
}

const NAV_ITEMS: {
  id: NavSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}[] = [
  { id: 'inicio', label: 'Início', icon: Home },
  { id: 'perfil', label: 'Meu Perfil', icon: UserCircle2 },
  { id: 'redesocial', label: 'Rede Social', icon: Sparkles },
  { id: 'familia', label: 'Nossa Família', icon: GitBranch },
  { id: 'membros', label: 'Membros', icon: Users },
  { id: 'caixa', label: 'Caixa & Empresas', icon: Landmark },
  { id: 'eventos', label: 'Eventos', icon: Calendar },
  { id: 'historias', label: 'Histórias', icon: BookOpen },
  { id: 'receitas', label: 'Receitas Tradicionais', icon: Leaf },
  { id: 'documentos', label: 'Documentos', icon: FileText },
  { id: 'comunicacoes', label: 'Comunicações', icon: MessageSquare },
  { id: 'definicoes', label: 'Definições', icon: Settings },
];

export const Sidebar: React.FC<SidebarProps> = ({
  activeSection,
  onSelectSection,
  onSignOut,
  mobileOpen,
  onCloseMobile,
  familyName,
  village,
  logoImageUrl,
  isCoreFamilyMember = true,
  hasPersonalDebts = false,
}) => {
  const visibleItems = isCoreFamilyMember
    ? NAV_ITEMS
    : NAV_ITEMS.filter(
        (item) =>
          item.id !== 'membros' &&
          item.id !== 'caixa' &&
          item.id !== 'historias' &&
          item.id !== 'receitas' &&
          item.id !== 'documentos'
      );
  const navContent = (
    <div className="flex flex-col h-full bg-gradient-to-b from-[#0A2E6E] to-[#082252] text-white w-64 shrink-0 select-none border-r border-[#155EEF]/25">
      {/* Brand Lockup */}
      <div className="px-5 py-5 flex items-center justify-between border-b border-white/10">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-11 h-11 rounded-full bg-white border-2 border-[#F4B400] p-0.5 shrink-0 overflow-hidden">
            <FamilyImage
              src={logoImageUrl || defaultEmblemImg}
              fallbackSrc={defaultEmblemImg}
              alt={`Emblema Família ${familyName}`}
              className="w-full h-full object-contain rounded-full"
            />
          </div>
          <div className="min-w-0">
            <p className="font-display font-bold text-sm leading-tight truncate">
              Família {familyName}
            </p>
            <p className="text-xs text-[#F4B400] font-semibold truncate">{village}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Fechar menu"
          className="lg:hidden p-1.5 rounded-lg text-blue-200 hover:bg-white/10"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      {/* Navigation Links */}
      <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
        {visibleItems.map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelectSection(item.id);
                onCloseMobile();
              }}
              className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                active
                  ? 'bg-[#1B6CE8] text-white shadow-sm'
                  : 'text-blue-100 hover:bg-white/10 hover:text-white'
              }`}
            >
              <Icon
                className={`w-4 h-4 shrink-0 ${
                  active ? 'text-[#F4B400]' : 'text-blue-200'
                }`}
              />
              <span className="truncate">{item.label}</span>
            </button>
          );
        })}
      </nav>

      {/* Sign Out */}
      <div className="p-3 border-t border-white/10">
        <button
          type="button"
          onClick={onSignOut}
          className="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-lg text-sm font-medium text-blue-100 hover:bg-white/10 hover:text-white transition-colors whitespace-nowrap"
        >
          <LogOut className="w-4 h-4 shrink-0 text-[#F4B400]" />
          <span>Sair</span>
        </button>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:flex lg:flex-col h-screen sticky top-0">
        {navContent}
      </aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/50"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="relative z-10 flex h-full">{navContent}</div>
        </div>
      )}
    </>
  );
};
