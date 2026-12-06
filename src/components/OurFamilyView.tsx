import React, { useMemo } from 'react';
import { GitBranch, Globe, MapPin, Users } from 'lucide-react';
import { defaultTangaVistaImg } from '../lib/defaultAssets';
import { FamilyMember, FamilySettings, NavSection } from '../types/family';

interface OurFamilyViewProps {
  members: FamilyMember[];
  settings: FamilySettings;
  onNavigate: (section: NavSection) => void;
}

export const OurFamilyView: React.FC<OurFamilyViewProps> = ({
  members,
  settings,
  onNavigate,
}) => {
  const byCountry = useMemo(() => {
    const map = new Map<string, number>();
    for (const m of members) {
      map.set(m.country, (map.get(m.country) || 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [members]);

  const byBranch = useMemo(() => {
    const map = new Map<string, number>();
    for (const m of members) {
      map.set(m.branchName, (map.get(m.branchName) || 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [members]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-[#0A2E6E]">
            Nossa Família — Raízes e Presença Global
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Origem na Aldeia {settings.village}, Província do {settings.region}, {settings.country}.
          </p>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('membros')}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#155EEF] text-white text-xs font-semibold hover:bg-[#0A2E6E] whitespace-nowrap shrink-0"
        >
          <GitBranch className="w-4 h-4 text-amber-300" />
          <span>Abrir Árvore Genealógica</span>
        </button>
      </div>

      {/* Heritage Story Banner */}
      <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch">
        <div className="lg:col-span-5 min-h-[240px]">
          <img
            src={defaultTangaVistaImg}
            alt="Vista da Aldeia Tanga, Província do Zaire, Angola"
            referrerPolicy="no-referrer"
            className="w-full h-full object-cover"
          />
        </div>
        <div className="lg:col-span-7 p-6 sm:p-8 flex flex-col justify-center space-y-4">
          <h2 className="text-xl font-bold text-[#0A2E6E]">
            Raízes na Aldeia {settings.village} ({settings.region}, {settings.country})
          </h2>
          <p className="text-sm text-slate-600 leading-relaxed">
            A Família {settings.familyName} mantém vivos os laços entre os anciãos que preservam as terras e tradições na Aldeia {settings.village} e os filhos e netos que vivem noutras províncias de Angola ou na Diáspora.
          </p>
          <p className="text-sm font-medium italic text-[#155EEF]">
            “{settings.motto}”
          </p>
          <div className="pt-2 flex flex-wrap gap-6 text-xs text-slate-600">
            <div>
              <span className="block font-bold text-lg text-slate-900 tabular-nums">
                {members.filter((m) => m.residesInAngola).length}
              </span>
              <span>Familiares em Angola</span>
            </div>
            <div>
              <span className="block font-bold text-lg text-slate-900 tabular-nums">
                {members.filter((m) => !m.residesInAngola).length}
              </span>
              <span>Familiares na Diáspora</span>
            </div>
            <div>
              <span className="block font-bold text-lg text-slate-900 tabular-nums">
                {byBranch.length}
              </span>
              <span>Ramos Familiares</span>
            </div>
          </div>
        </div>
      </div>

      {/* Breakdown by Country & Branch */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2 text-[#0A2E6E]">
            <Globe className="w-5 h-5" />
            <h3 className="text-base font-bold">Presença em Angola e na Diáspora</h3>
          </div>
          <div className="divide-y divide-slate-100 text-sm">
            {byCountry.map(([countryName, count]) => (
              <div key={countryName} className="py-2.5 flex items-center justify-between">
                <span className="inline-flex items-center gap-2 text-slate-800 font-medium">
                  <MapPin className="w-3.5 h-3.5 text-[#155EEF]" />
                  {countryName}
                </span>
                <span className="font-mono font-semibold text-slate-900 tabular-nums">
                  {count} {count === 1 ? 'membro' : 'membros'}
                </span>
              </div>
            ))}
            {byCountry.length === 0 && (
              <p className="py-4 text-xs text-slate-500">Sem dados geográficos registados.</p>
            )}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center gap-2 text-[#0A2E6E]">
            <Users className="w-5 h-5" />
            <h3 className="text-base font-bold">Ramos da Família {settings.familyName}</h3>
          </div>
          <div className="divide-y divide-slate-100 text-sm">
            {byBranch.map(([branch, count]) => (
              <div key={branch} className="py-2.5 flex items-center justify-between">
                <span className="text-slate-800 font-medium">{branch}</span>
                <span className="font-mono font-semibold text-[#155EEF] tabular-nums">
                  {count} {count === 1 ? 'membro' : 'membros'}
                </span>
              </div>
            ))}
            {byBranch.length === 0 && (
              <p className="py-4 text-xs text-slate-500">Sem ramos familiares registados.</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
