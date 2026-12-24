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

type NavItemDef = {
  id: NavSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
};

const NAV_GROUPS: { title: string; items: NavItemDef[] }[] = [
  {
    title: 'Principal',
    items: [
      { id: 'inicio', label: 'Início', icon: Home },
      { id: 'perfil', label: 'Meu Perfil', icon: UserCircle2 },
      { id: 'redesocial', label: 'Rede Social', icon: Sparkles },
    ],
  },
  {
    title: 'Família & Memória',
    items: [
      { id: 'familia', label: 'Nossa Família', icon: GitBranch },
      { id: 'membros', label: 'Membros', icon: Users },
      { id: 'eventos', label: 'Eventos', icon: Calendar },
      { id: 'historias', label: 'Histórias', icon: BookOpen },
      { id: 'receitas', label: 'Receitas Tradicionais', icon: Leaf },
    ],
  },
  {
    title: 'Gestão & Apoio',
    items: [
      { id: 'caixa', label: 'Caixa & Empresas', icon: Landmark },
      { id: 'documentos', label: 'Documentos', icon: FileText },
      { id: 'comunicacoes', label: 'Comunicações', icon: MessageSquare },
      { id: 'definicoes', label: 'Definições', icon: Settings },
    ],
  },
];

const CORE_ONLY_SECTIONS = new Set<NavSection>([
  'membros',
  'caixa',
  'historias',
  'receitas',
  'documentos',
]);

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
  const visibleGroups = NAV_GROUPS.map((group) => ({
    ...group,
    items: isCoreFamilyMember
      ? group.items
      : group.items.filter((item) => !CORE_ONLY_SECTIONS.has(item.id)),
  })).filter((group) => group.items.length > 0);

  const navContent = (
    <div className="flex flex-col h-full bg-gradient-to-b from-[#0A2E6E] to-[#082252] text-white w-64 shrink-0 select-none border-r border-[#155EEF]/25">
      {/* Brand Lockup */}
      <div className="px-5 py-4 flex items-center justify-between border-b border-white/10">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-full bg-white border-2 border-[#F4B400] p-0.5 shrink-0 overflow-hidden">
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
            <p className="text-[11px] text-[#F4B400] font-semibold truncate">{village}</p>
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

      {/* Grouped Navigation Links */}
      <nav aria-label="Menu principal" className="flex-1 px-3 py-3 space-y-4 overflow-y-auto">
        {visibleGroups.map((group) => (
          <div key={group.title} className="space-y-0.5">
            <p className="px-3 pb-1 text-[10px] font-bold uppercase tracking-wider text-blue-300/75">
              {group.title}
            </p>
            {group.items.map((item) => {
              const Icon = item.icon;
              const active = activeSection === item.id;
              const showDebtDot = item.id === 'caixa' && hasPersonalDebts;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-current={active ? 'page' : undefined}
                  onClick={() => {
                    onSelectSection(item.id);
                    onCloseMobile();
                  }}
                  className={`relative w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-[13.5px] font-medium transition-colors whitespace-nowrap ${
                    active
                      ? 'bg-[#1B6CE8] text-white shadow-sm'
                      : 'text-blue-100/95 hover:bg-white/10 hover:text-white'
                  }`}
                >
                  {active && (
                    <span
                      aria-hidden="true"
                      className="absolute left-0 top-1.5 bottom-1.5 w-1 rounded-r-full bg-[#F4B400]"
                    />
                  )}
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon
                      className={`w-4 h-4 shrink-0 ${
                        active ? 'text-[#F4B400]' : 'text-blue-200'
                      }`}
                    />
                    <span className="truncate">{item.label}</span>
                  </span>
                  {showDebtDot && (
                    <span
                      title="Tem valores ou empréstimos pendentes na Caixa"
                      className="w-2 h-2 rounded-full bg-[#F4B400] ring-2 ring-[#F4B400]/30 shrink-0"
                    />
                  )}
                </button>
              );
            })}
          </div>
        ))}
      </nav>

      {/* Sign Out */}
      <div className="p-3 border-t border-white/10">
        <button
          type="button"
          onClick={onSignOut}
          className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-sm font-medium text-blue-100 hover:bg-white/10 hover:text-white transition-colors whitespace-nowrap"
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
