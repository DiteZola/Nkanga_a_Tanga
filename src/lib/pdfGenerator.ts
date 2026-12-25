import { collection, getDocs, limit, query, where } from 'firebase/firestore';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  Contribution,
  EventAttendance,
  EventComment,
  Expense,
  FAMILY_ID,
  FamilyDocument,
  FamilyEnterprise,
  FamilyEvent,
  FamilyLoan,
  FamilyMember,
  FamilySettings,
  FamilyStory,
  KinshipAssertion,
  MemberContact,
  MemberUploadedDocument,
  PostComment,
  SocialPost,
  TraditionalRemedy,
} from '../types/family';
import { normalizeText } from './antiDuplication';
import { compareChronologicalDatesAsc, formatChronologicalSlicesText } from './chronology';
import { defaultEmblemImg, resolveBundledAssetPath } from './defaultAssets';
import { deduplicateFamilyMembers, organizeMembersByGeneration } from './familyIntelligence';
import { db } from './firebase';
import {
  formatGenderLabel,
  formatVitalBadgeShort,
  formatVitalStatusLabel,
  getDirectFamilyRelations,
  getKinshipRelationsForMember,
  getLineageShortLabel,
  getMemberSpouses,
} from './lineage';
import { calculateLoanMetrics, formatInterestRateLabel } from './loanInterest';
import { isFsMediaUrl, resolveFamilyMediaUrl } from './mediaResolver';
import { readOfflineSnapshot, writeOfflineSnapshot } from './offlineCache';
import { PdfCuratedDraft } from './pdfPreviewTypes';
import { claimUniquePhotos, deduplicatePhotos } from './pdfPhotoUtils';
import {
  buildMemberTreasuryWaveTimeline,
  buildMonthlyComparisonWaveSeries,
  COMPARISON_WAVE_SERIES,
  matchesMemberTreasuryRecord,
  MEMBER_WAVE_SERIES,
  renderWaveChartToPngDataUrl,
} from './treasuryChartUtils';
import {
  buildExpenseSummaryBreakdown,
  compareTreasuryRecordsAscByEvent,
  computeTreasuryLedger,
  isLoanContributionCategory,
  isLoanExpenseCategory,
  isMeetingEvent,
  type MemberTreasuryReportRow,
} from './treasuryUtils';
import {
  isEventEligibleForFamilyDossier,
  isPostEligibleForFamilyDossier,
} from './privacyFilter';

interface LoadedPdfImage {
  dataUrl: string;
  width: number;
  height: number;
}

interface ApprovedPhotoGalleryItem {
  url: string;
  caption: string;
  sourceLabel: string;
  date?: string;
}

type PdfThemeVariant =
  | 'members'
  | 'member'
  | 'treasury'
  | 'history'
  | 'dossier'
  | 'official'
  | 'event'
  | 'story'
  | 'remedies';

interface VariantThemeSpec {
  bannerRgb: [number, number, number];
  accentRgb: [number, number, number];
  badgeLabel: string;
  softFillRgb: [number, number, number];
}

const VARIANT_THEMES: Record<PdfThemeVariant, VariantThemeSpec> = {
  members: {
    bannerRgb: [10, 46, 110],
    accentRgb: [244, 180, 0],
    badgeLabel: 'DIRETÓRIO GENEALÓGICO',
    softFillRgb: [242, 246, 252],
  },
  member: {
    bannerRgb: [15, 58, 128],
    accentRgb: [244, 180, 0],
    badgeLabel: 'FICHA BIOGRÁFICA PESSOAL',
    softFillRgb: [239, 246, 255],
  },
  treasury: {
    bannerRgb: [12, 74, 62],
    accentRgb: [244, 180, 0],
    badgeLabel: 'TESOURARIA & CAIXA',
    softFillRgb: [236, 253, 245],
  },
  history: {
    bannerRgb: [30, 41, 59],
    accentRgb: [217, 119, 6],
    badgeLabel: 'ARQUIVO HISTÓRICO',
    softFillRgb: [248, 250, 252],
  },
  dossier: {
    bannerRgb: [30, 41, 59],
    accentRgb: [217, 119, 6],
    badgeLabel: 'DOSSIÊ HISTÓRICO COMPLETO',
    softFillRgb: [248, 250, 252],
  },
  official: {
    bannerRgb: [10, 36, 86],
    accentRgb: [244, 180, 0],
    badgeLabel: 'DOCUMENTO OFICIAL (TEXTO)',
    softFillRgb: [255, 251, 235],
  },
  event: {
    bannerRgb: [21, 94, 239],
    accentRgb: [244, 180, 0],
    badgeLabel: 'RELATÓRIO DE EVENTO',
    softFillRgb: [239, 246, 255],
  },
  story: {
    bannerRgb: [88, 28, 135],
    accentRgb: [244, 180, 0],
    badgeLabel: 'CRÓNICA & HISTÓRIA ORAL',
    softFillRgb: [250, 245, 255],
  },
  remedies: {
    bannerRgb: [6, 78, 59],
    accentRgb: [244, 180, 0],
    badgeLabel: 'MEDICINA TRADICIONAL',
    softFillRgb: [236, 253, 245],
  },
};

const ROYAL_BLUE: [number, number, number] = [21, 94, 239];
const DEEP_NAVY: [number, number, number] = [10, 46, 110];
const GOLD_ACCENT: [number, number, number] = [244, 180, 0];
const LIGHT_SLATE: [number, number, number] = [242, 246, 252];
const TEXT_DARK: [number, number, number] = [15, 23, 42];
const TEXT_MUTED: [number, number, number] = [100, 116, 139];

async function preloadMemberAvatarMap(
  members: FamilyMember[]
): Promise<Map<string, LoadedPdfImage | null>> {
  const result = new Map<string, LoadedPdfImage | null>();
  const urlPromiseCache = new Map<string, Promise<LoadedPdfImage | null>>();
  const uniqueMembers = Array.from(new Map(members.map((m) => [m.id, m])).values());

  await Promise.all(
    uniqueMembers.map(async (m) => {
      if (!m.photoUrl) {
        result.set(m.id, null);
        return;
      }
      let pending = urlPromiseCache.get(m.photoUrl);
      if (!pending) {
        pending = fetchImageAsJpegDataUrl(m.photoUrl, 900).catch(() => null);
        urlPromiseCache.set(m.photoUrl, pending);
      }
      result.set(m.id, await pending);
    })
  );
  return result;
}

function drawPdfAvatarCell(
  doc: jsPDF,
  loaded: LoadedPdfImage | null | undefined,
  fullName: string,
  cellX: number,
  cellY: number,
  cellW: number,
  cellH: number,
  size = 13.5
) {
  const clampedSize = Math.min(size, Math.max(8, cellW - 2), Math.max(8, cellH - 2));
  const imgX = cellX + (cellW - clampedSize) / 2;
  const imgY = cellY + (cellH - clampedSize) / 2;

  if (loaded) {
    doc.addImage(
      loaded.dataUrl,
      'JPEG',
      imgX,
      imgY,
      clampedSize,
      clampedSize,
      undefined,
      'SLOW'
    );
    doc.setDrawColor(148, 163, 184);
    doc.setLineWidth(0.35);
    doc.rect(imgX, imgY, clampedSize, clampedSize, 'S');
    return;
  }

  const initials = (fullName || 'NN')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0] || '')
    .join('')
    .toUpperCase();

  doc.setFillColor(220, 238, 255);
  doc.setDrawColor(...ROYAL_BLUE);
  doc.setLineWidth(0.35);
  doc.circle(imgX + clampedSize / 2, imgY + clampedSize / 2, clampedSize / 2, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(Math.max(6, clampedSize * 0.56));
  doc.setTextColor(...DEEP_NAVY);
  doc.text(initials || 'NN', imgX + clampedSize / 2, imgY + clampedSize / 2 + 1.2, {
    align: 'center',
  });
}

export function formatAOA(amount: number): string {
  return (
    new Intl.NumberFormat('pt-AO', {
      minimumFractionDigits: 0,
      maximumFractionDigits: 0,
    }).format(amount) + ' Kz'
  );
}

async function addDocumentHeader(
  doc: jsPDF,
  title: string,
  subtitle: string,
  settings: FamilySettings,
  variant: PdfThemeVariant = 'members'
): Promise<number> {
  const pageWidth = doc.internal.pageSize.getWidth();
  const theme = VARIANT_THEMES[variant];

  // Distinct Header Banner per Document Variant
  doc.setFillColor(...theme.bannerRgb);
  doc.rect(0, 0, pageWidth, 35, 'F');

  // Accent stripe
  doc.setFillColor(...theme.accentRgb);
  doc.rect(0, 35, pageWidth, 2.4, 'F');

  // High-clarity Custom Family Logo Badge
  const rawLogo = resolveBundledAssetPath(settings.logoImageUrl) || defaultEmblemImg;
  const loadedLogo = await fetchImageAsJpegDataUrl(rawLogo, 600).catch(() => null);

  doc.setFillColor(255, 255, 255);
  doc.roundedRect(11.5, 8.5, 17, 17, 2.5, 2.5, 'F');
  if (loadedLogo) {
    doc.addImage(loadedLogo.dataUrl, 'JPEG', 12, 9, 16, 16, undefined, 'SLOW');
    doc.setDrawColor(...theme.accentRgb);
    doc.setLineWidth(0.9);
    doc.roundedRect(11.6, 8.6, 16.8, 16.8, 2.2, 2.2, 'S');
  } else {
    doc.setDrawColor(...theme.accentRgb);
    doc.setLineWidth(1);
    doc.circle(20, 17, 9, 'S');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(...DEEP_NAVY);
    doc.text('NN', 20, 18.5, { align: 'center' });
  }

  // Institutional Heading
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14.5);
  doc.setTextColor(255, 255, 255);
  doc.text(`Família ${settings.familyName} — Aldeia ${settings.village}`, 33, 14);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.8);
  doc.setTextColor(226, 232, 240);
  doc.text(
    `${settings.region}, ${settings.country} · "${settings.motto}"`,
    33,
    20.5
  );

  // Variant Pill Tag in Header
  doc.setFillColor(...theme.accentRgb);
  doc.roundedRect(33, 24, 58, 5.8, 1.5, 1.5, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(6.8);
  doc.setTextColor(15, 23, 42);
  doc.text(theme.badgeLabel, 62, 27.9, { align: 'center' });

  // Issue Date Right
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(253, 230, 138);
  doc.text(
    `Emitido em ${new Date().toLocaleDateString('pt-PT', {
      day: '2-digit',
      month: 'long',
      year: 'numeric',
    })}`,
    pageWidth - 14,
    14,
    { align: 'right' }
  );

  // Styled Document Title Strip
  doc.setFillColor(...theme.softFillRgb);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(14, 41, pageWidth - 28, 18, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13.5);
  doc.setTextColor(...TEXT_DARK);
  doc.text(title, 18, 48.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(...TEXT_MUTED);
  doc.text(subtitle, 18, 55);

  return 64;
}

function addFooters(doc: jsPDF, settings: FamilySettings) {
  const pageCount = doc.getNumberOfPages();
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();

  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    doc.setDrawColor(226, 232, 240);
    doc.line(14, pageHeight - 14, pageWidth - 14, pageHeight - 14);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...TEXT_MUTED);
    doc.text(
      `Plataforma Oficial · Família ${settings.familyName} (${settings.village}, ${settings.region}, ${settings.country})`,
      14,
      pageHeight - 8.5
    );
    doc.text(`Página ${i} de ${pageCount}`, pageWidth - 14, pageHeight - 8.5, {
      align: 'right',
    });
  }
}

async function renderOfficialPhotoGallerySection(
  doc: jsPDF,
  heading: string,
  items: ApprovedPhotoGalleryItem[],
  startY: number
): Promise<number> {
  if (items.length === 0) return startY;

  // Deduplicate by URL cleanly while preserving chronological order & captions
  const uniqueMap = new Map<string, ApprovedPhotoGalleryItem>();
  for (const item of items) {
    if (!item.url) continue;
    if (!uniqueMap.has(item.url)) {
      uniqueMap.set(item.url, item);
    }
  }
  const uniqueItems = Array.from(uniqueMap.values());
  if (uniqueItems.length === 0) return startY;

  const loadedList = await Promise.all(
    uniqueItems.map((it) => fetchImageAsJpegDataUrl(it.url).catch(() => null))
  );
  const readyPairs = uniqueItems
    .map((item, idx) => ({ item, photo: loadedList[idx] }))
    .filter((entry): entry is { item: ApprovedPhotoGalleryItem; photo: LoadedPdfImage } =>
      Boolean(entry.photo)
    );

  if (readyPairs.length === 0) return startY;

  let y = ensurePageSpace(doc, startY, 78);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(...DEEP_NAVY);
  doc.text(`${heading} (${readyPairs.length})`, 14, y);
  y += 6;

  const pageHeight = doc.internal.pageSize.getHeight();
  const colWidth = 87;
  const colGap = 8;
  const maxImgH = 54;

  for (let i = 0; i < readyPairs.length; i += 2) {
    const rowPair = readyPairs.slice(i, i + 2);
    doc.setFontSize(7.2);
    const wrappedPerCol = rowPair.map(({ item }) => {
      const captionRaw = item.caption?.trim() || item.sourceLabel;
      const captionWithMeta = item.date && item.date !== '9999-99-99' ? `${item.date} · ${captionRaw}` : captionRaw;
      return doc.splitTextToSize(captionWithMeta, colWidth - 6) as string[];
    });
    const maxCapLines = Math.max(1, ...wrappedPerCol.map((lines) => lines.length));
    const cardHeight = maxImgH + 6 + maxCapLines * 3.8 + 2.5;

    if (y + cardHeight > pageHeight - 20) {
      doc.addPage();
      y = 20;
    }

    rowPair.forEach(({ photo }, colIdx) => {
      const x = 14 + colIdx * (colWidth + colGap);
      const ratio = photo.width / Math.max(1, photo.height);
      let drawW = colWidth - 4;
      let drawH = drawW / ratio;
      if (drawH > maxImgH - 2) {
        drawH = maxImgH - 2;
        drawW = drawH * ratio;
      }
      const offsetX = x + (colWidth - drawW) / 2;
      const offsetY = y + 2 + (maxImgH - drawH) / 2;

      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(203, 213, 225);
      doc.roundedRect(x, y, colWidth, cardHeight, 2, 2, 'FD');
      doc.addImage(photo.dataUrl, 'JPEG', offsetX, offsetY, drawW, drawH, undefined, 'SLOW');

      const captionLines = wrappedPerCol[colIdx] || [];
      captionLines.forEach((line, lineIdx) => {
        doc.setFont('helvetica', lineIdx === 0 ? 'bold' : 'normal');
        doc.setFontSize(7.2);
        doc.setTextColor(...(lineIdx === 0 ? DEEP_NAVY : TEXT_MUTED));
        doc.text(line, x + colWidth / 2, y + maxImgH + 5.2 + lineIdx * 3.8, {
          align: 'center',
        });
      });
    });

    y += cardHeight + 6;
  }

  return y;
}

export async function generateMembersPDF(
  membersInput: FamilyMember[],
  filterLabel: string,
  settings: FamilySettings,
  curatedDraft?: PdfCuratedDraft
) {
  const members = deduplicateFamilyMembers(membersInput);
  const rowMap = curatedDraft?.rows
    ? new Map(curatedDraft.rows.map((r) => [r.id, r]))
    : null;
  const activeMembers = rowMap
    ? members
        .filter((m) => rowMap.has(m.id))
        .map((m) => {
          const r = rowMap.get(m.id)!;
          return {
            ...m,
            fullName: r.title || m.fullName,
            branchName: r.note || m.branchName,
          };
        })
    : members;

  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const startY = await addDocumentHeader(
    doc,
    curatedDraft?.documentTitle || 'Árvore Genealógica & Registo Oficial de Membros por Geração',
    curatedDraft?.documentSubtitle ||
      `Filtro aplicado: ${filterLabel} · Total de membros únicos: ${activeMembers.length}`,
    settings,
    'members'
  );

  const avatarMap = await preloadMemberAvatarMap(activeMembers);
  const generationGroups = organizeMembersByGeneration(activeMembers);

  const angolaCount = activeMembers.filter((m) => m.residesInAngola).length;
  const diasporaCount = activeMembers.length - angolaCount;
  const aliveCount = activeMembers.filter((m) => m.vitalStatus === 'alive').length;

  const boxW = 86;
  const stats = [
    {
      label: 'Total de Membros & Gerações',
      val: `${activeMembers.length} membros · ${generationGroups.length} gerações`,
    },
    { label: 'Residentes em Angola', val: String(angolaCount) },
    { label: 'Na Diáspora (Fora de Angola)', val: `${diasporaCount} · Em vida: ${aliveCount}` },
  ];

  stats.forEach((s, idx) => {
    const x = 14 + idx * (boxW + 5);
    doc.setFillColor(...LIGHT_SLATE);
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(x, startY, boxW, 16, 2, 2, 'FD');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...TEXT_MUTED);
    doc.text(s.label, x + 4, startY + 6);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(...ROYAL_BLUE);
    doc.text(s.val, x + 4, startY + 12.5);
  });

  let y = startY + 22;

  for (const group of generationGroups) {
    y = ensurePageSpace(doc, y, 30);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(...DEEP_NAVY);
    doc.text(`${group.label} (${group.members.length} ${group.members.length === 1 ? 'membro' : 'membros'})`, 14, y);
    y += 3.5;

    autoTable(doc, {
      startY: y,
      head: [
        [
          'Código',
          'Foto',
          'Nome, Género & Estado',
          'Linhagem & Ramo',
          'Relações Familiares (Pais, Irmãos/Irmãs, Filhos/Filhas & Netos/Netas)',
          'Nasc. & Residência',
        ],
      ],
      body: group.members.map((m) => {
        const rel = getDirectFamilyRelations(m, activeMembers);
        return [
          m.memberCode,
          '',
          `${m.fullName}${m.username ? `\n(@${m.username})` : ''}\n${formatGenderLabel(m.gender)} · ${formatVitalBadgeShort(m.vitalStatus, m.gender)}`,
          `${getLineageShortLabel(m.lineageType)}\n${m.branchName}\nAldeia ${m.originVillage}`,
          rel.compactBlockText,
          `${m.birthDate || '—'}\n${m.residesInAngola ? 'Angola' : 'Diáspora'}\n${m.country} · ${m.provinceOrCity}`,
        ];
      }),
      styles: {
        fontSize: 7.8,
        cellPadding: 2.6,
        valign: 'middle',
        minCellHeight: 17,
        textColor: TEXT_DARK,
      },
      columnStyles: {
        0: { cellWidth: 21, fontStyle: 'bold' },
        1: { cellWidth: 18, halign: 'center' },
        2: { cellWidth: 46 },
        3: { cellWidth: 38 },
        4: { cellWidth: 108 },
      },
      headStyles: {
        fillColor: ROYAL_BLUE,
        textColor: [255, 255, 255],
        fontStyle: 'bold',
      },
      alternateRowStyles: {
        fillColor: LIGHT_SLATE,
      },
      margin: { left: 14, right: 14, bottom: 20 },
      didDrawCell: (data) => {
        if (data.section === 'body' && data.column.index === 1) {
          const rowMember = group.members[data.row.index];
          if (rowMember) {
            drawPdfAvatarCell(
              doc,
              avatarMap.get(rowMember.id),
              rowMember.fullName,
              data.cell.x,
              data.cell.y,
              data.cell.width,
              data.cell.height,
              14
            );
          }
        }
      },
    });
    y = getLastTableY(doc, y);
  }

  addFooters(doc, settings);
  doc.save(`Familia_Ne_Nkanga_Membros_${new Date().toISOString().slice(0, 10)}.pdf`);
}

function extractTimestampMillis(ts: unknown): number {
  if (!ts) return 0;
  if (typeof ts === 'number' && Number.isFinite(ts)) return ts;
  if (typeof ts === 'string') {
    const parsed = Date.parse(ts);
    return Number.isNaN(parsed) ? 0 : parsed;
  }
  if (typeof ts === 'object' && ts !== null && 'seconds' in ts) {
    const sec = Number((ts as { seconds?: unknown }).seconds);
    if (Number.isFinite(sec)) return sec * 1000;
  }
  if (ts instanceof Date && !Number.isNaN(ts.getTime())) {
    return ts.getTime();
  }
  return 0;
}

function extractTimestampIsoDate(ts: unknown, fallback = ''): string {
  if (!ts) return fallback;
  if (typeof ts === 'string' && /^\d{4}-\d{2}-\d{2}/.test(ts)) {
    return ts.slice(0, 10);
  }
  if (typeof ts === 'object' && ts !== null && 'seconds' in ts) {
    const sec = Number((ts as { seconds?: unknown }).seconds);
    if (Number.isFinite(sec) && sec > 0) {
      return new Date(sec * 1000).toISOString().slice(0, 10);
    }
  }
  if (ts instanceof Date && !Number.isNaN(ts.getTime())) {
    return ts.toISOString().slice(0, 10);
  }
  return fallback;
}

