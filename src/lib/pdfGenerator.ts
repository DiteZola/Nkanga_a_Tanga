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
  MemberContact,
  SocialPost,
} from '../types/family';
import { getLineageShortLabel } from './lineage';
import { isFsMediaUrl, resolveFamilyMediaUrl } from './mediaResolver';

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

function addDocumentHeader(
  doc: jsPDF,
  title: string,
  subtitle: string,
  settings: FamilySettings
): number {
  const pageWidth = doc.internal.pageSize.getWidth();

  // Top Royal Blue Banner
  doc.setFillColor(...DEEP_NAVY);
  doc.rect(0, 0, pageWidth, 34, 'F');

  // Gold accent stripe
  doc.setFillColor(...GOLD_ACCENT);
  doc.rect(0, 34, pageWidth, 2.2, 'F');

  // Crest emblem placeholder circle in gold & white
  doc.setFillColor(255, 255, 255);
  doc.circle(20, 17, 9, 'F');
  doc.setDrawColor(...GOLD_ACCENT);
  doc.setLineWidth(1);
  doc.circle(20, 17, 9, 'S');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(...DEEP_NAVY);
  doc.text('NN', 20, 18.5, { align: 'center' });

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

export function generateMembersPDF(
  members: FamilyMember[],
  filterLabel: string,
  settings: FamilySettings
) {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const startY = addDocumentHeader(
    doc,
    'Registo Oficial de Membros Familiares',
    `Filtro aplicado: ${filterLabel} · Total de membros listados: ${members.length}`,
    settings
  );

  const angolaCount = members.filter((m) => m.residesInAngola).length;
  const diasporaCount = members.length - angolaCount;
  const aliveCount = members.filter((m) => m.vitalStatus === 'alive').length;

  // Summary Boxes
  const boxW = 86;
  const stats = [
    { label: 'Total de Membros', val: String(members.length) },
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

  const sorted = [...members].sort(
    (a, b) => a.generation - b.generation || a.fullName.localeCompare(b.fullName)
  );

  autoTable(doc, {
    startY: startY + 22,
    head: [
      [
        'Código',
        'Nome Completo',
        'Geração',
        'Linhagem / Perfil',
        'Ramo Familiar',
        'Nascimento',
        'Residência',
        'País / Cidade',
        'Estado',
      ],
    ],
    body: sorted.map((m) => [
      m.memberCode,
      m.fullName,
      `${m.generation}ª Ger.`,
      getLineageShortLabel(m.lineageType),
      m.branchName,
      m.birthDate,
      m.residesInAngola ? 'Angola' : 'Diáspora',
      `${m.country} · ${m.provinceOrCity}`,
      m.vitalStatus === 'alive' ? 'Vivo' : 'Em Memória',
    ]),
    styles: {
      fontSize: 8.5,
      cellPadding: 3,
      textColor: TEXT_DARK,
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
  });

  addFooters(doc, settings);
  doc.save(`Familia_Ne_Nkanga_Membros_${new Date().toISOString().slice(0, 10)}.pdf`);
}

export function generateMemberLineagePDF(
  member: FamilyMember,
  allMembers: FamilyMember[],
  contact: MemberContact | null,
  settings: FamilySettings
) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  let y = addDocumentHeader(
    doc,
    `Ficha Individual e Linhagem Familiar`,
    `Código de Registo Único: ${member.memberCode} · ${member.generation}ª Geração`,
    settings
  );

  const byId = new Map(allMembers.map((m) => [m.id, m]));
  const father = member.fatherId ? byId.get(member.fatherId) : undefined;
  const mother = member.motherId ? byId.get(member.motherId) : undefined;
  const spouse = member.spouseId ? byId.get(member.spouseId) : undefined;
  const children = allMembers.filter(
    (m) => m.fatherId === member.id || m.motherId === member.id
  );
  const childIds = new Set(children.map((c) => c.id));
  const grandchildren = allMembers.filter(
    (m) => (m.fatherId && childIds.has(m.fatherId)) || (m.motherId && childIds.has(m.motherId))
  );

  // Member card block
  doc.setFillColor(...LIGHT_SLATE);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(14, y, 182, 46, 2.5, 2.5, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(...ROYAL_BLUE);
  doc.text(member.fullName, 20, y + 10);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(...TEXT_DARK);
  doc.text(`Linhagem: ${getLineageShortLabel(member.lineageType)} · Ramo: ${member.branchName}`, 20, y + 18);
  doc.text(`Data de Nascimento: ${member.birthDate} · Género: ${member.gender === 'M' ? 'Masculino' : 'Feminino'}`, 20, y + 24);
  doc.text(
    `Localização Atual: ${member.provinceOrCity}, ${member.country} (${member.residesInAngola ? 'Angola' : 'Diáspora'})`,
    20,
    y + 30
  );
  doc.text(`Aldeia de Origem: ${member.originVillage} · Profissão: ${member.occupation || 'Não indicada'}`, 20, y + 36);
  doc.text(
    `Estado: ${member.vitalStatus === 'alive' ? 'Vivo' : 'Falecido (Em Memória)'}${member.username ? ` · Utilizador: @${member.username}` : ''}`,
    20,
    y + 42
  );

  y += 54;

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
      margin: { left: 14, right: 14 },
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8;
  }

  autoTable(doc, {
    startY: y,
    head: [['Vínculo Genealógico', 'Membro / Família Associada', 'Localização / Aldeia']],
    body: [
      [
        'Pai',
        [
          father ? `${father.fullName} (${father.memberCode})` : member.fatherName || 'Não associado',
          member.fatherFamilyName ? `Família ${member.fatherFamilyName}` : null,
        ]
          .filter(Boolean)
          .join(' · '),
        father
          ? `${father.provinceOrCity}, ${father.country}`
          : member.fatherVillage
          ? `Aldeia ${member.fatherVillage}`
          : '—',
      ],
      [
        'Mãe',
        [
          mother ? `${mother.fullName} (${mother.memberCode})` : member.motherName || 'Não associada',
          member.motherFamilyName ? `Família ${member.motherFamilyName}` : null,
        ]
          .filter(Boolean)
          .join(' · '),
        mother
          ? `${mother.provinceOrCity}, ${mother.country}`
          : member.motherVillage
          ? `Aldeia ${member.motherVillage}`
          : '—',
      ],
      ['Cônjuge', spouse ? `${spouse.fullName} (${spouse.memberCode})` : 'Não associado', spouse ? `${spouse.provinceOrCity}, ${spouse.country}` : '—'],
    ],
    styles: { fontSize: 9, cellPadding: 3 },
    headStyles: { fillColor: ROYAL_BLUE, textColor: [255, 255, 255] },
    margin: { left: 14, right: 14 },
  });

  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8;

  if (children.length > 0 || grandchildren.length > 0) {
    const rows = [
      ...children.map((c) => ['Filho(a)', `${c.fullName} (${c.memberCode})`, `${c.generation}ª Ger.`, `${c.provinceOrCity}, ${c.country}`]),
      ...grandchildren.map((g) => ['Neto(a)', `${g.fullName} (${g.memberCode})`, `${g.generation}ª Ger.`, `${g.provinceOrCity}, ${g.country}`]),
    ];
    autoTable(doc, {
      startY: y,
      head: [['Parentesco', 'Descendente', 'Geração', 'Residência']],
      body: rows,
      styles: { fontSize: 9, cellPadding: 3 },
      headStyles: { fillColor: GOLD_ACCENT, textColor: [15, 23, 42] },
      margin: { left: 14, right: 14, bottom: 20 },
    });
  }

  addFooters(doc, settings);
  doc.save(`Ficha_${member.memberCode}_${member.fullName.replace(/\s+/g, '_')}.pdf`);
}

export function generateTreasuryPDF(
  contributions: Contribution[],
  expenses: Expense[],
  enterprises: FamilyEnterprise[],
  settings: FamilySettings,
  loans: FamilyLoan[] = []
) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  let y = addDocumentHeader(
    doc,
    'Relatório Financeiro da Caixa da Família',
    'Contribuições (Angola & Diáspora), Finanças de Eventos, Gastos, Empréstimos/Dívidas e Empresas',
    settings
  );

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
  const openLoansReceivable = loans
    .filter((l) => l.loanType === 'emprestimo_concedido' && l.status !== 'settled')
    .reduce((acc, l) => acc + l.remainingAmountAOA, 0);
  const openDebtsPayable = loans
    .filter((l) => l.loanType === 'divida_contraida' && l.status !== 'settled')
    .reduce((acc, l) => acc + l.remainingAmountAOA, 0);

  const boxW = 43;
  const boxes = [
    { label: 'Saldo em Caixa', val: formatAOA(balance) },
    { label: 'Entradas Confirmadas', val: formatAOA(confirmedIn) },
    { label: 'Gastos Aprov./Pagos', val: formatAOA(totalOut) },
    { label: 'Pendente / Em Aberto', val: formatAOA(pendingIn + openLoansReceivable) },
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

  autoTable(doc, {
    startY: y,
    head: [['Data', 'Membro / Origem', 'Região', 'Categoria', 'Valor (Kz)', 'Estado']],
    body: contributions.map((c) => [
      c.date,
      c.eventTitle ? `${c.memberName} [Evento: ${c.eventTitle}]` : c.memberName,
      `${c.originRegion} (${c.country})`,
      c.category,
      formatAOA(c.amountAOA),
      c.status === 'confirmed' ? 'Confirmado' : 'Pendente',
    ]),
    styles: { fontSize: 8.5, cellPadding: 2.8 },
    headStyles: { fillColor: ROYAL_BLUE, textColor: [255, 255, 255] },
    margin: { left: 14, right: 14 },
  });

  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 10;

  autoTable(doc, {
    startY: y,
    head: [['Data', 'Descrição do Gasto', 'Categoria', 'Beneficiário', 'Valor (Kz)', 'Estado']],
    body: expenses.map((e) => [
      e.date,
      e.eventTitle ? `${e.title} [Evento: ${e.eventTitle}]` : e.title,
      e.category,
      e.beneficiary,
      formatAOA(e.amountAOA),
      e.status === 'paid' ? 'Pago' : e.status === 'approved' ? 'Aprovado' : 'Pendente',
    ]),
    styles: { fontSize: 8.5, cellPadding: 2.8 },
    headStyles: { fillColor: DEEP_NAVY, textColor: [255, 255, 255] },
    margin: { left: 14, right: 14 },
  });

  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 10;

  if (loans.length > 0) {
    autoTable(doc, {
      startY: y,
      head: [['Tipo', 'Parte / Membro', 'Finalidade', 'Principal', 'Pago', 'Em Aberto', 'Estado']],
      body: loans.map((l) => [
        l.loanType === 'emprestimo_concedido' ? 'Empréstimo' : 'Dívida',
        l.partyName,
        l.purpose,
        formatAOA(l.principalAOA),
        formatAOA(l.paidAmountAOA),
        formatAOA(l.remainingAmountAOA),
        l.status === 'settled' ? 'Liquidado' : l.status === 'partially_paid' ? 'Parcial' : 'Em Aberto',
      ]),
      styles: { fontSize: 8, cellPadding: 2.5 },
      headStyles: { fillColor: [180, 83, 9], textColor: [255, 255, 255] },
      margin: { left: 14, right: 14 },
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 6;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(...TEXT_MUTED);
    doc.text(
      `A receber em empréstimos: ${formatAOA(openLoansReceivable)}   ·   Dívidas da família por liquidar: ${formatAOA(openDebtsPayable)}`,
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

export function generateHistoryEventsPDF(
  events: FamilyEvent[],
  documents: FamilyDocument[],
  settings: FamilySettings
) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  let y = addDocumentHeader(
    doc,
    'Dossiê Histórico, Eventos e Documentos Oficiais',
    `Memória e Agenda da Família ${settings.familyName} — Aldeia ${settings.village}`,
    settings
  );

  const sortedEvents = [...events].sort((a, b) => a.date.localeCompare(b.date));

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
    styles: { fontSize: 8.5, cellPadding: 3 },
    columnStyles: { 4: { cellWidth: 68 } },
    headStyles: { fillColor: ROYAL_BLUE, textColor: [255, 255, 255] },
    margin: { left: 14, right: 14 },
  });

  if (documents.length > 0) {
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 10;
    autoTable(doc, {
      startY: y,
      head: [['Ref.', 'Título do Documento', 'Categoria', 'Emissão', 'Autor']],
      body: documents.map((d) => [
        d.referenceCode || '—',
        d.title,
        d.category,
        d.issueDate,
        d.authorName,
      ]),
      styles: { fontSize: 8.5, cellPadding: 3 },
      headStyles: { fillColor: DEEP_NAVY, textColor: [255, 255, 255] },
      margin: { left: 14, right: 14, bottom: 20 },
    });
  }

  addFooters(doc, settings);
  doc.save(`Historico_Eventos_Ne_Nkanga_${new Date().toISOString().slice(0, 10)}.pdf`);
}

export function generateOfficialElderDossierPDF(
  members: FamilyMember[],
  posts: SocialPost[],
  events: FamilyEvent[],
  documents: FamilyDocument[],
  settings: FamilySettings
) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  let y = addDocumentHeader(
    doc,
    'Documento Oficial da Família Ne Nkanga',
    'Registos e informações aprovados pelo Administrador e pelos Mais Velhos da Família',
    settings
  );

  const approvedPosts = posts.filter((p) => p.approvedForOfficialDoc);
  const approvedEvents = events.filter((e) => e.approvedForOfficialDoc !== false);
  const approvedDocs = documents.filter((d) => d.approvedByElders !== false);

  autoTable(doc, {
    startY: y,
    head: [['Código', 'Membro Registado', 'Geração', 'Residência', 'Ramo']],
    body: members.map((m) => [
      m.memberCode,
      m.fullName,
      `${m.generation}ª Ger.`,
      `${m.provinceOrCity}, ${m.country}`,
      m.branchName,
    ]),
    styles: { fontSize: 8.5, cellPadding: 2.6 },
    headStyles: { fillColor: DEEP_NAVY, textColor: [255, 255, 255] },
    margin: { left: 14, right: 14 },
  });

  y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 9;

  if (approvedEvents.length > 0) {
    autoTable(doc, {
      startY: y,
      head: [['Data', 'Acontecimento Oficial', 'Local', 'Síntese']],
      body: approvedEvents.map((ev) => [ev.date, ev.title, ev.location, ev.summary]),
      styles: { fontSize: 8.5, cellPadding: 2.6 },
      columnStyles: { 3: { cellWidth: 68 } },
      headStyles: { fillColor: ROYAL_BLUE, textColor: [255, 255, 255] },
      margin: { left: 14, right: 14 },
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 9;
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
      margin: { left: 14, right: 14 },
    });
    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 9;
  }

  if (approvedDocs.length > 0) {
    autoTable(doc, {
      startY: y,
      head: [['Ref.', 'Documento / Ata Oficial', 'Categoria', 'Emissão']],
      body: approvedDocs.map((d) => [
        d.referenceCode || '—',
        d.title,
        d.category,
        d.issueDate,
      ]),
      styles: { fontSize: 8.5, cellPadding: 2.6 },
      headStyles: { fillColor: DEEP_NAVY, textColor: [255, 255, 255] },
      margin: { left: 14, right: 14, bottom: 20 },
    });
  }

  addFooters(doc, settings);
  doc.save(`Documento_Oficial_Familia_Ne_Nkanga_${new Date().toISOString().slice(0, 10)}.pdf`);
}

interface LoadedPdfImage {
  dataUrl: string;
  width: number;
  height: number;
}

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
  let y = addDocumentHeader(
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


