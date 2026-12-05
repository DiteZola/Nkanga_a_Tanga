import React from 'react';
import {
  ArrowRight,
  Building2,
  Calendar,
  FileLock2,
  FileText,
  Globe,
  Landmark,
  MessageSquare,
  Pencil,
  UserCheck,
  Users,
} from 'lucide-react';
import {
  Contribution,
  Expense,
  FamilyEnterprise,
  FamilyEvent,
  FamilyMember,
  FamilySettings,
  NavSection,
} from '../types/family';
import { FamilyImage } from './FamilyImage';
import { formatAOA } from '../lib/pdfGenerator';

interface DashboardHomeProps {
  settings: FamilySettings;
  members: FamilyMember[];
  contributions: Contribution[];
  expenses: Expense[];
  enterprises: FamilyEnterprise[];
  events: FamilyEvent[];
  canEditSettings: boolean;
  isCoreFamilyMember?: boolean;
  pendingApprovalsCount?: number;
  pendingFileRequestsCount?: number;
  onNavigate: (section: NavSection) => void;
}

export const DashboardHome: React.FC<DashboardHomeProps> = ({
  settings,
  members,
  contributions,
  expenses,
  enterprises,
  events,
  canEditSettings,
  isCoreFamilyMember = true,
  pendingApprovalsCount = 0,
  pendingFileRequestsCount = 0,
  onNavigate,
}) => {
  const angolaCount = members.filter((m) => m.residesInAngola).length;
  const diasporaCount = members.length - angolaCount;
  const confirmedIn = contributions
    .filter((c) => c.status === 'confirmed')
    .reduce((sum, c) => sum + c.amountAOA, 0);
  const totalOut = expenses
    .filter((e) => e.status === 'paid' || e.status === 'approved')
    .reduce((sum, e) => sum + e.amountAOA, 0);
  const treasuryBalance = confirmedIn - totalOut;
  const activeEnterprises = enterprises.filter((e) => e.status === 'active').length;

  return (
    <div className="space-y-6">
      {/* Pending Member Approval Alert for Admin & Elders */}
      {pendingApprovalsCount > 0 && (
        <div className="bg-[#FFF8E6] border border-[#F4B400]/50 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-lg bg-[#F4B400] text-[#0A2E6E] flex items-center justify-center shrink-0">
              <UserCheck className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[#0A2E6E]">
                {pendingApprovalsCount}{' '}
                {pendingApprovalsCount === 1
                  ? 'novo cadastro aguarda aprovação'
                  : 'novos cadastros aguardam aprovação'}
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">
                Como Administrador ou Mais Velho da Família, pode validar a linhagem e aprovar ou recusar o acesso.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('definicoes')}
            className="px-4 py-2 rounded-lg bg-[#0A2E6E] text-white text-xs font-bold hover:bg-[#155EEF] transition-colors whitespace-nowrap shrink-0"
          >
            Rever Cadastros Pendentes
          </button>
        </div>
      )}

      {/* Pending File Download Release Alert for Admin & Elders */}
      {pendingFileRequestsCount > 0 && (
        <div className="bg-[#DCEEFF]/70 border border-[#155EEF]/30 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-lg bg-[#155EEF] text-white flex items-center justify-center shrink-0">
              <FileLock2 className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[#0A2E6E]">
                {pendingFileRequestsCount}{' '}
                {pendingFileRequestsCount === 1
                  ? 'pedido de liberação de ficheiro protegido'
                  : 'pedidos de liberação de ficheiro protegido'}
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">
                Familiares solicitaram autorização (ex.: festa ou cerimónia) para descarregar o dossiê da família.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('documentos')}
            className="px-4 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-bold hover:bg-[#0A2E6E] transition-colors whitespace-nowrap shrink-0"
          >
            Gerir Liberações
          </button>
        </div>
      )}

      {/* Main Split: Hero Banner + Right Family Information Cards */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-stretch">
        {/* Left Hero Banner */}
        <div className="xl:col-span-8 relative rounded-2xl overflow-hidden border border-[#DCE6F5] bg-[#0A2E6E] min-h-[300px] flex items-center">
          <FamilyImage
            src={settings.heroImageUrl || '/src/assets/images/hero_nkanga_family_1796459162147.jpg'}
            alt={`Família ${settings.familyName} reunida na Aldeia ${settings.village}`}
            referrerPolicy="no-referrer"
            className="absolute inset-0 w-full h-full object-cover object-center"
          />
          <div className="absolute inset-0 bg-gradient-to-r from-[#0A2E6E]/95 via-[#0A2E6E]/75 to-[#155EEF]/20" />

          <div className="relative z-10 p-7 sm:p-10 max-w-xl">
            <h1 className="text-3xl sm:text-4xl font-extrabold text-white tracking-tight leading-tight text-balance">
              Família {settings.familyName}
              <br />
              Aldeia {settings.village}
            </h1>
            <p className="mt-3 text-base sm:text-lg italic font-medium text-blue-100 leading-relaxed">
              {settings.motto}
            </p>
            <div className="mt-6 flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={() => onNavigate('redesocial')}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#F4B400] text-[#0A2E6E] text-sm font-extrabold hover:bg-[#E0A300] transition-colors whitespace-nowrap"
              >
                <span>Abrir Rede Social</span>
                <ArrowRight className="w-4 h-4" />
              </button>
              {isCoreFamilyMember && (
                <button
                  type="button"
                  onClick={() => onNavigate('membros')}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-white/15 text-white border border-white/25 text-sm font-semibold hover:bg-white/25 transition-colors whitespace-nowrap"
                >
                  <span>Membros & Árvore</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Right Institutional Info & Mission */}
        <div className="xl:col-span-4 flex flex-col gap-5">
          <div className="bg-white border border-[#DCE6F5] rounded-2xl p-6 flex-1">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-base font-bold text-[#0A2E6E]">
                Informações da Família
              </h2>
              {canEditSettings && (
                <button
                  type="button"
                  onClick={() => onNavigate('definicoes')}
                  aria-label="Editar informações da família"
                  className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 hover:text-[#155EEF] transition-colors"
                >
                  <Pencil className="w-4 h-4" />
                </button>
              )}
            </div>
            <dl className="space-y-3 text-sm">
              <div className="flex items-center justify-between py-1.5 border-b border-slate-100">
                <dt className="text-slate-500">Nome da Família</dt>
                <dd className="font-semibold text-slate-900">{settings.familyName}</dd>
              </div>
              <div className="flex items-center justify-between py-1.5 border-b border-slate-100">
                <dt className="text-slate-500">Aldeia</dt>
                <dd className="font-semibold text-slate-900">{settings.village}</dd>
              </div>
              <div className="flex items-center justify-between py-1.5 border-b border-slate-100">
                <dt className="text-slate-500">Região</dt>
                <dd className="font-semibold text-slate-900">{settings.region}</dd>
              </div>
              <div className="flex items-center justify-between py-1.5">
                <dt className="text-slate-500">País</dt>
                <dd className="font-semibold text-slate-900">{settings.country}</dd>
              </div>
            </dl>
          </div>

          <div className="bg-white border border-[#DCE6F5] rounded-2xl p-6 relative overflow-hidden">
            <h2 className="text-base font-bold text-[#0A2E6E] mb-2">Nossa Missão</h2>
            <p className="text-sm text-slate-600 leading-relaxed">{settings.mission}</p>
            <div className="absolute inset-x-0 bottom-0 h-1.5 bg-gradient-to-r from-[#0A2E6E] via-[#F4B400] to-[#155EEF]" />
          </div>
        </div>
      </div>

      {/* Live Family KPI Summary Strip (Core Family Members Only) */}
      {isCoreFamilyMember && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="bg-white border border-[#DCE6F5] rounded-xl p-4">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Membros Registados</span>
              <Users className="w-4 h-4 text-[#155EEF]" />
            </div>
            <p className="mt-2 text-2xl font-bold text-[#0A2E6E] tabular-nums">
              {members.length}
            </p>
            <p className="mt-1 text-xs text-slate-500 tabular-nums">
              {angolaCount} em Angola · {diasporaCount} na Diáspora
            </p>
          </div>

          <div className="bg-white border border-[#DCE6F5] rounded-xl p-4">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Presença Global</span>
              <Globe className="w-4 h-4 text-emerald-600" />
            </div>
            <p className="mt-2 text-2xl font-bold text-[#0A2E6E] tabular-nums">
              {new Set(members.map((m) => m.country)).size} Países
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Angola & Comunidade Exterior
            </p>
          </div>

          <div className="bg-white border border-[#DCE6F5] rounded-xl p-4">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Saldo Caixa Familiar</span>
              <Landmark className="w-4 h-4 text-[#F4B400]" />
            </div>
            <p className="mt-2 text-2xl font-bold text-[#0A2E6E] tabular-nums">
              {formatAOA(treasuryBalance)}
            </p>
            <p className="mt-1 text-xs text-slate-500 tabular-nums">
              Entradas: {formatAOA(confirmedIn)}
            </p>
          </div>

          <div className="bg-white border border-[#DCE6F5] rounded-xl p-4">
            <div className="flex items-center justify-between text-xs font-medium text-slate-500">
              <span>Empresas & Eventos</span>
              <Building2 className="w-4 h-4 text-[#155EEF]" />
            </div>
            <p className="mt-2 text-2xl font-bold text-[#0A2E6E] tabular-nums">
              {activeEnterprises} Empresas
            </p>
            <p className="mt-1 text-xs text-slate-500 tabular-nums">
              {events.length} registos históricos e eventos
            </p>
          </div>
        </div>
      )}

      {/* 4 Core Domain Navigation Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <button
          type="button"
          onClick={() => onNavigate(isCoreFamilyMember ? 'membros' : 'familia')}
          className="text-left bg-white border border-[#DCE6F5] hover:border-[#155EEF]/50 rounded-xl p-5 transition-colors group"
        >
          <div className="w-10 h-10 rounded-lg bg-[#DCEEFF] text-[#0A2E6E] flex items-center justify-center mb-3">
            <Users className="w-5 h-5" />
          </div>
          <h3 className="font-bold text-[#0A2E6E] group-hover:text-[#155EEF] transition-colors">
            Nossa Família
          </h3>
          <p className="text-xs text-slate-500 mt-1 leading-relaxed">
            {isCoreFamilyMember
              ? 'Cadastro único anti-duplicidade, membros em Angola e no exterior, e árvore genealógica.'
              : 'Conheça a história, os valores e as raízes da Família Ne Nkanga na Aldeia Tanga.'}
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('redesocial')}
          className="text-left bg-white border border-[#DCE6F5] hover:border-[#155EEF]/50 rounded-xl p-5 transition-colors group"
        >
          <div className="w-10 h-10 rounded-lg bg-[#FFF8E6] text-[#0A2E6E] flex items-center justify-center mb-3">
            <MessageSquare className="w-5 h-5 text-[#F4B400]" />
          </div>
          <h3 className="font-bold text-[#0A2E6E] group-hover:text-[#155EEF] transition-colors">
            Rede Social & Conversas
          </h3>
          <p className="text-xs text-slate-500 mt-1 leading-relaxed">
            Publicações com fotos até 15 MB, reações, comentários e chat direto entre membros online.
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('eventos')}
          className="text-left bg-white border border-[#DCE6F5] hover:border-emerald-600/40 rounded-xl p-5 transition-colors group"
        >
          <div className="w-10 h-10 rounded-lg bg-emerald-50 text-emerald-700 flex items-center justify-center mb-3">
            <Calendar className="w-5 h-5" />
          </div>
          <h3 className="font-bold text-[#0A2E6E] group-hover:text-emerald-700 transition-colors">
            Nossos Eventos
          </h3>
          <p className="text-xs text-slate-500 mt-1 leading-relaxed">
            Acompanhe o histórico familiar, assembleias em Tanga e encontros da diáspora.
          </p>
        </button>

        <button
          type="button"
          onClick={() => onNavigate(isCoreFamilyMember ? 'documentos' : 'comunicacoes')}
          className="text-left bg-white border border-[#DCE6F5] hover:border-[#155EEF]/50 rounded-xl p-5 transition-colors group"
        >
          <div className="w-10 h-10 rounded-lg bg-indigo-50 text-[#155EEF] flex items-center justify-center mb-3">
            <FileText className="w-5 h-5" />
          </div>
          <h3 className="font-bold text-[#0A2E6E] group-hover:text-[#155EEF] transition-colors">
            {isCoreFamilyMember ? 'Nossos Documentos' : 'Comunicações'}
          </h3>
          <p className="text-xs text-slate-500 mt-1 leading-relaxed">
            {isCoreFamilyMember
              ? 'Ficheiros protegidos da família com pedido de liberação para festas e relatórios PDF.'
              : 'Leia os avisos e comunicados oficiais enviados pela liderança da família.'}
          </p>
        </button>
      </div>
    </div>
  );
};