export function formatCommentDateLabel(ts: unknown): string {
  const ms = extractTimestampMillis(ts);
  if (!ms) return '';
  return new Date(ms).toLocaleDateString('pt-PT', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

export function compareDateAsc(a?: string, b?: string): number {
  return compareChronologicalDatesAsc(a, b);
}

export async function fetchEventCommentsMap(
  events: FamilyEvent[],
  providedMap?: Record<string, EventComment[]>
): Promise<Record<string, EventComment[]>> {
  const result: Record<string, EventComment[]> = {};
  const isOnline = typeof navigator === 'undefined' || navigator.onLine;

  const sortAsc = (list: EventComment[]) =>
    [...list].sort(
      (a, b) => extractTimestampMillis(a.createdAt) - extractTimestampMillis(b.createdAt)
    );

  // Process in small batches of 8 to respect client/network concurrency
  for (let i = 0; i < events.length; i += 8) {
    const batch = events.slice(i, i + 8);
    await Promise.all(
      batch.map(async (ev) => {
        const provided = providedMap?.[ev.id];
        if (provided && provided.length > 0) {
          const sorted = sortAsc(provided);
          result[ev.id] = sorted;
          writeOfflineSnapshot(`eventComments_${ev.id}`, sorted);
          return;
        }

        const cached = readOfflineSnapshot<EventComment[]>(`eventComments_${ev.id}`) || [];
        if (!isOnline || ev.commentsCount === 0) {
          result[ev.id] = sortAsc(cached);
          return;
        }

        try {
          const snap = await getDocs(
            query(
              collection(db, 'events', ev.id, 'comments'),
              where('familyId', '==', FAMILY_ID),
              limit(100)
            )
          );
          const list = sortAsc(
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<EventComment, 'id'>),
            }))
          );
          result[ev.id] = list;
          writeOfflineSnapshot(`eventComments_${ev.id}`, list);
        } catch {
          result[ev.id] = sortAsc(cached);
        }
      })
    );
  }

  return result;
}

export function getPostSortDate(post: SocialPost): string {
  const ref = (post.referenceDate || '').trim();
  if (ref) return ref;
  return extractTimestampIsoDate(post.createdAt, '9999-99-99');
}

export async function fetchPostCommentsMap(
  posts: SocialPost[],
  providedMap?: Record<string, PostComment[]>
): Promise<Record<string, PostComment[]>> {
  const result: Record<string, PostComment[]> = {};
  const isOnline = typeof navigator === 'undefined' || navigator.onLine;

  const sortAsc = (list: PostComment[]) =>
    [...list].sort(
      (a, b) => extractTimestampMillis(a.createdAt) - extractTimestampMillis(b.createdAt)
    );

  for (let i = 0; i < posts.length; i += 8) {
    const batch = posts.slice(i, i + 8);
    await Promise.all(
      batch.map(async (post) => {
        const provided = providedMap?.[post.id];
        if (provided && provided.length > 0) {
          const sorted = sortAsc(provided);
          result[post.id] = sorted;
          writeOfflineSnapshot(`postComments_${post.id}`, sorted);
          return;
        }

        const cached = readOfflineSnapshot<PostComment[]>(`postComments_${post.id}`) || [];
        if (!isOnline || post.commentsCount === 0) {
          result[post.id] = sortAsc(cached);
          return;
        }

        try {
          const snap = await getDocs(
            query(
              collection(db, 'posts', post.id, 'comments'),
              where('familyId', '==', FAMILY_ID),
              limit(100)
            )
          );
          const list = sortAsc(
            snap.docs.map((d) => ({
              id: d.id,
              ...(d.data() as Omit<PostComment, 'id'>),
            }))
          );
          result[post.id] = list;
          writeOfflineSnapshot(`postComments_${post.id}`, list);
        } catch {
          result[post.id] = sortAsc(cached);
        }
      })
    );
  }

  return result;
}

function ensurePageSpace(doc: jsPDF, currentY: number, neededHeight: number): number {
  const pageHeight = doc.internal.pageSize.getHeight();
  if (currentY + neededHeight > pageHeight - 20) {
    doc.addPage();
    return 20;
  }
  return currentY;
}

function getLastTableY(doc: jsPDF, fallbackY: number): number {
  const finalY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY;
  return typeof finalY === 'number' ? finalY + 8 : fallbackY;
}

export interface MemberLineagePdfOptions {
  events?: FamilyEvent[];
  attendances?: EventAttendance[];
  posts?: SocialPost[];
  stories?: FamilyStory[];
  memberDocuments?: MemberUploadedDocument[];
  kinshipAssertions?: KinshipAssertion[];
  contributions?: Contribution[];
  expenses?: Expense[];
  loans?: FamilyLoan[];
  enterprises?: FamilyEnterprise[];
  eventCommentsByEvent?: Record<string, EventComment[]>;
  postCommentsByPost?: Record<string, PostComment[]>;
}

