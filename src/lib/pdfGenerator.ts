import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  Contribution,
  EventAttendance,
  Expense,
  FamilyDocument,
  FamilyEnterprise,
  FamilyEvent,
  FamilyLoan,
  FamilyMember,
  FamilySettings,
  KinshipAssertion,
  MemberContact,
  MemberUploadedDocument,
  SocialPost,
} from '../types/family';
import { normalizeText } from './antiDuplication';
import { defaultEmblemImg, resolveBundledAssetPath } from './defaultAssets';
import { organizeMembersByGeneration } from './familyIntelligence';
import { getKinshipRelationsForMember, getLineageShortLabel, getMemberSpouses } from './lineage';
import { calculateLoanMetrics, formatInterestRateLabel } from './loanInterest';
import { isFsMediaUrl, resolveFamilyMediaUrl } from './mediaResolver';

interface LoadedPdfImage {
  dataUrl: string;
  width: number;
  height: number;
}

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
        pending = fetchImageAsJpegDataUrl(m.photoUrl, 128).catch(() => null);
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
  size = 9.5
) {
  const imgX = cellX + (cellW - size) / 2;
  const imgY = cellY + (cellH - size) / 2;

  if (loaded) {
    doc.addImage(loaded.dataUrl, 'JPEG', imgX, imgY, size, size);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.3);
    doc.rect(imgX, imgY, size, size, 'S');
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
  doc.setLineWidth(0.3);
  doc.circle(imgX + size / 2, imgY + size / 2, size / 2, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(Math.max(6, size * 0.68));
  doc.setTextColor(...DEEP_NAVY);
  doc.text(initials || 'NN', imgX + size / 2, imgY + size / 2 + 1, {
    align: 'center',
  });
}

const ROYAL_BLUE: [number, number, number] = [21, 94, 239];
const DEEP_NAVY: [number, number, number] = [10, 46, 110];
const GOLD_ACCENT: [number, number, number] = [244, 180, 0];
const LIGHT_SLATE: [number, number, number] = [242, 246, 252];
const TEXT_DARK: [number, number, number] = [15, 23, 42];
const TEXT_MUTED: [number, number, number] = [100, 116, 139];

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
  settings: FamilySettings
): Promise<number> {
  const pageWidth = doc.internal.pageSize.getWidth();

  // Top Royal Blue Banner
  doc.setFillColor(...DEEP_NAVY);
  doc.rect(0, 0, pageWidth, 34, 'F');

  // Gold accent stripe
  doc.setFillColor(...GOLD_ACCENT);
  doc.rect(0, 34, pageWidth, 2.2, 'F');

  // Crest / Custom Family Logo badge
  const rawLogo = resolveBundledAssetPath(settings.logoImageUrl) || defaultEmblemImg;
  const loadedLogo = await fetchImageAsJpegDataUrl(rawLogo, 128).catch(() => null);

  doc.setFillColor(255, 255, 255);
  doc.circle(20, 17, 9.5, 'F');
  if (loadedLogo) {
    doc.addImage(loadedLogo.dataUrl, 'JPEG', 12, 9, 16, 16);
    doc.setDrawColor(...GOLD_ACCENT);
    doc.setLineWidth(0.9);
    doc.roundedRect(11.8, 8.8, 16.4, 16.4, 2, 2, 'S');
  } else {
    doc.setDrawColor(...GOLD_ACCENT);
    doc.setLineWidth(1);
    doc.circle(20, 17, 9, 'S');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.setTextColor(...DEEP_NAVY);
    doc.text('NN', 20, 18.5, { align: 'center' });
  }

  // Institutional Title
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(255, 255, 255);
  doc.text(`Família ${settings.familyName} — Aldeia ${settings.village}`, 34, 14);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(219, 234, 254);
  doc.text(
    `${settings.region}, ${settings.country} · "${settings.motto}"`,
    34,
    21
  );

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

  // Report Heading
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.setTextColor(...TEXT_DARK);
  doc.text(title, 14, 48);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(...TEXT_MUTED);
  doc.text(subtitle, 14, 54);

  return 60;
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

export async function generateMembersPDF(
  members: FamilyMember[],
  filterLabel: string,
  settings: FamilySettings
) {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const startY = await addDocumentHeader(
    doc,
    'Registo Oficial de Membros por Geração',
    `Filtro aplicado: ${filterLabel} · Total de membros listados: ${members.length}`,
    settings
  );

  const avatarMap = await preloadMemberAvatarMap(members);
  const generationGroups = organizeMembersByGeneration(members);

  const angolaCount = members.filter((m) => m.residesInAngola).length;
  const diasporaCount = members.length - angolaCount;
  const aliveCount = members.filter((m) => m.vitalStatus === 'alive').length;

  // Summary Boxes
  const boxW = 86;
  const stats = [
    { label: 'Total de Membros & Gerações', val: `${members.length} membros · ${generationGroups.length} gerações` },
    { label: 'Residentes em Angola', val: String(angolaCount) },
    { label: 'Na Diáspora (Fora de Angola)', val: `${diasporaCount} · Ativos: ${aliveCount}` },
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
    y = ensurePageSpace(doc, y, 28);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(...DEEP_NAVY);
    doc.text(`${group.label} (${group.members.length} membros)`, 14, y);
    y += 3.5;

    autoTable(doc, {
      startY: y,
      head: [
        [
          'Código',
          'Foto',
          'Nome Completo',
          'Linhagem / Perfil',
          'Ramo Familiar',
          'Nascimento',
          'Residência',
          'País / Cidade',
          'Estado',
        ],
      ],
      body: group.members.map((m) => [
        m.memberCode,
        '',
        m.username ? `${m.fullName}\n(@${m.username})` : m.fullName,
        getLineageShortLabel(m.lineageType),
        m.branchName,
        m.birthDate || '—',
        m.residesInAngola ? 'Angola' : 'Diáspora',
        `${m.country} · ${m.provinceOrCity}`,
        m.vitalStatus === 'alive' ? 'Vivo' : 'Em Memória',
      ]),
      styles: {
        fontSize: 8.2,
        cellPadding: 2.5,
        valign: 'middle',
        minCellHeight: 12,
        textColor: TEXT_DARK,
      },
      columnStyles: {
        0: { cellWidth: 23, fontStyle: 'bold' },
        1: { cellWidth: 14, halign: 'center' },
        2: { cellWidth: 52 },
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
              9.5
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

function compareDateAsc(a?: string, b?: string): number {
  const da = (a || '9999-99-99').trim();
  const db = (b || '9999-99-99').trim();
  return da.localeCompare(db);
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
  memberDocuments?: MemberUploadedDocument[];
  kinshipAssertions?: KinshipAssertion[];
}

export async function generateMemberLineagePDF(
  member: FamilyMember,
  allMembers: FamilyMember[],
  contact: MemberContact | null,
  settings: FamilySettings,
  options: MemberLineagePdfOptions = {}
) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  let y = await addDocumentHeader(
    doc,
    `Ficha Individual, Biografia & Cronologia`,
    `Código de Registo Único: ${member.memberCode} · ${member.generation}ª Geração`,
    settings
  );

  const byId = new Map(allMembers.map((m) => [m.id, m]));
  const byNormName = new Map(allMembers.map((m) => [m.normalizedName || normalizeText(m.fullName), m]));
  const findMember = (id?: string, name?: string): FamilyMember | undefined => {
    if (id && byId.has(id)) return byId.get(id);
    if (name) return byNormName.get(normalizeText(name));
    return undefined;
  };

  const father = findMember(member.fatherId, member.fatherName);
  const mother = findMember(member.motherId, member.motherName);
  const { linkedSpouses, externalSpouseNames } = getMemberSpouses(member, allMembers);
  const children = allMembers.filter(
    (m) => m.fatherId === member.id || m.motherId === member.id
  );
  const childIds = new Set(children.map((c) => c.id));
  const grandchildren = allMembers.filter(
    (m) => (m.fatherId && childIds.has(m.fatherId)) || (m.motherId && childIds.has(m.motherId))
  );
  const siblings = allMembers.filter(
    (m) =>
      m.id !== member.id &&
      ((member.fatherId && m.fatherId === member.fatherId) ||
        (member.motherId && m.motherId === member.motherId))
  );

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
  const avatarMap = await preloadMemberAvatarMap(avatarCandidates);
  const memberPhoto = avatarMap.get(member.id);

  // Member card block with Profile Photo immediately before Name
  doc.setFillColor(...LIGHT_SLATE);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(14, y, 182, 50, 2.5, 2.5, 'FD');

  drawPdfAvatarCell(doc, memberPhoto, member.fullName, 18, y + 10, 26, 26, 25);

  const textX = 48;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(...ROYAL_BLUE);
  doc.text(member.fullName, textX, y + 10.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.2);
  doc.setTextColor(...TEXT_DARK);
  doc.text(
    `Família: ${member.familyName || settings.familyName} · Linhagem: ${getLineageShortLabel(member.lineageType)} · Ramo: ${member.branchName}`,
    textX,
    y + 18
  );
  doc.text(
    `Nascimento: ${member.birthDate || '—'}${member.vitalStatus === 'deceased' && member.deathDate ? ` · Falecimento: ${member.deathDate}` : ''} · Género: ${member.gender === 'M' ? 'Masculino' : 'Feminino'}`,
    textX,
    y + 24
  );
  doc.text(
    `Localização Atual: ${member.provinceOrCity}, ${member.country} (${member.residesInAngola ? 'Angola' : 'Diáspora'})`,
    textX,
    y + 30
  );
  doc.text(
    `Aldeia de Origem: ${member.originVillage} · Profissão: ${member.occupation || 'Não indicada'}`,
    textX,
    y + 36
  );
  doc.text(
    `Estado: ${member.vitalStatus === 'alive' ? 'Vivo' : 'Falecido (Em Memória)'}${member.username ? ` · Utilizador: @${member.username}` : ''}`,
    textX,
    y + 42
  );

  y += 57;

  if (contact) {
    autoTable(doc, {
      startY: y,
      head: [['Identificação & Contacto Privado', 'Detalhe Registado']],
      body: [
        ['Documento', `${contact.documentType} ${contact.documentNumber ? '· ' + contact.documentNumber : ''}`],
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
    displayName: string;
    location: string;
  }

  const parentSpouseRows: LineageLinkRow[] = [
    {
      role: 'Pai',
      targetMember: father,
      displayName: [
        father ? `${father.fullName} (${father.memberCode})` : member.fatherName || 'Não associado',
        member.fatherFamilyName ? `Família ${member.fatherFamilyName}` : null,
      ]
        .filter(Boolean)
        .join(' · '),
      location: father
        ? `${father.provinceOrCity}, ${father.country}`
        : member.fatherVillage
        ? `Aldeia ${member.fatherVillage}`
        : '—',
    },
    {
      role: 'Mãe',
      targetMember: mother,
      displayName: [
        mother ? `${mother.fullName} (${mother.memberCode})` : member.motherName || 'Não associada',
        member.motherFamilyName ? `Família ${member.motherFamilyName}` : null,
      ]
        .filter(Boolean)
        .join(' · '),
      location: mother
        ? `${mother.provinceOrCity}, ${mother.country}`
        : member.motherVillage
        ? `Aldeia ${member.motherVillage}`
        : '—',
    },
  ];

  for (const sp of linkedSpouses) {
    parentSpouseRows.push({
      role: 'Cônjuge',
      targetMember: sp,
      displayName: `${sp.fullName} (${sp.memberCode})`,
      location: `${sp.originVillage ? `Aldeia ${sp.originVillage} · ` : ''}${sp.provinceOrCity}, ${sp.country}`,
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
    head: [['Vínculo Genealógico', 'Foto', 'Membro / Família Associada', 'Localização / Aldeia']],
    body: parentSpouseRows.map((row) => [
      row.role,
      '',
      row.displayName,
      row.location,
    ]),
    styles: { fontSize: 8.8, cellPadding: 2.6, valign: 'middle', minCellHeight: 12 },
    columnStyles: {
      0: { cellWidth: 28, fontStyle: 'bold' },
      1: { cellWidth: 14, halign: 'center' },
    },
    headStyles: { fillColor: ROYAL_BLUE, textColor: [255, 255, 255] },
    margin: { left: 14, right: 14, bottom: 20 },
    didDrawCell: (data) => {
      if (data.section === 'body' && data.column.index === 1) {
        const row = parentSpouseRows[data.row.index];
        if (row?.targetMember || (row && row.displayName !== 'Não associado' && row.displayName !== 'Não associada')) {
          drawPdfAvatarCell(
            doc,
            row.targetMember ? avatarMap.get(row.targetMember.id) : null,
            row.targetMember?.fullName || row.displayName,
            data.cell.x,
            data.cell.y,
            data.cell.width,
            data.cell.height,
            9.5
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

    const sortedSiblings = [...siblings].sort((a, b) => compareDateAsc(a.birthDate, b.birthDate));
    const sortedChildren = [...children].sort((a, b) => compareDateAsc(a.birthDate, b.birthDate));
    const sortedGrandchildren = [...grandchildren].sort((a, b) => compareDateAsc(a.birthDate, b.birthDate));

    const relativeRows: Array<{
      role: string;
      target: FamilyMember;
      label: string;
      genBirth: string;
      res: string;
    }> = [
      ...sortedSiblings.map((s) => {
        const sameFather = Boolean(member.fatherId && s.fatherId === member.fatherId);
        const sameMother = Boolean(member.motherId && s.motherId === member.motherId);
        const siblingLabel =
          sameFather && sameMother
            ? s.gender === 'F'
              ? 'Irmã'
              : 'Irmão'
            : sameFather
            ? s.gender === 'F'
              ? 'Meia-Irmã (mesmo Pai)'
              : 'Meio-Irmão (mesmo Pai)'
            : s.gender === 'F'
            ? 'Meia-Irmã (mesma Mãe)'
            : 'Meio-Irmão (mesma Mãe)';
        return {
          role: siblingLabel,
          target: s,
          label: `${s.fullName} (${s.memberCode})`,
          genBirth: `${s.generation}ª Ger. (${s.birthDate || '—'})`,
          res: `${s.provinceOrCity}, ${s.country}`,
        };
      }),
      ...sortedChildren.map((c) => ({
        role: c.gender === 'F' ? 'Filha' : 'Filho',
        target: c,
        label: `${c.fullName} (${c.memberCode})${getCoParentSuffix(c)}`,
        genBirth: `${c.generation}ª Ger. (${c.birthDate || '—'})`,
        res: `${c.provinceOrCity}, ${c.country}`,
      })),
      ...sortedGrandchildren.map((g) => ({
        role: g.gender === 'F' ? 'Neta' : 'Neto',
        target: g,
        label: `${g.fullName} (${g.memberCode})`,
        genBirth: `${g.generation}ª Ger. (${g.birthDate || '—'})`,
        res: `${g.provinceOrCity}, ${g.country}`,
      })),
    ];

    autoTable(doc, {
      startY: y,
      head: [['Parentesco', 'Foto', 'Irmão / Descendente & Filiação', 'Geração / Nasc.', 'Residência']],
      body: relativeRows.map((r) => [r.role, '', r.label, r.genBirth, r.res]),
      styles: { fontSize: 8.4, cellPadding: 2.6, valign: 'middle', minCellHeight: 12 },
      columnStyles: {
        0: { cellWidth: 32, fontStyle: 'bold' },
        1: { cellWidth: 14, halign: 'center' },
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
              9.5
            );
          }
        }
      },
    });
    y = getLastTableY(doc, y);
  }

  // Biography & Autobiography
  if (member.biography?.trim() || member.autobiography?.trim()) {
    const narrativeRows: Array<[string, string]> = [];
    if (member.biography?.trim()) {
      narrativeRows.push(['Biografia Familiar', member.biography.trim()]);
    }
    if (member.autobiography?.trim()) {
      narrativeRows.push(['Autobiografia Pessoal', member.autobiography.trim()]);
    }
    autoTable(doc, {
      startY: y,
      head: [['Secção Biográfica', 'Conteúdo Registado']],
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

  // Merged Computed + Persisted Kinship Assertions with Profile Photos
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
      displayName: otherMember ? `${otherMember.fullName} (${otherMember.memberCode})` : otherName,
      relationLabel: isSource ? k.relationLabel : k.reverseRelationLabel || k.relationLabel,
      detail: k.notes || 'Vínculo familiar registado',
      sourceLabel: k.createdByName,
    });
  }

  for (const rel of computedRelations) {
    if (seenKinshipTargetIds.has(rel.targetMember.id)) continue;
    combinedKinships.push({
      targetMember: rel.targetMember,
      displayName: `${rel.targetMember.fullName} (${rel.targetMember.memberCode})`,
      relationLabel: `${rel.relationLabel} · ${rel.degreeLabel}`,
      detail: `${rel.targetMember.generation}ª Geração · ${rel.targetMember.originVillage}`,
      sourceLabel: 'Árvore Genealógica',
    });
  }

  if (combinedKinships.length > 0) {
    autoTable(doc, {
      startY: y,
      head: [['Foto', 'Familiar Relacionado', 'Grau de Parentesco', 'Detalhe / Observação', 'Origem']],
      body: combinedKinships.map((row) => [
        '',
        row.displayName,
        row.relationLabel,
        row.detail,
        row.sourceLabel,
      ]),
      styles: { fontSize: 8.3, cellPadding: 2.5, valign: 'middle', minCellHeight: 12 },
      columnStyles: {
        0: { cellWidth: 14, halign: 'center' },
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
              9.5
            );
          }
        }
      },
    });
    y = getLastTableY(doc, y);
  }

  // Uploaded Personal Documents
  const personalDocs = [...(options.memberDocuments || [])]
    .filter(
      (d) =>
        d.targetMemberId === member.id ||
        (member.linkedUid && d.uploadedByUid === member.linkedUid && d.scope === 'self')
    )
    .sort((a, b) => compareDateAsc(a.docDate, b.docDate));

  if (personalDocs.length > 0) {
    autoTable(doc, {
      startY: y,
      head: [['Data', 'Documento Anexo', 'Categoria', 'Formato', 'Resumo']],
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

  // Chronological Personal & Historical Timeline (Strictly Oldest -> Newest)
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

  const normMemberName = normalizeText(member.fullName);
  const normCode = normalizeText(member.memberCode);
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

  for (const ev of options.events || []) {
    const textHay = normalizeText(`${ev.title} ${ev.summary}`);
    const isPresent = matchedEventIds.has(ev.id);
    const isMentioned =
      (normMemberName.length >= 4 && textHay.includes(normMemberName)) ||
      (normCode.length >= 4 && textHay.includes(normCode));
    if (isPresent || isMentioned) {
      timeline.push({
        date: ev.date,
        category: ev.isHistorical ? `História (${ev.eventType})` : `Evento (${ev.eventType})`,
        title: ev.title,
        detail: `${isPresent ? '[Presença marcada] ' : '[Mencionado] '}${ev.location} — ${ev.summary.slice(0, 140)}`,
      });
    }
  }

  for (const d of personalDocs) {
    timeline.push({
      date: d.docDate,
      category: `Documento (${d.category})`,
      title: d.title,
      detail: d.summary || `Arquivo (${d.fileType.toUpperCase()}) registado por ${d.uploadedByName}`,
    });
  }

  for (const p of options.posts || []) {
    const tagged =
      (p.relatedMemberIds || []).includes(member.id) ||
      (p.mentionedMemberIds || []).includes(member.id) ||
      (member.linkedUid &&
        (p.authorUid === member.linkedUid || (p.mentionedUids || []).includes(member.linkedUid))) ||
      (p.mentionedNames || []).some((n) => normalizeText(n) === normMemberName);
    if (tagged) {
      const postDate = extractTimestampIsoDate(p.createdAt, '');
      timeline.push({
        date: postDate || 'Sem data',
        category: 'Rede Familiar',
        title: p.title || `Publicação de ${p.authorName}`,
        detail: p.content.slice(0, 150),
      });
    }
  }

  if (member.vitalStatus === 'deceased' && member.deathDate) {
    timeline.push({
      date: member.deathDate,
      category: 'Falecimento / Memória',
      title: `Passamento de ${member.fullName}`,
      detail: member.deathPlace ? `Local: ${member.deathPlace}` : 'Em memória na história da família.',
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
      head: [['Data', 'Tipo', 'Acontecimento / Registo', 'Detalhes']],
      body: orderedTimeline.map((item) => [item.date, item.category, item.title, item.detail]),
      styles: { fontSize: 8.2, cellPadding: 2.5 },
      columnStyles: { 0: { cellWidth: 23 }, 3: { cellWidth: 68 } },
      headStyles: { fillColor: GOLD_ACCENT, textColor: [15, 23, 42] },
      margin: { left: 14, right: 14, bottom: 20 },
    });
  }

  addFooters(doc, settings);
  doc.save(`Ficha_${member.memberCode}_${member.fullName.replace(/\s+/g, '_')}.pdf`);
}

export async function generateTreasuryPDF(
  contributions: Contribution[],
  expenses: Expense[],
  enterprises: FamilyEnterprise[],
  settings: FamilySettings,
  loans: FamilyLoan[] = []
) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  let y = await addDocumentHeader(
    doc,
    'Relatório Financeiro da Caixa da Família',
    'Contribuições (Angola & Diáspora), Origens de Valores, Gastos, Empréstimos, Juros & Empresas',
    settings
  );

  const defaultRate = settings.defaultLoanInterestRate || 0;
  const defaultPeriod = settings.defaultLoanInterestPeriod || 'monthly';

  const confirmedIn = contributions
    .filter((c) => c.status === 'confirmed')
    .reduce((acc, c) => acc + c.amountAOA, 0);
  const pendingIn = contributions
    .filter((c) => c.status === 'pending')
    .reduce((acc, c) => acc + c.amountAOA, 0);
  const totalOut = expenses
    .filter((e) => e.status === 'paid' || e.status === 'approved')
    .reduce((acc, e) => acc + e.amountAOA, 0);
  const balance = confirmedIn - totalOut;

  const loansWithMetrics = [...loans]
    .sort((a, b) => compareDateAsc(a.date, b.date))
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
    { label: 'Entradas Confirmadas', val: formatAOA(confirmedIn) },
    { label: 'Gastos Aprov./Pagos', val: formatAOA(totalOut) },
    { label: 'Empréstimos (c/ Juros)', val: formatAOA(openLoansReceivable) },
  ];

  boxes.forEach((b, i) => {
    const x = 14 + i * (boxW + 3.3);
    doc.setFillColor(...LIGHT_SLATE);
    doc.setDrawColor(203, 213, 225);
    doc.roundedRect(x, y, boxW, 17, 2, 2, 'FD');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...TEXT_MUTED);
    doc.text(b.label, x + 3, y + 6);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(...ROYAL_BLUE);
    doc.text(b.val, x + 3, y + 13);
  });

  y += 24;

  const sortedContributions = [...contributions].sort((a, b) => compareDateAsc(a.date, b.date));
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
    headStyles: { fillColor: ROYAL_BLUE, textColor: [255, 255, 255] },
    margin: { left: 14, right: 14, bottom: 20 },
  });

  y = getLastTableY(doc, y);

  const sortedExpenses = [...expenses].sort((a, b) => compareDateAsc(a.date, b.date));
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

  if (loansWithMetrics.length > 0) {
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
        l.partyName,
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
  memberDocuments?: MemberUploadedDocument[];
  kinshipAssertions?: KinshipAssertion[];
}

export async function generateHistoryEventsPDF(
  events: FamilyEvent[],
  documents: FamilyDocument[],
  settings: FamilySettings,
  options: HistoryPdfOptions = {}
) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  let y = await addDocumentHeader(
    doc,
    'Dossiê Histórico, Eventos, Biografias & Documentos (Cronológico)',
    `Memória e Agenda da Família ${settings.familyName} — Aldeia ${settings.village} (Mais Antigo -> Mais Recente)`,
    settings
  );

  const allMembers = options.members || [];
  const byId = new Map(allMembers.map((m) => [m.id, m]));
  const byNormName = new Map(
    allMembers.map((m) => [m.normalizedName || normalizeText(m.fullName), m])
  );
  const findMember = (id?: string, name?: string) => {
    if (id && byId.has(id)) return byId.get(id);
    if (name) return byNormName.get(normalizeText(name));
    return undefined;
  };
  const avatarMap = await preloadMemberAvatarMap(allMembers);
  const generationGroups = organizeMembersByGeneration(allMembers);

  const sortedEvents = [...events].sort((a, b) => compareDateAsc(a.date, b.date));

  autoTable(doc, {
    startY: y,
    head: [['Data', 'Tipo', 'Acontecimento / Evento', 'Local', 'Resumo']],
    body: sortedEvents.map((ev) => [
      ev.date,
      ev.isHistorical ? `História · ${ev.eventType}` : ev.eventType,
      ev.title,
      ev.location,
      ev.summary,
    ]),
    styles: { fontSize: 8.5, cellPadding: 2.8 },
    columnStyles: { 4: { cellWidth: 66 } },
    headStyles: { fillColor: ROYAL_BLUE, textColor: [255, 255, 255] },
    margin: { left: 14, right: 14, bottom: 20 },
  });
  y = getLastTableY(doc, y);

  if (generationGroups.length > 0) {
    for (const group of generationGroups) {
      y = ensurePageSpace(doc, y, 26);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(10);
      doc.setTextColor(...DEEP_NAVY);
      doc.text(`${group.label} (${group.members.length})`, 14, y);
      y += 3.5;

      autoTable(doc, {
        startY: y,
        head: [['Foto', 'Membro da Família', 'Linhagem', 'Nascimento', 'Residência']],
        body: group.members.map((m) => [
          '',
          `${m.fullName} (${m.memberCode})`,
          getLineageShortLabel(m.lineageType),
          m.birthDate || '—',
          `${m.provinceOrCity}, ${m.country}`,
        ]),
        styles: { fontSize: 8.2, cellPadding: 2.4, valign: 'middle', minCellHeight: 12 },
        columnStyles: { 0: { cellWidth: 14, halign: 'center' } },
        headStyles: { fillColor: DEEP_NAVY, textColor: [255, 255, 255] },
        margin: { left: 14, right: 14, bottom: 20 },
        didDrawCell: (data) => {
          if (data.section === 'body' && data.column.index === 0) {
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
                9.5
              );
            }
          }
        },
      });
      y = getLastTableY(doc, y);
    }
  }

  const sortedDocs = [...documents].sort((a, b) => compareDateAsc(a.issueDate, b.issueDate));
  if (sortedDocs.length > 0) {
    autoTable(doc, {
      startY: y,
      head: [['Emissão', 'Ref.', 'Título do Documento', 'Categoria', 'Autor']],
      body: sortedDocs.map((d) => [
        d.issueDate,
        d.referenceCode || '—',
        d.title,
        d.category,
        d.authorName,
      ]),
      styles: { fontSize: 8.4, cellPadding: 2.6 },
      headStyles: { fillColor: DEEP_NAVY, textColor: [255, 255, 255] },
      margin: { left: 14, right: 14, bottom: 20 },
    });
    y = getLastTableY(doc, y);
  }

  const familyUploadedDocs = [...(options.memberDocuments || [])]
    .filter((d) => d.scope === 'family')
    .sort((a, b) => compareDateAsc(a.docDate, b.docDate));
  if (familyUploadedDocs.length > 0) {
    autoTable(doc, {
      startY: y,
      head: [['Data', 'Documento / Comprovativo Carregado', 'Categoria', 'Formato', 'Carregado Por']],
      body: familyUploadedDocs.map((d) => [
        d.docDate,
        d.title,
        d.category,
        d.fileType === 'pdf' ? 'PDF' : 'Imagem',
        d.uploadedByName,
      ]),
      styles: { fontSize: 8.3, cellPadding: 2.5 },
      headStyles: { fillColor: ROYAL_BLUE, textColor: [255, 255, 255] },
      margin: { left: 14, right: 14, bottom: 20 },
    });
    y = getLastTableY(doc, y);
  }

  const bioMembers = [...allMembers]
    .filter(
      (m) =>
        Boolean(m.biography?.trim()) ||
        Boolean(m.autobiography?.trim()) ||
        (m.customFields && m.customFields.length > 0)
    )
    .sort((a, b) => a.generation - b.generation || compareDateAsc(a.birthDate, b.birthDate));

  if (bioMembers.length > 0) {
    autoTable(doc, {
      startY: y,
      head: [['Foto', 'Membro (Geração / Nasc.)', 'Biografia / Autobiografia', 'Campos Extra']],
      body: bioMembers.map((m) => [
        '',
        `${m.fullName}\n(${m.generation}ª Ger. · ${m.birthDate || '—'})`,
        [
          m.biography?.trim() ? `Biografia: ${m.biography.trim()}` : null,
          m.autobiography?.trim() ? `Autobiografia: ${m.autobiography.trim()}` : null,
        ]
          .filter(Boolean)
          .join('\n'),
        (m.customFields || []).map((cf) => `${cf.label}: ${cf.value}`).join(' · ') || '—',
      ]),
      styles: { fontSize: 8, cellPadding: 2.5, valign: 'middle', minCellHeight: 12 },
      columnStyles: {
        0: { cellWidth: 14, halign: 'center' },
        2: { cellWidth: 80 },
      },
      headStyles: { fillColor: GOLD_ACCENT, textColor: [15, 23, 42] },
      margin: { left: 14, right: 14, bottom: 20 },
      didDrawCell: (data) => {
        if (data.section === 'body' && data.column.index === 0) {
          const rowMember = bioMembers[data.row.index];
          if (rowMember) {
            drawPdfAvatarCell(
              doc,
              avatarMap.get(rowMember.id),
              rowMember.fullName,
              data.cell.x,
              data.cell.y,
              data.cell.width,
              data.cell.height,
              9.5
            );
          }
        }
      },
    });
    y = getLastTableY(doc, y);
  }

  if (options.kinshipAssertions && options.kinshipAssertions.length > 0) {
    autoTable(doc, {
      startY: y,
      head: [['Foto', 'Membro', 'Grau de Parentesco', 'Familiar Identificado', 'Observações']],
      body: options.kinshipAssertions.map((k) => [
        '',
        k.fromMemberName,
        k.relationLabel,
        k.toMemberName,
        k.notes || '—',
      ]),
      styles: { fontSize: 8.2, cellPadding: 2.5, valign: 'middle', minCellHeight: 12 },
      columnStyles: { 0: { cellWidth: 14, halign: 'center' } },
      headStyles: { fillColor: DEEP_NAVY, textColor: [255, 255, 255] },
      margin: { left: 14, right: 14, bottom: 20 },
      didDrawCell: (data) => {
        if (data.section === 'body' && data.column.index === 0) {
          const k = options.kinshipAssertions?.[data.row.index];
          if (k) {
            const m = findMember(k.fromMemberId, k.fromMemberName);
            drawPdfAvatarCell(
              doc,
              m ? avatarMap.get(m.id) : null,
              k.fromMemberName,
              data.cell.x,
              data.cell.y,
              data.cell.width,
              data.cell.height,
              9.5
            );
          }
        }
      },
    });
  }

  addFooters(doc, settings);
  doc.save(`Historico_Eventos_Ne_Nkanga_${new Date().toISOString().slice(0, 10)}.pdf`);
}

export interface OfficialElderDossierOptions {
  memberDocuments?: MemberUploadedDocument[];
  kinshipAssertions?: KinshipAssertion[];
}

export async function generateOfficialElderDossierPDF(
  members: FamilyMember[],
  posts: SocialPost[],
  events: FamilyEvent[],
  documents: FamilyDocument[],
  settings: FamilySettings,
  options: OfficialElderDossierOptions = {}
) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  let y = await addDocumentHeader(
    doc,
    'Documento Oficial da Família Ne Nkanga',
    'Registos cronológicos, biográficos e genealógicos por geração aprovados pelos Mais Velhos',
    settings
  );

  const byId = new Map(members.map((m) => [m.id, m]));
  const byNormName = new Map(
    members.map((m) => [m.normalizedName || normalizeText(m.fullName), m])
  );
  const findMember = (id?: string, name?: string) => {
    if (id && byId.has(id)) return byId.get(id);
    if (name) return byNormName.get(normalizeText(name));
    return undefined;
  };

  const avatarMap = await preloadMemberAvatarMap(members);
  const generationGroups = organizeMembersByGeneration(members);

  const sortedMembers = [...members].sort(
    (a, b) => a.generation - b.generation || compareDateAsc(a.birthDate, b.birthDate)
  );
  const approvedPosts = [...posts]
    .filter((p) => p.approvedForOfficialDoc)
    .sort((a, b) =>
      compareDateAsc(extractTimestampIsoDate(a.createdAt), extractTimestampIsoDate(b.createdAt))
    );
  const approvedEvents = [...events]
    .filter((e) => e.approvedForOfficialDoc !== false)
    .sort((a, b) => compareDateAsc(a.date, b.date));
  const approvedDocs = [...documents]
    .filter((d) => d.approvedByElders !== false)
    .sort((a, b) => compareDateAsc(a.issueDate, b.issueDate));
  const approvedMemberDocs = [...(options.memberDocuments || [])]
    .filter((d) => d.approvedForOfficialDoc === true || d.scope === 'family')
    .sort((a, b) => compareDateAsc(a.docDate, b.docDate));

  for (const group of generationGroups) {
    y = ensurePageSpace(doc, y, 26);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(...DEEP_NAVY);
    doc.text(`${group.label} (${group.members.length} membros)`, 14, y);
    y += 3.5;

    autoTable(doc, {
      startY: y,
      head: [['Código', 'Foto', 'Membro Registado', 'Linhagem', 'Residência', 'Ramo']],
      body: group.members.map((m) => [
        m.memberCode,
        '',
        m.fullName,
        getLineageShortLabel(m.lineageType),
        `${m.provinceOrCity}, ${m.country}`,
        m.branchName,
      ]),
      styles: { fontSize: 8.3, cellPadding: 2.5, valign: 'middle', minCellHeight: 12 },
      columnStyles: {
        0: { cellWidth: 22, fontStyle: 'bold' },
        1: { cellWidth: 14, halign: 'center' },
      },
      headStyles: { fillColor: DEEP_NAVY, textColor: [255, 255, 255] },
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
              9.5
            );
          }
        }
      },
    });
    y = getLastTableY(doc, y);
  }

  if (approvedEvents.length > 0) {
    autoTable(doc, {
      startY: y,
      head: [['Data', 'Acontecimento Oficial', 'Local', 'Síntese']],
      body: approvedEvents.map((ev) => [ev.date, ev.title, ev.location, ev.summary]),
      styles: { fontSize: 8.5, cellPadding: 2.6 },
      columnStyles: { 3: { cellWidth: 68 } },
      headStyles: { fillColor: ROYAL_BLUE, textColor: [255, 255, 255] },
      margin: { left: 14, right: 14, bottom: 20 },
    });
    y = getLastTableY(doc, y);
  }

  const bioMembers = sortedMembers.filter(
    (m) =>
      Boolean(m.biography?.trim()) ||
      Boolean(m.autobiography?.trim()) ||
      (m.customFields && m.customFields.length > 0)
  );
  if (bioMembers.length > 0) {
    autoTable(doc, {
      startY: y,
      head: [['Foto', 'Membro', 'Biografia / Autobiografia', 'Campos Personalizados']],
      body: bioMembers.map((m) => [
        '',
        `${m.fullName} (${m.memberCode})`,
        [
          m.biography?.trim() ? `Bio: ${m.biography.trim()}` : null,
          m.autobiography?.trim() ? `Auto: ${m.autobiography.trim()}` : null,
        ]
          .filter(Boolean)
          .join('\n'),
        (m.customFields || []).map((cf) => `${cf.label}: ${cf.value}`).join(' · ') || '—',
      ]),
      styles: { fontSize: 8, cellPadding: 2.4, valign: 'middle', minCellHeight: 12 },
      columnStyles: {
        0: { cellWidth: 14, halign: 'center' },
        2: { cellWidth: 78 },
      },
      headStyles: { fillColor: DEEP_NAVY, textColor: [255, 255, 255] },
      margin: { left: 14, right: 14, bottom: 20 },
      didDrawCell: (data) => {
        if (data.section === 'body' && data.column.index === 0) {
          const rowMember = bioMembers[data.row.index];
          if (rowMember) {
            drawPdfAvatarCell(
              doc,
              avatarMap.get(rowMember.id),
              rowMember.fullName,
              data.cell.x,
              data.cell.y,
              data.cell.width,
              data.cell.height,
              9.5
            );
          }
        }
      },
    });
    y = getLastTableY(doc, y);
  }

  if (approvedPosts.length > 0) {
    autoTable(doc, {
      startY: y,
      head: [['Autor', 'Publicação Aprovada para Registo Oficial', 'Reações / Coment.']],
      body: approvedPosts.map((p) => [
        p.authorName,
        p.content,
        `${p.reactionsCount} reações · ${p.commentsCount} coment.`,
      ]),
      styles: { fontSize: 8.5, cellPadding: 2.6 },
      columnStyles: { 1: { cellWidth: 96 } },
      headStyles: { fillColor: GOLD_ACCENT, textColor: [15, 23, 42] },
      margin: { left: 14, right: 14, bottom: 20 },
    });
    y = getLastTableY(doc, y);
  }

  if (approvedDocs.length > 0) {
    autoTable(doc, {
      startY: y,
      head: [['Emissão', 'Ref.', 'Documento / Ata Oficial', 'Categoria']],
      body: approvedDocs.map((d) => [
        d.issueDate,
        d.referenceCode || '—',
        d.title,
        d.category,
      ]),
      styles: { fontSize: 8.5, cellPadding: 2.6 },
      headStyles: { fillColor: DEEP_NAVY, textColor: [255, 255, 255] },
      margin: { left: 14, right: 14, bottom: 20 },
    });
    y = getLastTableY(doc, y);
  }

  if (approvedMemberDocs.length > 0) {
    autoTable(doc, {
      startY: y,
      head: [['Data', 'Arquivo Familiar Anexado', 'Categoria', 'Âmbito', 'Carregado Por']],
      body: approvedMemberDocs.map((d) => [
        d.docDate,
        d.title,
        d.category,
        d.scope === 'family' ? 'Família' : d.targetMemberName || 'Pessoal',
        d.uploadedByName,
      ]),
      styles: { fontSize: 8.2, cellPadding: 2.5 },
      headStyles: { fillColor: ROYAL_BLUE, textColor: [255, 255, 255] },
      margin: { left: 14, right: 14, bottom: 20 },
    });
    y = getLastTableY(doc, y);
  }

  if (options.kinshipAssertions && options.kinshipAssertions.length > 0) {
    autoTable(doc, {
      startY: y,
      head: [['Foto', 'Membro', 'Relação de Parentesco', 'Familiar Identificado', 'Notas']],
      body: options.kinshipAssertions.map((k) => [
        '',
        k.fromMemberName,
        k.relationLabel,
        k.toMemberName,
        k.notes || '—',
      ]),
      styles: { fontSize: 8.2, cellPadding: 2.5, valign: 'middle', minCellHeight: 12 },
      columnStyles: { 0: { cellWidth: 14, halign: 'center' } },
      headStyles: { fillColor: GOLD_ACCENT, textColor: [15, 23, 42] },
      margin: { left: 14, right: 14, bottom: 20 },
      didDrawCell: (data) => {
        if (data.section === 'body' && data.column.index === 0) {
          const k = options.kinshipAssertions?.[data.row.index];
          if (k) {
            const m = findMember(k.fromMemberId, k.fromMemberName);
            drawPdfAvatarCell(
              doc,
              m ? avatarMap.get(m.id) : null,
              k.fromMemberName,
              data.cell.x,
              data.cell.y,
              data.cell.width,
              data.cell.height,
              9.5
            );
          }
        }
      },
    });
  }

  addFooters(doc, settings);
  doc.save(`Documento_Oficial_Familia_Ne_Nkanga_${new Date().toISOString().slice(0, 10)}.pdf`);
}

