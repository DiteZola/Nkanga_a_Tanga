import React, { useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Calendar,
  FileText,
  Leaf,
  MessageSquare,
  Search,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { normalizeText } from '../lib/antiDuplication';
import {
  buildPrivacyViewer,
  isEventVisibleToViewer,
  isPostVisibleToViewer,
} from '../lib/privacyFilter';
import {
  FamilyCommunication,
  FamilyDocument,
  FamilyEvent,
  FamilyMember,
  FamilyStory,
  KinshipAssertion,
  MemberDirectoryEntry,
  MemberUploadedDocument,
  NavSection,
  SocialPost,
  TraditionalDisease,
  TraditionalRemedy,
  UserAccount,
} from '../types/family';

export interface GlobalSearchSelection {
  section: NavSection;
  memberId?: string;
  postId?: string;
}

interface HeaderGlobalSearchProps {
  members: FamilyMember[];
  directory: MemberDirectoryEntry[];
  posts: SocialPost[];
  events: FamilyEvent[];
  stories?: FamilyStory[];
  remedies?: TraditionalRemedy[];
  diseases?: TraditionalDisease[];
  documents: FamilyDocument[];
  memberDocuments?: MemberUploadedDocument[];
  kinshipAssertions?: KinshipAssertion[];
  communications: FamilyCommunication[];
  currentUser?: UserAccount | null;
  isCoreFamilyMember: boolean;
  onSelectResult: (target: GlobalSearchSelection) => void;
}

interface SearchResultItem {
  key: string;
  category:
    | 'Membro'
    | 'Parentesco'
    | 'Rede / Chat'
    | 'Publicação'
    | 'Evento'
    | 'História'
    | 'Receita Tradicional'
    | 'Documento'
    | 'Comunicação';
  title: string;
  subtitle: string;
  section: NavSection;
  memberId?: string;
  postId?: string;
  icon: React.ComponentType<{ className?: string }>;
}

export const HeaderGlobalSearch: React.FC<HeaderGlobalSearchProps> = ({
  members,
  directory,
  posts,
  events,
  stories = [],
  remedies = [],
  diseases = [],
  documents,
  memberDocuments = [],
  kinshipAssertions = [],
  communications,
  currentUser = null,
  isCoreFamilyMember,
  onSelectResult,
}) => {
  const [queryText, setQueryText] = useState('');
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const privacyViewer = useMemo(
    () => buildPrivacyViewer(currentUser, members),
    [currentUser, members]
  );

  const results = useMemo<SearchResultItem[]>(() => {
    const q = normalizeText(queryText);
    if (q.length < 2) return [];

    const items: SearchResultItem[] = [];

    if (isCoreFamilyMember) {
      for (const m of members) {
        const customHay = (m.customFields || [])
          .map((cf) => `${cf.label} ${cf.value}`)
          .join(' ');
        const hay = normalizeText(
          `${m.fullName} ${m.username || ''} ${m.familyName || ''} ${m.fatherFamilyName || ''} ${m.motherFamilyName || ''} ${m.memberCode} ${m.originVillage} ${m.provinceOrCity} ${m.country} ${m.branchName} ${m.occupation || ''} ${m.fatherName || ''} ${m.motherName || ''} ${(m.spouseNames || []).join(' ')} ${m.biography || ''} ${m.autobiography || ''} ${customHay}`
        );
        if (hay.includes(q)) {
          items.push({
            key: `mem_${m.id}`,
            category: 'Membro',
            title: m.fullName,
            subtitle: `${m.memberCode}${m.username ? ` · @${m.username}` : ''} · Fam. ${m.familyName || 'Ne Nkanga'} · ${m.originVillage} · ${m.provinceOrCity}`,
            section: 'membros',
            memberId: m.id,
            icon: Users,
          });
        }
        if (items.length >= 24) break;
      }

      for (const ka of kinshipAssertions) {
        const hay = normalizeText(
          `${ka.fromMemberName} ${ka.toMemberName} ${ka.relationLabel} ${ka.reverseRelationLabel || ''} ${ka.notes || ''}`
        );
        if (hay.includes(q)) {
          items.push({
            key: `kin_${ka.id}`,
            category: 'Parentesco',
            title: `${ka.fromMemberName} -> ${ka.toMemberName}`,
            subtitle: `${ka.relationLabel}${ka.notes ? ` · ${ka.notes}` : ''}`,
            section: 'membros',
            memberId: ka.fromMemberId,
            icon: Users,
          });
        }
      }
    }

    for (const d of directory) {
      const hay = normalizeText(
        `${d.displayName} ${d.username || ''} ${d.familyName || ''} ${d.village} ${d.provinceOrCity || ''} ${d.country || ''}`
      );
      if (hay.includes(q)) {
        // Avoid duplicating if already added as core member with exact name unless guest/non-core
        const dupMember = items.some(
          (it) => it.category === 'Membro' && normalizeText(it.title) === normalizeText(d.displayName)
        );
        if (!dupMember) {
          items.push({
            key: `dir_${d.uid}`,
            category: 'Rede / Chat',
            title: d.displayName,
            subtitle: `Conta ativa · ${d.provinceOrCity || d.village}${d.country ? `, ${d.country}` : ''}`,
            section: 'redesocial',
            icon: Users,
          });
        }
      }
    }

    for (const p of posts) {
      if (!isPostVisibleToViewer(p, privacyViewer)) continue;
      const hay = normalizeText(
        `${p.title || ''} ${p.content} ${p.authorName} ${p.authorLocation || ''} ${(p.mentionedNames || []).join(' ')}`
      );
      if (hay.includes(q)) {
        items.push({
          key: `post_${p.id}`,
          category: 'Publicação',
          title: p.title || `Publicação de ${p.authorName}`,
          subtitle: p.content.slice(0, 75),
          section: 'redesocial',
          postId: p.id,
          icon: Sparkles,
        });
      }
    }

    for (const ev of events) {
      if (!isEventVisibleToViewer(ev, privacyViewer)) continue;
      const hay = normalizeText(
        `${ev.title} ${ev.summary} ${ev.location} ${ev.eventType} ${ev.date}`
      );
      if (hay.includes(q)) {
        items.push({
          key: `ev_${ev.id}`,
          category: 'Evento',
          title: ev.title,
          subtitle: `${ev.date} · ${ev.location} · ${ev.eventType}`,
          section: 'eventos',
          icon: Calendar,
        });
      }
    }

    if (isCoreFamilyMember) {
      for (const st of stories) {
        const hay = normalizeText(
          `${st.title} ${st.category} ${st.eraOrDate} ${st.location || ''} ${st.village || ''} ${
            st.narrator || ''
          } ${st.body} ${(st.relatedMemberNames || []).join(' ')}`
        );
        if (hay.includes(q)) {
          items.push({
            key: `story_${st.id}`,
            category: 'História',
            title: st.title,
            subtitle: `${st.category} · ${st.eraOrDate}${st.village ? ` · Aldeia ${st.village}` : ''}`,
            section: 'historias',
            icon: BookOpen,
          });
        }
      }

      for (const rem of remedies) {
        const dis = diseases.find((d) => d.id === rem.diseaseId);
        const hay = normalizeText(
          `${rem.title} ${rem.diseaseName || dis?.name || ''} ${rem.ingredients} ${rem.preparation} ${rem.dosage} ${rem.notes || ''}`
        );
        if (hay.includes(q)) {
          items.push({
            key: `rem_${rem.id}`,
            category: 'Receita Tradicional',
            title: rem.title,
            subtitle: `${rem.diseaseName || dis?.name || 'Tratamento'} · ${rem.dosage.slice(0, 55)}`,
            section: 'receitas',
            icon: Leaf,
          });
        }
      }

      for (const docItem of documents) {
        const hay = normalizeText(
          `${docItem.title} ${docItem.category} ${docItem.referenceCode || ''} ${docItem.summary} ${docItem.authorName}`
        );
        if (hay.includes(q)) {
          items.push({
            key: `doc_${docItem.id}`,
            category: 'Documento',
            title: docItem.title,
            subtitle: `${docItem.category}${docItem.referenceCode ? ` · ${docItem.referenceCode}` : ''} · ${docItem.issueDate}`,
            section: 'documentos',
            icon: FileText,
          });
        }
      }
      for (const udoc of memberDocuments) {
        const hay = normalizeText(
          `${udoc.title} ${udoc.category} ${udoc.summary || ''} ${udoc.targetMemberName || ''} ${udoc.uploadedByName}`
        );
        if (hay.includes(q)) {
          items.push({
            key: `udoc_${udoc.id}`,
            category: 'Documento',
            title: udoc.title,
            subtitle: `${udoc.category} · ${udoc.targetMemberName || (udoc.scope === 'family' ? 'Família' : udoc.uploadedByName)} · ${udoc.docDate}`,
            section: 'documentos',
            icon: FileText,
          });
        }
      }
    }

    for (const comm of communications) {
      const hay = normalizeText(
        `${comm.title} ${comm.body} ${comm.channel} ${comm.authorName}`
      );
      if (hay.includes(q)) {
        items.push({
          key: `comm_${comm.id}`,
          category: 'Comunicação',
          title: comm.title,
          subtitle: `${comm.channel} · ${comm.body.slice(0, 65)}`,
          section: 'comunicacoes',
          icon: MessageSquare,
        });
      }
    }

    return items.slice(0, 14);
  }, [
    queryText,
    members,
    directory,
    posts,
    events,
    stories,
    remedies,
    diseases,
    documents,
    memberDocuments,
    kinshipAssertions,
    communications,
    privacyViewer,
    isCoreFamilyMember,
  ]);

  const handleChoose = (item: SearchResultItem) => {
    setOpen(false);
    setQueryText('');
    onSelectResult({
      section: item.section,
      ...(item.memberId ? { memberId: item.memberId } : {}),
      ...(item.postId ? { postId: item.postId } : {}),
    });
  };

  return (
    <div ref={containerRef} className="relative flex-1 max-w-md min-w-0">
      <div className="relative flex items-center">
        <Search className="w-4 h-4 text-slate-400 absolute left-3 pointer-events-none" />
        <input
          type="text"
          value={queryText}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 180)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setOpen(false);
            } else if (e.key === 'Enter' && results.length > 0) {
              e.preventDefault();
              handleChoose(results[0]);
            }
          }}
          onChange={(e) => {
            setQueryText(e.target.value);
            setOpen(true);
          }}
          placeholder="Pesquisar títulos, palavras-chave, membros, eventos..."
          aria-label="Pesquisa global na plataforma"
          className="w-full pl-9 pr-8 py-2 text-xs sm:text-sm bg-[#F2F6FC] border border-[#DCE6F5] rounded-xl text-slate-800 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#155EEF]/30 focus:border-[#155EEF]"
        />
        {queryText && (
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              setQueryText('');
            }}
            aria-label="Limpar pesquisa"
            className="absolute right-2.5 p-0.5 rounded text-slate-400 hover:text-slate-700"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {open && queryText.trim().length >= 2 && (
        <div className="absolute left-0 right-0 top-full mt-2 z-50 bg-white border border-[#DCE6F5] rounded-2xl shadow-xl overflow-hidden max-h-[70vh] overflow-y-auto">
          {results.length === 0 ? (
            <div className="p-4 text-xs text-slate-500 text-center">
              Nenhum resultado encontrado para "{queryText}".
            </div>
          ) : (
            <div className="divide-y divide-slate-100">
              {results.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleChoose(item);
                    }}
                    className="w-full text-left px-4 py-2.5 hover:bg-[#F2F6FC] transition-colors flex items-start gap-3"
                  >
                    <div className="w-7 h-7 rounded-lg bg-[#DCEEFF] text-[#155EEF] flex items-center justify-center shrink-0 mt-0.5">
                      <Icon className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-bold text-[#0A2E6E] truncate">
                          {item.title}
                        </p>
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 shrink-0">
                          {item.category}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 truncate mt-0.5">
                        {item.subtitle}
                      </p>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