export async function generateMemberLineagePDF(
  memberInput: FamilyMember,
  allMembersInput: FamilyMember[],
  contact: MemberContact | null,
  settings: FamilySettings,
  options: MemberLineagePdfOptions = {},
  curatedDraft?: PdfCuratedDraft
) {
  const allMembers = deduplicateFamilyMembers(allMembersInput);
  const memberRaw =
    allMembers.find((m) => m.id === memberInput.id) ||
    allMembers.find((m) => memberInput.linkedUid && m.linkedUid === memberInput.linkedUid) ||
    memberInput;
  const member: FamilyMember = curatedDraft
    ? {
        ...memberRaw,
        biography:
          curatedDraft.bioText !== undefined ? curatedDraft.bioText : memberRaw.biography,
        autobiography:
          curatedDraft.autobiographyText !== undefined
            ? curatedDraft.autobiographyText
            : memberRaw.autobiography,
      }
    : memberRaw;

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  let y = await addDocumentHeader(
    doc,
    curatedDraft?.documentTitle || `História Pessoal, Biografia & Linhagem — ${member.fullName}`,
    curatedDraft?.documentSubtitle ||
      `Código Único: ${member.memberCode} · ${member.generation}ª Geração · ${formatGenderLabel(member.gender)} · ${member.originVillage}`,
    settings,
    'member'
  );

  const byId = new Map(allMembers.map((m) => [m.id, m]));
  const byNormName = new Map(
    allMembers.map((m) => [m.normalizedName || normalizeText(m.fullName), m])
  );
  const findMember = (id?: string, name?: string): FamilyMember | undefined => {
    if (id && byId.has(id)) return byId.get(id);
    if (name) return byNormName.get(normalizeText(name));
    return undefined;
  };

  const directRelations = getDirectFamilyRelations(member, allMembers);
  const father = directRelations.father;
  const mother = directRelations.mother;
  const linkedSpouses = directRelations.linkedSpouses;
  const externalSpouseNames = directRelations.externalSpouseNames;
  const siblings = directRelations.siblings.map((s) => s.member);
  const children = directRelations.children.map((c) => c.member);
  const grandchildren = directRelations.grandchildren.map((g) => g.member);

  const computedRelations = getKinshipRelationsForMember(member.id, allMembers, 4);
  const memberKinships = (options.kinshipAssertions || []).filter(
    (k) => k.fromMemberId === member.id || k.toMemberId === member.id
  );

  const avatarCandidates: FamilyMember[] = [
    member,
    ...(father ? [father] : []),
    ...(mother ? [mother] : []),
    ...linkedSpouses,
    ...children,
    ...grandchildren,
    ...siblings,
    ...computedRelations.map((r) => r.targetMember),
    ...memberKinships
      .map((k) => {
        const isSource = k.fromMemberId === member.id;
        return findMember(
          isSource ? k.toMemberId : k.fromMemberId,
          isSource ? k.toMemberName : k.fromMemberName
        );
      })
      .filter((m): m is FamilyMember => Boolean(m)),
  ];
  const [avatarMap, fatherDirectPhoto, motherDirectPhoto] = await Promise.all([
    preloadMemberAvatarMap(avatarCandidates),
    !father?.photoUrl && member.fatherPhotoUrl
      ? fetchImageAsJpegDataUrl(member.fatherPhotoUrl, 900).catch(() => null)
      : Promise.resolve(null),
    !mother?.photoUrl && member.motherPhotoUrl
      ? fetchImageAsJpegDataUrl(member.motherPhotoUrl, 900).catch(() => null)
      : Promise.resolve(null),
  ]);
  const memberPhoto = avatarMap.get(member.id);

  // Member Hero Card with Crisp High-Resolution Profile Photo
  doc.setFillColor(...LIGHT_SLATE);
  doc.setDrawColor(147, 197, 253);
  doc.roundedRect(14, y, 182, 56, 2.5, 2.5, 'FD');

  drawPdfAvatarCell(doc, memberPhoto, member.fullName, 17, y + 10, 36, 36, 34);

  const textX = 57;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13.5);
  doc.setTextColor(...DEEP_NAVY);
  doc.text(member.fullName, textX, y + 11);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.2);
  doc.setTextColor(...TEXT_DARK);
  doc.text(
    `Família: ${member.familyName || settings.familyName} · Linhagem: ${getLineageShortLabel(member.lineageType)} · Ramo: ${member.branchName}`,
    textX,
    y + 18.5
  );
  doc.text(
    `Nascimento: ${member.birthDate || '—'}${member.vitalStatus === 'deceased' && member.deathDate ? ` · Falecimento: ${member.deathDate}` : ''} · Género: ${formatGenderLabel(member.gender)}`,
    textX,
    y + 24.5
  );
  doc.text(
    `Localização Atual: ${[member.municipality, member.provinceOrCity, member.country].filter(Boolean).join(', ')} (${member.residesInAngola ? 'Angola' : 'Diáspora'})`,
    textX,
    y + 30.5
  );
  doc.text(
    `Aldeia de Origem: ${member.originVillage} · Profissão: ${member.occupation || 'Não indicada'}`,
    textX,
    y + 36.5
  );
  doc.text(
    `Estado: ${formatVitalStatusLabel(member.vitalStatus, member.gender)}${member.username ? ` · Utilizador: @${member.username}` : ''}`,
    textX,
    y + 42.5
  );
  doc.text(
    `Resumo Familiar: ${siblings.length} irmão(s)/irmã(s) · ${children.length} filho(s)/filha(s) · ${grandchildren.length} neto(s)/neta(s)`,
    textX,
    y + 48.5
  );

  y += 62;

  if (contact) {
    autoTable(doc, {
      startY: y,
      head: [['Identificação & Contacto Privado', 'Detalhe Registado']],
      body: [
        [
          'Documento',
          `${contact.documentType} ${contact.documentNumber ? '· ' + contact.documentNumber : ''}`,
        ],
        ['Telefone', contact.phone || 'Não registado'],
        ['E-mail', contact.email || 'Não registado'],
        ['Morada', contact.address || 'Não registada'],
      ],
      styles: { fontSize: 9, cellPadding: 3 },
      headStyles: { fillColor: DEEP_NAVY, textColor: [255, 255, 255] },
      margin: { left: 14, right: 14, bottom: 20 },
    });
    y = getLastTableY(doc, y);
  }

  interface LineageLinkRow {
    role: string;
    targetMember?: FamilyMember;
    fallbackPhoto?: LoadedPdfImage | null;
    displayName: string;
    location: string;
  }

  const fatherLocationParts = [
    member.fatherVillage || father?.originVillage ? `Aldeia ${member.fatherVillage || father?.originVillage}` : null,
    member.fatherMunicipality || father?.municipality || null,
    member.fatherProvince || father?.provinceOrCity || null,
    member.fatherCountry || father?.country || null,
  ].filter(Boolean);

  const motherLocationParts = [
    member.motherVillage || mother?.originVillage ? `Aldeia ${member.motherVillage || mother?.originVillage}` : null,
    member.motherMunicipality || mother?.municipality || null,
    member.motherProvince || mother?.provinceOrCity || null,
    member.motherCountry || mother?.country || null,
  ].filter(Boolean);

  const parentSpouseRows: LineageLinkRow[] = [
    {
      role: 'Pai (Masculino)',
      targetMember: father,
      fallbackPhoto: fatherDirectPhoto,
      displayName: [
        father
          ? `${father.fullName} (${father.memberCode}) · ${formatVitalBadgeShort(father.vitalStatus, 'M')}`
          : member.fatherName || 'Não associado',
        member.fatherFamilyName || father?.familyName
          ? `Família ${member.fatherFamilyName || father?.familyName}`
          : null,
        father?.birthDate ? `Nasc.: ${father.birthDate}` : null,
      ]
        .filter(Boolean)
        .join(' · '),
      location: fatherLocationParts.length > 0 ? fatherLocationParts.join(', ') : '—',
    },
    {
      role: 'Mãe (Feminino)',
      targetMember: mother,
      fallbackPhoto: motherDirectPhoto,
      displayName: [
        mother
          ? `${mother.fullName} (${mother.memberCode}) · ${formatVitalBadgeShort(mother.vitalStatus, 'F')}`
          : member.motherName || 'Não associada',
        member.motherFamilyName || mother?.familyName
          ? `Família ${member.motherFamilyName || mother?.familyName}`
          : null,
        mother?.birthDate ? `Nasc.: ${mother.birthDate}` : null,
      ]
        .filter(Boolean)
        .join(' · '),
      location: motherLocationParts.length > 0 ? motherLocationParts.join(', ') : '—',
    },
  ];

  for (const sp of linkedSpouses) {
    parentSpouseRows.push({
      role: sp.gender === 'F' ? 'Esposa (Cônjuge)' : 'Esposo (Cônjuge)',
      targetMember: sp,
      displayName: `${sp.fullName} (${sp.memberCode}) · ${formatGenderLabel(sp.gender)} · ${formatVitalBadgeShort(sp.vitalStatus, sp.gender)}${sp.familyName ? ` · Família ${sp.familyName}` : ''}`,
      location: `${sp.originVillage ? `Aldeia ${sp.originVillage} · ` : ''}${[sp.municipality, sp.provinceOrCity, sp.country].filter(Boolean).join(', ')}`,
    });
  }
  for (const extName of externalSpouseNames) {
    parentSpouseRows.push({
      role: 'Cônjuge',
      displayName: `${extName} (Registo externo)`,
      location: '—',
    });
  }
  if (linkedSpouses.length === 0 && externalSpouseNames.length === 0) {
    parentSpouseRows.push({
      role: 'Cônjuge',
      displayName: 'Não associado',
      location: '—',
    });
  }

  autoTable(doc, {
    startY: y,
    head: [['Vínculo Genealógico', 'Foto', 'Pais / Cônjuge & Filiação', 'Aldeia & Naturalidade / Localização']],
    body: parentSpouseRows.map((row) => [
      row.role,
      '',
      row.displayName,
      row.location,
    ]),
    styles: { fontSize: 8.5, cellPadding: 2.6, valign: 'middle', minCellHeight: 16 },
    columnStyles: {
      0: { cellWidth: 30, fontStyle: 'bold' },
      1: { cellWidth: 18, halign: 'center' },
    },
    headStyles: { fillColor: ROYAL_BLUE, textColor: [255, 255, 255] },
    margin: { left: 14, right: 14, bottom: 20 },
    didDrawCell: (data) => {
      if (data.section === 'body' && data.column.index === 1) {
        const row = parentSpouseRows[data.row.index];
        if (
          row?.targetMember ||
          row?.fallbackPhoto ||
          (row && row.displayName !== 'Não associado' && row.displayName !== 'Não associada')
        ) {
          drawPdfAvatarCell(
            doc,
            (row.targetMember ? avatarMap.get(row.targetMember.id) : null) || row.fallbackPhoto,
            row.targetMember?.fullName || row.displayName,
            data.cell.x,
            data.cell.y,
            data.cell.width,
            data.cell.height,
            13.5
          );
        }
      }
    },
  });

  y = getLastTableY(doc, y);

  if (siblings.length > 0 || children.length > 0 || grandchildren.length > 0) {
    const getCoParentSuffix = (child: FamilyMember): string => {
      if (child.fatherId === member.id) {
        const mName = child.motherId ? byId.get(child.motherId)?.fullName : child.motherName;
        return mName ? ` · c/ Mãe: ${mName}` : '';
      }
      if (child.motherId === member.id) {
        const fName = child.fatherId ? byId.get(child.fatherId)?.fullName : child.fatherName;
        return fName ? ` · c/ Pai: ${fName}` : '';
      }
      return '';
    };

    const sortedSiblings = [...directRelations.siblings].sort((a, b) =>
      compareDateAsc(a.member.birthDate, b.member.birthDate)
    );
    const sortedChildren = [...directRelations.children].sort((a, b) =>
      compareDateAsc(a.member.birthDate, b.member.birthDate)
    );
    const sortedGrandchildren = [...directRelations.grandchildren].sort((a, b) =>
      compareDateAsc(a.member.birthDate, b.member.birthDate)
    );

    const relativeRows: Array<{
      role: string;
      target: FamilyMember;
      label: string;
      genderStatus: string;
      genBirth: string;
      res: string;
    }> = [
      ...sortedSiblings.map(({ member: s, relationLabel }) => ({
        role: relationLabel,
        target: s,
        label: `${s.fullName} (${s.memberCode})`,
        genderStatus: `${formatGenderLabel(s.gender)}\n${formatVitalBadgeShort(s.vitalStatus, s.gender)}`,
        genBirth: `${s.generation}ª Ger.\n${s.birthDate || '—'}`,
        res: `${s.provinceOrCity}, ${s.country}`,
      })),
      ...sortedChildren.map(({ member: c, relationLabel }) => ({
        role: relationLabel,
        target: c,
        label: `${c.fullName} (${c.memberCode})${getCoParentSuffix(c)}`,
        genderStatus: `${formatGenderLabel(c.gender)}\n${formatVitalBadgeShort(c.vitalStatus, c.gender)}`,
        genBirth: `${c.generation}ª Ger.\n${c.birthDate || '—'}`,
        res: `${c.provinceOrCity}, ${c.country}`,
      })),
      ...sortedGrandchildren.map(({ member: g, relationLabel }) => ({
        role: relationLabel,
        target: g,
        label: `${g.fullName} (${g.memberCode})`,
        genderStatus: `${formatGenderLabel(g.gender)}\n${formatVitalBadgeShort(g.vitalStatus, g.gender)}`,
        genBirth: `${g.generation}ª Ger.\n${g.birthDate || '—'}`,
        res: `${g.provinceOrCity}, ${g.country}`,
      })),
    ];

    autoTable(doc, {
      startY: y,
      head: [
        ['Parentesco', 'Foto', 'Irmão/Irmã, Filho/Filha ou Neto/Neta', 'Género & Estado', 'Geração / Nasc.', 'Residência'],
      ],
      body: relativeRows.map((r) => [r.role, '', r.label, r.genderStatus, r.genBirth, r.res]),
      styles: { fontSize: 8.1, cellPadding: 2.5, valign: 'middle', minCellHeight: 16 },
      columnStyles: {
        0: { cellWidth: 28, fontStyle: 'bold' },
        1: { cellWidth: 18, halign: 'center' },
        3: { cellWidth: 24 },
      },
      headStyles: { fillColor: GOLD_ACCENT, textColor: [15, 23, 42] },
      margin: { left: 14, right: 14, bottom: 20 },
      didDrawCell: (data) => {
        if (data.section === 'body' && data.column.index === 1) {
          const row = relativeRows[data.row.index];
          if (row) {
            drawPdfAvatarCell(
              doc,
              avatarMap.get(row.target.id),
              row.target.fullName,
              data.cell.x,
              data.cell.y,
              data.cell.width,
              data.cell.height,
              13.5
            );
          }
        }
      },
    });
    y = getLastTableY(doc, y);
  }

  // Biography & Autobiography (formatted chronologically via @data slices)
  if (member.biography?.trim() || member.autobiography?.trim()) {
    const narrativeRows: Array<[string, string]> = [];
    if (member.biography?.trim()) {
      narrativeRows.push([
        'Biografia Familiar (Cronológica)',
        formatChronologicalSlicesText(member.biography.trim(), member.birthDate),
      ]);
    }
    if (member.autobiography?.trim()) {
      narrativeRows.push([
        'Autobiografia Pessoal (Cronológica)',
        formatChronologicalSlicesText(member.autobiography.trim(), member.birthDate),
      ]);
    }
    autoTable(doc, {
      startY: y,
      head: [['Secção Biográfica', 'Conteúdo Completo & Marcos Temporais']],
      body: narrativeRows,
      styles: { fontSize: 8.8, cellPadding: 3 },
      columnStyles: { 0: { cellWidth: 42, fontStyle: 'bold' } },
      headStyles: { fillColor: DEEP_NAVY, textColor: [255, 255, 255] },
      margin: { left: 14, right: 14, bottom: 20 },
    });
    y = getLastTableY(doc, y);
  }

  // Typed Custom Fields
  if (Array.isArray(member.customFields) && member.customFields.length > 0) {
    const typeLabel: Record<string, string> = {
      text: 'Texto',
      number: 'Número',
      date: 'Data',
      url: 'Ligação',
    };
    autoTable(doc, {
      startY: y,
      head: [['Campo Personalizado', 'Tipo', 'Valor']],
      body: member.customFields.map((cf) => [
        cf.label,
        typeLabel[cf.fieldType] || cf.fieldType,
        cf.value || '—',
      ]),
      styles: { fontSize: 8.5, cellPadding: 2.8 },
      headStyles: { fillColor: ROYAL_BLUE, textColor: [255, 255, 255] },
      margin: { left: 14, right: 14, bottom: 20 },
    });
    y = getLastTableY(doc, y);
  }

  // Kinship links
  interface KinshipRow {
    targetMember?: FamilyMember;
    displayName: string;
    relationLabel: string;
    detail: string;
    sourceLabel: string;
  }
  const combinedKinships: KinshipRow[] = [];
  const seenKinshipTargetIds = new Set<string>();

  for (const k of memberKinships) {
    const isSource = k.fromMemberId === member.id;
    const otherId = isSource ? k.toMemberId : k.fromMemberId;
    const otherName = isSource ? k.toMemberName : k.fromMemberName;
    const otherMember = findMember(otherId, otherName);
    if (otherMember) seenKinshipTargetIds.add(otherMember.id);
    combinedKinships.push({
      targetMember: otherMember,
      displayName: otherMember
        ? `${otherMember.fullName} (${otherMember.memberCode})`
        : otherName,
      relationLabel: isSource ? k.relationLabel : k.reverseRelationLabel || k.relationLabel,
      detail: k.notes || 'Vínculo familiar registado',
      sourceLabel: k.createdByName,
    });
  }

    for (const rel of computedRelations) {
      if (seenKinshipTargetIds.has(rel.targetMember.id)) continue;
      combinedKinships.push({
        targetMember: rel.targetMember,
        displayName: `${rel.targetMember.fullName} (${rel.targetMember.memberCode})\n${formatGenderLabel(rel.targetMember.gender)} · ${formatVitalBadgeShort(rel.targetMember.vitalStatus, rel.targetMember.gender)}`,
        relationLabel: `${rel.relationLabel} · ${rel.degreeLabel}`,
        detail: `${rel.targetMember.generation}ª Geração · ${rel.targetMember.originVillage}`,
        sourceLabel: 'Árvore Genealógica',
      });
    }

    if (combinedKinships.length > 0) {
      autoTable(doc, {
        startY: y,
        head: [['Foto', 'Familiar Relacionado & Género', 'Grau de Parentesco', 'Detalhe / Observação', 'Origem']],
        body: combinedKinships.map((row) => [
          '',
          row.displayName,
          row.relationLabel,
          row.detail,
          row.sourceLabel,
        ]),
        styles: { fontSize: 8.2, cellPadding: 2.5, valign: 'middle', minCellHeight: 16 },
        columnStyles: {
          0: { cellWidth: 18, halign: 'center' },
        },
        headStyles: { fillColor: DEEP_NAVY, textColor: [255, 255, 255] },
        margin: { left: 14, right: 14, bottom: 20 },
        didDrawCell: (data) => {
          if (data.section === 'body' && data.column.index === 0) {
            const row = combinedKinships[data.row.index];
            if (row) {
              drawPdfAvatarCell(
                doc,
                row.targetMember ? avatarMap.get(row.targetMember.id) : null,
                row.targetMember?.fullName || row.displayName,
                data.cell.x,
                data.cell.y,
                data.cell.width,
                data.cell.height,
                13.5
              );
            }
          }
        },
      });
      y = getLastTableY(doc, y);
    }

  const normMemberName = normalizeText(member.fullName);
  const normCode = normalizeText(member.memberCode);

  const curatedEntriesMap = curatedDraft?.entries
    ? new Map(curatedDraft.entries.map((e) => [e.id, e]))
    : null;

  // Stories linked to this member (explicitly or via @mention / text match), ordered Oldest -> Newest
  const memberStories = [...(options.stories || [])]
    .filter((s) => {
      if (curatedEntriesMap && !curatedEntriesMap.has(`story:${s.id}`)) return false;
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
    .map((s) => {
      const ed = curatedEntriesMap?.get(`story:${s.id}`);
      if (!ed) return s;
      return {
        ...s,
        title: ed.title || s.title,
        eraOrDate: ed.date || s.eraOrDate,
        body: ed.body,
      };
    })
    .sort((a, b) => compareDateAsc(a.eraOrDate, b.eraOrDate));

  if (memberStories.length > 0) {
    autoTable(doc, {
      startY: y,
      head: [['Época / Data', 'História / Crónica Associada', 'Narrador / Local', 'Narrativa Completa']],
      body: memberStories.map((s) => [
        s.eraOrDate,
        `${s.title} (${s.category})`,
        [s.narrator, s.location || s.village].filter(Boolean).join(' · ') || '—',
        formatChronologicalSlicesText(s.body, s.eraOrDate),
      ]),
      styles: { fontSize: 8.2, cellPadding: 2.5 },
      columnStyles: { 0: { cellWidth: 22 }, 3: { cellWidth: 78 } },
      headStyles: { fillColor: [88, 28, 135], textColor: [255, 255, 255] },
      margin: { left: 14, right: 14, bottom: 20 },
    });
    y = getLastTableY(doc, y);
  }

  // Uploaded Personal Documents
  const personalDocs = [...(options.memberDocuments || [])]
    .filter(
      (d) =>
        d.targetMemberId === member.id ||
        (member.linkedUid && d.uploadedByUid === member.linkedUid && d.scope === 'self') ||
        (normMemberName.length >= 4 &&
          normalizeText(`${d.title} ${d.summary || ''}`).includes(`@${normMemberName}`))
    )
    .sort((a, b) => compareDateAsc(a.docDate, b.docDate));

  if (personalDocs.length > 0) {
    autoTable(doc, {
      startY: y,
      head: [['Data', 'Documento Anexo', 'Categoria', 'Formato', 'Resumo Completo']],
      body: personalDocs.map((d) => [
        d.docDate,
        d.title,
        d.category,
        d.fileType === 'pdf' ? 'PDF' : 'Imagem',
        d.summary || `Carregado por ${d.uploadedByName}`,
      ]),
      styles: { fontSize: 8.3, cellPadding: 2.5 },
      headStyles: { fillColor: ROYAL_BLUE, textColor: [255, 255, 255] },
      margin: { left: 14, right: 14, bottom: 20 },
    });
    y = getLastTableY(doc, y);
  }

  // Chronological Timeline (Oldest -> Newest)
  interface TimelineEntry {
    date: string;
    category: string;
    title: string;
    detail: string;
  }
  const timeline: TimelineEntry[] = [];
  if (member.birthDate) {
    timeline.push({
      date: member.birthDate,
      category: 'Nascimento',
      title: `Nascimento de ${member.fullName}`,
      detail: `Aldeia ${member.originVillage} · Ramo ${member.branchName}`,
    });
  }

  const matchedEventIds = new Set<string>();
  for (const att of options.attendances || []) {
    if (
      att.memberId === member.id ||
      (member.linkedUid && att.uid === member.linkedUid) ||
      normalizeText(att.fullName) === normMemberName
    ) {
      matchedEventIds.add(att.eventId);
    }
  }

  const matchedEvents: FamilyEvent[] = [];
  for (const ev of options.events || []) {
    if (curatedEntriesMap && !curatedEntriesMap.has(`event:${ev.id}`)) continue;
    const textHay = normalizeText(`${ev.title} ${ev.summary}`);
    const isPresent = matchedEventIds.has(ev.id);
    const isMentioned =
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
      (normCode.length >= 4 && textHay.includes(normCode));
    if (isPresent || isMentioned) {
      const ed = curatedEntriesMap?.get(`event:${ev.id}`);
      const effectiveEv = ed
        ? {
            ...ev,
            title: ed.title || ev.title,
            date: ed.date || ev.date,
            summary: ed.body,
          }
        : ev;
      matchedEvents.push(effectiveEv);
      timeline.push({
        date: effectiveEv.date,
        category: effectiveEv.isHistorical
          ? `História (${effectiveEv.eventType})`
          : `Evento (${effectiveEv.eventType})${effectiveEv.visibility === 'private_mentions' ? ' · Privado' : ''}`,
        title: effectiveEv.title,
        detail: `${isPresent ? '[Presença marcada] ' : '[Mencionado] '}${effectiveEv.location} — ${formatChronologicalSlicesText(effectiveEv.summary, effectiveEv.date)}`,
      });
    }
  }

  const orderedMatchedEvents = [...matchedEvents].sort((a, b) =>
    compareDateAsc(a.date, b.date)
  );

  for (const st of memberStories) {
    timeline.push({
      date: st.eraOrDate,
      category: `História (${st.category})`,
      title: st.title,
      detail: formatChronologicalSlicesText(st.body, st.eraOrDate),
    });
  }

  for (const d of personalDocs) {
    timeline.push({
      date: d.docDate,
      category: `Documento (${d.category})`,
      title: d.title,
      detail: d.summary || `Arquivo (${d.fileType.toUpperCase()}) registado por ${d.uploadedByName}`,
    });
  }

  const taggedPosts: SocialPost[] = [];
  for (const p of options.posts || []) {
    const tagged =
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
        normalizeText(`${p.title || ''} ${p.content}`).includes(`@${normMemberName}`));
    if (tagged) {
      taggedPosts.push(p);
      if (!curatedEntriesMap || curatedEntriesMap.has(`post:${p.id}`)) {
        const ed = curatedEntriesMap?.get(`post:${p.id}`);
        const sortDate = ed?.date || getPostSortDate(p);
        const postDate = sortDate !== '9999-99-99' ? sortDate : 'Sem data';
        const bodyText = ed ? ed.body : p.content;
        timeline.push({
          date: postDate,
          category: p.visibility === 'private_mentions'
            ? 'Publicação Privada (Mencionados)'
            : p.approvedForOfficialDoc
            ? 'Publicação Oficial'
            : 'Rede Familiar',
          title: ed?.title || p.title?.trim() || `Publicação de ${p.authorName}`,
          detail: formatChronologicalSlicesText(bodyText, postDate !== 'Sem data' ? postDate : undefined),
        });
      }
    }
  }

  const orderedTaggedPosts = [...taggedPosts].sort((a, b) =>
    compareDateAsc(getPostSortDate(a), getPostSortDate(b))
  );

  if (member.vitalStatus === 'deceased' && member.deathDate) {
    timeline.push({
      date: member.deathDate,
      category: 'Falecimento / Memória',
      title: `Passamento de ${member.fullName}`,
      detail: member.deathPlace
        ? `Local: ${member.deathPlace}`
        : 'Em memória na história da família.',
    });
  }

  const orderedTimeline = timeline.sort((a, b) => compareDateAsc(a.date, b.date));

  if (orderedTimeline.length > 0) {
    y = ensurePageSpace(doc, y, 24);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(...DEEP_NAVY);
    doc.text('Cronologia Pessoal & Acontecimentos (Mais Antigo -> Mais Recente)', 14, y);
    y += 4;
    autoTable(doc, {
      startY: y,
      head: [['Data', 'Tipo', 'Acontecimento / Registo', 'Detalhes Completos']],
      body: orderedTimeline.map((item) => [item.date, item.category, item.title, item.detail]),
      styles: { fontSize: 8.2, cellPadding: 2.5 },
      columnStyles: { 0: { cellWidth: 23 }, 3: { cellWidth: 74 } },
      headStyles: { fillColor: GOLD_ACCENT, textColor: [15, 23, 42] },
      margin: { left: 14, right: 14, bottom: 20 },
    });
    y = getLastTableY(doc, y);
  }

  const seenMemberPdfPhotoKeys = new Set<string>();

  const effectivePosts = curatedEntriesMap
    ? orderedTaggedPosts
        .filter((p) => curatedEntriesMap.has(`post:${p.id}`))
        .map((p) => {
          const ed = curatedEntriesMap.get(`post:${p.id}`)!;
          return {
            ...p,
            title: ed.title,
            content: ed.body,
            referenceDate: ed.date !== 'Sem data' ? ed.date : p.referenceDate,
          };
        })
    : orderedTaggedPosts;

  // Fetch comments once for events and posts before rendering the unified chronological stream
  const [memberEventCommentsMap, memberPostCommentsMap] = await Promise.all([
    orderedMatchedEvents.length > 0
      ? fetchEventCommentsMap(orderedMatchedEvents, options.eventCommentsByEvent)
      : Promise.resolve({} as Record<string, EventComment[]>),
    effectivePosts.length > 0
      ? fetchPostCommentsMap(effectivePosts, options.postCommentsByPost)
      : Promise.resolve({} as Record<string, PostComment[]>),
  ]);

  // Unified chronological detail cards (NOT grouped by category — Oldest -> Newest)
  type MemberDetailEntry =
    | { kind: 'story'; sortDate: string; item: FamilyStory }
    | { kind: 'event'; sortDate: string; item: FamilyEvent }
    | { kind: 'post'; sortDate: string; item: SocialPost };

  const unifiedMemberEntries: MemberDetailEntry[] = [
    ...memberStories.map((item) => ({ kind: 'story' as const, sortDate: item.eraOrDate || '9999-99-99', item })),
    ...orderedMatchedEvents.map((item) => ({ kind: 'event' as const, sortDate: item.date || '9999-99-99', item })),
    ...effectivePosts.map((item) => ({ kind: 'post' as const, sortDate: getPostSortDate(item), item })),
  ].sort((a, b) => compareDateAsc(a.sortDate, b.sortDate));

  if (unifiedMemberEntries.length > 0) {
    y = ensurePageSpace(doc, y, 26);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(...DEEP_NAVY);
    doc.text(
      `Acontecimentos em Ordem Cronológica — Detalhes Completos (Mais Antigo -> Mais Novo · ${unifiedMemberEntries.length})`,
      14,
      y
    );
    y += 6;

    for (let uIdx = 0; uIdx < unifiedMemberEntries.length; uIdx++) {
      const entry = unifiedMemberEntries[uIdx];
      if (entry.kind === 'story') {
        const st = entry.item;
        const edEntry = curatedEntriesMap?.get(`story:${st.id}`);
        const stBanner = `Registo #${uIdx + 1} · ${st.eraOrDate} · História (${st.category})${st.narrator ? ` · Narr.: ${st.narrator}` : ''}`;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8);
        const stBannerLines = doc.splitTextToSize(stBanner, 174) as string[];
        const stBannerH = Math.max(7.6, stBannerLines.length * 4.1 + 3.2);
        y = ensurePageSpace(doc, y, stBannerH + 18);
        doc.setFillColor(88, 28, 135);
        doc.roundedRect(14, y, 182, stBannerH, 1.5, 1.5, 'F');
        doc.setTextColor(255, 255, 255);
        stBannerLines.forEach((line, lIdx) => {
          doc.text(line, 17, y + 4.9 + lIdx * 4.1);
        });
        y += stBannerH + 3.8;

        const sTitleLines = doc.splitTextToSize(st.title, 180) as string[];
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10.2);
        doc.setTextColor(...TEXT_DARK);
        y = writeWrappedParagraphLines(doc, sTitleLines, 14, y, 4.7);
        y += 1;

        const stBody = formatChronologicalSlicesText(st.body, st.eraOrDate);
        if (stBody) {
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(9);
          doc.setTextColor(...TEXT_DARK);
          const bLines = doc.splitTextToSize(stBody, 178) as string[];
          y = writeWrappedParagraphLines(doc, bLines, 14, y, 4.4);
          y += 2;
        }

        const rawStoryPhotos = edEntry
          ? edEntry.photos.map((ph) => ({ url: ph.url, caption: ph.caption || st.title }))
          : st.approvedForOfficialDoc !== false
            ? (st.photos || []).map((ph) => ({ url: ph.url, caption: ph.caption || st.title }))
            : [];
        const uniqueStoryPhotos = claimUniquePhotos(rawStoryPhotos, seenMemberPdfPhotoKeys);
        if (uniqueStoryPhotos.length > 0) {
          const loadedStImgs = await Promise.all(
            uniqueStoryPhotos.map((ph) => fetchImageAsJpegDataUrl(ph.url).catch(() => null))
          );
          const readyStPhotos = loadedStImgs
            .map((photo, pIdx) => (photo ? { photo, caption: uniqueStoryPhotos[pIdx].caption } : null))
            .filter((item): item is { photo: LoadedPdfImage; caption: string } => item !== null);
          if (readyStPhotos.length > 0) {
            y = await renderPhotoGridPairs(doc, readyStPhotos, y);
          }
        }
      } else if (entry.kind === 'event') {
        const ev = entry.item;
        const edEntry = curatedEntriesMap?.get(`event:${ev.id}`);
        const evComments = edEntry
          ? edEntry.comments.map((c) => ({ authorName: c.authorName, dateLabel: c.dateLabel || '', text: c.text }))
          : (memberEventCommentsMap[ev.id] || []).map((c) => ({
              authorName: c.authorName,
              dateLabel: formatCommentDateLabel(c.createdAt),
              text: c.text,
            }));

        const bannerText = `Registo #${uIdx + 1} · ${ev.date} · Evento (${ev.eventType}) · ${ev.location}${ev.visibility === 'private_mentions' ? ' · Privado (Mencionados)' : ''}`;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8);
        const bannerLines = doc.splitTextToSize(bannerText, 174) as string[];
        const bannerH = Math.max(7.8, bannerLines.length * 4.2 + 3.4);
        y = ensurePageSpace(doc, y, bannerH + 22);
        doc.setFillColor(...(ev.isHistorical ? DEEP_NAVY : ROYAL_BLUE));
        doc.roundedRect(14, y, 182, bannerH, 1.5, 1.5, 'F');
        doc.setTextColor(255, 255, 255);
        bannerLines.forEach((line, lIdx) => {
          doc.text(line, 17, y + 5 + lIdx * 4.2);
        });
        y += bannerH + 4;

        const titleLines = doc.splitTextToSize(ev.title, 180) as string[];
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10.5);
        doc.setTextColor(...TEXT_DARK);
        y = writeWrappedParagraphLines(doc, titleLines, 14, y, 4.8);
        y += 1;

        const formattedSummary = formatChronologicalSlicesText(ev.summary, ev.date) || 'Sem descrição registada.';
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        doc.setTextColor(...TEXT_DARK);
        const summaryLines = doc.splitTextToSize(formattedSummary, 178) as string[];
        y = writeWrappedParagraphLines(doc, summaryLines, 14, y, 4.4);
        y += 2;

        if (evComments.length > 0) {
          y = ensurePageSpace(doc, y, 12);
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(8);
          doc.setTextColor(...DEEP_NAVY);
          doc.text(`Comentários do Evento (${evComments.length}):`, 14, y);
          y += 4.5;
          for (let cIdx = 0; cIdx < evComments.length; cIdx++) {
            const c = evComments[cIdx];
            const prefix = `${cIdx + 1}. ${c.authorName}${c.dateLabel ? ` (${c.dateLabel})` : ''}: `;
            const commentLines = doc.splitTextToSize(`${prefix}${c.text}`, 174) as string[];
            y = ensurePageSpace(doc, y, Math.min(20, commentLines.length * 4.1 + 3));
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(8.2);
            doc.setTextColor(...TEXT_DARK);
            y = writeWrappedParagraphLines(doc, commentLines, 17, y, 4);
            y += 1;
          }
        }

        const rawEventPhotos = edEntry
          ? edEntry.photos.map((ph) => ({ url: ph.url, caption: ph.caption || ev.title }))
          : (ev.approvedForOfficialDoc !== false || ev.visibility === 'private_mentions') && ev.imageUrls?.length
            ? ev.imageUrls.map((url, pIdx) => ({ url, caption: ev.photoCaptions?.[pIdx]?.trim() || ev.title }))
            : [];
        const uniqueEventPhotos = claimUniquePhotos(rawEventPhotos, seenMemberPdfPhotoKeys);
        if (uniqueEventPhotos.length > 0) {
          const loadedEvImgs = await Promise.all(
            uniqueEventPhotos.map((ph) => fetchImageAsJpegDataUrl(ph.url).catch(() => null))
          );
          const readyEvPhotos = loadedEvImgs
            .map((photo, pIdx) => (photo ? { photo, caption: uniqueEventPhotos[pIdx].caption } : null))
            .filter((item): item is { photo: LoadedPdfImage; caption: string } => item !== null);
          if (readyEvPhotos.length > 0) {
            y = await renderPhotoGridPairs(doc, readyEvPhotos, y);
          }
        }
      } else {
        const p = entry.item;
        const edEntry = curatedEntriesMap?.get(`post:${p.id}`);
        const rawComments = memberPostCommentsMap[p.id] || [];
        const pComments = edEntry
          ? edEntry.comments.map((c) => ({ id: c.id, authorName: c.authorName, text: c.text, dateLabel: c.dateLabel || '' }))
          : rawComments.map((c) => ({
              id: c.id,
              authorName: c.authorName,
              text: c.text,
              dateLabel: formatCommentDateLabel(c.createdAt),
            }));
        const sortDate = getPostSortDate(p);
        const dateLabel = edEntry?.date || (sortDate !== '9999-99-99' ? sortDate : 'Sem data');

        const bannerText = `Registo #${uIdx + 1} · ${dateLabel} · Publicação (${p.authorName})${p.visibility === 'private_mentions' ? ' · Privada (Mencionados)' : p.approvedForOfficialDoc ? ' · Aprovada Dossier Oficial' : ''}`;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8);
        const bannerLines = doc.splitTextToSize(bannerText, 174) as string[];
        const bannerH = Math.max(7.8, bannerLines.length * 4.2 + 3.4);
        y = ensurePageSpace(doc, y, bannerH + 22);
        doc.setFillColor(...(p.approvedForOfficialDoc ? DEEP_NAVY : ROYAL_BLUE));
        doc.roundedRect(14, y, 182, bannerH, 1.5, 1.5, 'F');
        doc.setTextColor(255, 255, 255);
        bannerLines.forEach((line, lIdx) => {
          doc.text(line, 17, y + 5 + lIdx * 4.2);
        });
        y += bannerH + 4;

        const postTitle = p.title?.trim() || `Publicação de ${p.authorName}`;
        const titleLines = doc.splitTextToSize(postTitle, 180);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10.5);
        doc.setTextColor(...TEXT_DARK);
        y = writeWrappedParagraphLines(doc, titleLines, 14, y, 4.8);
        y += 1;

        const formattedPostBody = formatChronologicalSlicesText(
          p.content?.trim() || 'Sem descrição.',
          dateLabel !== 'Sem data' ? dateLabel : undefined
        );
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        doc.setTextColor(...TEXT_DARK);
        const contentLines = doc.splitTextToSize(formattedPostBody, 178);
        y = writeWrappedParagraphLines(doc, contentLines, 14, y, 4.4);
        y += 2;

        if (pComments.length > 0) {
          y = ensurePageSpace(doc, y, 12);
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(8);
          doc.setTextColor(...DEEP_NAVY);
          doc.text(`Comentários (${pComments.length}):`, 14, y);
          y += 4.5;
          for (let cIdx = 0; cIdx < pComments.length; cIdx++) {
            const c = pComments[cIdx];
            const prefix = `${cIdx + 1}. ${c.authorName}${c.dateLabel ? ` (${c.dateLabel})` : ''}: `;
            const commentLines = doc.splitTextToSize(`${prefix}${c.text}`, 174);
            y = ensurePageSpace(doc, y, Math.min(20, commentLines.length * 4.1 + 3));
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(8.2);
            doc.setTextColor(...TEXT_DARK);
            y = writeWrappedParagraphLines(doc, commentLines, 17, y, 4);
            y += 1;
          }
        }

        const rawPostUrls = p.imageUrls?.length ? p.imageUrls : p.imageUrl ? [p.imageUrl] : [];
        const rawPostPhotos = edEntry
          ? edEntry.photos.map((ph) => ({ url: ph.url, caption: ph.caption || postTitle }))
          : p.approvedForOfficialDoc || p.visibility === 'private_mentions'
            ? rawPostUrls.map((url, pIdx) => ({
                url,
                caption:
                  p.photoCaptions?.[pIdx]?.trim() ||
                  p.title?.trim() ||
                  formatChronologicalSlicesText(p.content) ||
                  `Publicação de ${p.authorName}`,
              }))
            : [];
        const uniquePostPhotos = claimUniquePhotos(rawPostPhotos, seenMemberPdfPhotoKeys);
        if (uniquePostPhotos.length > 0) {
          const loadedPoImgs = await Promise.all(
            uniquePostPhotos.map((ph) => fetchImageAsJpegDataUrl(ph.url).catch(() => null))
          );
          const readyPoPhotos = loadedPoImgs
            .map((photo, pIdx) => (photo ? { photo, caption: uniquePostPhotos[pIdx].caption } : null))
            .filter((item): item is { photo: LoadedPdfImage; caption: string } => item !== null);
          if (readyPoPhotos.length > 0) {
            y = await renderPhotoGridPairs(doc, readyPoPhotos, y);
          }
        }
      }

      doc.setDrawColor(226, 232, 240);
      doc.line(14, y, 196, y);
      y += 5;
    }
  }

  // Standalone Biography / Personal Document images not already rendered inside Stories, Events or Posts
  const approvedPhotos: ApprovedPhotoGalleryItem[] = claimUniquePhotos(
    (curatedDraft?.photos
      ? curatedDraft.photos.map((ph) => ({
          url: ph.url,
          caption: ph.caption,
          sourceLabel: ph.sourceLabel || member.fullName,
          date: ph.date,
        }))
      : personalDocs
          .filter(
            (d) =>
              d.fileType === 'image' &&
              (d.approvedForOfficialDoc !== false || d.scope === 'self')
          )
          .map((d) => ({
            url: d.fileUrl,
            caption: d.summary || d.title,
            sourceLabel: d.title,
            date: d.docDate,
          }))
    ).sort((a, b) => compareDateAsc(a.date, b.date)),
    seenMemberPdfPhotoKeys
  );

  // Detailed Individual Member Treasury Section (Contributions, Loans/Debts & Meeting Attendance)
  const memberContribsInput = options.contributions || [];
  const memberLoansInput = options.loans || [];
  const hasTreasuryContext = memberContribsInput.length > 0 || memberLoansInput.length > 0;
  if (hasTreasuryContext) {
    const memberContribs = memberContribsInput
      .filter(
        (c) =>
          !isLoanContributionCategory(c.category) &&
          matchesMemberTreasuryRecord(c, {
            memberId: member.id,
            linkedUid: member.linkedUid,
            fullName: member.fullName,
          })
      )
      .sort((a, b) =>
        compareTreasuryRecordsAscByEvent(
          { date: a.date, eventTitle: a.eventTitle, createdAt: a.createdAt, label: a.memberName },
          { date: b.date, eventTitle: b.eventTitle, createdAt: b.createdAt, label: b.memberName }
        )
      );
    const memberLoans = memberLoansInput
      .filter((l) =>
        matchesMemberTreasuryRecord(l, {
          memberId: member.id,
          linkedUid: member.linkedUid,
          fullName: member.fullName,
        })
      )
      .sort((a, b) =>
        compareTreasuryRecordsAscByEvent(
          { date: a.date, eventTitle: a.eventTitle, createdAt: a.createdAt, label: a.partyName },
          { date: b.date, eventTitle: b.eventTitle, createdAt: b.createdAt, label: b.partyName }
        )
      );

    const defaultRate = settings.defaultLoanInterestRate || 0;
    const defaultPeriod = settings.defaultLoanInterestPeriod || 'monthly';
    const confirmedAOA = memberContribs
      .filter((c) => c.status === 'confirmed')
      .reduce((acc, c) => acc + (c.amountAOA || 0), 0);
    const pendingAOA = memberContribs
      .filter((c) => c.status === 'pending')
      .reduce((acc, c) => acc + (c.amountAOA || 0), 0);
    const totalContributedAOA = confirmedAOA + pendingAOA;

    const memberLoansWithMetrics = memberLoans.map((l) => ({
      loan: l,
      metrics: calculateLoanMetrics(l, defaultRate, defaultPeriod),
    }));
    const openLoanBalanceAOA = memberLoansWithMetrics
      .filter((x) => x.loan.status !== 'settled')
      .reduce((acc, x) => acc + x.metrics.remainingWithInterestAOA, 0);

    const meetingEventsList = (options.events || []).filter(
      (ev) => ev.eventStatus !== 'cancelled' && isMeetingEvent(ev)
    );
    const normSelfName = normalizeText(member.fullName);
    const cachedAttMap =
      readOfflineSnapshot<Record<string, EventAttendance[]>>('meetingAttendancesByEvent') || {};
    let meetingsAttended = 0;
    for (const ev of meetingEventsList) {
      const fromOptions = (options.attendances || []).filter((a) => a.eventId === ev.id);
      const fromCache = cachedAttMap[ev.id] || [];
      const combined = fromOptions.length > 0 ? fromOptions : fromCache;
      const present = combined.some(
        (a) =>
          a.memberId === member.id ||
          (member.linkedUid && a.uid === member.linkedUid) ||
          (normSelfName && normalizeText(a.fullName) === normSelfName)
      );
      if (present) meetingsAttended += 1;
    }
    const attendancePct =
      meetingEventsList.length > 0
        ? Math.round((meetingsAttended / meetingEventsList.length) * 100)
        : 0;

    y = ensurePageSpace(doc, y, 36);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.8);
    doc.setTextColor(...DEEP_NAVY);
    doc.text('Situação Detalhada na Caixa da Família', 14, y);
    y += 4.5;

    const kpiW = 43.5;
    const kpiBoxes = [
      { label: 'Total Contribuído', val: formatAOA(totalContributedAOA) },
      { label: 'Confirmado', val: formatAOA(confirmedAOA) },
      {
        label: 'Contrib. / Assiduidade',
        val:
          meetingEventsList.length > 0
            ? `${memberContribs.length} contrib. · ${attendancePct}%`
            : `${memberContribs.length} contrib.`,
      },
      { label: 'Empréstimos / Dívidas', val: formatAOA(openLoanBalanceAOA) },
    ];
    kpiBoxes.forEach((b, i) => {
      const x = 14 + i * (kpiW + 2.6);
      doc.setFillColor(239, 246, 255);
      doc.setDrawColor(191, 219, 254);
      doc.roundedRect(x, y, kpiW, 15.5, 2, 2, 'FD');
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(...TEXT_MUTED);
      doc.text(b.label, x + 2.8, y + 5.5);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.8);
      doc.setTextColor(...DEEP_NAVY);
      doc.text(b.val, x + 2.8, y + 11.8);
    });
    y += 20;

    // Smooth wave chart for the individual member's treasury history
    const memberTimeline = buildMemberTreasuryWaveTimeline(
      {
        memberId: member.id,
        linkedUid: member.linkedUid,
        displayName: member.fullName,
      },
      memberContribsInput,
      memberLoansInput,
      meetingEventsList,
      cachedAttMap,
      allMembers
    );
    const memberWavePng = renderWaveChartToPngDataUrl(
      memberTimeline.points,
      MEMBER_WAVE_SERIES,
      {
        title: `Evolução Financeira Individual — ${member.fullName}`,
        subtitle:
          'Contribuições mensais comparadas com a média por contribuinte da família e empréstimos/dívidas.',
        widthPx: 1100,
        heightPx: 410,
      }
    );
    if (memberWavePng) {
      y = ensurePageSpace(doc, y, 75);
      doc.addImage(memberWavePng, 'PNG', 12, y, 186, 69.3);
      y += 74;
    }

    if (memberContribs.length > 0) {
      autoTable(doc, {
        startY: y,
        head: [['Data', 'Evento / Referência', 'Categoria', 'Origem', 'Original', 'Valor (Kz)', 'Estado']],
        body: [
          ...memberContribs.map((c) => [
            c.date || '—',
            c.eventTitle || c.reference || '—',
            c.category,
            c.fundOrigin || '—',
            c.currency !== 'AOA' ? `${c.amount} ${c.currency}` : formatAOA(c.amount),
            formatAOA(c.amountAOA),
            c.status === 'confirmed' ? 'Confirmado' : 'Pendente',
          ]),
          [
            'TOTAL',
            `${memberContribs.length} lançamento(s)`,
            '—',
            pendingAOA > 0 ? `Pendente: ${formatAOA(pendingAOA)}` : 'Sem pendências',
            '—',
            formatAOA(totalContributedAOA),
            '—',
          ],
        ],
        styles: { fontSize: 7.4, cellPadding: 2 },
        headStyles: { fillColor: [10, 46, 110], textColor: [255, 255, 255] },
        didParseCell: (data) => {
          if (data.section === 'body' && data.row.index === memberContribs.length) {
            data.cell.styles.fontStyle = 'bold';
            data.cell.styles.fillColor = [239, 246, 255];
            data.cell.styles.textColor = [10, 46, 110];
          }
        },
        columnStyles: {
          4: { halign: 'right' },
          5: { halign: 'right' },
          6: { halign: 'center' },
        },
        margin: { left: 14, right: 14, bottom: 20 },
      });
      y = getLastTableY(doc, y);
    } else {
      y = ensurePageSpace(doc, y, 10);
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(8.3);
      doc.setTextColor(...TEXT_MUTED);
      doc.text('Sem contribuições individuais registadas até à data.', 14, y);
      y += 6;
    }

    if (memberLoansWithMetrics.length > 0) {
      y = ensurePageSpace(doc, y, 20);
      autoTable(doc, {
        startY: y,
        head: [['Tipo', 'Data', 'Finalidade', 'Principal', 'Juros Acum.', 'Pago', 'Saldo c/ Juros', 'Estado']],
        body: memberLoansWithMetrics.map(({ loan, metrics }) => [
          loan.loanType === 'emprestimo_concedido' ? 'Empréstimo' : 'Dívida',
          loan.date || '—',
          loan.purpose || '—',
          formatAOA(loan.principalAOA),
          formatAOA(metrics.accumulatedInterestAOA),
          formatAOA(loan.paidAmountAOA),
          formatAOA(metrics.remainingWithInterestAOA),
          loan.status === 'settled'
            ? 'Liquidado'
            : loan.status === 'partially_paid'
            ? 'Parcial'
            : 'Em Aberto',
        ]),
        styles: { fontSize: 7.3, cellPadding: 2 },
        headStyles: { fillColor: [180, 83, 9], textColor: [255, 255, 255] },
        columnStyles: {
          3: { halign: 'right' },
          4: { halign: 'right' },
          5: { halign: 'right' },
          6: { halign: 'right' },
          7: { halign: 'center' },
        },
        margin: { left: 14, right: 14, bottom: 20 },
      });
      y = getLastTableY(doc, y);
    }
  }

  if (approvedPhotos.length > 0) {
    await renderOfficialPhotoGallerySection(
      doc,
      'Documentos Visuais & Registos Biográficos Anexos (Mais Antigo -> Mais Novo)',
      approvedPhotos,
      y
    );
  }

  addFooters(doc, settings);
  doc.save(`Historia_Pessoal_${member.memberCode}_${member.fullName.replace(/\s+/g, '_')}.pdf`);
}