// LoadedPdfImage defined at top of module

async function fetchImageAsJpegDataUrl(
  url: string,
  squareSize?: number
): Promise<LoadedPdfImage | null> {
  if (!url) return null;
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 7000);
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
          dataUrl: canvas.toDataURL('image/jpeg', 0.85),
          width: squareSize,
          height: squareSize,
        };
      }

      const maxDim = 960;
      const origW = img.naturalWidth || img.width || 800;
      const origH = img.naturalHeight || img.height || 600;
      const scale = Math.min(1, maxDim / Math.max(origW, origH));
      const targetW = Math.max(1, Math.round(origW * scale));
      const targetH = Math.max(1, Math.round(origH * scale));
      canvas.width = targetW;
      canvas.height = targetH;
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, targetW, targetH);
      ctx.drawImage(img, 0, 0, targetW, targetH);
      return {
        dataUrl: canvas.toDataURL('image/jpeg', 0.84),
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
  event: FamilyEvent,
  attendances: EventAttendance[],
  settings: FamilySettings,
  eventContributions: Contribution[] = [],
  eventExpenses: Expense[] = []
) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  let y = await addDocumentHeader(
    doc,
    'Relatório Oficial do Evento & Lista de Presenças',
    `${event.title} · ${event.date} · ${event.location}`,
    settings
  );

  // Preload attendee profile photos & event photographs safely
  const [avatarResults, eventPhotoResults] = await Promise.all([
    Promise.all(
      attendances.map((att) =>
        att.photoUrl ? fetchImageAsJpegDataUrl(att.photoUrl, 128) : Promise.resolve(null)
      )
    ),
    Promise.all(
      (event.imageUrls || []).map((url) => fetchImageAsJpegDataUrl(url))
    ),
  ]);

  // Event Details Box
  const summaryLines = doc.splitTextToSize(event.summary || 'Sem descrição adicional.', 170);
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

  // Attendance Section Heading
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
            doc.addImage(loaded.dataUrl, 'JPEG', imgX, imgY, size, size);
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

  // Event Financial Movements Section (integrated with Caixa da Família)
  if (eventContributions.length > 0 || eventExpenses.length > 0) {
    const revSum = eventContributions.reduce((acc, c) => acc + c.amountAOA, 0);
    const expSum = eventExpenses.reduce((acc, e) => acc + e.amountAOA, 0);
    const rows = [
      ...eventContributions.map((c) => [
        c.date,
        'Receita / Contrib.',
        `${c.memberName} (${c.category})`,
        `+${formatAOA(c.amountAOA)}`,
        c.status === 'confirmed' ? 'Confirmado' : 'Pendente',
      ]),
      ...eventExpenses.map((e) => [
        e.date,
        'Despesa',
        `${e.title} (${e.beneficiary})`,
        `-${formatAOA(e.amountAOA)}`,
        e.status === 'paid' ? 'Pago' : e.status === 'approved' ? 'Aprovado' : 'Pendente',
      ]),
    ];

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
      margin: { left: 14, right: 14 },
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 10;
  }

  // Event Photographs Section
  const validPhotos = eventPhotoResults.filter((p): p is LoadedPdfImage => p !== null);
  if (validPhotos.length > 0) {
    const pageHeight = doc.internal.pageSize.getHeight();
    if (y > pageHeight - 75) {
      doc.addPage();
      y = 20;
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(...DEEP_NAVY);
    doc.text(`Fotografias Tiradas no Evento (${validPhotos.length})`, 14, y);
    y += 6;

    const colWidth = 87;
    const colGap = 8;
    const maxBoxH = 56;

    for (let i = 0; i < validPhotos.length; i += 2) {
      if (y + maxBoxH + 10 > pageHeight - 20) {
        doc.addPage();
        y = 20;
      }

      const rowPair = validPhotos.slice(i, i + 2);
      rowPair.forEach((photo, colIdx) => {
        const x = 14 + colIdx * (colWidth + colGap);
        const ratio = photo.width / photo.height;
        let drawW = colWidth;
        let drawH = colWidth / ratio;
        if (drawH > maxBoxH) {
          drawH = maxBoxH;
          drawW = maxBoxH * ratio;
        }
        const offsetX = x + (colWidth - drawW) / 2;
        const offsetY = y + (maxBoxH - drawH) / 2;

        doc.setFillColor(248, 250, 252);
        doc.setDrawColor(203, 213, 225);
        doc.roundedRect(x, y, colWidth, maxBoxH + 7, 2, 2, 'FD');
        doc.addImage(photo.dataUrl, 'JPEG', offsetX, offsetY, drawW, drawH);

        doc.setFont('helvetica', 'normal');
        doc.setFontSize(7.5);
        doc.setTextColor(...TEXT_MUTED);
        doc.text(`Fotografia ${i + colIdx + 1}`, x + colWidth / 2, y + maxBoxH + 4.8, {
          align: 'center',
        });
      });

      y += maxBoxH + 12;
    }
  }

  addFooters(doc, settings);
  const safeSlug = event.title.replace(/[^a-zA-Z0-9]+/g, '_').slice(0, 40) || 'Evento';
  doc.save(`Relatorio_Evento_${safeSlug}_${event.date}.pdf`);
}


