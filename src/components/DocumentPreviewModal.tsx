import React, { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Calendar,
  Camera,
  CheckCircle2,
  Download,
  Edit3,
  Eye,
  FileText,
  Loader2,
  MessageCircle,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { normalizeText } from '../lib/antiDuplication';
import { AuditActor, recordAuditLog } from '../lib/auditLogger';
import { formatChronologicalSlicesText } from '../lib/chronology';
import {
  compareDateAsc,
  fetchEventCommentsMap,
  fetchPostCommentsMap,
  formatAOA,
  formatCommentDateLabel,
  generateEventReportPDF,
  generateHistoryEventsPDF,
  generateMemberLineagePDF,
  generateMembersPDF,
  generateOfficialElderDossierPDF,
  generateSingleStoryPDF,
  generateTraditionalRemediesPDF,
  generateTreasuryPDF,
  getPostSortDate,
} from '../lib/pdfGenerator';
import { deduplicateFamilyMembers } from '../lib/familyIntelligence';
import {
  formatGenderLabel,
  formatVitalBadgeShort,
  getDirectFamilyRelations,
} from '../lib/lineage';
import { calculateLoanMetrics } from '../lib/loanInterest';
import {
  buildExpenseSummaryBreakdown,
  compareTreasuryRecordsAscByEvent,
} from '../lib/treasuryUtils';
import {
  isEventEligibleForFamilyDossier,
  isPostEligibleForFamilyDossier,
} from '../lib/privacyFilter';
import { claimUniquePhotos, deduplicatePhotos } from '../lib/pdfPhotoUtils';
import {
  EditablePreviewComment,
  EditablePreviewEntry,
  EditablePreviewPhoto,
  EditablePreviewRow,
  PdfCuratedDraft,
  PdfPreviewSourcePayload,
} from '../lib/pdfPreviewTypes';
import { FamilyImage } from './FamilyImage';
import { TreasuryComparisonWaveCard } from './TreasuryWaveCharts';

interface DocumentPreviewModalProps {
  payload: PdfPreviewSourcePayload | null;
  actor?: AuditActor | null;
  onClose: () => void;
}

const VARIANT_LABELS: Record<
  PdfCuratedDraft['kind'],
  { badge: string; headerBg: string; accentText: string }
> = {
  members: {
    badge: 'DIRETÓRIO GENEALÓGICO',
    headerBg: 'bg-[#0A2E6E]',
    accentText: 'text-[#F4B400]',
  },
  member: {
    badge: 'FICHA BIOGRÁFICA PESSOAL',
    headerBg: 'bg-[#0F3A80]',
    accentText: 'text-[#F4B400]',
  },
  treasury: {
    badge: 'TESOURARIA & CAIXA',
    headerBg: 'bg-[#0C4A3E]',
    accentText: 'text-[#F4B400]',
  },
  history: {
    badge: 'DOSSIÊ HISTÓRICO COMPLETO',
    headerBg: 'bg-slate-800',
    accentText: 'text-amber-400',
  },
  dossier: {
    badge: 'DOCUMENTO OFICIAL (MÁX. 2 FOTOS/PUB.)',
    headerBg: 'bg-[#0A2456]',
    accentText: 'text-[#F4B400]',
  },
  event: {
    badge: 'RELATÓRIO DE EVENTO',
    headerBg: 'bg-[#155EEF]',
    accentText: 'text-[#F4B400]',
  },
  story: {
    badge: 'CRÓNICA & HISTÓRIA ORAL',
    headerBg: 'bg-purple-900',
    accentText: 'text-[#F4B400]',
  },
  remedies: {
    badge: 'MEDICINA TRADICIONAL',
    headerBg: 'bg-emerald-900',
    accentText: 'text-[#F4B400]',
  },
};

function buildInitialDraft(
  payload: PdfPreviewSourcePayload,
  eventCommentsMap: Record<string, Array<{ id: string; authorName: string; text: string; createdAt?: unknown }>>,
  postCommentsMap: Record<string, Array<{ id: string; authorName: string; text: string; createdAt?: unknown }>>
): PdfCuratedDraft {
  const { settings } = payload;

  if (payload.kind === 'members') {
    const list = deduplicateFamilyMembers(payload.members || []);
    const filterLabel = payload.filterLabel || 'Todos os Membros';
    return {
      kind: 'members',
      documentTitle: 'Registo Oficial de Membros por Geração & Relações',
      documentSubtitle: `Filtro aplicado: ${filterLabel} · Total de membros listados: ${list.length}`,
      rows: list.map((m) => {
        const rels = getDirectFamilyRelations(m, list);
        return {
          id: m.id,
          title: m.fullName,
          subtitle: `${m.memberCode} · ${formatGenderLabel(m.gender)} · ${formatVitalBadgeShort(m.vitalStatus, m.gender)} · ${m.generation}ª Geração · ${m.originVillage}`,
          meta: `${m.country} · ${m.provinceOrCity}`,
          note: `${m.branchName} | ${rels.compactBlockText.replace(/\n/g, ' · ')}`,
        };
      }),
      photos: [],
    };
  }

  if (payload.kind === 'treasury') {
    const mode = payload.treasuryReportMode || 'detailed';
    const memberRows = [...(payload.treasuryMemberRows || [])]
      .filter((mr) => mr.contributionCount > 0)
      .sort((a, b) =>
        a.displayName.localeCompare(b.displayName, 'pt', { sensitivity: 'base' })
      );

    if (mode === 'summary') {
      const expenses = payload.expenses || [];
      const loans = payload.loans || [];
      const expBreakdown = buildExpenseSummaryBreakdown(expenses);
      const defaultRate = payload.settings.defaultLoanInterestRate || 0;
      const defaultPeriod = payload.settings.defaultLoanInterestPeriod || 'monthly';
      const sortedLoans = [...loans].sort((a, b) =>
        compareTreasuryRecordsAscByEvent(
          { date: a.date, eventTitle: a.eventTitle, createdAt: a.createdAt, label: a.partyName },
          { date: b.date, eventTitle: b.eventTitle, createdAt: b.createdAt, label: b.partyName }
        )
      );

      const rows: EditablePreviewRow[] = [
        ...memberRows.map((mr) => ({
          id: `summary:${mr.memberKey}`,
          title: mr.displayName,
          subtitle:
            mr.totalMeetings > 0
              ? `${mr.contributionCount} contrib. · ${mr.meetingsAttended}/${mr.totalMeetings} reuniões (${mr.attendancePct}%)`
              : `${mr.contributionCount} contrib. · Sem reuniões registadas`,
          meta: formatAOA(mr.totalContributedAOA),
          note: mr.lastContributionDate ? `Última: ${mr.lastContributionDate}` : 'Ordem alfabética',
        })),
        ...expBreakdown.byCategory.map((cat) => ({
          id: `summary_exp:${cat.category}`,
          title: `Despesa: ${cat.category}`,
          subtitle: `${cat.count} registo(s) nesta categoria`,
          meta: formatAOA(cat.totalAOA),
          note: 'Resumo de Despesas',
        })),
        ...sortedLoans.map((l) => {
          const metrics = calculateLoanMetrics(l, defaultRate, defaultPeriod);
          const statusLabel =
            l.status === 'settled'
              ? 'Liquidado'
              : l.status === 'partially_paid'
              ? 'Parcial'
              : 'Em Aberto';
          return {
            id: `summary_loan:${l.id}`,
            title: `${l.loanType === 'emprestimo_concedido' ? 'Empréstimo' : 'Dívida'}: ${l.partyName}`,
            subtitle: `Principal: ${formatAOA(l.principalAOA)} · Pago: ${formatAOA(l.paidAmountAOA)} · Juros: ${formatAOA(metrics.accumulatedInterestAOA)}`,
            meta: `${l.date || '—'} · Saldo: ${formatAOA(metrics.remainingWithInterestAOA)}`,
            note: `Resumo de Empréstimos / Dívidas (${statusLabel})`,
          };
        }),
      ];
      return {
        kind: 'treasury',
        documentTitle: 'Relatório Resumo da Caixa da Família',
        documentSubtitle:
          'Resumo Alfabético (Apenas Contribuintes), Despesas & Empréstimos / Dívidas',
        rows,
        photos: [],
      };
    }

    const contributions = payload.contributions || [];
    const expenses = payload.expenses || [];
    const loans = payload.loans || [];
    const enterprises = payload.enterprises || [];
    const rows: EditablePreviewRow[] = [
      ...[...contributions]
        .sort((a, b) =>
          compareTreasuryRecordsAscByEvent(
            { date: a.date, eventTitle: a.eventTitle, createdAt: a.createdAt, label: a.memberName },
            { date: b.date, eventTitle: b.eventTitle, createdAt: b.createdAt, label: b.memberName }
          )
        )
        .map((c) => ({
          id: `contrib:${c.id}`,
          title: c.eventTitle
            ? `${c.memberName} (${c.category}) · Evento: ${c.eventTitle}`
            : `${c.memberName} (${c.category})`,
          subtitle: c.fundOrigin || c.category,
          meta: `${c.date} · +${formatAOA(c.amountAOA)} · ${c.status === 'confirmed' ? 'Confirmado' : 'Pendente'}`,
          note: 'Contribuição (Mais Antigo → Mais Novo)',
        })),
      ...[...expenses]
        .sort((a, b) =>
          compareTreasuryRecordsAscByEvent(
            { date: a.date, eventTitle: a.eventTitle, createdAt: a.createdAt, label: a.title },
            { date: b.date, eventTitle: b.eventTitle, createdAt: b.createdAt, label: b.title }
          )
        )
        .map((e) => ({
          id: `expense:${e.id}`,
          title: e.eventTitle ? `${e.title} · Evento: ${e.eventTitle}` : e.title,
          subtitle: `${e.beneficiary} (${e.category})`,
          meta: `${e.date} · -${formatAOA(e.amountAOA)} · ${e.status}`,
          note: 'Despesa (Mais Antigo → Mais Novo)',
        })),
      ...[...loans]
        .sort((a, b) =>
          compareTreasuryRecordsAscByEvent(
            { date: a.date, eventTitle: a.eventTitle, createdAt: a.createdAt, label: a.partyName },
            { date: b.date, eventTitle: b.eventTitle, createdAt: b.createdAt, label: b.partyName }
          )
        )
        .map((l) => ({
          id: `loan:${l.id}`,
          title: l.eventTitle
            ? `${l.partyName} (${l.loanType === 'emprestimo_concedido' ? 'Empréstimo' : 'Dívida'}) · Evento: ${l.eventTitle}`
            : `${l.partyName} (${l.loanType === 'emprestimo_concedido' ? 'Empréstimo' : 'Dívida'})`,
          subtitle: l.fundOrigin || 'Caixa Familiar',
          meta: `${l.date} · ${formatAOA(l.principalAOA)}`,
          note: 'Empréstimo / Dívida',
        })),
      ...enterprises.map((ent) => ({
        id: `ent:${ent.id}`,
        title: ent.name,
        subtitle: `${ent.sector} · ${ent.location}`,
        meta: `${formatAOA(ent.annualContributionAOA)} / ano`,
        note: 'Empresa',
      })),
    ];

    return {
      kind: 'treasury',
      documentTitle: 'Relatório Detalhado da Caixa da Família',
      documentSubtitle:
        'Contribuições (Angola & Diáspora), Origens de Valores, Gastos, Empréstimos, Juros & Empresas',
      rows,
      photos: [],
    };
  }

  if (payload.kind === 'remedies') {
    const sortedRemedies = [...(payload.remedies || [])].sort((a, b) => {
      const byDisease = (a.diseaseName || '').localeCompare(b.diseaseName || '', 'pt');
      if (byDisease !== 0) return byDisease;
      return (a.title || '').localeCompare(b.title || '', 'pt');
    });
    const seenRemedyPhotoKeys = new Set<string>();
    const entries: EditablePreviewEntry[] = sortedRemedies.map((r) => ({
      id: `remedy:${r.id}`,
      kind: 'remedy',
      title: r.title,
      date: r.diseaseName,
      subtitle: r.originOrSource || r.authorName,
      body: [
        `Ingredientes & Plantas:\n${r.ingredients}`,
        `Modo de Preparação:\n${r.preparation}`,
        `Dosagem & Administração:\n${r.dosage}`,
        r.notes?.trim() ? `Notas & Cuidados:\n${r.notes.trim()}` : null,
      ]
        .filter(Boolean)
        .join('\n\n'),
      comments: [],
      photos: r.photoUrl
        ? claimUniquePhotos(
            [
              {
                id: `rem_ph_${r.id}`,
                url: r.photoUrl,
                caption: `${r.title} — ${r.diseaseName}`,
                sourceLabel: r.diseaseName,
              },
            ],
            seenRemedyPhotoKeys
          )
        : [],
    }));
    return {
      kind: 'remedies',
      documentTitle: 'Caderno Oficial de Receitas & Medicina Tradicional',
      documentSubtitle: `Saberes Ancestrais da Família ${settings.familyName} — Aldeia ${settings.village}`,
      entries,
      photos: [],
    };
  }

  if (payload.kind === 'story' && payload.story) {
    const s = payload.story;
    return {
      kind: 'story',
      documentTitle: s.title,
      documentSubtitle: `${s.category} · Época/Data: ${s.eraOrDate} · ${s.village || s.location || settings.village}`,
      narrativeText: formatChronologicalSlicesText(s.body || '', s.eraOrDate),
      photos: deduplicatePhotos(
        (s.photos || []).map((ph, idx) => ({
          id: `story_ph_${idx}`,
          url: ph.url,
          caption: ph.caption || s.title,
          sourceLabel: s.title,
          date: s.eraOrDate,
        }))
      ),
    };
  }

  if (payload.kind === 'event' && payload.event) {
    const ev = payload.event;
    const attendances = payload.attendances || [];
    const evContribs = payload.contributions || [];
    const evExpenses = payload.expenses || [];
    const comments: EditablePreviewComment[] = (eventCommentsMap[ev.id] || []).map((c) => ({
      id: c.id,
      authorName: c.authorName,
      dateLabel: formatCommentDateLabel(c.createdAt),
      text: c.text,
    }));
    const rows: EditablePreviewRow[] = [
      ...attendances.map((a) => ({
        id: `att:${a.id}`,
        title: a.fullName,
        subtitle: a.familyName || settings.familyName,
        meta: a.village ? `Aldeia ${a.village}` : 'Presença',
        note: a.notes || '',
      })),
      ...evContribs.map((c) => ({
        id: `contrib:${c.id}`,
        title: `${c.memberName} (${c.category})`,
        subtitle: c.fundOrigin || 'Evento',
        meta: `${c.date} · +${formatAOA(c.amountAOA)}`,
        note: 'Receita do Evento',
      })),
      ...evExpenses.map((e) => ({
        id: `expense:${e.id}`,
        title: e.title,
        subtitle: e.beneficiary,
        meta: `${e.date} · -${formatAOA(e.amountAOA)}`,
        note: 'Despesa do Evento',
      })),
    ];
    const photos: EditablePreviewPhoto[] = deduplicatePhotos(
      (ev.imageUrls || []).map((url, idx) => ({
        id: `ev_ph_${idx}`,
        url,
        caption: ev.photoCaptions?.[idx] || `Fotografia ${idx + 1} · ${ev.title}`,
        sourceLabel: ev.title,
        date: ev.date,
      }))
    );

    return {
      kind: 'event',
      documentTitle: 'Relatório Oficial do Evento & Lista de Presenças',
      documentSubtitle: `${ev.title} · ${ev.date} · ${ev.location}`,
      narrativeText: formatChronologicalSlicesText(ev.summary || '', ev.date),
      rows,
      comments,
      photos,
    };
  }

  if (payload.kind === 'member' && payload.member) {
    const member = payload.member;
    const normMemberName = normalizeText(member.fullName);
    const normCode = normalizeText(member.memberCode);

    const memberStories = [...(payload.stories || [])]
      .filter((s) => {
        const idMatch = (s.relatedMemberIds || []).includes(member.id);
        const nameMatch = (s.relatedMemberNames || []).some(
          (n) => normalizeText(n) === normMemberName
        );
        const textHay = normalizeText(`${s.title} ${s.body} ${s.narrator || ''}`);
        const bodyMatch =
          normMemberName.length >= 4 &&
          (textHay.includes(`@${normMemberName}`) || textHay.includes(normMemberName));
        return idMatch || nameMatch || bodyMatch;
      })
      .sort((a, b) => compareDateAsc(a.eraOrDate, b.eraOrDate));

    const personalDocs = [...(payload.memberDocuments || [])]
      .filter(
        (d) =>
          d.targetMemberId === member.id ||
          (member.linkedUid && d.uploadedByUid === member.linkedUid && d.scope === 'self') ||
          (normMemberName.length >= 4 &&
            normalizeText(`${d.title} ${d.summary || ''}`).includes(`@${normMemberName}`))
      )
      .sort((a, b) => compareDateAsc(a.docDate, b.docDate));

    const matchedEventIds = new Set<string>();
    for (const att of payload.attendances || []) {
      if (
        att.memberId === member.id ||
        (member.linkedUid && att.uid === member.linkedUid) ||
        normalizeText(att.fullName) === normMemberName
      ) {
        matchedEventIds.add(att.eventId);
      }
    }

    const matchedEvents = [...(payload.events || [])]
      .filter((ev) => {
        const textHay = normalizeText(`${ev.title} ${ev.summary}`);
        return (
          matchedEventIds.has(ev.id) ||
          (ev.relatedMemberIds || []).includes(member.id) ||
          (ev.mentionedMemberIds || []).includes(member.id) ||
          (ev.visibleToMemberIds || []).includes(member.id) ||
          (member.linkedUid &&
            (ev.createdBy === member.linkedUid ||
              (ev.mentionedUids || []).includes(member.linkedUid) ||
              (ev.visibleToUids || []).includes(member.linkedUid))) ||
          (ev.mentionedNames || []).some((n) => normalizeText(n) === normMemberName) ||
          (ev.relatedMemberNames || []).some((n) => normalizeText(n) === normMemberName) ||
          (normMemberName.length >= 4 && textHay.includes(normMemberName)) ||
          (normCode.length >= 4 && textHay.includes(normCode))
        );
      })
      .sort((a, b) => compareDateAsc(a.date, b.date));

    const taggedPosts = [...(payload.posts || [])]
      .filter(
        (p) =>
          (p.relatedMemberIds || []).includes(member.id) ||
          (p.mentionedMemberIds || []).includes(member.id) ||
          (p.visibleToMemberIds || []).includes(member.id) ||
          (member.linkedUid &&
            (p.authorUid === member.linkedUid ||
              (p.mentionedUids || []).includes(member.linkedUid) ||
              (p.visibleToUids || []).includes(member.linkedUid))) ||
          (p.mentionedNames || []).some((n) => normalizeText(n) === normMemberName) ||
          (p.relatedMemberNames || []).some((n) => normalizeText(n) === normMemberName) ||
          (normMemberName.length >= 4 &&
            normalizeText(`${p.title || ''} ${p.content}`).includes(`@${normMemberName}`))
      )
      .sort((a, b) => compareDateAsc(getPostSortDate(a), getPostSortDate(b)));

    const seenMemberPhotoKeys = new Set<string>();
    const entries: EditablePreviewEntry[] = [
      ...matchedEvents.map((ev) => ({
        id: `event:${ev.id}`,
        kind: 'event' as const,
        title: ev.title,
        date: ev.date,
        subtitle: `${ev.eventType} · ${ev.location}${ev.visibility === 'private_mentions' ? ' · Privado' : ''}`,
        body: formatChronologicalSlicesText(ev.summary || '', ev.date),
        comments: (eventCommentsMap[ev.id] || []).map((c) => ({
          id: c.id,
          authorName: c.authorName,
          dateLabel: formatCommentDateLabel(c.createdAt),
          text: c.text,
        })),
        photos:
          (ev.approvedForOfficialDoc !== false || ev.visibility === 'private_mentions') &&
          ev.imageUrls?.length
            ? claimUniquePhotos(
                ev.imageUrls.map((url, idx) => ({
                  id: `m_ev_${ev.id}_${idx}`,
                  url,
                  caption: ev.photoCaptions?.[idx]?.trim() || ev.title,
                  sourceLabel: ev.title,
                  date: ev.date,
                })),
                seenMemberPhotoKeys
              )
            : [],
      })),
      ...memberStories.map((s) => ({
        id: `story:${s.id}`,
        kind: 'story' as const,
        title: s.title,
        date: s.eraOrDate,
        subtitle: `${s.category}${s.narrator ? ` · Narr.: ${s.narrator}` : ''}`,
        body: formatChronologicalSlicesText(s.body || '', s.eraOrDate),
        comments: [],
        photos:
          s.approvedForOfficialDoc !== false
            ? claimUniquePhotos(
                (s.photos || []).map((ph, idx) => ({
                  id: `m_st_${s.id}_${idx}`,
                  url: ph.url,
                  caption: ph.caption || s.title,
                  sourceLabel: `História: ${s.title}`,
                  date: s.eraOrDate,
                })),
                seenMemberPhotoKeys
              )
            : [],
      })),
      ...taggedPosts.map((p) => {
        const sortDate = getPostSortDate(p);
        const dateLabel = sortDate !== '9999-99-99' ? sortDate : 'Sem data';
        const urls = p.imageUrls?.length ? p.imageUrls : p.imageUrl ? [p.imageUrl] : [];
        return {
          id: `post:${p.id}`,
          kind: 'post' as const,
          title: p.title?.trim() || `Publicação de ${p.authorName}`,
          date: dateLabel,
          subtitle: `${p.authorName}${p.visibility === 'private_mentions' ? ' · Privada' : ''}`,
          body: formatChronologicalSlicesText(
            p.content || '',
            dateLabel !== 'Sem data' ? dateLabel : undefined
          ),
          comments: (postCommentsMap[p.id] || []).map((c) => ({
            id: c.id,
            authorName: c.authorName,
            dateLabel: formatCommentDateLabel(c.createdAt),
            text: c.text,
          })),
          photos:
            p.approvedForOfficialDoc || p.visibility === 'private_mentions'
              ? claimUniquePhotos(
                  urls.map((url, idx) => ({
                    id: `m_po_${p.id}_${idx}`,
                    url,
                    caption:
                      p.photoCaptions?.[idx]?.trim() ||
                      p.title?.trim() ||
                      formatChronologicalSlicesText(p.content) ||
                      p.authorName,
                    sourceLabel: p.title ? `${p.title} (${p.authorName})` : p.authorName,
                    date: sortDate,
                  })),
                  seenMemberPhotoKeys
                )
              : [],
        };
      }),
    ].sort((a, b) => compareDateAsc(a.date, b.date));

    // Standalone personal biography/identification documents not already displayed inline
    const standaloneDocPhotos = claimUniquePhotos(
      personalDocs
        .filter(
          (d) =>
            d.fileType === 'image' &&
            (d.approvedForOfficialDoc !== false || d.scope === 'self')
        )
        .map((d) => ({
          id: `m_dc_${d.id}`,
          url: d.fileUrl,
          caption: d.summary || d.title,
          sourceLabel: d.title,
          date: d.docDate,
        })),
      seenMemberPhotoKeys
    ).sort((a, b) => compareDateAsc(a.date, b.date));

    const dedupedPool = deduplicateFamilyMembers(
      payload.allMembers?.length ? payload.allMembers : [member]
    );
    const canonicalMember = dedupedPool.find((m) => m.id === member.id) || member;

    return {
      kind: 'member',
      documentTitle: `História Pessoal, Biografia & Linhagem — ${canonicalMember.fullName}`,
      documentSubtitle: `${canonicalMember.memberCode} · ${formatGenderLabel(canonicalMember.gender)} · ${formatVitalBadgeShort(canonicalMember.vitalStatus, canonicalMember.gender)} · ${canonicalMember.generation}ª Geração · ${canonicalMember.originVillage}`,
      bioText: formatChronologicalSlicesText(canonicalMember.biography || '', canonicalMember.birthDate),
      autobiographyText: formatChronologicalSlicesText(
        canonicalMember.autobiography || '',
        canonicalMember.birthDate
      ),
      entries,
      photos: standaloneDocPhotos,
    };
  }

  // 'history' | 'dossier' (strictly exclude private_mentions posts and events)
  const sortedEvents = [...(payload.events || [])]
    .filter(isEventEligibleForFamilyDossier)
    .sort((a, b) => compareDateAsc(a.date, b.date));
  const sortedStories = [...(payload.stories || [])].sort((a, b) =>
    compareDateAsc(a.eraOrDate, b.eraOrDate)
  );
  const approvedDocs = [...(payload.documents || [])]
    .filter((d) => d.approvedByElders !== false)
    .sort((a, b) => compareDateAsc(a.issueDate, b.issueDate));
  const approvedMemberDocs = [...(payload.memberDocuments || [])]
    .filter((d) => d.scope === 'family' || d.approvedForOfficialDoc === true)
    .sort((a, b) => compareDateAsc(a.docDate, b.docDate));
  const approvedPosts = [...(payload.posts || [])]
    .filter(isPostEligibleForFamilyDossier)
    .sort((a, b) => compareDateAsc(getPostSortDate(a), getPostSortDate(b)));

  const isOfficialDocument = payload.kind === 'dossier';
  const maxPhotosPerItem = isOfficialDocument ? 2 : Infinity;
  const seenDossierPhotoKeys = new Set<string>();
  const entries: EditablePreviewEntry[] = [
    ...sortedEvents.map((ev) => ({
      id: `event:${ev.id}`,
      kind: 'event' as const,
      title: ev.title,
      date: ev.date,
      subtitle: `${ev.eventType} · ${ev.location}`,
      body: formatChronologicalSlicesText(ev.summary || '', ev.date),
      comments: (eventCommentsMap[ev.id] || []).map((c) => ({
        id: c.id,
        authorName: c.authorName,
        dateLabel: formatCommentDateLabel(c.createdAt),
        text: c.text,
      })),
      photos:
        ev.approvedForOfficialDoc !== false
          ? claimUniquePhotos(
              (ev.imageUrls || []).map((url, idx) => ({
                id: `ev_inline_${ev.id}_${idx}`,
                url,
                caption: ev.photoCaptions?.[idx]?.trim() || `Fotografia ${idx + 1} · ${ev.title}`,
                sourceLabel: ev.title,
                date: ev.date,
              })),
              seenDossierPhotoKeys
            ).slice(0, maxPhotosPerItem)
          : [],
    })),
    ...sortedStories.map((s) => ({
      id: `story:${s.id}`,
      kind: 'story' as const,
      title: s.title,
      date: s.eraOrDate,
      subtitle: `${s.category}${s.narrator ? ` · Narr.: ${s.narrator}` : ''}`,
      body: formatChronologicalSlicesText(s.body || '', s.eraOrDate),
      comments: [],
      photos:
        s.approvedForOfficialDoc !== false
          ? claimUniquePhotos(
              (s.photos || []).map((ph, idx) => ({
                id: `st_inline_${s.id}_${idx}`,
                url: ph.url,
                caption: ph.caption || s.title,
                sourceLabel: `História: ${s.title}`,
                date: s.eraOrDate,
              })),
              seenDossierPhotoKeys
            ).slice(0, maxPhotosPerItem)
          : [],
    })),
    ...approvedDocs.map((d) => ({
      id: `doc:${d.id}`,
      kind: 'document' as const,
      title: d.title,
      date: d.issueDate,
      subtitle: `${d.category} · ${d.authorName}`,
      body: d.summary || '',
      comments: [],
      photos: [],
    })),
    ...approvedMemberDocs.map((d) => ({
      id: `mdoc:${d.id}`,
      kind: 'member_doc' as const,
      title: d.title,
      date: d.docDate,
      subtitle: `${d.category} · ${d.uploadedByName}`,
      body: d.summary || '',
      comments: [],
      photos: [],
    })),
    ...approvedPosts.map((p) => {
      const sortDate = getPostSortDate(p);
      const dateLabel = sortDate !== '9999-99-99' ? sortDate : 'Sem data';
      const urls = p.imageUrls?.length ? p.imageUrls : p.imageUrl ? [p.imageUrl] : [];
      return {
        id: `post:${p.id}`,
        kind: 'post' as const,
        title: p.title?.trim() || `Publicação de ${p.authorName}`,
        date: dateLabel,
        subtitle: p.authorName,
        body: formatChronologicalSlicesText(
          p.content || '',
          dateLabel !== 'Sem data' ? dateLabel : undefined
        ),
        comments: (postCommentsMap[p.id] || []).map((c) => ({
          id: c.id,
          authorName: c.authorName,
          dateLabel: formatCommentDateLabel(c.createdAt),
          text: c.text,
        })),
        photos: claimUniquePhotos(
          urls.map((url, idx) => ({
            id: `po_inline_${p.id}_${idx}`,
            url,
            caption: p.photoCaptions?.[idx]?.trim() || `Fotografia ${idx + 1} · ${p.title || p.authorName}`,
            sourceLabel: p.title || p.authorName,
            date: sortDate,
          })),
          seenDossierPhotoKeys
        ).slice(0, maxPhotosPerItem),
      };
    }),
  ];

  // Official Document is text-focused (no bulk standalone gallery); Historical Dossier includes ALL approved photos
  const standaloneGallery: EditablePreviewPhoto[] = isOfficialDocument
    ? []
    : claimUniquePhotos(
        approvedMemberDocs
          .filter((d) => d.fileType === 'image' && d.approvedForOfficialDoc === true)
          .map((d) => ({
            id: `gal_dc_${d.id}`,
            url: d.fileUrl,
            caption: d.summary || d.title,
            sourceLabel: d.title,
            date: d.docDate,
          })),
        seenDossierPhotoKeys
      ).sort((a, b) => compareDateAsc(a.date, b.date));

  return {
    kind: payload.kind,
    documentTitle: isOfficialDocument
      ? 'Documento Oficial Consolidado da Família Ne Nkanga'
      : 'Dossiê Histórico Completo da Família Ne Nkanga',
    documentSubtitle: isOfficialDocument
      ? 'Registo Formal Textual: Atas, Eventos, Histórias & Publicações Aprovadas (Máx. 2 Fotos por Publicação)'
      : 'Arquivo Integral: Todas as Informações, Publicações Aprovadas, Eventos, Histórias, Atas & Todas as Fotografias',
    entries,
    photos: standaloneGallery,
  };
}

export const DocumentPreviewModal: React.FC<DocumentPreviewModalProps> = ({
  payload,
  actor,
  onClose,
}) => {
  const [loadingInitial, setLoadingInitial] = useState(false);
  const [originalDraft, setOriginalDraft] = useState<PdfCuratedDraft | null>(null);
  const [draft, setDraft] = useState<PdfCuratedDraft | null>(null);
  const [eventCommentsCache, setEventCommentsCache] = useState<
    Record<string, Array<{ id: string; authorName: string; text: string; createdAt?: unknown }>>
  >({});
  const [postCommentsCache, setPostCommentsCache] = useState<
    Record<string, Array<{ id: string; authorName: string; text: string; createdAt?: unknown }>>
  >({});
  const [activeTab, setActiveTab] = useState<'preview' | 'edit' | 'photos'>('preview');
  const [treasuryMode, setTreasuryMode] = useState<'summary' | 'detailed'>('detailed');
  const [generating, setGenerating] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleSwitchTreasuryMode = (nextMode: 'summary' | 'detailed') => {
    if (!payload || payload.kind !== 'treasury' || nextMode === treasuryMode) return;
    setTreasuryMode(nextMode);
    const nextDraft = buildInitialDraft(
      { ...payload, treasuryReportMode: nextMode },
      eventCommentsCache,
      postCommentsCache
    );
    setOriginalDraft(nextDraft);
    setDraft(nextDraft);
  };

  useEffect(() => {
    if (!payload) {
      setDraft(null);
      setOriginalDraft(null);
      setErrorMsg(null);
      return;
    }

    let cancelled = false;
    setLoadingInitial(true);
    setErrorMsg(null);
    setActiveTab('preview');
    setTreasuryMode(payload.treasuryReportMode || 'detailed');

    const loadCommentsAndInit = async () => {
      try {
        const eventsList =
          payload.kind === 'event' && payload.event
            ? [payload.event]
            : payload.kind === 'member'
            ? payload.events || []
            : payload.kind === 'history' || payload.kind === 'dossier'
            ? (payload.events || []).filter(isEventEligibleForFamilyDossier)
            : [];
        const postsList =
          payload.kind === 'member'
            ? payload.posts || []
            : payload.kind === 'history' || payload.kind === 'dossier'
            ? (payload.posts || []).filter(isPostEligibleForFamilyDossier)
            : [];

        const [evMap, poMap] = await Promise.all([
          eventsList.length > 0
            ? fetchEventCommentsMap(eventsList, payload.eventCommentsByEvent)
            : Promise.resolve({}),
          postsList.length > 0
            ? fetchPostCommentsMap(postsList, payload.postCommentsByPost)
            : Promise.resolve({}),
        ]);

        if (cancelled) return;
        setEventCommentsCache(evMap);
        setPostCommentsCache(poMap);

        const initial = buildInitialDraft(payload, evMap, poMap);
        setOriginalDraft(initial);
        setDraft(initial);
      } catch {
        if (cancelled) return;
        const fallback = buildInitialDraft(payload, {}, {});
        setOriginalDraft(fallback);
        setDraft(fallback);
      } finally {
        if (!cancelled) {
          setLoadingInitial(false);
        }
      }
    };

    void loadCommentsAndInit();
    return () => {
      cancelled = true;
    };
  }, [payload]);

  const variantMeta = useMemo(
    () => (draft ? VARIANT_LABELS[draft.kind] : VARIANT_LABELS.dossier),
    [draft]
  );

  if (!payload) return null;

  const updateEntry = (entryId: string, updater: (e: EditablePreviewEntry) => EditablePreviewEntry) => {
    setDraft((prev) =>
      prev && prev.entries
        ? {
            ...prev,
            entries: prev.entries.map((e) => (e.id === entryId ? updater(e) : e)),
          }
        : prev
    );
  };

  const deleteEntry = (entryId: string) => {
    setDraft((prev) =>
      prev && prev.entries
        ? {
            ...prev,
            entries: prev.entries.filter((e) => e.id !== entryId),
          }
        : prev
    );
  };

  const updateRow = (rowId: string, updater: (r: EditablePreviewRow) => EditablePreviewRow) => {
    setDraft((prev) =>
      prev && prev.rows
        ? {
            ...prev,
            rows: prev.rows.map((r) => (r.id === rowId ? updater(r) : r)),
          }
        : prev
    );
  };

  const deleteRow = (rowId: string) => {
    setDraft((prev) =>
      prev && prev.rows
        ? {
            ...prev,
            rows: prev.rows.filter((r) => r.id !== rowId),
          }
        : prev
    );
  };

  const handleConfirmDownload = async () => {
    if (!draft) return;
    setGenerating(true);
    setErrorMsg(null);
    try {
      if (payload.kind === 'members') {
        await generateMembersPDF(
          deduplicateFamilyMembers(payload.members || []),
          payload.filterLabel || 'Todos os Membros',
          payload.settings,
          draft
        );
      } else if (payload.kind === 'member' && payload.member) {
        const dedupedMembers = deduplicateFamilyMembers(
          payload.allMembers || payload.members || [payload.member]
        );
        const canonicalMember =
          dedupedMembers.find((m) => m.id === payload.member!.id) || payload.member;
        await generateMemberLineagePDF(
          canonicalMember,
          dedupedMembers,
          payload.contact ?? null,
          payload.settings,
          {
            events: payload.events,
            attendances: payload.attendances,
            posts: payload.posts,
            stories: payload.stories,
            memberDocuments: payload.memberDocuments,
            kinshipAssertions: payload.kinshipAssertions,
            contributions: payload.contributions,
            expenses: payload.expenses,
            loans: payload.loans,
            enterprises: payload.enterprises,
            eventCommentsByEvent: eventCommentsCache as Record<string, never>,
            postCommentsByPost: postCommentsCache as Record<string, never>,
          },
          draft
        );
      } else if (payload.kind === 'treasury') {
        await generateTreasuryPDF(
          payload.contributions || [],
          payload.expenses || [],
          payload.enterprises || [],
          payload.settings,
          payload.loans || [],
          draft,
          {
            reportMode: treasuryMode,
            memberReportRows: payload.treasuryMemberRows,
          }
        );
      } else if (payload.kind === 'history') {
        await generateHistoryEventsPDF(
          payload.events || [],
          payload.documents || [],
          payload.settings,
          {
            members: deduplicateFamilyMembers(payload.members || []),
            posts: payload.posts,
            stories: payload.stories,
            memberDocuments: payload.memberDocuments,
            kinshipAssertions: payload.kinshipAssertions,
            contributions: payload.contributions,
            expenses: payload.expenses,
            loans: payload.loans,
            enterprises: payload.enterprises,
            eventCommentsByEvent: eventCommentsCache as Record<string, never>,
            postCommentsByPost: postCommentsCache as Record<string, never>,
          },
          draft
        );
      } else if (payload.kind === 'dossier') {
        await generateOfficialElderDossierPDF(
          deduplicateFamilyMembers(payload.members || []),
          payload.posts || [],
          payload.events || [],
          payload.documents || [],
          payload.settings,
          {
            stories: payload.stories,
            memberDocuments: payload.memberDocuments,
            kinshipAssertions: payload.kinshipAssertions,
            contributions: payload.contributions,
            expenses: payload.expenses,
            loans: payload.loans,
            enterprises: payload.enterprises,
            eventCommentsByEvent: eventCommentsCache as Record<string, never>,
            postCommentsByPost: postCommentsCache as Record<string, never>,
          },
          draft
        );
      } else if (payload.kind === 'story' && payload.story) {
        await generateSingleStoryPDF(
          payload.story,
          deduplicateFamilyMembers(payload.allMembers || payload.members || []),
          payload.settings,
          draft
        );
      } else if (payload.kind === 'event' && payload.event) {
        await generateEventReportPDF(
          payload.event,
          payload.attendances || [],
          payload.settings,
          payload.contributions || [],
          payload.expenses || [],
          draft
        );
      } else if (payload.kind === 'remedies') {
        await generateTraditionalRemediesPDF(
          payload.remedies || [],
          payload.settings,
          draft
        );
      }

      if (actor) {
        void recordAuditLog(
          actor,
          'DOWNLOAD_PDF',
          `PDF gerado (${draft.kind}): ${draft.documentTitle}`,
          payload.member?.id || payload.event?.id || payload.story?.id
        );
      }
      onClose();
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'Não foi possível gerar o PDF com os dados selecionados.'
      );
    } finally {
      setGenerating(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/70 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Pré-visualização e Edição do Documento PDF"
    >
      <div className="bg-white border border-[#DCE6F5] rounded-2xl w-full max-w-5xl max-h-[94vh] flex flex-col shadow-2xl overflow-hidden">
        {/* Top Modal Header */}
        <div className="px-4 sm:px-6 py-4 bg-[#0A2E6E] text-white flex flex-col sm:flex-row sm:items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="px-2 py-0.5 rounded bg-[#F4B400] text-[#0A2E6E] text-[10px] font-extrabold uppercase tracking-wider">
                {variantMeta.badge}
              </span>
              <span className="text-xs text-blue-200 font-medium">
                Pré-visualização Editável antes do Download
              </span>
            </div>
            <h2 className="text-base sm:text-lg font-extrabold truncate mt-1">
              {draft?.documentTitle || 'A preparar documento...'}
            </h2>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {originalDraft && (
              <button
                type="button"
                onClick={() => setDraft(originalDraft)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-semibold text-white transition-colors"
                title="Restaurar texto, registos e fotos originais"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Repor Original</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-white"
              aria-label="Fechar pré-visualização"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="px-4 sm:px-6 py-2.5 bg-[#F2F6FC] border-b border-[#DCE6F5] flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setActiveTab('preview')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                activeTab === 'preview'
                  ? 'bg-[#155EEF] text-white shadow-xs'
                  : 'bg-white text-[#0A2E6E] border border-[#DCE6F5] hover:bg-blue-50'
              }`}
            >
              <Eye className="w-3.5 h-3.5" />
              <span>Pré-visualização A4</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('edit')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                activeTab === 'edit'
                  ? 'bg-[#155EEF] text-white shadow-xs'
                  : 'bg-white text-[#0A2E6E] border border-[#DCE6F5] hover:bg-blue-50'
              }`}
            >
              <Edit3 className="w-3.5 h-3.5" />
              <span>
                Editar Conteúdo & Registos (
                {(draft?.entries?.length || 0) + (draft?.rows?.length || 0) + (draft?.comments?.length || 0)}
                )
              </span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('photos')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                activeTab === 'photos'
                  ? 'bg-[#155EEF] text-white shadow-xs'
                  : 'bg-white text-[#0A2E6E] border border-[#DCE6F5] hover:bg-blue-50'
              }`}
            >
              <Camera className="w-3.5 h-3.5" />
              <span>Fotos do Documento ({draft?.photos.length || 0})</span>
            </button>
          </div>

          {payload.kind === 'treasury' ? (
            <div className="inline-flex items-center p-0.5 rounded-lg bg-white border border-[#DCE6F5]">
              <button
                type="button"
                onClick={() => handleSwitchTreasuryMode('summary')}
                className={`px-3 py-1 rounded-md text-xs font-bold transition-colors ${
                  treasuryMode === 'summary'
                    ? 'bg-[#0A2E6E] text-white'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                Resumo Alfabético
              </button>
              <button
                type="button"
                onClick={() => handleSwitchTreasuryMode('detailed')}
                className={`px-3 py-1 rounded-md text-xs font-bold transition-colors ${
                  treasuryMode === 'detailed'
                    ? 'bg-[#0A2E6E] text-white'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                Detalhado
              </button>
            </div>
          ) : (
            <p className="text-[11px] text-slate-600">
              Pode editar textos, legendas e comentários ou remover registos e fotos antes de gerar o PDF.
            </p>
          )}
        </div>

        {/* Body Content */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 bg-slate-100">
          {errorMsg && (
            <div className="mb-4 p-3 rounded-xl bg-red-50 border border-red-200 text-xs font-semibold text-red-700">
              {errorMsg}
            </div>
          )}

          {loadingInitial || !draft ? (
            <div className="py-16 flex flex-col items-center justify-center gap-3 text-slate-600">
              <Loader2 className="w-7 h-7 animate-spin text-[#155EEF]" />
              <p className="text-xs font-semibold">
                A carregar dados cronológicos, comentários e fotografias para pré-visualização...
              </p>
            </div>
          ) : (
            <>
              {/* TAB 1: A4 Visual Sheet Preview */}
              {activeTab === 'preview' && (
                <div className="max-w-3xl mx-auto bg-white rounded-xl border border-slate-300 shadow-md overflow-hidden">
                  {/* A4 Banner Replica */}
                  <div className={`${variantMeta.headerBg} text-white px-6 py-5 border-b-4 border-[#F4B400]`}>
                    <div className="flex items-start justify-between gap-4">
                      <div>
                        <p className="text-sm font-extrabold">
                          Família {payload.settings.familyName} — Aldeia {payload.settings.village}
                        </p>
                        <p className="text-xs text-blue-100 mt-0.5">
                          {payload.settings.region}, {payload.settings.country} · &ldquo;
                          {payload.settings.motto}&rdquo;
                        </p>
                        <span className="inline-block mt-2 px-2.5 py-0.5 rounded bg-[#F4B400] text-[#0A2E6E] text-[10px] font-extrabold">
                          {variantMeta.badge}
                        </span>
                      </div>
                      <span className="text-[11px] text-amber-200 font-medium shrink-0">
                        {new Date().toLocaleDateString('pt-PT', {
                          day: '2-digit',
                          month: 'long',
                          year: 'numeric',
                        })}
                      </span>
                    </div>
                  </div>

                  <div className="p-6 space-y-5">
                    {/* Editable Document Title Strip */}
                    <div className="p-4 rounded-xl bg-[#F2F6FC] border border-[#DCE6F5] space-y-2">
                      <div>
                        <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">
                          Título Principal do Documento (Editável)
                        </label>
                        <input
                          type="text"
                          value={draft.documentTitle}
                          onChange={(e) =>
                            setDraft({ ...draft, documentTitle: e.target.value })
                          }
                          className="w-full px-3 py-1.5 text-sm font-extrabold text-[#0A2E6E] bg-white border border-slate-300 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-[10px] font-bold uppercase text-slate-500 mb-0.5">
                          Subtítulo / Referência (Editável)
                        </label>
                        <input
                          type="text"
                          value={draft.documentSubtitle}
                          onChange={(e) =>
                            setDraft({ ...draft, documentSubtitle: e.target.value })
                          }
                          className="w-full px-3 py-1.5 text-xs text-slate-700 bg-white border border-slate-300 rounded-lg"
                        />
                      </div>
                    </div>

                    {/* Wave comparison chart right at the top of Treasury Reports & Official/Historical Documents */}
                    {(draft.kind === 'treasury' ||
                      ((draft.kind === 'dossier' || draft.kind === 'history') &&
                        ((payload.contributions?.length || 0) > 0 ||
                          (payload.expenses?.length || 0) > 0 ||
                          (payload.loans?.length || 0) > 0))) && (
                      <TreasuryComparisonWaveCard
                        contributions={payload.contributions || []}
                        expenses={payload.expenses || []}
                        loans={payload.loans || []}
                        enterprises={payload.enterprises || []}
                        title={
                          draft.kind === 'treasury'
                            ? 'Gráfico Ondulado do Relatório da Caixa'
                            : 'Panorama Ondulado da Caixa da Família'
                        }
                        subtitle="Este gráfico é incluído automaticamente no topo do documento PDF gerado."
                        height={270}
                      />
                    )}

                    {/* Member Bio & Autobiography Quick Preview */}
                    {draft.kind === 'member' && payload.member && (() => {
                      const pool = deduplicateFamilyMembers(
                        payload.allMembers?.length ? payload.allMembers : [payload.member]
                      );
                      const canonical = pool.find((m) => m.id === payload.member!.id) || payload.member;
                      const rels = getDirectFamilyRelations(canonical, pool);
                      return (
                        <div className="space-y-3">
                          <div className="flex items-start gap-3.5 p-3.5 rounded-xl border border-[#DCE6F5] bg-slate-50">
                            <FamilyImage
                              src={canonical.photoUrl}
                              alt={canonical.fullName}
                              className="w-16 h-16 rounded-xl object-cover border border-slate-300 shrink-0"
                            />
                            <div className="text-xs space-y-1 min-w-0 flex-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <p className="font-extrabold text-sm text-[#0A2E6E]">
                                  {canonical.fullName} ({canonical.memberCode})
                                </p>
                                <span className="px-2 py-0.5 rounded bg-white border border-slate-200 text-[10px] font-bold text-[#0A2E6E]">
                                  {formatGenderLabel(canonical.gender)}
                                </span>
                                <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[10px] font-bold text-emerald-800">
                                  {formatVitalBadgeShort(canonical.vitalStatus, canonical.gender)}
                                </span>
                              </div>
                              <p className="text-slate-600">
                                {canonical.generation}ª Geração · Ramo {canonical.branchName} · Aldeia{' '}
                                {canonical.originVillage}
                              </p>
                              <p className="text-slate-500">
                                {canonical.provinceOrCity}, {canonical.country}
                              </p>
                            </div>
                          </div>

                          <div className="p-3.5 rounded-xl border border-[#DCE6F5] bg-[#F2F6FC] space-y-1 text-xs text-slate-700">
                            <p className="font-bold text-[#0A2E6E] uppercase tracking-wider text-[10px]">
                              Relações Familiares Incluídas na Ficha
                            </p>
                            <p className="whitespace-pre-line leading-relaxed">
                              {rels.compactBlockText}
                            </p>
                          </div>

                          {draft.bioText !== undefined && (
                            <div className="p-3.5 rounded-xl border border-slate-200 bg-white">
                              <p className="text-xs font-bold text-[#0A2E6E] mb-1">
                                Biografia Familiar
                              </p>
                              <p className="text-xs text-slate-700 whitespace-pre-line">
                                {draft.bioText || 'Sem biografia registada.'}
                              </p>
                            </div>
                          )}
                          {draft.autobiographyText !== undefined && (
                            <div className="p-3.5 rounded-xl border border-slate-200 bg-white">
                              <p className="text-xs font-bold text-[#0A2E6E] mb-1">
                                Autobiografia Pessoal
                              </p>
                              <p className="text-xs text-slate-700 whitespace-pre-line">
                                {draft.autobiographyText || 'Sem autobiografia registada.'}
                              </p>
                            </div>
                          )}
                        </div>
                      );
                    })()}

                    {/* Historical Dossier Genealogy Section Notice */}
                    {(draft.kind === 'history' || draft.kind === 'dossier') &&
                      (payload.members || []).length > 0 && (() => {
                        const dedupedCount = deduplicateFamilyMembers(payload.members || []).length;
                        return (
                          <div className="p-3.5 rounded-xl border border-[#DCE6F5] bg-[#F2F6FC] text-xs text-[#0A2E6E]">
                            <p className="font-bold">
                              Árvore Genealógica & Relações Incluídas ({dedupedCount} membros únicos)
                            </p>
                            <p className="text-[11px] text-slate-600 mt-0.5">
                              O documento PDF inclui fotografias de perfil em alta resolução, distinção de género (Masculino/Feminino, Filho/Filha, Irmão/Irmã, Neto/Neta) e as relações de Pais, Irmãos/Irmãs, Filhos/Filhas e Netos/Netas para as próximas gerações.
                            </p>
                          </div>
                        );
                      })()}

                    {/* Story / Event Narrative Preview */}
                    {draft.narrativeText !== undefined && (
                      <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-1.5">
                        <p className="text-xs font-bold text-[#0A2E6E]">
                          {draft.kind === 'story' ? 'Narrativa da História' : 'Descrição do Evento'}
                        </p>
                        <p className="text-xs sm:text-sm text-slate-700 whitespace-pre-line leading-relaxed">
                          {draft.narrativeText || 'Sem texto adicional.'}
                        </p>
                      </div>
                    )}

                    {/* Rows Table Preview (Members / Treasury / Event Attendees) */}
                    {draft.rows && draft.rows.length > 0 && (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#0A2E6E]">
                            Registos Incluídos ({draft.rows.length})
                          </h3>
                          <button
                            type="button"
                            onClick={() => setActiveTab('edit')}
                            className="text-[11px] font-bold text-[#155EEF] hover:underline"
                          >
                            Editar / Remover Linhas
                          </button>
                        </div>
                        <div className="border border-slate-200 rounded-xl overflow-hidden divide-y divide-slate-100 max-h-72 overflow-y-auto">
                          {draft.rows.map((r, i) => (
                            <div
                              key={r.id}
                              className="px-3.5 py-2 text-xs flex items-center justify-between gap-3 bg-white hover:bg-slate-50"
                            >
                              <div className="min-w-0">
                                <p className="font-bold text-slate-900 truncate">
                                  {i + 1}. {r.title}
                                </p>
                                <p className="text-[11px] text-slate-500 truncate">
                                  {r.subtitle}
                                  {r.note ? ` · ${r.note}` : ''}
                                </p>
                              </div>
                              <div className="flex items-center gap-2 shrink-0">
                                <span className="text-[11px] font-mono text-slate-600">{r.meta}</span>
                                <button
                                  type="button"
                                  onClick={() => deleteRow(r.id)}
                                  title="Remover linha do PDF"
                                  className="p-1 rounded text-slate-400 hover:text-red-600 hover:bg-red-50"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Chronological Entries Preview (Events / Stories / Docs / Posts) */}
                    {draft.entries && draft.entries.length > 0 && (
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between">
                          <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#0A2E6E]">
                            Secções Cronológicas ({draft.entries.length})
                          </h3>
                          <button
                            type="button"
                            onClick={() => setActiveTab('edit')}
                            className="text-[11px] font-bold text-[#155EEF] hover:underline"
                          >
                            Editar Textos & Comentários
                          </button>
                        </div>
                        <div className="space-y-2.5">
                          {draft.entries.map((entry, idx) => (
                            <div
                              key={entry.id}
                              className="p-3.5 rounded-xl border border-slate-200 bg-white space-y-2"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold uppercase text-[#155EEF]">
                                    <span>#{idx + 1} · {entry.kind}</span>
                                    <span>·</span>
                                    <span className="font-mono">{entry.date}</span>
                                    {entry.subtitle && (
                                      <>
                                        <span>·</span>
                                        <span className="text-slate-500">{entry.subtitle}</span>
                                      </>
                                    )}
                                  </div>
                                  <p className="text-sm font-bold text-[#0A2E6E] mt-0.5">
                                    {entry.title}
                                  </p>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => deleteEntry(entry.id)}
                                  title="Remover item deste PDF"
                                  className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 shrink-0"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </div>
                              <p className="text-xs text-slate-700 whitespace-pre-line">
                                {entry.body || 'Sem descrição.'}
                              </p>
                              {(entry.comments.length > 0 || entry.photos.length > 0) && (
                                <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] text-slate-500">
                                  {entry.comments.length > 0 && (
                                    <span className="inline-flex items-center gap-1">
                                      <MessageCircle className="w-3 h-3 text-[#155EEF]" />
                                      {entry.comments.length} comentário(s)
                                    </span>
                                  )}
                                  {entry.photos.length > 0 && (
                                    <span className="inline-flex items-center gap-1">
                                      <Camera className="w-3 h-3 text-amber-600" />
                                      {entry.photos.length} foto(s)
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Event Direct Comments Preview */}
                    {draft.comments && draft.comments.length > 0 && (
                      <div className="space-y-2">
                        <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#0A2E6E]">
                          Comentários do Evento ({draft.comments.length})
                        </h3>
                        <div className="space-y-1.5">
                          {draft.comments.map((c) => (
                            <div
                              key={c.id}
                              className="px-3 py-2 rounded-lg bg-slate-50 border border-slate-200 text-xs flex items-start justify-between gap-2"
                            >
                              <div>
                                <p className="font-bold text-[#0A2E6E]">
                                  {c.authorName}{' '}
                                  {c.dateLabel ? (
                                    <span className="text-[10px] font-normal text-slate-500">
                                      ({c.dateLabel})
                                    </span>
                                  ) : null}
                                </p>
                                <p className="text-slate-700 mt-0.5">{c.text}</p>
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  setDraft({
                                    ...draft,
                                    comments: (draft.comments || []).filter((x) => x.id !== c.id),
                                  })
                                }
                                title="Remover comentário do PDF"
                                className="p-1 rounded text-slate-400 hover:text-red-600 hover:bg-red-50 shrink-0"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}

                    {/* Approved Photos Preview Grid */}
                    {draft.photos.length > 0 && (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <h3 className="text-xs font-extrabold uppercase tracking-wider text-[#0A2E6E]">
                            Fotografias Incluídas ({draft.photos.length})
                          </h3>
                          <button
                            type="button"
                            onClick={() => setActiveTab('photos')}
                            className="text-[11px] font-bold text-[#155EEF] hover:underline"
                          >
                            Gerir Fotos & Legendas
                          </button>
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                          {draft.photos.map((ph) => (
                            <div
                              key={ph.id}
                              className="rounded-xl border border-slate-200 bg-slate-50 overflow-hidden flex flex-col"
                            >
                              <div className="relative h-28 bg-slate-200">
                                <FamilyImage
                                  src={ph.url}
                                  alt={ph.caption}
                                  className="w-full h-full object-cover"
                                />
                                <button
                                  type="button"
                                  onClick={() =>
                                    setDraft({
                                      ...draft,
                                      photos: draft.photos.filter((x) => x.id !== ph.id),
                                    })
                                  }
                                  title="Remover fotografia do PDF"
                                  className="absolute top-1.5 right-1.5 p-1 rounded-md bg-white/90 text-red-600 shadow-xs hover:bg-red-50"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                              <div className="p-2 text-[11px] text-slate-700 font-medium">
                                {ph.caption}
                              </div>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 2: Full Inline Editor (Titles, Bios, Entries, Rows, Comments) */}
              {activeTab === 'edit' && (
                <div className="max-w-4xl mx-auto space-y-5">
                  <div className="bg-white border border-[#DCE6F5] rounded-2xl p-4 sm:p-5 space-y-3">
                    <h3 className="text-sm font-extrabold text-[#0A2E6E] flex items-center gap-2">
                      <FileText className="w-4 h-4 text-[#155EEF]" />
                      Cabeçalho & Texto Principal
                    </h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Título do Documento
                        </label>
                        <input
                          type="text"
                          value={draft.documentTitle}
                          onChange={(e) =>
                            setDraft({ ...draft, documentTitle: e.target.value })
                          }
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Subtítulo / Metadados
                        </label>
                        <input
                          type="text"
                          value={draft.documentSubtitle}
                          onChange={(e) =>
                            setDraft({ ...draft, documentSubtitle: e.target.value })
                          }
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                        />
                      </div>
                    </div>

                    {draft.bioText !== undefined && (
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Biografia Familiar (Editável para este PDF)
                        </label>
                        <textarea
                          rows={3}
                          value={draft.bioText}
                          onChange={(e) => setDraft({ ...draft, bioText: e.target.value })}
                          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                        />
                      </div>
                    )}

                    {draft.autobiographyText !== undefined && (
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          Autobiografia Pessoal (Editável para este PDF)
                        </label>
                        <textarea
                          rows={3}
                          value={draft.autobiographyText}
                          onChange={(e) =>
                            setDraft({ ...draft, autobiographyText: e.target.value })
                          }
                          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                        />
                      </div>
                    )}

                    {draft.narrativeText !== undefined && (
                      <div>
                        <label className="block text-xs font-semibold text-slate-700 mb-1">
                          {draft.kind === 'story' ? 'Narrativa da História' : 'Descrição / Resumo'}
                        </label>
                        <textarea
                          rows={5}
                          value={draft.narrativeText}
                          onChange={(e) =>
                            setDraft({ ...draft, narrativeText: e.target.value })
                          }
                          className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                        />
                      </div>
                    )}
                  </div>

                  {/* Editable Rows */}
                  {draft.rows && draft.rows.length > 0 && (
                    <div className="bg-white border border-[#DCE6F5] rounded-2xl p-4 sm:p-5 space-y-3">
                      <h3 className="text-sm font-extrabold text-[#0A2E6E]">
                        Registos Tabulares ({draft.rows.length})
                      </h3>
                      <div className="space-y-2.5 max-h-[420px] overflow-y-auto pr-1">
                        {draft.rows.map((r) => (
                          <div
                            key={r.id}
                            className="p-3 rounded-xl border border-slate-200 bg-slate-50 grid grid-cols-1 sm:grid-cols-12 gap-2 items-center"
                          >
                            <div className="sm:col-span-5">
                              <input
                                type="text"
                                value={r.title}
                                onChange={(e) =>
                                  updateRow(r.id, (prev) => ({ ...prev, title: e.target.value }))
                                }
                                className="w-full px-2.5 py-1.5 text-xs font-bold border border-slate-300 rounded-lg bg-white"
                                placeholder="Título / Nome"
                              />
                            </div>
                            <div className="sm:col-span-4">
                              <input
                                type="text"
                                value={r.note !== undefined ? r.note : r.subtitle}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  updateRow(r.id, (prev) =>
                                    prev.note !== undefined
                                      ? { ...prev, note: val }
                                      : { ...prev, subtitle: val }
                                  );
                                }}
                                className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                                placeholder="Ramo / Nota / Origem"
                              />
                            </div>
                            <div className="sm:col-span-2 text-[11px] font-mono text-slate-600 truncate">
                              {r.meta}
                            </div>
                            <div className="sm:col-span-1 flex justify-end">
                              <button
                                type="button"
                                onClick={() => deleteRow(r.id)}
                                title="Eliminar registo do PDF"
                                className="p-1.5 rounded-lg text-red-600 hover:bg-red-100"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Editable Event Direct Comments */}
                  {draft.comments && draft.comments.length > 0 && (
                    <div className="bg-white border border-[#DCE6F5] rounded-2xl p-4 sm:p-5 space-y-3">
                      <h3 className="text-sm font-extrabold text-[#0A2E6E] flex items-center gap-2">
                        <MessageCircle className="w-4 h-4 text-[#155EEF]" />
                        Comentários do Evento ({draft.comments.length})
                      </h3>
                      <div className="space-y-2.5">
                        {draft.comments.map((c) => (
                          <div
                            key={c.id}
                            className="p-3 rounded-xl border border-slate-200 bg-slate-50 flex flex-col sm:flex-row gap-2 items-start"
                          >
                            <div className="flex-1 w-full space-y-1.5">
                              <div className="flex items-center gap-2 text-xs font-bold text-[#0A2E6E]">
                                <span>{c.authorName}</span>
                                {c.dateLabel && (
                                  <span className="text-[11px] font-normal text-slate-500">
                                    {c.dateLabel}
                                  </span>
                                )}
                              </div>
                              <textarea
                                rows={2}
                                value={c.text}
                                onChange={(e) => {
                                  const txt = e.target.value;
                                  setDraft({
                                    ...draft,
                                    comments: (draft.comments || []).map((x) =>
                                      x.id === c.id ? { ...x, text: txt } : x
                                    ),
                                  });
                                }}
                                className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                              />
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                setDraft({
                                  ...draft,
                                  comments: (draft.comments || []).filter((x) => x.id !== c.id),
                                })
                              }
                              className="p-1.5 rounded-lg text-red-600 hover:bg-red-100 shrink-0"
                              title="Remover comentário"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Editable Chronological Entries */}
                  {draft.entries && draft.entries.length > 0 && (
                    <div className="space-y-3">
                      <h3 className="text-sm font-extrabold text-[#0A2E6E] flex items-center gap-2">
                        <BookOpen className="w-4 h-4 text-[#155EEF]" />
                        Eventos, Histórias, Publicações & Comentários ({draft.entries.length})
                      </h3>
                      {draft.entries.map((entry, idx) => (
                        <div
                          key={entry.id}
                          className="bg-white border border-[#DCE6F5] rounded-2xl p-4 space-y-3"
                        >
                          <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-2">
                            <span className="text-xs font-extrabold text-[#0A2E6E] uppercase">
                              #{idx + 1} · {entry.kind}
                            </span>
                            <button
                              type="button"
                              onClick={() => deleteEntry(entry.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-50 text-red-700 text-xs font-bold hover:bg-red-100"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Eliminar do PDF</span>
                            </button>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                            <div className="sm:col-span-3">
                              <label className="block text-[11px] font-semibold text-slate-600 mb-0.5">
                                Título
                              </label>
                              <input
                                type="text"
                                value={entry.title}
                                onChange={(e) =>
                                  updateEntry(entry.id, (prev) => ({
                                    ...prev,
                                    title: e.target.value,
                                  }))
                                }
                                className="w-full px-3 py-1.5 text-xs font-bold border border-slate-300 rounded-lg"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-semibold text-slate-600 mb-0.5 flex items-center gap-1">
                                <Calendar className="w-3 h-3" /> Data
                              </label>
                              <input
                                type="text"
                                value={entry.date}
                                onChange={(e) =>
                                  updateEntry(entry.id, (prev) => ({
                                    ...prev,
                                    date: e.target.value,
                                  }))
                                }
                                className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-lg"
                              />
                            </div>
                          </div>

                          <div>
                            <label className="block text-[11px] font-semibold text-slate-600 mb-0.5">
                              Descrição / Conteúdo
                            </label>
                            <textarea
                              rows={3}
                              value={entry.body}
                              onChange={(e) =>
                                updateEntry(entry.id, (prev) => ({
                                  ...prev,
                                  body: e.target.value,
                                }))
                              }
                              className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                            />
                          </div>

                          {/* Entry Inline Comments */}
                          {entry.comments.length > 0 && (
                            <div className="space-y-1.5 pt-1">
                              <p className="text-[11px] font-bold text-[#0A2E6E]">
                                Comentários deste item ({entry.comments.length})
                              </p>
                              {entry.comments.map((cm) => (
                                <div
                                  key={cm.id}
                                  className="flex items-start gap-2 bg-slate-50 p-2 rounded-lg border border-slate-200"
                                >
                                  <div className="flex-1 space-y-1">
                                    <span className="text-[11px] font-bold text-slate-700">
                                      {cm.authorName} {cm.dateLabel ? `(${cm.dateLabel})` : ''}
                                    </span>
                                    <input
                                      type="text"
                                      value={cm.text}
                                      onChange={(e) => {
                                        const val = e.target.value;
                                        updateEntry(entry.id, (prev) => ({
                                          ...prev,
                                          comments: prev.comments.map((c) =>
                                            c.id === cm.id ? { ...c, text: val } : c
                                          ),
                                        }));
                                      }}
                                      className="w-full px-2.5 py-1 text-xs border border-slate-300 rounded bg-white"
                                    />
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateEntry(entry.id, (prev) => ({
                                        ...prev,
                                        comments: prev.comments.filter((c) => c.id !== cm.id),
                                      }))
                                    }
                                    className="p-1 text-red-600 hover:bg-red-100 rounded"
                                    title="Eliminar comentário"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}

                          {/* Entry Inline Photos */}
                          {entry.photos.length > 0 && (
                            <div className="space-y-1.5 pt-1">
                              <p className="text-[11px] font-bold text-[#0A2E6E]">
                                Fotografias associadas a este item ({entry.photos.length})
                              </p>
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                                {entry.photos.map((ph) => (
                                  <div
                                    key={ph.id}
                                    className="flex items-center gap-2 p-2 rounded-lg border border-slate-200 bg-slate-50"
                                  >
                                    <FamilyImage
                                      src={ph.url}
                                      alt={ph.caption}
                                      className="w-12 h-12 rounded object-cover shrink-0"
                                    />
                                    <input
                                      type="text"
                                      value={ph.caption}
                                      onChange={(e) => {
                                        const cap = e.target.value;
                                        updateEntry(entry.id, (prev) => ({
                                          ...prev,
                                          photos: prev.photos.map((x) =>
                                            x.id === ph.id ? { ...x, caption: cap } : x
                                          ),
                                        }));
                                      }}
                                      className="flex-1 min-w-0 px-2 py-1 text-xs border border-slate-300 rounded bg-white"
                                      placeholder="Legenda da foto"
                                    />
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateEntry(entry.id, (prev) => ({
                                          ...prev,
                                          photos: prev.photos.filter((x) => x.id !== ph.id),
                                        }))
                                      }
                                      className="p-1 text-red-600 hover:bg-red-100 rounded shrink-0"
                                      title="Remover foto deste item"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* TAB 3: Photos Gallery & Caption Editor */}
              {activeTab === 'photos' && (
                <div className="max-w-4xl mx-auto space-y-4">
                  <div className="bg-white border border-[#DCE6F5] rounded-2xl p-4 sm:p-5">
                    <div className="flex items-center justify-between gap-2 mb-4">
                      <div>
                        <h3 className="text-sm font-extrabold text-[#0A2E6E]">
                          Fotografias Anexas Adicionais ({draft.photos.length})
                        </h3>
                        <p className="text-xs text-slate-500">
                          As fotos de cada história, evento, menção ou publicação aparecem apenas nos respetivos detalhes (sem repetição). Aqui figuram apenas anexos visuais autónomos.
                        </p>
                      </div>
                    </div>

                    {draft.photos.length === 0 ? (
                      <p className="text-xs text-slate-500 py-8 text-center">
                        Nenhuma fotografia na galeria deste documento.
                      </p>
                    ) : (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                        {draft.photos.map((ph) => (
                          <div
                            key={ph.id}
                            className="rounded-xl border border-slate-200 bg-slate-50 overflow-hidden flex flex-col"
                          >
                            <div className="relative h-36 bg-slate-200">
                              <FamilyImage
                                src={ph.url}
                                alt={ph.caption}
                                className="w-full h-full object-cover"
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  setDraft({
                                    ...draft,
                                    photos: draft.photos.filter((x) => x.id !== ph.id),
                                  })
                                }
                                className="absolute top-2 right-2 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-red-600 text-white text-[11px] font-bold shadow hover:bg-red-700"
                              >
                                <Trash2 className="w-3 h-3" />
                                <span>Remover</span>
                              </button>
                            </div>
                            <div className="p-3 space-y-1.5">
                              {ph.date && (
                                <p className="text-[10px] font-mono text-slate-500">{ph.date}</p>
                              )}
                              <input
                                type="text"
                                value={ph.caption}
                                onChange={(e) => {
                                  const cap = e.target.value;
                                  setDraft({
                                    ...draft,
                                    photos: draft.photos.map((x) =>
                                      x.id === ph.id ? { ...x, caption: cap } : x
                                    ),
                                  });
                                }}
                                placeholder="Descrição da fotografia"
                                className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                              />
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer Actions */}
        <div className="px-4 sm:px-6 py-3.5 bg-white border-t border-[#DCE6F5] flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2 text-xs text-slate-600">
            <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
            <span>
              Pronto para gerar PDF em alta definição com as alterações efetuadas.
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-lg border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={!draft || loadingInitial || generating}
              onClick={() => void handleConfirmDownload()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#F4B400] text-[#0A2E6E] text-xs sm:text-sm font-extrabold hover:bg-[#E0A300] disabled:opacity-50 shadow-xs"
            >
              {generating ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Download className="w-4 h-4" />
              )}
              <span>{generating ? 'A gerar PDF...' : 'Confirmar e Baixar PDF'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