export interface TreasuryPdfOptions {
  reportMode?: 'detailed' | 'summary';
  memberReportRows?: MemberTreasuryReportRow[];
}

export async function generateTreasuryPDF(
  contributionsInput: Contribution[],
  expensesInput: Expense[],
  enterprisesInput: FamilyEnterprise[],
  settings: FamilySettings,
  loansInput: FamilyLoan[] = [],
  curatedDraft?: PdfCuratedDraft,
  options?: TreasuryPdfOptions
) {
  const reportMode = options?.reportMode || 'detailed';
  const rowMap = curatedDraft?.rows
    ? new Map(curatedDraft.rows.map((r) => [r.id, r]))
    : null;
  const contributions = rowMap && reportMode === 'detailed'
    ? contributionsInput
        .filter((c) => rowMap.has(`contrib:${c.id}`))
        .map((c) => {
          const r = rowMap.get(`contrib:${c.id}`)!;
          return { ...c, fundOrigin: r.subtitle || c.fundOrigin };
        })
    : contributionsInput;
  const expenses =
    rowMap && reportMode === 'detailed'
      ? expensesInput
          .filter((e) => rowMap.has(`expense:${e.id}`))
          .map((e) => {
            const r = rowMap.get(`expense:${e.id}`)!;
            return { ...e, title: r.title || e.title };
          })
      : rowMap && reportMode === 'summary'
      ? expensesInput.filter((e) => rowMap.has(`summary_exp:${e.category || 'Outros'}`))
      : expensesInput;
  const loans =
    rowMap && reportMode === 'detailed'
      ? loansInput.filter((l) => rowMap.has(`loan:${l.id}`))
      : rowMap && reportMode === 'summary'
      ? loansInput.filter((l) => rowMap.has(`summary_loan:${l.id}`))
      : loansInput;
  const enterprises = rowMap && reportMode === 'detailed'
    ? enterprisesInput
        .filter((ent) => rowMap.has(`ent:${ent.id}`))
        .map((ent) => {
          const r = rowMap.get(`ent:${ent.id}`)!;
          return { ...ent, name: r.title || ent.name };
        })
    : enterprisesInput;

  const rawSummaryRows = (options?.memberReportRows || []).filter(
    (mr) => mr.contributionCount > 0
  );
  const summaryRows =
    rowMap && reportMode === 'summary'
      ? rawSummaryRows.filter((mr) => rowMap.has(`summary:${mr.memberKey}`))
      : rawSummaryRows;
  const sortedSummaryRows = [...summaryRows].sort((a, b) =>
    a.displayName.localeCompare(b.displayName, 'pt', { sensitivity: 'base' })
  );

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const defaultTitle =
    reportMode === 'summary'
      ? 'Relatório Resumo da Caixa da Família'
      : 'Relatório Detalhado da Caixa da Família';
  const defaultSubtitle =
    reportMode === 'summary'
      ? 'Resumo Alfabético (Apenas Contribuintes), Despesas por Categoria & Empréstimos / Dívidas'
      : 'Contribuições (Angola & Diáspora), Origens de Valores, Gastos, Empréstimos, Juros & Empresas';
  let y = await addDocumentHeader(
    doc,
    curatedDraft?.documentTitle || defaultTitle,
    curatedDraft?.documentSubtitle || defaultSubtitle,
    settings,
    'treasury'
  );

  const defaultRate = settings.defaultLoanInterestRate || 0;
  const defaultPeriod = settings.defaultLoanInterestPeriod || 'monthly';

  const ledger = computeTreasuryLedger(contributions, expenses, loans);
  const confirmedIn = ledger.totalRevenueWithInterestAOA;
  const pendingIn = ledger.pendingOperatingInAOA;
  const totalOut = ledger.totalEffectiveExpensesWithInterestAOA;
  const balance = ledger.balanceAOA;

  const loansWithMetrics = [...loans]
    .sort((a, b) =>
      compareTreasuryRecordsAscByEvent(
        { date: a.date, eventTitle: a.eventTitle, createdAt: a.createdAt, label: a.partyName },
        { date: b.date, eventTitle: b.eventTitle, createdAt: b.createdAt, label: b.partyName }
      )
    )
    .map((l) => ({
      loan: l,
      metrics: calculateLoanMetrics(l, defaultRate, defaultPeriod),
    }));

  const openLoansReceivable = loansWithMetrics
    .filter((x) => x.loan.loanType === 'emprestimo_concedido' && x.loan.status !== 'settled')
    .reduce((acc, x) => acc + x.metrics.remainingWithInterestAOA, 0);
  const openDebtsPayable = loansWithMetrics
    .filter((x) => x.loan.loanType === 'divida_contraida' && x.loan.status !== 'settled')
    .reduce((acc, x) => acc + x.metrics.remainingWithInterestAOA, 0);
  const totalInterestAccrued = loansWithMetrics.reduce(
    (acc, x) => acc + x.metrics.accumulatedInterestAOA,
    0
  );

  const boxW = 43;
  const boxes = [
    { label: 'Saldo em Caixa', val: formatAOA(balance) },
    { label: 'Receitas + Juros', val: formatAOA(confirmedIn) },
    { label: 'Despesas + Juros', val: formatAOA(totalOut) },
    { label: 'Empréstimos (c/ Juros)', val: formatAOA(openLoansReceivable) },
  ];

  boxes.forEach((b, i) => {
    const x = 14 + i * (boxW + 3.3);
    doc.setFillColor(236, 253, 245);
    doc.setDrawColor(167, 243, 208);
    doc.roundedRect(x, y, boxW, 17, 2, 2, 'FD');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...TEXT_MUTED);
    doc.text(b.label, x + 3, y + 6);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(12, 74, 62);
    doc.text(b.val, x + 3, y + 13);
  });

  y += 24;

  // Top wave comparison chart for Treasury Reports (Summary & Detailed)
  const treasuryWavePoints = buildMonthlyComparisonWaveSeries(
    contributions,
    expenses,
    loans,
    enterprises
  );
  const treasuryWavePng = renderWaveChartToPngDataUrl(
    treasuryWavePoints,
    COMPARISON_WAVE_SERIES,
    {
      title: 'Comparação Ondulada da Caixa da Família',
      subtitle:
        'Evolução mensal de receitas (contribuições), despesas, empréstimos concedidos e dívidas/empresas.',
      widthPx: 1100,
      heightPx: 440,
    }
  );
  if (treasuryWavePng) {
    y = ensurePageSpace(doc, y, 80);
    doc.addImage(treasuryWavePng, 'PNG', 12, y, 186, 74.4);
    y += 79;
  }

  if (sortedSummaryRows.length > 0) {
    y = ensurePageSpace(doc, y, 22);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(...DEEP_NAVY);
    doc.text(
      `Resumo por Membro — Ordem Alfabética (${sortedSummaryRows.length} membros)`,
      14,
      y
    );
    y += 4;
    const sumTotalAOA = sortedSummaryRows.reduce((s, r) => s + r.totalContributedAOA, 0);
    const sumConfirmedAOA = sortedSummaryRows.reduce((s, r) => s + r.confirmedAOA, 0);
    const sumContribCount = sortedSummaryRows.reduce((s, r) => s + r.contributionCount, 0);
    const totalMeetingsRef = sortedSummaryRows[0]?.totalMeetings || 0;
    const avgAttendance =
      totalMeetingsRef > 0
        ? Math.round(
            sortedSummaryRows.reduce((s, r) => s + r.attendancePct, 0) /
              sortedSummaryRows.length
          )
        : 0;

    autoTable(doc, {
      startY: y,
      head: [
        [
          'Membro (Ordem Alfabética)',
          'Total Contribuído',
          'Confirmado',
          'Nº Contrib.',
          'Reuniões',
          'Assiduidade',
          'Última Data',
        ],
      ],
      body: [
        ...sortedSummaryRows.map((r) => [
          r.displayName,
          formatAOA(r.totalContributedAOA),
          formatAOA(r.confirmedAOA),
          String(r.contributionCount),
          r.totalMeetings > 0 ? `${r.meetingsAttended} / ${r.totalMeetings}` : '—',
          r.totalMeetings > 0 ? `${r.attendancePct}%` : '—',
          r.lastContributionDate || '—',
        ]),
        [
          'TOTAL / MÉDIA GERAL',
          formatAOA(sumTotalAOA),
          formatAOA(sumConfirmedAOA),
          String(sumContribCount),
          totalMeetingsRef > 0 ? `${totalMeetingsRef} reuniões` : '—',
          totalMeetingsRef > 0 ? `${avgAttendance}% média` : '—',
          '—',
        ],
      ],
      styles: { fontSize: 8, cellPadding: 2.3 },
      headStyles: { fillColor: [10, 46, 110], textColor: [255, 255, 255] },
      didParseCell: (data) => {
        if (data.section === 'body' && data.row.index === sortedSummaryRows.length) {
          data.cell.styles.fontStyle = 'bold';
          data.cell.styles.fillColor = [239, 246, 255];
          data.cell.styles.textColor = [10, 46, 110];
        }
      },
      columnStyles: {
        1: { halign: 'right' },
        2: { halign: 'right' },
        3: { halign: 'center' },
        4: { halign: 'center' },
        5: { halign: 'center' },
      },
      margin: { left: 14, right: 14, bottom: 20 },
    });

    y = getLastTableY(doc, y);
  }

  if (reportMode === 'summary') {
    const expBreakdown = buildExpenseSummaryBreakdown(expenses);
    if (expBreakdown.byCategory.length > 0) {
      y = ensurePageSpace(doc, y, 22);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.5);
      doc.setTextColor(...DEEP_NAVY);
      doc.text(
        `Resumo de Despesas / Gastos por Categoria (${expenses.length} registos)`,
        14,
        y
      );
      y += 4;
      autoTable(doc, {
        startY: y,
        head: [['Categoria de Despesa', 'Nº Registos', 'Total (Kz)']],
        body: [
          ...expBreakdown.byCategory.map((cat) => [
            cat.category,
            String(cat.count),
            formatAOA(cat.totalAOA),
          ]),
          [
            `TOTAL (Pagas: ${formatAOA(expBreakdown.totalPaidAOA)} · Aprov.: ${formatAOA(expBreakdown.totalApprovedAOA)} · Pend.: ${formatAOA(expBreakdown.totalPendingAOA)})`,
            String(expenses.length),
            formatAOA(
              expBreakdown.totalPaidAOA +
                expBreakdown.totalApprovedAOA +
                expBreakdown.totalPendingAOA
            ),
          ],
        ],
        styles: { fontSize: 8.1, cellPadding: 2.3 },
        headStyles: { fillColor: [185, 28, 28], textColor: [255, 255, 255] },
        didParseCell: (data) => {
          if (data.section === 'body' && data.row.index === expBreakdown.byCategory.length) {
            data.cell.styles.fontStyle = 'bold';
            data.cell.styles.fillColor = [254, 242, 242];
            data.cell.styles.textColor = [127, 29, 29];
          }
        },
        columnStyles: {
          1: { halign: 'center' },
          2: { halign: 'right' },
        },
        margin: { left: 14, right: 14, bottom: 20 },
      });
      y = getLastTableY(doc, y);
    }

    if (loansWithMetrics.length > 0) {
      y = ensurePageSpace(doc, y, 22);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10.5);
      doc.setTextColor(...DEEP_NAVY);
      doc.text(
        `Resumo de Empréstimos & Dívidas (${loansWithMetrics.length} registos)`,
        14,
        y
      );
      y += 4;
      const totalPrincipalAOA = loansWithMetrics.reduce((s, x) => s + x.loan.principalAOA, 0);
      const totalPaidLoansAOA = loansWithMetrics.reduce((s, x) => s + x.loan.paidAmountAOA, 0);
      const totalRemainingLoansAOA = loansWithMetrics.reduce(
        (s, x) => s + x.metrics.remainingWithInterestAOA,
        0
      );
      autoTable(doc, {
        startY: y,
        head: [['Tipo', 'Parte / Membro', 'Data', 'Principal', 'Juros Acum.', 'Pago', 'Saldo c/ Juros', 'Estado']],
        body: [
          ...loansWithMetrics.map(({ loan, metrics }) => [
            loan.loanType === 'emprestimo_concedido' ? 'Empréstimo' : 'Dívida',
            loan.partyName,
            loan.date || '—',
            formatAOA(loan.principalAOA),
            formatAOA(metrics.accumulatedInterestAOA),
            formatAOA(loan.paidAmountAOA),
            formatAOA(metrics.remainingWithInterestAOA),
            loan.status === 'settled'
              ? 'Liquidado'
              : loan.status === 'partially_paid'
              ? 'Parcial'
              : 'Em Aberto',
          ]),
          [
            'TOTAL',
            `${loansWithMetrics.length} registo(s)`,
            '—',
            formatAOA(totalPrincipalAOA),
            formatAOA(totalInterestAccrued),
            formatAOA(totalPaidLoansAOA),
            formatAOA(totalRemainingLoansAOA),
            '—',
          ],
        ],
        styles: { fontSize: 7.4, cellPadding: 2 },
        headStyles: { fillColor: [180, 83, 9], textColor: [255, 255, 255] },
        didParseCell: (data) => {
          if (data.section === 'body' && data.row.index === loansWithMetrics.length) {
            data.cell.styles.fontStyle = 'bold';
            data.cell.styles.fillColor = [255, 251, 235];
            data.cell.styles.textColor = [120, 53, 15];
          }
        },
        columnStyles: {
          3: { halign: 'right' },
          4: { halign: 'right' },
          5: { halign: 'right' },
          6: { halign: 'right' },
          7: { halign: 'center' },
        },
        margin: { left: 14, right: 14, bottom: 20 },
      });
      y = getLastTableY(doc, y);
    }

    y = ensurePageSpace(doc, y, 16);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.1);
    doc.setTextColor(...TEXT_MUTED);
    doc.text(
      `Resumo financeiro global: Pendente contrib.: ${formatAOA(pendingIn)} · Despesas efetivas: ${formatAOA(totalOut)} · Empréstimos a receber: ${formatAOA(openLoansReceivable)} · Dívidas a pagar: ${formatAOA(openDebtsPayable)} · Juros acumulados: ${formatAOA(totalInterestAccrued)}`,
      14,
      y,
      { maxWidth: 182 }
    );
    addFooters(doc, settings);
    doc.save(`Resumo_Caixa_Ne_Nkanga_${new Date().toISOString().slice(0, 10)}.pdf`);
    return;
  }

  const sortedContributions = [...contributions].sort((a, b) =>
    compareTreasuryRecordsAscByEvent(
      { date: a.date, eventTitle: a.eventTitle, createdAt: a.createdAt, label: a.memberName },
      { date: b.date, eventTitle: b.eventTitle, createdAt: b.createdAt, label: b.memberName }
    )
  );
  y = ensurePageSpace(doc, y, 18);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(...DEEP_NAVY);
  doc.text(
    `Contribuições Detalhadas — Por Data e Evento (Mais Antigo → Mais Novo · ${sortedContributions.length})`,
    14,
    y
  );
  y += 4;
  autoTable(doc, {
    startY: y,
    head: [['Data', 'Membro / Evento', 'Origem do Valor', 'Região', 'Categoria', 'Valor (Kz)', 'Estado']],
    body: sortedContributions.map((c) => [
      c.date,
      c.eventTitle ? `${c.memberName} [Evento: ${c.eventTitle}]` : c.memberName,
      c.fundOrigin || c.category,
      `${c.originRegion} (${c.country})`,
      c.category,
      formatAOA(c.amountAOA),
      c.status === 'confirmed' ? 'Confirmado' : 'Pendente',
    ]),
    styles: { fontSize: 8, cellPadding: 2.4 },
    headStyles: { fillColor: [12, 74, 62], textColor: [255, 255, 255] },
    margin: { left: 14, right: 14, bottom: 20 },
  });

  y = getLastTableY(doc, y);

  const sortedExpenses = [...expenses].sort((a, b) =>
    compareTreasuryRecordsAscByEvent(
      { date: a.date, eventTitle: a.eventTitle, createdAt: a.createdAt, label: a.title },
      { date: b.date, eventTitle: b.eventTitle, createdAt: b.createdAt, label: b.title }
    )
  );
  y = ensurePageSpace(doc, y, 18);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(...DEEP_NAVY);
  doc.text(
    `Gastos / Despesas Detalhados — Por Data e Evento (Mais Antigo → Mais Novo · ${sortedExpenses.length})`,
    14,
    y
  );
  y += 4;
  autoTable(doc, {
    startY: y,
    head: [['Data', 'Descrição do Gasto', 'Categoria', 'Beneficiário', 'Valor (Kz)', 'Estado']],
    body: sortedExpenses.map((e) => [
      e.date,
      e.eventTitle ? `${e.title} [Evento: ${e.eventTitle}]` : e.title,
      e.category,
      e.beneficiary,
      formatAOA(e.amountAOA),
      e.status === 'paid' ? 'Pago' : e.status === 'approved' ? 'Aprovado' : 'Pendente',
    ]),
    styles: { fontSize: 8.2, cellPadding: 2.5 },
    headStyles: { fillColor: DEEP_NAVY, textColor: [255, 255, 255] },
    margin: { left: 14, right: 14, bottom: 20 },
  });

  y = getLastTableY(doc, y);

  // Event-by-Event chronological summary (oldest -> newest) when records are linked to events
  const eventAggMap = new Map<
    string,
    { title: string; firstDate: string; lastDate: string; inAOA: number; outAOA: number; count: number }
  >();
  for (const c of sortedContributions) {
    if (isLoanContributionCategory(c.category)) continue;
    if (!c.eventId && !c.eventTitle) continue;
    const key = c.eventId || `t:${normalizeText(c.eventTitle || '')}`;
    const item = eventAggMap.get(key) || {
      title: c.eventTitle || 'Evento',
      firstDate: c.date || '',
      lastDate: c.date || '',
      inAOA: 0,
      outAOA: 0,
      count: 0,
    };
    if (c.date && (!item.firstDate || c.date < item.firstDate)) item.firstDate = c.date;
    if (c.date && c.date > item.lastDate) item.lastDate = c.date;
    if (c.status === 'confirmed') item.inAOA += c.amountAOA;
    item.count += 1;
    eventAggMap.set(key, item);
  }
  for (const e of sortedExpenses) {
    if (isLoanExpenseCategory(e.category)) continue;
    if (!e.eventId && !e.eventTitle) continue;
    const key = e.eventId || `t:${normalizeText(e.eventTitle || '')}`;
    const item = eventAggMap.get(key) || {
      title: e.eventTitle || 'Evento',
      firstDate: e.date || '',
      lastDate: e.date || '',
      inAOA: 0,
      outAOA: 0,
      count: 0,
    };
    if (e.date && (!item.firstDate || e.date < item.firstDate)) item.firstDate = e.date;
    if (e.date && e.date > item.lastDate) item.lastDate = e.date;
    if (e.status === 'paid' || e.status === 'approved') item.outAOA += e.amountAOA;
    item.count += 1;
    eventAggMap.set(key, item);
  }
  const eventAggRows = Array.from(eventAggMap.values()).sort((a, b) =>
    compareTreasuryRecordsAscByEvent(
      { date: a.firstDate, eventTitle: a.title, label: a.title },
      { date: b.firstDate, eventTitle: b.title, label: b.title }
    )
  );
  if (eventAggRows.length > 0) {
    y = ensurePageSpace(doc, y, 18);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(...DEEP_NAVY);
    doc.text(
      `Resumo Cronológico por Evento (Mais Antigo → Mais Novo · ${eventAggRows.length})`,
      14,
      y
    );
    y += 4;
    autoTable(doc, {
      startY: y,
      head: [['Data Inicial', 'Evento', 'Entradas Conf.', 'Saídas Aprov./Pagas', 'Saldo Evento', 'Mov.']],
      body: eventAggRows.map((ev) => [
        ev.firstDate || '—',
        ev.title,
        formatAOA(ev.inAOA),
        formatAOA(ev.outAOA),
        formatAOA(ev.inAOA - ev.outAOA),
        String(ev.count),
      ]),
      styles: { fontSize: 8, cellPadding: 2.3 },
      headStyles: { fillColor: [21, 94, 239], textColor: [255, 255, 255] },
      columnStyles: {
        2: { halign: 'right' },
        3: { halign: 'right' },
        4: { halign: 'right' },
        5: { halign: 'center' },
      },
      margin: { left: 14, right: 14, bottom: 20 },
    });
    y = getLastTableY(doc, y);
  }

  if (loansWithMetrics.length > 0) {
    y = ensurePageSpace(doc, y, 18);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(...DEEP_NAVY);
    doc.text(
      `Empréstimos & Dívidas — Por Data e Evento (Mais Antigo → Mais Novo · ${loansWithMetrics.length})`,
      14,
      y
    );
    y += 4;
    autoTable(doc, {
      startY: y,
      head: [
        [
          'Tipo',
          'Devedor / Parte',
          'Origem Valor',
          'Datas (Empr. / Liq.)',
          'Principal',
          'Taxa & Juros Acum.',
          'Pago',
          'Saldo c/ Juros',
          'Estado',
        ],
      ],
      body: loansWithMetrics.map(({ loan: l, metrics: m }) => [
        l.loanType === 'emprestimo_concedido' ? 'Empréstimo' : 'Dívida',
        l.eventTitle ? `${l.partyName} [Evento: ${l.eventTitle}]` : l.partyName,
        l.fundOrigin || 'Caixa Familiar',
        `${l.date}${l.settledDate ? `\nLiq: ${l.settledDate}` : l.dueDate ? `\nVenc: ${l.dueDate}` : ''}`,
        formatAOA(l.principalAOA),
        `${formatInterestRateLabel(m.ratePercent, m.period)}\n+${m.accumulatedInterestRatePct}% (${formatAOA(m.accumulatedInterestAOA)})`,
        formatAOA(l.paidAmountAOA),
        formatAOA(m.remainingWithInterestAOA),
        l.status === 'settled' ? 'Liquidado' : l.status === 'partially_paid' ? 'Parcial' : 'Em Aberto',
      ]),
      styles: { fontSize: 7.4, cellPadding: 2.1 },
      headStyles: { fillColor: [180, 83, 9], textColor: [255, 255, 255] },
      margin: { left: 14, right: 14, bottom: 20 },
    });
    y = getLastTableY(doc, y);
    y = ensurePageSpace(doc, y, 10);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.2);
    doc.setTextColor(...TEXT_MUTED);
    doc.text(
      `Pendente contrib.: ${formatAOA(pendingIn)} · Juros acumulados: ${formatAOA(totalInterestAccrued)} · A receber: ${formatAOA(openLoansReceivable)} · Dívidas a pagar: ${formatAOA(openDebtsPayable)}`,
      14,
      y
    );
    y += 8;
  }

  if (enterprises.length > 0) {
    autoTable(doc, {
      startY: y,
      head: [['Empresa / Iniciativa', 'Setor', 'Localização', 'Gestor', 'Contrib. Anual (Kz)']],
      body: enterprises.map((ent) => [
        ent.name,
        ent.sector,
        ent.location,
        ent.managerName,
        formatAOA(ent.annualContributionAOA),
      ]),
      styles: { fontSize: 8.5, cellPadding: 2.8 },
      headStyles: { fillColor: GOLD_ACCENT, textColor: [15, 23, 42] },
      margin: { left: 14, right: 14, bottom: 20 },
    });
  }

  addFooters(doc, settings);
  doc.save(`Relatorio_Caixa_Ne_Nkanga_${new Date().toISOString().slice(0, 10)}.pdf`);
}

export interface HistoryPdfOptions {
  members?: FamilyMember[];
  posts?: SocialPost[];
  stories?: FamilyStory[];
  memberDocuments?: MemberUploadedDocument[];
  kinshipAssertions?: KinshipAssertion[];
  contributions?: Contribution[];
  expenses?: Expense[];
  loans?: FamilyLoan[];
  enterprises?: FamilyEnterprise[];
  eventCommentsByEvent?: Record<string, EventComment[]>;
  postCommentsByPost?: Record<string, PostComment[]>;
}

export interface OfficialElderDossierOptions {
  stories?: FamilyStory[];
  memberDocuments?: MemberUploadedDocument[];
  kinshipAssertions?: KinshipAssertion[];
  contributions?: Contribution[];
  expenses?: Expense[];
  loans?: FamilyLoan[];
  enterprises?: FamilyEnterprise[];
  eventCommentsByEvent?: Record<string, EventComment[]>;
  postCommentsByPost?: Record<string, PostComment[]>;
}

async function renderPhotoGridPairs(
  doc: jsPDF,
  items: { photo: LoadedPdfImage; caption: string }[],
  startY: number
): Promise<number> {
  if (items.length === 0) return startY;
  let y = startY;
  const pageHeight = doc.internal.pageSize.getHeight();
  const colWidth = 87;
  const colGap = 8;
  const maxImgH = 48;

  for (let i = 0; i < items.length; i += 2) {
    const rowPair = items.slice(i, i + 2);
    doc.setFontSize(7.2);
    const wrappedPerCol = rowPair.map(
      ({ caption }) => doc.splitTextToSize(caption, colWidth - 6) as string[]
    );
    const maxCapLines = Math.max(1, ...wrappedPerCol.map((lines) => lines.length));
    const cardHeight = maxImgH + 6 + maxCapLines * 3.8 + 2.5;

    if (y + cardHeight > pageHeight - 20) {
      doc.addPage();
      y = 20;
    }

    rowPair.forEach(({ photo }, colIdx) => {
      const x = 14 + colIdx * (colWidth + colGap);
      const ratio = photo.width / Math.max(1, photo.height);
      let drawW = colWidth - 4;
      let drawH = drawW / ratio;
      if (drawH > maxImgH - 2) {
        drawH = maxImgH - 2;
        drawW = drawH * ratio;
      }
      const offsetX = x + (colWidth - drawW) / 2;
      const offsetY = y + 2 + (maxImgH - drawH) / 2;

      doc.setFillColor(248, 250, 252);
      doc.setDrawColor(203, 213, 225);
      doc.roundedRect(x, y, colWidth, cardHeight, 2, 2, 'FD');
      doc.addImage(photo.dataUrl, 'JPEG', offsetX, offsetY, drawW, drawH, undefined, 'SLOW');

      const capLines = wrappedPerCol[colIdx] || [];
      capLines.forEach((line, lineIdx) => {
        doc.setFont('helvetica', lineIdx === 0 ? 'bold' : 'normal');
        doc.setFontSize(7.2);
        doc.setTextColor(...(lineIdx === 0 ? DEEP_NAVY : TEXT_MUTED));
        doc.text(line, x + colWidth / 2, y + maxImgH + 5.2 + lineIdx * 3.8, {
          align: 'center',
        });
      });
    });

    y += cardHeight + 5;
  }

  return y;
}

function writeWrappedParagraphLines(
  doc: jsPDF,
  lines: string[],
  x: number,
  startY: number,
  lineHeight = 4.6
): number {
  let y = startY;
  const pageHeight = doc.internal.pageSize.getHeight();
  for (const line of lines) {
    if (y > pageHeight - 20) {
      doc.addPage();
      y = 20;
    }
    doc.text(line, x, y);
    y += lineHeight;
  }
  return y;
}

async function buildUnifiedHistoricalOfficialPDF(
  events: FamilyEvent[],
  documents: FamilyDocument[],
  settings: FamilySettings,
  options: {
    members?: FamilyMember[];
    posts?: SocialPost[];
    stories?: FamilyStory[];
    memberDocuments?: MemberUploadedDocument[];
    contributions?: Contribution[];
    expenses?: Expense[];
    loans?: FamilyLoan[];
    enterprises?: FamilyEnterprise[];
    eventCommentsByEvent?: Record<string, EventComment[]>;
    postCommentsByPost?: Record<string, PostComment[]>;
  },
  outputFilename: string,
  curatedDraft?: PdfCuratedDraft,
  documentVariant: 'historical_dossier' | 'official_document' = 'historical_dossier'
) {
  const isOfficialDocument = documentVariant === 'official_document';
  const maxPhotosPerItem = isOfficialDocument ? 2 : Infinity;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  let y = await addDocumentHeader(
    doc,
    curatedDraft?.documentTitle ||
      (isOfficialDocument
        ? 'Documento Oficial Consolidado da Família Ne Nkanga'
        : 'Dossiê Histórico Completo da Família Ne Nkanga'),
    curatedDraft?.documentSubtitle ||
      (isOfficialDocument
        ? 'Registo Formal Textual: Atas, Eventos, Histórias & Publicações Aprovadas (Máx. 2 Fotos por Publicação)'
        : 'Arquivo Integral: Todas as Informações, Eventos, Histórias, Atas, Publicações Aprovadas & Todas as Fotografias'),
    settings,
    isOfficialDocument ? 'official' : 'dossier'
  );

  // Include smooth wave comparison chart right at the top of Official Documents & Historical Dossiers
  const topContribs = options.contributions || [];
  const topExpenses = options.expenses || [];
  const topLoans = options.loans || [];
  const topEnterprises = options.enterprises || [];
  if (topContribs.length > 0 || topExpenses.length > 0 || topLoans.length > 0) {
    const topWavePoints = buildMonthlyComparisonWaveSeries(
      topContribs,
      topExpenses,
      topLoans,
      topEnterprises
    );
    const topWavePng = renderWaveChartToPngDataUrl(
      topWavePoints,
      COMPARISON_WAVE_SERIES,
      {
        title: isOfficialDocument
          ? 'Panorama Financeiro Ondulado da Caixa da Família'
          : 'Evolução Mensal da Caixa — Dossiê Histórico',
        subtitle:
          'Comparação de receitas (contribuições), despesas, empréstimos concedidos e dívidas/empresas.',
        widthPx: 1100,
        heightPx: 420,
      }
    );
    if (topWavePng) {
      y = ensurePageSpace(doc, y, 77);
      doc.addImage(topWavePng, 'PNG', 12, y, 186, 71);
      y += 76;
    }
  }

  const curatedEntriesMap = curatedDraft?.entries
    ? new Map(curatedDraft.entries.map((e) => [e.id, e]))
    : null;
  const seenUnifiedPhotoKeys = new Set<string>();

  const sortedEvents = [...events]
    .filter(
      (ev) =>
        isEventEligibleForFamilyDossier(ev) &&
        (!curatedEntriesMap || curatedEntriesMap.has(`event:${ev.id}`))
    )
    .map((ev) => {
      const ed = curatedEntriesMap?.get(`event:${ev.id}`);
      if (!ed) return ev;
      return {
        ...ev,
        title: ed.title || ev.title,
        date: ed.date || ev.date,
        summary: ed.body,
        imageUrls: ed.photos.map((ph) => ph.url),
        photoCaptions: ed.photos.map((ph) => ph.caption),
      };
    })
    .sort((a, b) => compareDateAsc(a.date, b.date));

  const sortedStories = [...(options.stories || [])]
    .filter((s) => !curatedEntriesMap || curatedEntriesMap.has(`story:${s.id}`))
    .map((s) => {
      const ed = curatedEntriesMap?.get(`story:${s.id}`);
      if (!ed) return s;
      return {
        ...s,
        title: ed.title || s.title,
        eraOrDate: ed.date || s.eraOrDate,
        body: ed.body,
        photos: ed.photos.map((ph) => ({ url: ph.url, caption: ph.caption })),
      };
    })
    .sort((a, b) => compareDateAsc(a.eraOrDate, b.eraOrDate));

  const approvedDocs = [...documents]
    .filter(
      (d) =>
        d.approvedByElders !== false &&
        (!curatedEntriesMap || curatedEntriesMap.has(`doc:${d.id}`))
    )
    .map((d) => {
      const ed = curatedEntriesMap?.get(`doc:${d.id}`);
      if (!ed) return d;
      return { ...d, title: ed.title || d.title, issueDate: ed.date || d.issueDate, summary: ed.body };
    })
    .sort((a, b) => compareDateAsc(a.issueDate, b.issueDate));

  const approvedMemberDocs = [...(options.memberDocuments || [])]
    .filter(
      (d) =>
        (d.scope === 'family' || d.approvedForOfficialDoc === true) &&
        (!curatedEntriesMap || curatedEntriesMap.has(`mdoc:${d.id}`))
    )
    .map((d) => {
      const ed = curatedEntriesMap?.get(`mdoc:${d.id}`);
      if (!ed) return d;
      return { ...d, title: ed.title || d.title, docDate: ed.date || d.docDate, summary: ed.body };
    })
    .sort((a, b) => compareDateAsc(a.docDate, b.docDate));

  const approvedPosts = [...(options.posts || [])]
    .filter(
      (p) =>
        isPostEligibleForFamilyDossier(p) &&
        (!curatedEntriesMap || curatedEntriesMap.has(`post:${p.id}`))
    )
    .map((p) => {
      const ed = curatedEntriesMap?.get(`post:${p.id}`);
      if (!ed) return p;
      return {
        ...p,
        title: ed.title || p.title,
        referenceDate: ed.date && ed.date !== 'Sem data' ? ed.date : p.referenceDate,
        content: ed.body,
        imageUrls: ed.photos.map((ph) => ph.url),
        photoCaptions: ed.photos.map((ph) => ph.caption),
      };
    })
    .sort((a, b) => compareDateAsc(getPostSortDate(a), getPostSortDate(b)));

  // Fetch all event & approved post comments (oldest -> newest)
  const [eventCommentsMap, postCommentsMap] = await Promise.all([
    fetchEventCommentsMap(sortedEvents, options.eventCommentsByEvent),
    fetchPostCommentsMap(approvedPosts, options.postCommentsByPost),
  ]);

  const effectiveEventCommentCount = sortedEvents.reduce((sum, ev) => {
    const ed = curatedEntriesMap?.get(`event:${ev.id}`);
    return sum + (ed ? ed.comments.length : (eventCommentsMap[ev.id] || []).length);
  }, 0);
  const effectivePostCommentCount = approvedPosts.reduce((sum, p) => {
    const ed = curatedEntriesMap?.get(`post:${p.id}`);
    return sum + (ed ? ed.comments.length : (postCommentsMap[p.id] || []).length);
  }, 0);
  const totalCommentsCount = effectiveEventCommentCount + effectivePostCommentCount;

  // Executive Historical Archive Summary Cards (Distinct from Member Dossiers)
  const dossierStats = [
    { label: 'Eventos Cronológicos', val: String(sortedEvents.length) },
    { label: 'Comentários em Eventos', val: String(totalCommentsCount) },
    { label: 'Histórias & Crónicas', val: String(sortedStories.length) },
    { label: 'Atas & Documentos', val: String(approvedDocs.length + approvedMemberDocs.length) },
  ];
  const statW = 43;
  dossierStats.forEach((st, idx) => {
    const sx = 14 + idx * (statW + 3.3);
    doc.setFillColor(255, 251, 235);
    doc.setDrawColor(245, 158, 11);
    doc.roundedRect(sx, y, statW, 15, 2, 2, 'FD');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.4);
    doc.setTextColor(...TEXT_MUTED);
    doc.text(st.label, sx + 3.5, y + 5.5);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(...DEEP_NAVY);
    doc.text(st.val, sx + 3.5, y + 12);
  });
  y += 22;

  // SECTION 1: UNIFIED CHRONOLOGICAL TIMELINE (Events, Stories, Documents, Uploaded Docs & Approved Posts — Oldest -> Newest, NOT grouped by category)
  type UnifiedDossierEntry =
    | { kind: 'event'; sortDate: string; item: FamilyEvent }
    | { kind: 'story'; sortDate: string; item: FamilyStory }
    | { kind: 'doc'; sortDate: string; item: FamilyDocument }
    | { kind: 'mdoc'; sortDate: string; item: MemberUploadedDocument }
    | { kind: 'post'; sortDate: string; item: SocialPost };

  const unifiedDossierEntries: UnifiedDossierEntry[] = [
    ...sortedEvents.map((item) => ({ kind: 'event' as const, sortDate: item.date || '9999-99-99', item })),
    ...sortedStories.map((item) => ({ kind: 'story' as const, sortDate: item.eraOrDate || '9999-99-99', item })),
    ...approvedDocs.map((item) => ({ kind: 'doc' as const, sortDate: item.issueDate || '9999-99-99', item })),
    ...approvedMemberDocs.map((item) => ({ kind: 'mdoc' as const, sortDate: item.docDate || '9999-99-99', item })),
    ...approvedPosts.map((item) => ({ kind: 'post' as const, sortDate: getPostSortDate(item), item })),
  ].sort((a, b) => compareDateAsc(a.sortDate, b.sortDate));

  y = ensurePageSpace(doc, y, 22);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.5);
  doc.setTextColor(...DEEP_NAVY);
  doc.text(
    `1. Cronologia Unificada de Acontecimentos (Mais Antigo -> Mais Novo · ${unifiedDossierEntries.length})`,
    14,
    y
  );
  y += 6;

  if (unifiedDossierEntries.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(9);
    doc.setTextColor(...TEXT_MUTED);
    doc.text('Nenhum acontecimento, história, ata ou publicação registada até ao momento.', 14, y);
    y += 8;
  } else {
    for (let uIdx = 0; uIdx < unifiedDossierEntries.length; uIdx++) {
      const entry = unifiedDossierEntries[uIdx];

      if (entry.kind === 'event') {
        const ev = entry.item;
        const edEntry = curatedEntriesMap?.get(`event:${ev.id}`);
        const evComments = edEntry
          ? edEntry.comments.map((c) => ({ authorName: c.authorName, dateStr: c.dateLabel || '', text: c.text }))
          : (eventCommentsMap[ev.id] || []).map((c) => ({
              authorName: c.authorName,
              dateStr: formatCommentDateLabel(c.createdAt),
              text: c.text,
            }));
        const evStatusLabel = ev.isHistorical
          ? 'Marco Histórico'
          : ev.eventStatus === 'planned'
          ? 'Planeado'
          : 'Realizado';

        const bannerColor: [number, number, number] = ev.isHistorical ? DEEP_NAVY : ROYAL_BLUE;
        const metaBanner = `Acontecimento #${uIdx + 1} · ${ev.date} · ${evStatusLabel} · ${ev.eventType} · ${ev.location}`;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.2);
        const metaBannerLines = doc.splitTextToSize(metaBanner, 174) as string[];
        const metaBannerH = Math.max(8.2, metaBannerLines.length * 4.3 + 3.6);
        y = ensurePageSpace(doc, y, metaBannerH + 26);
        doc.setFillColor(...bannerColor);
        doc.roundedRect(14, y, 182, metaBannerH, 1.5, 1.5, 'F');
        doc.setTextColor(255, 255, 255);
        metaBannerLines.forEach((line, lIdx) => {
          doc.text(line, 17, y + 5.2 + lIdx * 4.3);
        });
        y += metaBannerH + 4.3;

        const titleLines = doc.splitTextToSize(ev.title, 180);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(11);
        doc.setTextColor(...TEXT_DARK);
        y = writeWrappedParagraphLines(doc, titleLines, 14, y, 5);
        y += 1;

        const formattedEventSummary =
          formatChronologicalSlicesText(ev.summary?.trim(), ev.date) || 'Sem descrição adicional registada.';
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9.2);
        doc.setTextColor(...TEXT_DARK);
        const summaryLines = doc.splitTextToSize(formattedEventSummary, 178);
        y = writeWrappedParagraphLines(doc, summaryLines, 14, y, 4.5);
        y += 2.5;

        y = ensurePageSpace(doc, y, 14);
        doc.setFillColor(248, 250, 252);
        doc.setDrawColor(226, 232, 240);
        doc.roundedRect(14, y, 182, 7, 1.2, 1.2, 'FD');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.2);
        doc.setTextColor(...DEEP_NAVY);
        doc.text(`Comentários do Evento (${evComments.length})`, 17, y + 4.8);
        y += 10.5;

        if (evComments.length === 0) {
          doc.setFont('helvetica', 'italic');
          doc.setFontSize(8.2);
          doc.setTextColor(...TEXT_MUTED);
          doc.text('Sem comentários registados neste evento.', 17, y);
          y += 5.5;
        } else {
          for (let cIdx = 0; cIdx < evComments.length; cIdx++) {
            const c = evComments[cIdx];
            const authorPrefix = `${cIdx + 1}. ${c.authorName}${c.dateStr ? ` (${c.dateStr})` : ''}: `;
            const commentLines = doc.splitTextToSize(`${authorPrefix}${c.text}`, 174);
            y = ensurePageSpace(doc, y, Math.min(20, commentLines.length * 4.2 + 3));
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(8.4);
            doc.setTextColor(...TEXT_DARK);
            y = writeWrappedParagraphLines(doc, commentLines, 17, y, 4.1);
            y += 1;
          }
          y += 1.5;
        }

        const rawEventInline = edEntry
          ? edEntry.photos.map((ph) => ({ url: ph.url, caption: ph.caption || `${ev.title} (${ev.date})` }))
          : ev.approvedForOfficialDoc !== false
            ? (ev.imageUrls || []).map((url, pIdx) => ({
                url,
                caption: ev.photoCaptions?.[pIdx]?.trim() || `Fotografia ${pIdx + 1} · ${ev.title} (${ev.date})`,
              }))
            : [];
        const uniqueEventInline = claimUniquePhotos(rawEventInline, seenUnifiedPhotoKeys);
        const selectedEventInline =
          uniqueEventInline.length > maxPhotosPerItem ? uniqueEventInline.slice(0, maxPhotosPerItem) : uniqueEventInline;
        const omittedEventPhotos = Math.max(0, uniqueEventInline.length - selectedEventInline.length);
        if (selectedEventInline.length > 0) {
          const loadedImgs = await Promise.all(
            selectedEventInline.map((ph) => fetchImageAsJpegDataUrl(ph.url).catch(() => null))
          );
          const readyPhotos = loadedImgs
            .map((photo, pIdx) => (photo ? { photo, caption: selectedEventInline[pIdx].caption } : null))
            .filter((item): item is { photo: LoadedPdfImage; caption: string } => item !== null);
          if (readyPhotos.length > 0) {
            y = ensurePageSpace(doc, y, 16);
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(8.5);
            doc.setTextColor(...ROYAL_BLUE);
            doc.text(
              isOfficialDocument
                ? `Fotografias Selecionadas (${readyPhotos.length} de ${uniqueEventInline.length} · Documento Oficial):`
                : `Fotografias do Evento (${readyPhotos.length}):`,
              14,
              y
            );
            y += 4;
            y = await renderPhotoGridPairs(doc, readyPhotos, y);
          }
          if (omittedEventPhotos > 0) {
            y = ensurePageSpace(doc, y, 7);
            doc.setFont('helvetica', 'italic');
            doc.setFontSize(7.8);
            doc.setTextColor(...TEXT_MUTED);
            doc.text(
              `Nota: Documento Oficial apresenta apenas as 2 primeiras fotografias (+${omittedEventPhotos} disponíveis no Dossiê Histórico Completo).`,
              14,
              y
            );
            y += 4.5;
          }
        }
      } else if (entry.kind === 'story') {
        const s = entry.item;
        const storyMeta = [
          `Acontecimento #${uIdx + 1}`,
          s.eraOrDate,
          `História (${s.category})`,
          s.narrator ? `Narr.: ${s.narrator}` : null,
          s.village || s.location,
        ]
          .filter(Boolean)
          .join(' · ');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.2);
        const storyMetaLines = doc.splitTextToSize(storyMeta, 174) as string[];
        const storyBannerH = Math.max(8, storyMetaLines.length * 4.3 + 3.5);
        y = ensurePageSpace(doc, y, storyBannerH + 22);
        doc.setFillColor(88, 28, 135);
        doc.roundedRect(14, y, 182, storyBannerH, 1.5, 1.5, 'F');
        doc.setTextColor(255, 255, 255);
        storyMetaLines.forEach((line, lIdx) => {
          doc.text(line, 17, y + 5.2 + lIdx * 4.3);
        });
        y += storyBannerH + 4;

        const sTitleLines = doc.splitTextToSize(s.title, 180);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10.8);
        doc.setTextColor(...TEXT_DARK);
        y = writeWrappedParagraphLines(doc, sTitleLines, 14, y, 5);

        if (s.relatedMemberNames && s.relatedMemberNames.length > 0) {
          doc.setFont('helvetica', 'italic');
          doc.setFontSize(8.2);
          doc.setTextColor(88, 28, 135);
          const relLines = doc.splitTextToSize(`Membros citados: ${s.relatedMemberNames.join(', ')}`, 178);
          y = writeWrappedParagraphLines(doc, relLines, 14, y, 4.1);
        }

        const formattedStoryBody = formatChronologicalSlicesText(s.body || '', s.eraOrDate);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9.2);
        doc.setTextColor(...TEXT_DARK);
        const bodyLines = doc.splitTextToSize(formattedStoryBody, 178);
        y = writeWrappedParagraphLines(doc, bodyLines, 14, y + 1, 4.5);
        y += 3;

        const edStoryEntry = curatedEntriesMap?.get(`story:${s.id}`);
        const rawStoryInline = edStoryEntry
          ? edStoryEntry.photos.map((ph) => ({ url: ph.url, caption: ph.caption?.trim() || `${s.title} (${s.eraOrDate})` }))
          : s.approvedForOfficialDoc !== false
            ? (s.photos || []).map((ph) => ({ url: ph.url, caption: ph.caption?.trim() || `${s.title} (${s.eraOrDate})` }))
            : [];
        const uniqueStoryInline = claimUniquePhotos(rawStoryInline, seenUnifiedPhotoKeys);
        const selectedStoryInline =
          uniqueStoryInline.length > maxPhotosPerItem ? uniqueStoryInline.slice(0, maxPhotosPerItem) : uniqueStoryInline;
        const omittedStoryPhotos = Math.max(0, uniqueStoryInline.length - selectedStoryInline.length);
        if (selectedStoryInline.length > 0) {
          const loadedStoryImgs = await Promise.all(
            selectedStoryInline.map((ph) => fetchImageAsJpegDataUrl(ph.url).catch(() => null))
          );
          const readyStoryPhotos = loadedStoryImgs
            .map((photo, pIdx) => (photo ? { photo, caption: selectedStoryInline[pIdx].caption } : null))
            .filter((item): item is { photo: LoadedPdfImage; caption: string } => item !== null);
          if (readyStoryPhotos.length > 0) {
            y = await renderPhotoGridPairs(doc, readyStoryPhotos, y);
          }
          if (omittedStoryPhotos > 0) {
            y = ensurePageSpace(doc, y, 7);
            doc.setFont('helvetica', 'italic');
            doc.setFontSize(7.8);
            doc.setTextColor(...TEXT_MUTED);
            doc.text(
              `Nota: Documento Oficial apresenta apenas as 2 primeiras fotografias (+${omittedStoryPhotos} disponíveis no Dossiê Histórico Completo).`,
              14,
              y
            );
            y += 4.5;
          }
        }
      } else if (entry.kind === 'doc') {
        const d = entry.item;
        const docBanner = `Acontecimento #${uIdx + 1} · ${d.issueDate} · ${d.category}${d.referenceCode ? ` · Ref. ${d.referenceCode}` : ''} · Por ${d.authorName}`;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.2);
        const docBannerLines = doc.splitTextToSize(docBanner, 174) as string[];
        const docBannerH = Math.max(8, docBannerLines.length * 4.3 + 3.5);
        y = ensurePageSpace(doc, y, docBannerH + 16);
        doc.setFillColor(15, 76, 92);
        doc.roundedRect(14, y, 182, docBannerH, 1.5, 1.5, 'F');
        doc.setTextColor(255, 255, 255);
        docBannerLines.forEach((line, lIdx) => {
          doc.text(line, 17, y + 5.2 + lIdx * 4.3);
        });
        y += docBannerH + 4;

        const dTitleLines = doc.splitTextToSize(d.title, 180);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10.6);
        doc.setTextColor(...TEXT_DARK);
        y = writeWrappedParagraphLines(doc, dTitleLines, 14, y, 4.8);

        if (d.summary) {
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(9);
          doc.setTextColor(...TEXT_DARK);
          const dBodyLines = doc.splitTextToSize(formatChronologicalSlicesText(d.summary, d.issueDate), 178);
          y = writeWrappedParagraphLines(doc, dBodyLines, 14, y + 1, 4.4);
          y += 2;
        }
      } else if (entry.kind === 'mdoc') {
        const d = entry.item;
        const mBanner = `Acontecimento #${uIdx + 1} · ${d.docDate} · Anexo (${d.category}) · ${d.uploadedByName}`;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.2);
        const mBannerLines = doc.splitTextToSize(mBanner, 174) as string[];
        const mBannerH = Math.max(8, mBannerLines.length * 4.3 + 3.5);
        y = ensurePageSpace(doc, y, mBannerH + 16);
        doc.setFillColor(51, 65, 85);
        doc.roundedRect(14, y, 182, mBannerH, 1.5, 1.5, 'F');
        doc.setTextColor(255, 255, 255);
        mBannerLines.forEach((line, lIdx) => {
          doc.text(line, 17, y + 5.2 + lIdx * 4.3);
        });
        y += mBannerH + 4;

        const mTitleLines = doc.splitTextToSize(d.title, 180);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(10.4);
        doc.setTextColor(...TEXT_DARK);
        y = writeWrappedParagraphLines(doc, mTitleLines, 14, y, 4.8);

        const mDesc = d.summary || (d.scope === 'family' ? 'Arquivo documental da família.' : `Associado a ${d.targetMemberName || 'membro'}.`);
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        doc.setTextColor(...TEXT_DARK);
        const mLines = doc.splitTextToSize(mDesc, 178);
        y = writeWrappedParagraphLines(doc, mLines, 14, y + 1, 4.4);
        y += 2;
      } else {
        const p = entry.item;
        const edEntry = curatedEntriesMap?.get(`post:${p.id}`);
        const pComments = edEntry
          ? edEntry.comments.map((c) => ({ authorName: c.authorName, dateStr: c.dateLabel || '', text: c.text }))
          : (postCommentsMap[p.id] || []).map((c) => ({
              authorName: c.authorName,
              dateStr: formatCommentDateLabel(c.createdAt),
              text: c.text,
            }));
        const sortDate = getPostSortDate(p);
        const dateLabel = edEntry?.date || (sortDate !== '9999-99-99' ? sortDate : 'Sem data');

        const metaBanner = `Acontecimento #${uIdx + 1} · ${dateLabel} · Publicação (${p.authorName})${p.authorLocation ? ` · ${p.authorLocation}` : ''}`;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.2);
        const postBannerLines = doc.splitTextToSize(metaBanner, 174) as string[];
        const postBannerH = Math.max(8.2, postBannerLines.length * 4.3 + 3.6);
        y = ensurePageSpace(doc, y, postBannerH + 26);
        doc.setFillColor(15, 58, 128);
        doc.roundedRect(14, y, 182, postBannerH, 1.5, 1.5, 'F');
        doc.setTextColor(255, 255, 255);
        postBannerLines.forEach((line, lIdx) => {
          doc.text(line, 17, y + 5.2 + lIdx * 4.3);
        });
        y += postBannerH + 4.3;

        const postTitle = p.title?.trim() || `Publicação de ${p.authorName}`;
        const titleLines = doc.splitTextToSize(postTitle, 180);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(11);
        doc.setTextColor(...TEXT_DARK);
        y = writeWrappedParagraphLines(doc, titleLines, 14, y, 5);
        y += 1;

        const formattedPostBody =
          formatChronologicalSlicesText(p.content?.trim(), dateLabel !== 'Sem data' ? dateLabel : undefined) ||
          'Sem descrição adicional registada.';
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9.2);
        doc.setTextColor(...TEXT_DARK);
        const contentLines = doc.splitTextToSize(formattedPostBody, 178);
        y = writeWrappedParagraphLines(doc, contentLines, 14, y, 4.5);
        y += 2.5;

        y = ensurePageSpace(doc, y, 14);
        doc.setFillColor(248, 250, 252);
        doc.setDrawColor(226, 232, 240);
        doc.roundedRect(14, y, 182, 7, 1.2, 1.2, 'FD');
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(8.2);
        doc.setTextColor(...DEEP_NAVY);
        doc.text(`Comentários da Publicação (${pComments.length})`, 17, y + 4.8);
        y += 10.5;

        if (pComments.length === 0) {
          doc.setFont('helvetica', 'italic');
          doc.setFontSize(8.2);
          doc.setTextColor(...TEXT_MUTED);
          doc.text('Sem comentários registados nesta publicação.', 17, y);
          y += 5.5;
        } else {
          for (let cIdx = 0; cIdx < pComments.length; cIdx++) {
            const c = pComments[cIdx];
            const authorPrefix = `${cIdx + 1}. ${c.authorName}${c.dateStr ? ` (${c.dateStr})` : ''}: `;
            const commentLines = doc.splitTextToSize(`${authorPrefix}${c.text}`, 174);
            y = ensurePageSpace(doc, y, Math.min(20, commentLines.length * 4.2 + 3));
            doc.setFont('helvetica', 'normal');
            doc.setFontSize(8.4);
            doc.setTextColor(...TEXT_DARK);
            y = writeWrappedParagraphLines(doc, commentLines, 17, y, 4.1);
            y += 1;
          }
          y += 1.5;
        }

        const postUrls = p.imageUrls?.length ? p.imageUrls : p.imageUrl ? [p.imageUrl] : [];
        const rawPostInline = edEntry
          ? edEntry.photos.map((ph) => ({ url: ph.url, caption: ph.caption?.trim() || `${postTitle} (${dateLabel})` }))
          : postUrls.map((url, pIdx) => ({
              url,
              caption: p.photoCaptions?.[pIdx]?.trim() || `Fotografia ${pIdx + 1} · ${postTitle} (${dateLabel})`,
            }));
        const uniquePostInline = claimUniquePhotos(rawPostInline, seenUnifiedPhotoKeys);
        const selectedPostInline =
          uniquePostInline.length > maxPhotosPerItem ? uniquePostInline.slice(0, maxPhotosPerItem) : uniquePostInline;
        const omittedPostPhotos = Math.max(0, uniquePostInline.length - selectedPostInline.length);
        if (selectedPostInline.length > 0) {
          const loadedImgs = await Promise.all(
            selectedPostInline.map((ph) => fetchImageAsJpegDataUrl(ph.url).catch(() => null))
          );
          const readyPhotos = loadedImgs
            .map((photo, pIdx) => (photo ? { photo, caption: selectedPostInline[pIdx].caption } : null))
            .filter((item): item is { photo: LoadedPdfImage; caption: string } => item !== null);
          if (readyPhotos.length > 0) {
            y = ensurePageSpace(doc, y, 16);
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(8.5);
            doc.setTextColor(...ROYAL_BLUE);
            doc.text(
              isOfficialDocument
                ? `Fotografias Selecionadas (${readyPhotos.length} de ${uniquePostInline.length} · Documento Oficial):`
                : `Fotografias da Publicação (${readyPhotos.length}):`,
              14,
              y
            );
            y += 4;
            y = await renderPhotoGridPairs(doc, readyPhotos, y);
          }
          if (omittedPostPhotos > 0) {
            y = ensurePageSpace(doc, y, 7);
            doc.setFont('helvetica', 'italic');
            doc.setFontSize(7.8);
            doc.setTextColor(...TEXT_MUTED);
            doc.text(
              `Nota: Documento Oficial apresenta apenas as 2 primeiras fotografias (+${omittedPostPhotos} disponíveis no Dossiê Histórico Completo).`,
              14,
              y
            );
            y += 4.5;
          }
        }
      }

      doc.setDrawColor(226, 232, 240);
      doc.line(14, y, 196, y);
      y += 6;
    }
  }

  // SECTION 2: Family Members, Genealogical Tree & Direct Relations (Parents, Siblings, Children & Grandchildren)
  const uniqueMembers = deduplicateFamilyMembers(options.members || []);
  let nextSectionNumber = 2;
  if (uniqueMembers.length > 0) {
    const memberAvatars = await preloadMemberAvatarMap(uniqueMembers);
    const generationGroups = organizeMembersByGeneration(uniqueMembers);

    y = ensurePageSpace(doc, y, 28);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11.5);
    doc.setTextColor(...DEEP_NAVY);
    doc.text(
      `${nextSectionNumber}. Árvore Genealógica, Membros & Relações Familiares (${uniqueMembers.length} membros · ${generationGroups.length} gerações)`,
      14,
      y
    );
    y += 5;

    for (const group of generationGroups) {
      y = ensurePageSpace(doc, y, 24);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.setTextColor(...ROYAL_BLUE);
      doc.text(`${group.label} (${group.members.length})`, 14, y);
      y += 3;

      autoTable(doc, {
        startY: y,
        head: [
          [
            'Foto',
            'Membro, Género & Estado',
            'Relações Familiares (Pais, Irmãos/Irmãs, Filhos/Filhas & Netos/Netas)',
          ],
        ],
        body: group.members.map((m) => {
          const rel = getDirectFamilyRelations(m, uniqueMembers);
          return [
            '',
            `${m.fullName} (${m.memberCode})\n${formatGenderLabel(m.gender)} · ${formatVitalBadgeShort(m.vitalStatus, m.gender)}\n${getLineageShortLabel(m.lineageType)} · Aldeia ${m.originVillage}`,
            rel.compactBlockText,
          ];
        }),
        styles: {
          fontSize: 7.8,
          cellPadding: 2.5,
          valign: 'middle',
          minCellHeight: 16,
          textColor: TEXT_DARK,
        },
        columnStyles: {
          0: { cellWidth: 18, halign: 'center' },
          1: { cellWidth: 52 },
          2: { cellWidth: 112 },
        },
        headStyles: { fillColor: DEEP_NAVY, textColor: [255, 255, 255] },
        alternateRowStyles: { fillColor: LIGHT_SLATE },
        margin: { left: 14, right: 14, bottom: 20 },
        didDrawCell: (data) => {
          if (data.section === 'body' && data.column.index === 0) {
            const rowMember = group.members[data.row.index];
            if (rowMember) {
              drawPdfAvatarCell(
                doc,
                memberAvatars.get(rowMember.id),
                rowMember.fullName,
                data.cell.x,
                data.cell.y,
                data.cell.width,
                data.cell.height,
                13.5
              );
            }
          }
        },
      });
      y = getLastTableY(doc, y);
    }
    nextSectionNumber += 1;
  }

  // Standalone Approved Photo Documents not already shown inside Events, Stories, or Posts
  const rawStandaloneGallery: ApprovedPhotoGalleryItem[] = curatedDraft?.photos
    ? curatedDraft.photos.map((ph) => ({
        url: ph.url,
        caption: ph.caption,
        sourceLabel: ph.sourceLabel || 'Anexo Fotográfico',
        date: ph.date,
      }))
    : approvedMemberDocs
        .filter((d) => d.fileType === 'image' && d.approvedForOfficialDoc === true)
        .map((d) => ({
          url: d.fileUrl,
          caption: d.summary || d.title,
          sourceLabel: d.title,
          date: d.docDate,
        }));

  const orderedGallery = claimUniquePhotos(
    [...rawStandaloneGallery].sort((a, b) => compareDateAsc(a.date, b.date)),
    seenUnifiedPhotoKeys
  );

  if (orderedGallery.length > 0) {
    if (isOfficialDocument) {
      y = ensurePageSpace(doc, y, 12);
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(8.2);
      doc.setTextColor(...TEXT_MUTED);
      doc.text(
        `Nota: Existem ${orderedGallery.length} anexo(s) fotográfico(s) adicional(is) preservados na íntegra no Dossiê Histórico Completo.`,
        14,
        y
      );
      y += 6;
    } else {
      await renderOfficialPhotoGallerySection(
        doc,
        `${nextSectionNumber}. Registos Visuais & Documentos Fotográficos Anexos (Mais Antigo -> Mais Novo)`,
        orderedGallery,
        y
      );
    }
  }

  // Summarized Treasury Section for Official Document & Historical Dossier
  const optContribs = options.contributions || [];
  const optExpenses = options.expenses || [];
  const optLoans = options.loans || [];
  const optEnterprises = options.enterprises || [];
  if (
    optContribs.length > 0 ||
    optExpenses.length > 0 ||
    optLoans.length > 0 ||
    optEnterprises.length > 0
  ) {
    const defaultRate = settings.defaultLoanInterestRate || 0;
    const defaultPeriod = settings.defaultLoanInterestPeriod || 'monthly';
    const ledger = computeTreasuryLedger(optContribs, optExpenses, optLoans);
    const confirmedIn = ledger.operatingInAOA;
    const pendingIn = ledger.pendingOperatingInAOA;
    const balance = ledger.balanceAOA;
    const loanMetrics = optLoans.map((l) => ({
      loan: l,
      metrics: calculateLoanMetrics(l, defaultRate, defaultPeriod),
    }));
    const openLoansReceivable = loanMetrics
      .filter((x) => x.loan.loanType === 'emprestimo_concedido' && x.loan.status !== 'settled')
      .reduce((acc, x) => acc + x.metrics.remainingWithInterestAOA, 0);
    const openDebtsPayable = loanMetrics
      .filter((x) => x.loan.loanType === 'divida_contraida' && x.loan.status !== 'settled')
      .reduce((acc, x) => acc + x.metrics.remainingWithInterestAOA, 0);
    const totalInterestAccrued = loanMetrics.reduce(
      (acc, x) => acc + x.metrics.accumulatedInterestAOA,
      0
    );
    const operatingContribs = optContribs.filter((c) => !isLoanContributionCategory(c.category));
    const activeContributorsSet = new Set(
      operatingContribs.map((c) => c.memberId || normalizeText(c.memberName)).filter(Boolean)
    );
    const expBreakdown = buildExpenseSummaryBreakdown(optExpenses);

    y = ensurePageSpace(doc, y, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(...DEEP_NAVY);
    doc.text(
      `${nextSectionNumber}. Resumo Financeiro da Caixa da Família (${activeContributorsSet.size} contribuintes ativos)`,
      14,
      y
    );
    nextSectionNumber += 1;
    y += 5;

    const boxW = 43.5;
    const officialTreasuryBoxes = [
      { label: 'Saldo em Caixa', val: formatAOA(balance) },
      { label: 'Receitas + Juros', val: formatAOA(ledger.totalRevenueWithInterestAOA) },
      { label: 'Despesas Pagas/Aprov.', val: formatAOA(ledger.totalEffectiveExpensesWithInterestAOA) },
      { label: 'Empréstimos c/ Juros', val: formatAOA(openLoansReceivable) },
    ];
    officialTreasuryBoxes.forEach((b, i) => {
      const x = 14 + i * (boxW + 2.6);
      doc.setFillColor(236, 253, 245);
      doc.setDrawColor(167, 243, 208);
      doc.roundedRect(x, y, boxW, 15.5, 2, 2, 'FD');
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(...TEXT_MUTED);
      doc.text(b.label, x + 2.8, y + 5.5);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.8);
      doc.setTextColor(12, 74, 62);
      doc.text(b.val, x + 2.8, y + 11.8);
    });
    y += 20;

    autoTable(doc, {
      startY: y,
      head: [['Indicador da Caixa da Família', 'Detalhe Resumido', 'Valor (Kz)']],
      body: [
        ['Contribuições Confirmadas', `${operatingContribs.filter((c) => c.status === 'confirmed').length} registo(s)`, formatAOA(confirmedIn)],
        ['Juros Ganhos (Empréstimos)', 'Receita efetivamente recebida', formatAOA(ledger.loanInterestEarnedAOA)],
        ['Contribuições Pendentes', `${operatingContribs.filter((c) => c.status === 'pending').length} registo(s)`, formatAOA(pendingIn)],
        ...expBreakdown.byCategory.map((cat) => [
          `Despesa: ${cat.category}`,
          `${cat.count} registo(s)`,
          formatAOA(cat.totalAOA),
        ]),
        ['Capital Emprestado (Saída)', 'Empréstimos saídos da Caixa', formatAOA(ledger.loanPrincipalOutAOA)],
        ['Capital Reembolsado', 'Recuperado (sem duplicação)', formatAOA(ledger.loanPrincipalRecoveredAOA)],
        ['Empréstimos Concedidos (a receber)', `${optLoans.filter((l) => l.loanType === 'emprestimo_concedido' && l.status !== 'settled').length} em aberto`, formatAOA(openLoansReceivable)],
        ['Dívidas Contraídas (a pagar)', `${optLoans.filter((l) => l.loanType === 'divida_contraida' && l.status !== 'settled').length} em aberto`, formatAOA(openDebtsPayable)],
        ['Juros Acumulados Totais', `${optLoans.length} operação(ões)`, formatAOA(totalInterestAccrued)],
        [
          'Empresas Familiares Ativas',
          `${optEnterprises.filter((ent) => ent.status === 'active').length} ativa(s)`,
          formatAOA(
            optEnterprises
              .filter((ent) => ent.status === 'active')
              .reduce((acc, ent) => acc + (ent.annualContributionAOA || 0), 0)
          ),
        ],
      ],
      styles: { fontSize: 7.8, cellPadding: 2.2 },
      headStyles: { fillColor: [10, 46, 110], textColor: [255, 255, 255] },
      columnStyles: {
        2: { halign: 'right', fontStyle: 'bold' },
      },
      margin: { left: 14, right: 14, bottom: 20 },
    });
    y = getLastTableY(doc, y);
  }

  addFooters(doc, settings);
  doc.save(outputFilename);
}

export async function generateHistoryEventsPDF(
  events: FamilyEvent[],
  documents: FamilyDocument[],
  settings: FamilySettings,
  options: HistoryPdfOptions = {},
  curatedDraft?: PdfCuratedDraft
) {
  await buildUnifiedHistoricalOfficialPDF(
    events,
    documents,
    settings,
    {
      members: options.members,
      posts: options.posts,
      stories: options.stories,
      memberDocuments: options.memberDocuments,
      contributions: options.contributions,
      expenses: options.expenses,
      loans: options.loans,
      enterprises: options.enterprises,
      eventCommentsByEvent: options.eventCommentsByEvent,
      postCommentsByPost: options.postCommentsByPost,
    },
    `Dossier_Historico_Completo_Ne_Nkanga_${new Date().toISOString().slice(0, 10)}.pdf`,
    curatedDraft,
    'historical_dossier'
  );
}

export async function generateOfficialElderDossierPDF(
  members: FamilyMember[],
  posts: SocialPost[],
  events: FamilyEvent[],
  documents: FamilyDocument[],
  settings: FamilySettings,
  options: OfficialElderDossierOptions = {},
  curatedDraft?: PdfCuratedDraft
) {
  await buildUnifiedHistoricalOfficialPDF(
    events,
    documents,
    settings,
    {
      members,
      posts,
      stories: options.stories,
      memberDocuments: options.memberDocuments,
      contributions: options.contributions,
      expenses: options.expenses,
      loans: options.loans,
      enterprises: options.enterprises,
      eventCommentsByEvent: options.eventCommentsByEvent,
      postCommentsByPost: options.postCommentsByPost,
    },
    `Documento_Oficial_Familia_Ne_Nkanga_${new Date().toISOString().slice(0, 10)}.pdf`,
    curatedDraft,
    'official_document'
  );
}

export async function generateSingleStoryPDF(
  story: FamilyStory,
  members: FamilyMember[],
  settings: FamilySettings,
  curatedDraft?: PdfCuratedDraft
) {
  const effectiveTitle = curatedDraft?.documentTitle || story.title;
  const effectiveBody =
    curatedDraft?.narrativeText !== undefined ? curatedDraft.narrativeText : story.body || '';
  const effectivePhotos = deduplicatePhotos(
    curatedDraft?.photos
      ? curatedDraft.photos.map((ph) => ({
          url: ph.url,
          caption: ph.caption,
          sourceLabel: ph.sourceLabel || effectiveTitle,
          date: ph.date || story.eraOrDate,
        }))
      : (story.photos || []).map((ph) => ({
          url: ph.url,
          caption: ph.caption || effectiveTitle,
          sourceLabel: effectiveTitle,
          date: story.eraOrDate,
        }))
  );

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  let y = await addDocumentHeader(
    doc,
    effectiveTitle,
    curatedDraft?.documentSubtitle ||
      `${story.category} · Época/Data: ${story.eraOrDate} · ${story.village || story.location || settings.village}`,
    settings,
    'story'
  );

  const relatedNamesText =
    story.relatedMemberNames && story.relatedMemberNames.length > 0
      ? `Membros citados: ${story.relatedMemberNames.join(', ')}`
      : '';
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.2);
  const relatedNamesLines = relatedNamesText
    ? (doc.splitTextToSize(relatedNamesText, 174) as string[])
    : [];
  const storyMetaBoxH = 20 + relatedNamesLines.length * 4.5;

  doc.setFillColor(250, 245, 255);
  doc.setDrawColor(216, 180, 254);
  doc.roundedRect(14, y, 182, storyMetaBoxH, 2.5, 2.5, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.2);
  doc.setTextColor(88, 28, 135);
  doc.text(`Narrador / Autor: ${story.narrator || story.authorName}`, 18, y + 7.5);
  doc.setFont('helvetica', 'normal');
  doc.setTextColor(...TEXT_DARK);
  doc.text(
    `Local / Aldeia: ${[story.location, story.village].filter(Boolean).join(' · ') || settings.village}   |   Registo oficial: ${story.approvedForOfficialDoc !== false ? 'Incluída no Dossier' : 'Arquivo Interno'}`,
    18,
    y + 14
  );
  relatedNamesLines.forEach((line, lIdx) => {
    doc.text(line, 18, y + 20 + lIdx * 4.5);
  });
  y += storyMetaBoxH + 6;

  // Story full chronological narrative paragraphs
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(...DEEP_NAVY);
  doc.text('Narrativa & Testemunho Cronológico', 14, y);
  y += 5;

  const formattedEffectiveBody = formatChronologicalSlicesText(effectiveBody, story.eraOrDate);
  const lines = doc.splitTextToSize(formattedEffectiveBody, 180);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.8);
  doc.setTextColor(...TEXT_DARK);

  const pageHeight = doc.internal.pageSize.getHeight();
  for (const line of lines) {
    if (y > pageHeight - 22) {
      doc.addPage();
      y = 20;
    }
    doc.text(line, 14, y);
    y += 5;
  }
  y += 6;

  // Linked member avatars & relations if available
  const cleanMembers = deduplicateFamilyMembers(members);
  const relatedMembers = cleanMembers.filter((m) => (story.relatedMemberIds || []).includes(m.id));
  if (relatedMembers.length > 0) {
    const avatarMap = await preloadMemberAvatarMap(relatedMembers);
    autoTable(doc, {
      startY: y,
      head: [['Foto', 'Membro Citado & Género', 'Geração / Linhagem', 'Pais, Irmãos/Irmãs, Filhos/Filhas & Netos/Netas']],
      body: relatedMembers.map((m) => {
        const rel = getDirectFamilyRelations(m, cleanMembers);
        return [
          '',
          `${m.fullName} (${m.memberCode})\n${formatGenderLabel(m.gender)} · ${formatVitalBadgeShort(m.vitalStatus, m.gender)}`,
          `${m.generation}ª Geração\n${getLineageShortLabel(m.lineageType)}`,
          rel.compactBlockText,
        ];
      }),
      styles: { fontSize: 7.8, cellPadding: 2.5, valign: 'middle', minCellHeight: 16 },
      columnStyles: {
        0: { cellWidth: 18, halign: 'center' },
        1: { cellWidth: 42 },
        2: { cellWidth: 32 },
      },
      headStyles: { fillColor: [88, 28, 135], textColor: [255, 255, 255] },
      margin: { left: 14, right: 14, bottom: 20 },
      didDrawCell: (data) => {
        if (data.section === 'body' && data.column.index === 0) {
          const rowMember = relatedMembers[data.row.index];
          if (rowMember) {
            drawPdfAvatarCell(
              doc,
              avatarMap.get(rowMember.id),
              rowMember.fullName,
              data.cell.x,
              data.cell.y,
              data.cell.width,
              data.cell.height,
              13.5
            );
          }
        }
      },
    });
    y = getLastTableY(doc, y);
  }

  // Story Photos + Captions
  if (effectivePhotos.length > 0) {
    await renderOfficialPhotoGallerySection(
      doc,
      'Fotografias & Registos Visuais da História',
      effectivePhotos,
      y
    );
  }

  addFooters(doc, settings);
  const slug = effectiveTitle.replace(/[^a-zA-Z0-9]+/g, '_').slice(0, 40) || 'Historia';
  doc.save(`Historia_Ne_Nkanga_${slug}.pdf`);
}

async function fetchImageAsJpegDataUrl(
  url: string,
  squareSize?: number
): Promise<LoadedPdfImage | null> {
  if (!url) return null;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 15000);
  try {
    const resolvedUrl = isFsMediaUrl(url) ? await resolveFamilyMediaUrl(url) : url;
    if (!resolvedUrl) return null;

    let imgSourceUrl = resolvedUrl;
    let shouldRevoke = false;
    if (!resolvedUrl.startsWith('data:')) {
      const res = await fetch(resolvedUrl, { signal: controller.signal });
      if (!res.ok) return null;
      const blob = await res.blob();
      imgSourceUrl = URL.createObjectURL(blob);
      shouldRevoke = true;
    }

    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.crossOrigin = 'anonymous';
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Image load error'));
        el.src = imgSourceUrl;
      });

      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;

      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';

      if (squareSize) {
        canvas.width = squareSize;
        canvas.height = squareSize;
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, squareSize, squareSize);
        const minSide = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
        const sx = Math.max(0, ((img.naturalWidth || img.width) - minSide) / 2);
        const sy = Math.max(0, ((img.naturalHeight || img.height) - minSide) / 2);
        ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, squareSize, squareSize);
        return {
          dataUrl: canvas.toDataURL('image/jpeg', 0.96),
          width: squareSize,
          height: squareSize,
        };
      }

      const maxDim = 2400;
      const origW = img.naturalWidth || img.width || 1200;
      const origH = img.naturalHeight || img.height || 900;
      const scale = Math.min(1, maxDim / Math.max(origW, origH));
      const targetW = Math.max(1, Math.round(origW * scale));
      const targetH = Math.max(1, Math.round(origH * scale));
      canvas.width = targetW;
      canvas.height = targetH;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.drawImage(img, 0, 0, targetW, targetH);
      return {
        dataUrl: canvas.toDataURL('image/jpeg', 0.96),
        width: targetW,
        height: targetH,
      };
    } finally {
      if (shouldRevoke) {
        URL.revokeObjectURL(imgSourceUrl);
      }
    }
  } catch {
    return null;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function generateEventReportPDF(
  eventInput: FamilyEvent,
  attendancesInput: EventAttendance[],
  settings: FamilySettings,
  eventContributionsInput: Contribution[] = [],
  eventExpensesInput: Expense[] = [],
  curatedDraft?: PdfCuratedDraft
) {
  const rowMap = curatedDraft?.rows
    ? new Map(curatedDraft.rows.map((r) => [r.id, r]))
    : null;
  const attendances = rowMap
    ? attendancesInput
        .filter((a) => rowMap.has(`att:${a.id}`))
        .map((a) => {
          const r = rowMap.get(`att:${a.id}`)!;
          return { ...a, fullName: r.title || a.fullName, notes: r.note ?? a.notes };
        })
    : attendancesInput;
  const eventContributions = rowMap
    ? eventContributionsInput.filter((c) => rowMap.has(`contrib:${c.id}`))
    : eventContributionsInput;
  const eventExpenses = rowMap
    ? eventExpensesInput.filter((e) => rowMap.has(`expense:${e.id}`))
    : eventExpensesInput;

  const rawEventPhotoItems = curatedDraft
    ? curatedDraft.photos.map((ph) => ({ url: ph.url, caption: ph.caption }))
    : (eventInput.imageUrls || []).map((url, idx) => ({
        url,
        caption: eventInput.photoCaptions?.[idx] || `Fotografia ${idx + 1} · ${eventInput.title}`,
      }));
  const uniqueEventPhotoItems = deduplicatePhotos(rawEventPhotoItems);
  const event: FamilyEvent = curatedDraft
    ? {
        ...eventInput,
        summary:
          curatedDraft.narrativeText !== undefined
            ? curatedDraft.narrativeText
            : eventInput.summary,
        imageUrls: uniqueEventPhotoItems.map((ph) => ph.url),
        photoCaptions: uniqueEventPhotoItems.map((ph) => ph.caption),
      }
    : {
        ...eventInput,
        imageUrls: uniqueEventPhotoItems.map((ph) => ph.url),
        photoCaptions: uniqueEventPhotoItems.map((ph) => ph.caption),
      };

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  let y = await addDocumentHeader(
    doc,
    curatedDraft?.documentTitle || 'Relatório Oficial do Evento & Lista de Presenças',
    curatedDraft?.documentSubtitle || `${event.title} · ${event.date} · ${event.location}`,
    settings,
    'event'
  );

  const [avatarResults, eventPhotoResults, eventCommentsMap] = await Promise.all([
    Promise.all(
      attendances.map((att) =>
        att.photoUrl ? fetchImageAsJpegDataUrl(att.photoUrl, 480) : Promise.resolve(null)
      )
    ),
    Promise.all((event.imageUrls || []).map((url) => fetchImageAsJpegDataUrl(url))),
    curatedDraft?.comments
      ? Promise.resolve({} as Record<string, EventComment[]>)
      : fetchEventCommentsMap([event]),
  ]);

  const effectiveEventComments = curatedDraft?.comments
    ? curatedDraft.comments.map((c) => ({
        authorName: c.authorName,
        dateLabel: c.dateLabel || '—',
        text: c.text,
      }))
    : (eventCommentsMap[event.id] || []).map((c) => ({
        authorName: c.authorName,
        dateLabel: formatCommentDateLabel(c.createdAt) || '—',
        text: c.text,
      }));

  const formattedEventSummary =
    formatChronologicalSlicesText(event.summary, event.date) || 'Sem descrição adicional.';
  const summaryLines = doc.splitTextToSize(formattedEventSummary, 170);
  const infoBoxHeight = Math.max(36, 26 + summaryLines.length * 4.4);

  doc.setFillColor(...LIGHT_SLATE);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(14, y, 182, infoBoxHeight, 2.5, 2.5, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.setTextColor(...DEEP_NAVY);
  doc.text(event.title, 19, y + 8);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(...ROYAL_BLUE);
  doc.text(
    `Categoria: ${event.isHistorical ? `História · ${event.eventType}` : event.eventType}   |   Data: ${event.date}   |   Local: ${event.location}   |   Presentes: ${attendances.length}`,
    19,
    y + 15
  );

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(...TEXT_DARK);
  doc.text(summaryLines, 19, y + 22);

  y += infoBoxHeight + 8;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(...DEEP_NAVY);
  doc.text(`Registo de Presenças (${attendances.length})`, 14, y);
  y += 4;

  if (attendances.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9.5);
    doc.setTextColor(...TEXT_MUTED);
    doc.text('Nenhuma presença registada neste evento até ao momento.', 14, y + 6);
    y += 14;
  } else {
    autoTable(doc, {
      startY: y,
      head: [['Nº', 'Foto', 'Nome Completo', 'Nome da Família', 'Aldeia / Linhagem']],
      body: attendances.map((att, index) => [
        String(index + 1),
        '',
        att.notes ? `${att.fullName}\n(${att.notes})` : att.fullName,
        att.familyName || settings.familyName,
        [att.village ? `Aldeia ${att.village}` : null, att.lineageLabel || null]
          .filter(Boolean)
          .join(' · ') || '—',
      ]),
      styles: {
        fontSize: 8.5,
        cellPadding: 2.5,
        valign: 'middle',
        minCellHeight: 13,
        textColor: TEXT_DARK,
      },
      columnStyles: {
        0: { cellWidth: 11, halign: 'center', fontStyle: 'bold' },
        1: { cellWidth: 15, halign: 'center' },
        2: { cellWidth: 58 },
        3: { cellWidth: 42 },
        4: { cellWidth: 56 },
      },
      headStyles: {
        fillColor: ROYAL_BLUE,
        textColor: [255, 255, 255],
        fontStyle: 'bold',
      },
      alternateRowStyles: {
        fillColor: LIGHT_SLATE,
      },
      margin: { left: 14, right: 14, bottom: 20 },
      didDrawCell: (data) => {
        if (data.section === 'body' && data.column.index === 1) {
          const loaded = avatarResults[data.row.index];
          const size = 10;
          const imgX = data.cell.x + (data.cell.width - size) / 2;
          const imgY = data.cell.y + (data.cell.height - size) / 2;

          if (loaded) {
            doc.addImage(loaded.dataUrl, 'JPEG', imgX, imgY, size, size, undefined, 'SLOW');
            doc.setDrawColor(203, 213, 225);
            doc.setLineWidth(0.3);
            doc.rect(imgX, imgY, size, size, 'S');
          } else {
            const name = attendances[data.row.index]?.fullName || 'NN';
            const initials = name
              .split(/\s+/)
              .slice(0, 2)
              .map((p) => p[0] || '')
              .join('')
              .toUpperCase();
            doc.setFillColor(220, 238, 255);
            doc.setDrawColor(...ROYAL_BLUE);
            doc.circle(imgX + size / 2, imgY + size / 2, size / 2, 'FD');
            doc.setFont('helvetica', 'bold');
            doc.setFontSize(7);
            doc.setTextColor(...DEEP_NAVY);
            doc.text(initials || 'NN', imgX + size / 2, imgY + size / 2 + 1, {
              align: 'center',
            });
          }
        }
      },
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 10;
  }

  if (eventContributions.length > 0 || eventExpenses.length > 0) {
    const revSum = eventContributions.reduce((acc, c) => acc + c.amountAOA, 0);
    const expSum = eventExpenses.reduce((acc, e) => acc + e.amountAOA, 0);
    const sortedContribs = [...eventContributions].sort((a, b) => compareDateAsc(a.date, b.date));
    const sortedExps = [...eventExpenses].sort((a, b) => compareDateAsc(a.date, b.date));
    const rows = [
      ...sortedContribs.map((c) => [
        c.date,
        'Receita / Contrib.',
        `${c.memberName} (${c.category})`,
        `+${formatAOA(c.amountAOA)}`,
        c.status === 'confirmed' ? 'Confirmado' : 'Pendente',
      ]),
      ...sortedExps.map((e) => [
        e.date,
        'Despesa',
        `${e.title} (${e.beneficiary})`,
        `-${formatAOA(e.amountAOA)}`,
        e.status === 'paid' ? 'Pago' : e.status === 'approved' ? 'Aprovado' : 'Pendente',
      ]),
    ];

    y = ensurePageSpace(doc, y, 24);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(...DEEP_NAVY);
    doc.text(
      `Movimento Financeiro do Evento (Receitas: ${formatAOA(revSum)} · Despesas: ${formatAOA(expSum)} · Saldo: ${formatAOA(revSum - expSum)})`,
      14,
      y
    );
    y += 4;
    autoTable(doc, {
      startY: y,
      head: [['Data', 'Tipo', 'Descrição / Membro', 'Valor (Kz)', 'Estado']],
      body: rows,
      styles: { fontSize: 8.5, cellPadding: 2.4 },
      headStyles: { fillColor: DEEP_NAVY, textColor: [255, 255, 255] },
      margin: { left: 14, right: 14, bottom: 20 },
    });
    y = getLastTableY(doc, y);
  }

  if (effectiveEventComments.length > 0) {
    y = ensurePageSpace(doc, y, 22);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(...DEEP_NAVY);
    doc.text(
      `Comentários & Testemunhos no Evento (Mais Antigo -> Mais Novo · ${effectiveEventComments.length})`,
      14,
      y
    );
    y += 4;
    autoTable(doc, {
      startY: y,
      head: [['Data', 'Autor', 'Comentário']],
      body: effectiveEventComments.map((c) => [c.dateLabel, c.authorName, c.text]),
      styles: { fontSize: 8.4, cellPadding: 2.5 },
      columnStyles: { 0: { cellWidth: 24 }, 1: { cellWidth: 44, fontStyle: 'bold' } },
      headStyles: { fillColor: ROYAL_BLUE, textColor: [255, 255, 255] },
      margin: { left: 14, right: 14, bottom: 20 },
    });
    y = getLastTableY(doc, y);
  }

  const validPhotos = eventPhotoResults
    .map((photo, idx) =>
      photo
        ? {
            photo,
            caption: event.photoCaptions?.[idx] || `Fotografia ${idx + 1} · ${event.title}`,
          }
        : null
    )
    .filter((entry): entry is { photo: LoadedPdfImage; caption: string } => entry !== null);

  if (validPhotos.length > 0) {
    y = ensurePageSpace(doc, y, 72);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(...DEEP_NAVY);
    doc.text(`Fotografias do Evento (${validPhotos.length})`, 14, y);
    y += 6;

    y = await renderPhotoGridPairs(doc, validPhotos, y);
  }

  addFooters(doc, settings);
  const safeSlug = event.title.replace(/[^a-zA-Z0-9]+/g, '_').slice(0, 40) || 'Evento';
  doc.save(`Relatorio_Evento_${safeSlug}_${event.date}.pdf`);
}

export async function generateTraditionalRemediesPDF(
  remediesInput: TraditionalRemedy[],
  settings: FamilySettings,
  curatedDraft?: PdfCuratedDraft
) {
  const curatedEntriesMap = curatedDraft?.entries
    ? new Map(curatedDraft.entries.map((e) => [e.id, e]))
    : null;

  const remedies = [...remediesInput]
    .filter((r) => !curatedEntriesMap || curatedEntriesMap.has(`remedy:${r.id}`))
    .map((r) => {
      const ed = curatedEntriesMap?.get(`remedy:${r.id}`);
      if (!ed) return r;
      return {
        ...r,
        title: ed.title || r.title,
        diseaseName: ed.date || r.diseaseName,
        originOrSource: ed.subtitle || r.originOrSource,
        photoUrl: ed.photos[0]?.url,
        _curatedFullBody: ed.body,
      };
    })
    .sort((a, b) => {
      const byDisease = (a.diseaseName || '').localeCompare(b.diseaseName || '', 'pt');
      if (byDisease !== 0) return byDisease;
      return (a.title || '').localeCompare(b.title || '', 'pt');
    });

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  let y = await addDocumentHeader(
    doc,
    curatedDraft?.documentTitle || 'Caderno Oficial de Receitas & Medicina Tradicional',
    curatedDraft?.documentSubtitle ||
      `Saberes Ancestrais da Família ${settings.familyName} — Aldeia ${settings.village}`,
    settings,
    'remedies'
  );

  const distinctDiseases = new Set(remedies.map((r) => r.diseaseName.trim()).filter(Boolean));
  const distinctAuthors = new Set(remedies.map((r) => r.authorName.trim()).filter(Boolean));

  const summaryCards = [
    { label: 'Total de Receitas', val: String(remedies.length) },
    { label: 'Doenças / Condições', val: String(distinctDiseases.size) },
    { label: 'Sabedores / Autores', val: String(distinctAuthors.size) },
  ];
  const cardW = 58.5;
  summaryCards.forEach((c, idx) => {
    const cx = 14 + idx * (cardW + 3.2);
    doc.setFillColor(236, 253, 245);
    doc.setDrawColor(16, 185, 129);
    doc.roundedRect(cx, y, cardW, 15, 2, 2, 'FD');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.6);
    doc.setTextColor(...TEXT_MUTED);
    doc.text(c.label, cx + 3.5, y + 5.5);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(6, 78, 59);
    doc.text(c.val, cx + 3.5, y + 12);
  });
  y += 22;

  const seenRemedyPdfKeys = new Set<string>();
  if (remedies.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(9.5);
    doc.setTextColor(...TEXT_MUTED);
    doc.text('Nenhuma receita tradicional selecionada para este documento.', 14, y);
  } else {
    for (let idx = 0; idx < remedies.length; idx++) {
      const rem = remedies[idx] as TraditionalRemedy & { _curatedFullBody?: string };
      const bannerText = `Receita #${idx + 1} · Doença / Condição: ${rem.diseaseName} · Autor: ${rem.authorName}${rem.originOrSource ? ` · Origem: ${rem.originOrSource}` : ''}`;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.2);
      const bannerLines = doc.splitTextToSize(bannerText, 174) as string[];
      const bannerH = Math.max(8, bannerLines.length * 4.2 + 3.6);

      y = ensurePageSpace(doc, y, bannerH + 24);
      doc.setFillColor(6, 78, 59);
      doc.roundedRect(14, y, 182, bannerH, 1.5, 1.5, 'F');
      doc.setTextColor(255, 255, 255);
      bannerLines.forEach((line, lIdx) => {
        doc.text(line, 17, y + 5.2 + lIdx * 4.2);
      });
      y += bannerH + 4.5;

      const titleLines = doc.splitTextToSize(rem.title, 180) as string[];
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11.2);
      doc.setTextColor(...TEXT_DARK);
      y = writeWrappedParagraphLines(doc, titleLines, 14, y, 5);
      y += 1.5;

      if (rem._curatedFullBody !== undefined) {
        const bodyLines = doc.splitTextToSize(rem._curatedFullBody, 178) as string[];
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9.2);
        doc.setTextColor(...TEXT_DARK);
        y = writeWrappedParagraphLines(doc, bodyLines, 14, y, 4.5);
        y += 2;
      } else {
        const blocks: Array<{ heading: string; value?: string }> = [
          { heading: 'Ingredientes, Plantas & Ervas:', value: rem.ingredients },
          { heading: 'Modo de Preparação:', value: rem.preparation },
          { heading: 'Dosagem & Administração:', value: rem.dosage },
          { heading: 'Notas & Cuidados:', value: rem.notes },
        ];
        for (const blk of blocks) {
          if (!blk.value?.trim()) continue;
          y = ensurePageSpace(doc, y, 14);
          doc.setFont('helvetica', 'bold');
          doc.setFontSize(8.8);
          doc.setTextColor(6, 78, 59);
          doc.text(blk.heading, 14, y);
          y += 4.5;
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(9);
          doc.setTextColor(...TEXT_DARK);
          const lines = doc.splitTextToSize(blk.value.trim(), 176) as string[];
          y = writeWrappedParagraphLines(doc, lines, 16, y, 4.4);
          y += 1.5;
        }
      }

      const uniqueRemedyPhoto = rem.photoUrl
        ? claimUniquePhotos([{ url: rem.photoUrl }], seenRemedyPdfKeys)
        : [];
      if (uniqueRemedyPhoto.length > 0) {
        const loadedPhoto = await fetchImageAsJpegDataUrl(uniqueRemedyPhoto[0].url).catch(() => null);
        if (loadedPhoto) {
          y = await renderPhotoGridPairs(
            doc,
            [
              {
                photo: loadedPhoto,
                caption: `${rem.title} — ${rem.diseaseName}`,
              },
            ],
            y
          );
        }
      }

      doc.setDrawColor(209, 250, 229);
      doc.line(14, y, 196, y);
      y += 6;
    }
  }

  addFooters(doc, settings);
  doc.save(`Receitas_Tradicionais_Ne_Nkanga_${new Date().toISOString().slice(0, 10)}.pdf`);
}
