import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildUnifiedNameSuggestions,
  deduplicateFamilyMembers,
} from '../src/lib/familyIntelligence';
import {
  detectBotSubmissionSignals,
  escapeSafeCsvCell,
  formatDisplayVersion,
  isRemoteVersionNewer,
  isSafeMediaOrLinkUrl,
  validateStrongPassword,
} from '../src/lib/securityGuard';
import {
  canEditRegisteredMemberProfile,
  formatGenderLabel,
  formatVitalBadgeShort,
  formatVitalStatusLabel,
  getDirectFamilyRelations,
} from '../src/lib/lineage';
import {
  clearInMemoryOfflineSnapshots,
  readOfflineSnapshot,
  serializeOfflineValue,
  writeOfflineSnapshot,
} from '../src/lib/offlineCache';
import {
  applyReplayOpsToList,
  computeSyncProgress,
  mergeReplayResultsWithConcurrentOps,
  pruneReplayOpsSafe,
  type OfflineReplayOperation,
} from '../src/lib/offlineSyncQueue';
import { buildAlternatingEventSequence } from '../src/lib/eventShowcase';
import {
  buildUnifiedHomeFeed,
  resolveDateStringMs,
} from '../src/lib/chronology';
import {
  calculateMemberAge,
  formatMemberAgeLabel,
  formatMemberBirthDateDisplay,
  getMemberInitials,
  parseBirthDateMs,
  sortMembersOldestFirst,
} from '../src/lib/memberAge';
import {
  buildActivityGrowthWaveSeries,
  buildMemberGrowthWaveSeries,
  buildMemberTreasuryWaveTimeline,
  buildMonthlyComparisonWaveSeries,
  buildSmoothWavePath,
  buildTreasuryKpiSparklines,
  COMPARISON_WAVE_SERIES,
  matchesMemberTreasuryRecord,
  renderWaveChartToPngDataUrl,
} from '../src/lib/treasuryChartUtils';
import {
  claimUniquePhotos,
  deduplicatePhotos,
  normalizePhotoUrlKey,
} from '../src/lib/pdfPhotoUtils';
import {
  buildContributionsCsv,
  buildExpenseSummaryBreakdown,
  buildExpensesCsv,
  buildMemberContributionSummaries,
  buildMemberTreasuryReportRows,
  buildMonthlyTreasurySummary,
  buildTreasurySummaryCsv,
  computeTreasuryLedger,
  isLoanContributionCategory,
  isLoanExpenseCategory,
  canManageTreasuryRole,
  canViewTreasuryOverview,
  computePersonalTreasurySummary,
  filterContributions,
  filterExpenses,
  isMeetingEvent,
  resolveContributionMemberKey,
} from '../src/lib/treasuryUtils';
import type {
  Contribution,
  EventAttendance,
  Expense,
  FamilyEvent,
  FamilyLoan,
  FamilyMember,
  UserAccount,
} from '../src/types/family';

// ---------------------------------------------------------------------------
// 1. PDF Photo Deduplication Tests
// ---------------------------------------------------------------------------
test('pdfPhotoUtils normalizes URLs and deduplicates without repetition across sections', () => {
  assert.equal(
    normalizePhotoUrlKey('  HTTPS://Example.COM/assets/photo.jpg?v=1  '),
    'https://example.com/assets/photo.jpg?v=1'
  );
  assert.equal(normalizePhotoUrlKey('fsmedia://img123'), 'fsmedia://img123');
  assert.equal(normalizePhotoUrlKey('data:image/png;base64,AAA'), 'data:image/png;base64,AAA');

  const seen = new Set<string>();
  const storyPhotos = claimUniquePhotos(
    [
      { url: 'https://cdn.site/foto1.jpg', caption: 'Foto 1' },
      { url: 'HTTPS://CDN.SITE/foto1.jpg', caption: 'Foto 1 duplicada' },
      { url: 'fsmedia://a1', caption: 'Foto 2' },
    ],
    seen
  );
  assert.equal(storyPhotos.length, 2);
  assert.deepEqual(
    storyPhotos.map((p) => p.caption),
    ['Foto 1', 'Foto 2']
  );

  // Sequential section must not repeat photos already claimed in storyPhotos
  const postPhotos = claimUniquePhotos(
    [
      { url: 'fsmedia://a1', caption: 'Repetida' },
      { url: 'fsmedia://b2', caption: 'Nova postagem' },
    ],
    seen
  );
  assert.equal(postPhotos.length, 1);
  assert.equal(postPhotos[0].caption, 'Nova postagem');

  // Standalone deduplicatePhotos preserves first occurrence order
  const deduped = deduplicatePhotos([
    { url: 'fsmedia://x' },
    { url: '' },
    { url: 'fsmedia://y' },
    { url: 'fsmedia://x' },
  ]);
  assert.deepEqual(
    deduped.map((d) => d.url),
    ['fsmedia://x', 'fsmedia://y']
  );
});

// ---------------------------------------------------------------------------
// 2. Treasury Filtering, Breakdown & Super Admin Revocation Tests
// ---------------------------------------------------------------------------
const SAMPLE_MEMBERS: Pick<FamilyMember, 'id' | 'fullName' | 'linkedUid'>[] = [
  { id: 'm1', fullName: 'Manuel Ngonga', linkedUid: 'u1' },
  { id: 'm2', fullName: 'Maria Tanga', linkedUid: 'u2' },
];

const SAMPLE_CONTRIBUTIONS: Contribution[] = [
  {
    id: 'c1',
    familyId: 'ne-nkanga',
    memberId: 'm1',
    memberName: 'Manuel Ngonga',
    originRegion: 'Angola',
    country: 'Angola',
    amount: 50000,
    currency: 'AOA',
    amountAOA: 50000,
    date: '2026-03-10',
    category: 'Quota Mensal',
    fundOrigin: 'Transferência BAI',
    status: 'confirmed',
    recordedBy: 'u1',
  },
  {
    id: 'c2',
    familyId: 'ne-nkanga',
    memberName: 'Manuel Ngonga',
    originRegion: 'Angola',
    country: 'Angola',
    amount: 25000,
    currency: 'AOA',
    amountAOA: 25000,
    date: '2026-04-02',
    category: 'Fundo Solidario',
    eventId: 'ev1',
    eventTitle: 'Encontro Aldeia Tanga',
    status: 'pending',
    recordedBy: 'u1',
  },
  {
    id: 'c3',
    familyId: 'ne-nkanga',
    memberId: 'm2',
    memberName: 'Maria Tanga',
    originRegion: 'Diaspora',
    country: 'Portugal',
    amount: 100,
    currency: 'EUR',
    amountAOA: 100000,
    date: '2026-04-05',
    category: 'Fundo Aldeia Tanga',
    reference: 'MBWAY-2026',
    status: 'confirmed',
    recordedBy: 'u2',
  },
];

const SAMPLE_EXPENSES: Expense[] = [
  {
    id: 'e1',
    familyId: 'ne-nkanga',
    title: 'Compra de cadeiras',
    category: 'Eventos Familiares',
    amountAOA: 30000,
    date: '2026-03-15',
    beneficiary: 'Comissão Aldeia Tanga',
    eventId: 'ev1',
    eventTitle: 'Encontro Aldeia Tanga',
    status: 'paid',
    recordedBy: 'u1',
  },
  {
    id: 'e2',
    familyId: 'ne-nkanga',
    title: 'Apoio saúde tio João',
    category: 'Saude',
    amountAOA: 20000,
    date: '2026-04-06',
    beneficiary: 'João Nkanga',
    status: 'approved',
    recordedBy: 'u1',
  },
  {
    id: 'e3',
    familyId: 'ne-nkanga',
    title: 'Orçamento transporte',
    category: 'Eventos Familiares',
    amountAOA: 15000,
    date: '2026-04-07',
    beneficiary: 'Comissão Aldeia Tanga',
    status: 'pending',
    recordedBy: 'u1',
  },
];

const SAMPLE_LOANS: FamilyLoan[] = [
  {
    id: 'l1',
    familyId: 'ne-nkanga',
    loanType: 'divida_contraida',
    memberId: 'm1',
    debtorUid: 'u1',
    partyName: 'Manuel Ngonga',
    principalAOA: 20000,
    paidAmountAOA: 5000,
    remainingAmountAOA: 15000,
    date: '2026-03-01',
    purpose: 'Quota em atraso',
    status: 'partially_paid',
    recordedBy: 'admin1',
  },
  {
    id: 'l2',
    familyId: 'ne-nkanga',
    loanType: 'emprestimo_concedido',
    memberId: 'm2',
    debtorUid: 'u2',
    partyName: 'Maria Tanga',
    principalAOA: 40000,
    paidAmountAOA: 0,
    remainingAmountAOA: 40000,
    date: '2026-03-20',
    purpose: 'Apoio negócio',
    status: 'active',
    recordedBy: 'admin1',
  },
];

test('treasuryUtils filters per-member contributions, summarizes expenses and monthly cashflow', () => {
  const m1Key = resolveContributionMemberKey(SAMPLE_CONTRIBUTIONS[1], SAMPLE_MEMBERS);
  assert.equal(m1Key, 'id:m1');

  const m1Contribs = filterContributions(SAMPLE_CONTRIBUTIONS, SAMPLE_MEMBERS, { memberKey: 'id:m1' });
  assert.equal(m1Contribs.length, 2);

  const diasporaConfirmed = filterContributions(SAMPLE_CONTRIBUTIONS, SAMPLE_MEMBERS, {
    region: 'Diaspora',
    status: 'confirmed',
    search: 'MBWAY',
  });
  assert.equal(diasporaConfirmed.length, 1);
  assert.equal(diasporaConfirmed[0].id, 'c3');

  const summaries = buildMemberContributionSummaries(SAMPLE_CONTRIBUTIONS, SAMPLE_MEMBERS, [
    { uid: 'u2', displayName: 'Maria Tanga', treasuryAccessRevoked: true },
  ]);
  assert.equal(summaries.length, 2);
  // Strictly sorted alphabetically (Manuel Ngonga before Maria Tanga)
  assert.equal(summaries[0].displayName, 'Manuel Ngonga');
  assert.equal(summaries[0].confirmedAOA, 50000);
  assert.equal(summaries[0].pendingAOA, 25000);
  assert.equal(summaries[1].displayName, 'Maria Tanga');
  assert.equal(summaries[1].confirmedAOA, 100000);
  assert.equal(summaries[1].treasuryAccessRevoked, true);

  const paidEventExpenses = filterExpenses(SAMPLE_EXPENSES, {
    category: 'Eventos Familiares',
    status: 'paid',
    eventOnly: true,
  });
  assert.equal(paidEventExpenses.length, 1);
  assert.equal(paidEventExpenses[0].id, 'e1');

  const breakdown = buildExpenseSummaryBreakdown(SAMPLE_EXPENSES);
  assert.equal(breakdown.totalPaidAOA, 30000);
  assert.equal(breakdown.totalApprovedAOA, 20000);
  assert.equal(breakdown.totalPendingAOA, 15000);
  assert.equal(breakdown.totalEffectiveAOA, 50000);
  assert.equal(breakdown.byCategory[0].category, 'Eventos Familiares');
  assert.equal(breakdown.byCategory[0].totalAOA, 45000);

  const monthly = buildMonthlyTreasurySummary(SAMPLE_CONTRIBUTIONS, SAMPLE_EXPENSES);
  assert.deepEqual(
    monthly.map((r) => ({ monthKey: r.monthKey, in: r.confirmedInAOA, out: r.effectiveOutAOA, net: r.netAOA })),
    [
      { monthKey: '2026-04', in: 100000, out: 20000, net: 80000 },
      { monthKey: '2026-03', in: 50000, out: 30000, net: 20000 },
    ]
  );

  const personalU1 = computePersonalTreasurySummary(
    { uid: 'u1', displayName: 'Manuel Ngonga', linkedMemberId: 'm1' },
    SAMPLE_MEMBERS,
    SAMPLE_CONTRIBUTIONS,
    SAMPLE_LOANS
  );
  assert.equal(personalU1.myConfirmedAOA, 50000);
  assert.equal(personalU1.myPendingAOA, 25000);
  assert.equal(personalU1.myOpenDebtAOA, 15000);
  assert.equal(personalU1.isContributor, true);

  const csvIn = buildContributionsCsv(SAMPLE_CONTRIBUTIONS);
  assert.ok(csvIn.includes('Manuel Ngonga'));
  assert.ok(csvIn.includes('MBWAY-2026') === false);
  assert.ok(csvIn.includes('100000'));

  const csvOut = buildExpensesCsv(SAMPLE_EXPENSES);
  assert.ok(csvOut.includes('Compra de cadeiras'));
  assert.ok(csvOut.includes('30000'));
});

test('canViewTreasuryOverview enforces super_admin revocation and visitor exclusions', () => {
  const activeMember: UserAccount = {
    uid: 'u1',
    familyId: 'ne-nkanga',
    username: 'manuel',
    displayName: 'Manuel Ngonga',
    email: 'manuel@ne-nkanga.ao',
    village: 'Aldeia Tanga',
    role: 'member',
    status: 'active',
    profileCategory: 'familia',
    treasuryAccessRevoked: false,
  };
  assert.equal(canViewTreasuryOverview(activeMember), true);

  // Revoked member loses treasury visibility
  assert.equal(canViewTreasuryOverview({ ...activeMember, treasuryAccessRevoked: true }), false);

  // External amigo/convidado cannot access family treasury
  assert.equal(canViewTreasuryOverview({ ...activeMember, profileCategory: 'amigo' }), false);
  assert.equal(canViewTreasuryOverview({ ...activeMember, profileCategory: 'convidado' }), false);

  // super_admin and elder retain access even if flag were somehow set or non-contributor
  assert.equal(
    canViewTreasuryOverview({ ...activeMember, role: 'super_admin', treasuryAccessRevoked: true }),
    true
  );
  assert.equal(
    canViewTreasuryOverview({ ...activeMember, role: 'elder', treasuryAccessRevoked: true }),
    true
  );

  // Regular member without contributions sees NO treasury info
  assert.equal(canViewTreasuryOverview(activeMember, { isContributor: false }), false);
  assert.equal(canViewTreasuryOverview(activeMember, { isContributor: true }), true);

  // Only super_admin and elder can register/edit treasury records
  assert.equal(canManageTreasuryRole('super_admin'), true);
  assert.equal(canManageTreasuryRole('elder'), true);
  assert.equal(canManageTreasuryRole('treasurer'), false);
  assert.equal(canManageTreasuryRole('secretary'), false);
  assert.equal(canManageTreasuryRole('member'), false);
});

test('buildMemberTreasuryReportRows orders members alphabetically and merges contribution & meeting attendance stats', () => {
  const members: Array<Pick<FamilyMember, 'id' | 'fullName' | 'linkedUid' | 'residesInAngola' | 'country'>> = [
    { id: 'm_z', fullName: 'Zacarias Nkanga', linkedUid: 'uz', residesInAngola: true, country: 'Angola' },
    { id: 'm_a', fullName: 'Ana Tanga', linkedUid: 'ua', residesInAngola: true, country: 'Angola' },
    { id: 'm1', fullName: 'Manuel Ngonga', linkedUid: 'u1', residesInAngola: true, country: 'Angola' },
  ];

  const events: FamilyEvent[] = [
    {
      id: 'ev_mtg_1',
      familyId: 'ne-nkanga',
      title: 'Assembleia Geral 2026',
      eventType: 'Assembleia',
      date: '2026-03-01',
      location: 'Luanda',
      isHistorical: false,
      summary: 'Reunião anual',
      eventStatus: 'planned',
      imageUrls: [],
      createdBy: 'u1',
    },
    {
      id: 'ev_mtg_2',
      familyId: 'ne-nkanga',
      title: 'Reunião da Diáspora',
      eventType: 'Encontro Diaspora',
      date: '2026-04-01',
      location: 'Lisboa',
      isHistorical: false,
      summary: 'Encontro trimestral',
      eventStatus: 'planned',
      imageUrls: [],
      createdBy: 'u1',
    },
    {
      id: 'ev_wedding',
      familyId: 'ne-nkanga',
      title: 'Casamento Familiar',
      eventType: 'Casamento',
      date: '2026-05-01',
      location: 'Tanga',
      isHistorical: false,
      summary: 'Celebração',
      eventStatus: 'planned',
      imageUrls: [],
      createdBy: 'u1',
    },
  ];

  assert.equal(isMeetingEvent(events[0]), true);
  assert.equal(isMeetingEvent(events[1]), true);
  assert.equal(isMeetingEvent(events[2]), false);

  const attendancesByEvent: Record<string, EventAttendance[]> = {
    ev_mtg_1: [
      { id: 'a1', familyId: 'ne-nkanga', eventId: 'ev_mtg_1', memberId: 'm1', fullName: 'Manuel Ngonga', familyName: 'Ngonga', markedByUid: 'u1' },
      { id: 'a2', familyId: 'ne-nkanga', eventId: 'ev_mtg_1', memberId: 'm_a', fullName: 'Ana Tanga', familyName: 'Tanga', markedByUid: 'u1' },
    ],
    ev_mtg_2: [
      { id: 'a3', familyId: 'ne-nkanga', eventId: 'ev_mtg_2', memberId: 'm1', fullName: 'Manuel Ngonga', familyName: 'Ngonga', markedByUid: 'u1' },
      // Duplicate entry for same meeting should only count once
      { id: 'a4', familyId: 'ne-nkanga', eventId: 'ev_mtg_2', memberId: 'm1', fullName: 'Manuel Ngonga', familyName: 'Ngonga', markedByUid: 'u1' },
    ],
  };

  // Default mode excludes members who never contributed (Ana Tanga, Zacarias Nkanga)
  const rows = buildMemberTreasuryReportRows(
    SAMPLE_CONTRIBUTIONS,
    members,
    [],
    events,
    attendancesByEvent
  );

  // Alphabetical order (contributors only): Manuel Ngonga, Maria Tanga
  assert.deepEqual(
    rows.map((r) => r.displayName),
    ['Manuel Ngonga', 'Maria Tanga']
  );

  const manuel = rows.find((r) => r.displayName === 'Manuel Ngonga')!;
  assert.equal(manuel.totalContributedAOA, 75000);
  assert.equal(manuel.confirmedAOA, 50000);
  assert.equal(manuel.pendingAOA, 25000);
  assert.equal(manuel.contributionCount, 2);
  assert.equal(manuel.meetingsAttended, 2);
  assert.equal(manuel.totalMeetings, 2);
  assert.equal(manuel.attendancePct, 100);

  // Opt-in contributorsOnly: false still retains non-contributors with attendance
  const allRows = buildMemberTreasuryReportRows(
    SAMPLE_CONTRIBUTIONS,
    members,
    [],
    events,
    attendancesByEvent,
    { contributorsOnly: false }
  );
  assert.deepEqual(
    allRows.map((r) => r.displayName),
    ['Ana Tanga', 'Manuel Ngonga', 'Maria Tanga', 'Zacarias Nkanga']
  );
  const ana = allRows.find((r) => r.displayName === 'Ana Tanga')!;
  assert.equal(ana.totalContributedAOA, 0);
  assert.equal(ana.contributionCount, 0);
  assert.equal(ana.meetingsAttended, 1);
  assert.equal(ana.attendancePct, 50);

  const csv = buildTreasurySummaryCsv(allRows, {
    expenses: [
      {
        id: 'exp1',
        familyId: 'ne-nkanga',
        title: 'Logística Reunião',
        category: 'Eventos Familiares',
        amountAOA: 12000,
        date: '2026-03-01',
        beneficiary: 'Comissão',
        status: 'paid',
        recordedBy: 'u1',
      },
    ],
    loans: [
      {
        id: 'loan1',
        familyId: 'ne-nkanga',
        loanType: 'emprestimo_concedido',
        partyName: 'Manuel Ngonga',
        purpose: 'Apoio familiar',
        principalAOA: 40000,
        paidAmountAOA: 10000,
        remainingAmountAOA: 30000,
        date: '2026-03-10',
        status: 'partially_paid',
        recordedBy: 'u1',
      },
    ],
  });
  assert.ok(!csv.includes('Ana Tanga'));
  assert.ok(!csv.includes('Zacarias Nkanga'));
  assert.ok(csv.includes('Manuel Ngonga'));
  assert.ok(csv.includes('100%'));
  assert.ok(csv.includes('75000'));
  assert.ok(csv.includes('RESUMO DE DESPESAS POR CATEGORIA'));
  assert.ok(csv.includes('Eventos Familiares'));
  assert.ok(csv.includes('12000'));
  assert.ok(csv.includes('RESUMO DE EMPRESTIMOS E DIVIDAS'));
  assert.ok(csv.includes('40000'));
  assert.ok(csv.includes('30000'));
});

test('treasury sorting shows newest-first in the app UI and oldest-first by date and event in detailed documents/CSV', () => {
  const contribs: Contribution[] = [
    {
      id: 'c_old_ev_b',
      familyId: 'ne-nkanga',
      memberName: 'Zé',
      originRegion: 'Angola',
      country: 'Angola',
      amount: 1000,
      currency: 'AOA',
      amountAOA: 1000,
      date: '2026-01-10',
      category: 'Receita de Evento',
      eventId: 'evB',
      eventTitle: 'Encontro B',
      status: 'confirmed',
      recordedBy: 'u1',
    },
    {
      id: 'c_new',
      familyId: 'ne-nkanga',
      memberName: 'Ana',
      originRegion: 'Angola',
      country: 'Angola',
      amount: 2000,
      currency: 'AOA',
      amountAOA: 2000,
      date: '2026-05-20',
      category: 'Quota Mensal',
      status: 'confirmed',
      recordedBy: 'u1',
    },
    {
      id: 'c_old_ev_a',
      familyId: 'ne-nkanga',
      memberName: 'Beto',
      originRegion: 'Angola',
      country: 'Angola',
      amount: 1500,
      currency: 'AOA',
      amountAOA: 1500,
      date: '2026-01-10',
      category: 'Receita de Evento',
      eventId: 'evA',
      eventTitle: 'Assembleia A',
      status: 'confirmed',
      recordedBy: 'u1',
    },
    {
      id: 'c_old_general',
      familyId: 'ne-nkanga',
      memberName: 'Clara',
      originRegion: 'Angola',
      country: 'Angola',
      amount: 500,
      currency: 'AOA',
      amountAOA: 500,
      date: '2026-01-10',
      category: 'Quota Mensal',
      status: 'confirmed',
      recordedBy: 'u1',
    },
  ];

  // App list: newest on top, oldest at bottom
  const appSorted = filterContributions(contribs, [], {});
  assert.equal(appSorted[0].id, 'c_new');
  assert.equal(appSorted[appSorted.length - 1].date, '2026-01-10');

  // Detailed CSV: oldest first -> newest last, grouped by event on same date (general -> Assembleia A -> Encontro B)
  const csvLines = buildContributionsCsv(contribs).replace(/^\uFEFF/, '').split('\n').slice(1);
  assert.deepEqual(
    csvLines.map((line) => line.split(';')[2]),
    ['Clara', 'Beto', 'Zé', 'Ana']
  );

  // Expenses follow same contract
  const exps: Expense[] = [
    {
      id: 'e_old',
      familyId: 'ne-nkanga',
      title: 'Antigo',
      category: 'Apoio Social',
      amountAOA: 500,
      date: '2026-01-05',
      beneficiary: 'X',
      status: 'paid',
      recordedBy: 'u1',
    },
    {
      id: 'e_new',
      familyId: 'ne-nkanga',
      title: 'Recente',
      category: 'Apoio Social',
      amountAOA: 900,
      date: '2026-06-05',
      beneficiary: 'Y',
      status: 'paid',
      recordedBy: 'u1',
    },
  ];
  assert.deepEqual(
    filterExpenses(exps, {}).map((e) => e.id),
    ['e_new', 'e_old']
  );
  const expCsvLines = buildExpensesCsv(exps).replace(/^\uFEFF/, '').split('\n').slice(1);
  assert.deepEqual(
    expCsvLines.map((line) => line.split(';')[2]),
    ['Antigo', 'Recente']
  );
});

// ---------------------------------------------------------------------------
// 3. Offline Cache Serialization & Memory Fallback Tests (No localStorage Quota Bloat)
// ---------------------------------------------------------------------------
test('offlineCache serializes Firestore timestamps and stores snapshots in memory without localStorage', () => {
  clearInMemoryOfflineSnapshots();

  const serialized = serializeOfflineValue({
    id: 'm1',
    name: 'Tanga',
    createdAt: { seconds: 1700000000, nanoseconds: 500 },
    nested: { toDate: () => new Date() },
  }) as Record<string, unknown>;

  assert.deepEqual(serialized.createdAt, { seconds: 1700000000, nanoseconds: 500 });
  assert.equal(serialized.nested, undefined);

  writeOfflineSnapshot('members', [{ id: 'm1', fullName: 'Manuel Ngonga' }]);
  const readBack = readOfflineSnapshot<Array<{ id: string; fullName: string }>>('members');
  assert.equal(readBack?.length, 1);
  assert.equal(readBack?.[0].fullName, 'Manuel Ngonga');
});

// ---------------------------------------------------------------------------
// 4. Super Admin / Member Deduplication & Pointer Remapping Tests
// ---------------------------------------------------------------------------
test('deduplicateFamilyMembers collapses duplicate super_admin records and remaps child/spouse pointers', () => {
  const baseMember: Omit<FamilyMember, 'id' | 'memberCode' | 'fullName'> = {
    familyId: 'ne-nkanga',
    normalizedName: 'antonio nkanga',
    familyName: 'Nkanga',
    originVillage: 'Tanga',
    generation: 1,
    branchName: 'Ramo Principal',
    lineageType: 'familia_materna',
    gender: 'M',
    birthDate: '1965-05-10',
    vitalStatus: 'alive',
    country: 'Angola',
    provinceOrCity: 'Luanda',
    residesInAngola: true,
    identitySignature: 'antonio nkanga|1965-05-10',
    photoUrl: '',
    biography: '',
    createdBy: 'uid-admin-1',
  };

  const dupAdminStub: FamilyMember = {
    ...baseMember,
    id: 'mem_legacy_dup',
    memberCode: 'NK-002',
    fullName: 'António Nkanga',
    linkedUid: 'uid-admin-1',
    photoUrl: '',
    biography: '',
  };

  const canonicalAdmin: FamilyMember = {
    ...baseMember,
    id: 'mem_user_uid-admin-1',
    memberCode: 'NK-001',
    fullName: 'António Nkanga',
    linkedUid: 'uid-admin-1',
    photoUrl: 'https://cdn.example/antonio.jpg',
    biography: 'Primeiro administrador geral da família.',
  };

  const legacyUnlinkedSamePerson: FamilyMember = {
    ...baseMember,
    id: 'mem_manual_1',
    memberCode: 'NK-003',
    fullName: 'António Nkanga',
    birthDate: '1980-01-01',
    linkedUid: undefined,
    spouseIds: ['mem_spouse_1'],
  };

  const childReferencingDup: FamilyMember = {
    ...baseMember,
    id: 'mem_child_1',
    memberCode: 'NK-004',
    fullName: 'Maria Nkanga',
    normalizedName: 'maria nkanga',
    generation: 2,
    gender: 'F',
    birthDate: '1992-08-20',
    fatherId: 'mem_legacy_dup',
    motherId: 'mem_spouse_1',
    linkedUid: 'uid-child-1',
  };

  const deduped = deduplicateFamilyMembers([
    dupAdminStub,
    canonicalAdmin,
    legacyUnlinkedSamePerson,
    childReferencingDup,
  ]);

  const adminRecords = deduped.filter((m) => m.normalizedName === 'antonio nkanga');
  assert.equal(adminRecords.length, 1);
  assert.equal(adminRecords[0].id, 'mem_user_uid-admin-1');
  assert.equal(adminRecords[0].memberCode, 'NK-001');
  assert.equal(adminRecords[0].photoUrl, 'https://cdn.example/antonio.jpg');
  assert.deepEqual(adminRecords[0].spouseIds, ['mem_spouse_1']);

  const child = deduped.find((m) => m.id === 'mem_child_1');
  assert.ok(child);
  assert.equal(child.fatherId, 'mem_user_uid-admin-1');
});

// ---------------------------------------------------------------------------
// 5. Gendered Kinship Labels & Full Direct Family Relations Tests
// ---------------------------------------------------------------------------
test('lineage helpers format gender/vital status accurately and resolve parents, siblings, children, grandchildren & spouses', () => {
  assert.equal(formatGenderLabel('M'), 'Masculino');
  assert.equal(formatGenderLabel('F'), 'Feminino');
  assert.equal(formatVitalStatusLabel('alive', 'M'), 'Vivo');
  assert.equal(formatVitalStatusLabel('alive', 'F'), 'Viva');
  assert.equal(formatVitalStatusLabel('deceased', 'M'), 'Falecido (Em Memória)');
  assert.equal(formatVitalStatusLabel('deceased', 'F'), 'Falecida (Em Memória)');
  assert.equal(formatVitalBadgeShort({ gender: 'F', vitalStatus: 'alive' }), 'Viva');
  assert.equal(formatVitalBadgeShort({ gender: 'M', vitalStatus: 'deceased' }), 'Em Memória');

  const mk = (overrides: Partial<FamilyMember> & Pick<FamilyMember, 'id' | 'fullName' | 'gender'>): FamilyMember => ({
    familyId: 'ne-nkanga',
    memberCode: `NK-${overrides.id}`,
    normalizedName: overrides.fullName.toLowerCase(),
    familyName: 'Nkanga',
    originVillage: 'Tanga',
    generation: 2,
    branchName: 'Ramo Tanga',
    lineageType: 'familia_materna',
    birthDate: '1985-01-01',
    vitalStatus: 'alive',
    country: 'Angola',
    provinceOrCity: 'Luanda',
    residesInAngola: true,
    identitySignature: `${overrides.fullName.toLowerCase()}|1985-01-01`,
    photoUrl: '',
    biography: '',
    createdBy: 'u1',
    ...overrides,
  });

  const grandfather = mk({ id: 'av1', fullName: 'João Nkanga', gender: 'M', generation: 1, birthDate: '1940-01-01', vitalStatus: 'deceased' });
  const grandmother = mk({ id: 'av2', fullName: 'Ana Nkanga', gender: 'F', generation: 1, birthDate: '1945-01-01', spouseIds: ['av1'] });
  const person = mk({
    id: 'p1',
    fullName: 'Pedro Nkanga',
    gender: 'M',
    generation: 2,
    birthDate: '1975-03-10',
    fatherId: 'av1',
    motherId: 'av2',
    spouseIds: ['sp1'],
  });
  const spouse = mk({ id: 'sp1', fullName: 'Rosa Nkanga', gender: 'F', generation: 2, spouseIds: ['p1'] });
  const sister = mk({
    id: 'sis1',
    fullName: 'Luísa Nkanga',
    gender: 'F',
    generation: 2,
    birthDate: '1978-05-12',
    fatherId: 'av1',
    motherId: 'av2',
  });
  const halfBrother = mk({
    id: 'bro1',
    fullName: 'Carlos Nkanga',
    gender: 'M',
    generation: 2,
    birthDate: '1980-06-15',
    fatherId: 'av1',
  });
  const daughter = mk({
    id: 'ch1',
    fullName: 'Beatriz Nkanga',
    gender: 'F',
    generation: 3,
    birthDate: '2000-02-20',
    fatherId: 'p1',
    motherId: 'sp1',
  });
  const son = mk({
    id: 'ch2',
    fullName: 'Mateus Nkanga',
    gender: 'M',
    generation: 3,
    birthDate: '2003-07-11',
    fatherId: 'p1',
    motherId: 'sp1',
  });
  const grandson = mk({
    id: 'gc1',
    fullName: 'Lucas Nkanga',
    gender: 'M',
    generation: 4,
    birthDate: '2022-09-01',
    motherId: 'ch1',
  });
  const granddaughter = mk({
    id: 'gc2',
    fullName: 'Sofia Nkanga',
    gender: 'F',
    generation: 4,
    birthDate: '2024-04-10',
    fatherId: 'ch2',
  });

  const all = [grandfather, grandmother, person, spouse, sister, halfBrother, daughter, son, grandson, granddaughter];
  const rels = getDirectFamilyRelations(person, all);

  assert.equal(rels.father?.id, 'av1');
  assert.equal(rels.mother?.id, 'av2');
  assert.equal(rels.spousesSummary, 'Rosa Nkanga (Esposo)'.replace('Esposo', 'Esposa'));
  assert.deepEqual(
    rels.siblings.map((s) => `${s.member.fullName}:${s.relationLabel}`),
    ['Luísa Nkanga:Irmã', 'Carlos Nkanga:Meio-Irmão (mesmo Pai)']
  );
  assert.deepEqual(
    rels.children.map((c) => `${c.member.fullName}:${c.relationLabel}`),
    ['Beatriz Nkanga:Filha', 'Mateus Nkanga:Filho']
  );
  assert.deepEqual(
    rels.grandchildren.map((g) => `${g.member.fullName}:${g.relationLabel}`),
    ['Lucas Nkanga:Neto', 'Sofia Nkanga:Neta']
  );
  assert.ok(rels.compactBlockText.includes('Pais: Pai: João Nkanga | Mãe: Ana Nkanga'));
  assert.ok(rels.compactBlockText.includes('Irmãos/Irmãs (2)'));
  assert.ok(rels.compactBlockText.includes('Filhos/Filhas (2)'));
  assert.ok(rels.compactBlockText.includes('Netos/Netas (2)'));
});

// ---------------------------------------------------------------------------
// 6. Member Profile Edit Permission Rules Tests
// ---------------------------------------------------------------------------
test('canEditRegisteredMemberProfile allows only the member creator, super_admin, and elder', () => {
  const livingMemberCreatedByU1 = { createdBy: 'u1', vitalStatus: 'alive' as const };
  const deceasedMemberCreatedByU1 = { createdBy: 'u1', vitalStatus: 'deceased' as const };

  // Creator can edit
  assert.equal(
    canEditRegisteredMemberProfile(livingMemberCreatedByU1, {
      uid: 'u1',
      role: 'member',
      isCoreFamily: true,
    }),
    true
  );

  // Super Admin and Elder can edit any registered member (even created by another user)
  assert.equal(
    canEditRegisteredMemberProfile(livingMemberCreatedByU1, {
      uid: 'admin-uid',
      role: 'super_admin',
      isCoreFamily: true,
    }),
    true
  );
  assert.equal(
    canEditRegisteredMemberProfile(deceasedMemberCreatedByU1, {
      uid: 'elder-uid',
      role: 'elder',
      isCoreFamily: true,
    }),
    true
  );

  // Another family member cannot edit living OR deceased members they did not register
  assert.equal(
    canEditRegisteredMemberProfile(livingMemberCreatedByU1, {
      uid: 'u2',
      role: 'member',
      isCoreFamily: true,
    }),
    false
  );
  assert.equal(
    canEditRegisteredMemberProfile(deceasedMemberCreatedByU1, {
      uid: 'u2',
      role: 'member',
      isCoreFamily: true,
    }),
    false
  );

  // Secretary / Treasurer who did not register the member cannot edit their profile
  assert.equal(
    canEditRegisteredMemberProfile(livingMemberCreatedByU1, {
      uid: 'sec-uid',
      role: 'secretary',
      isCoreFamily: true,
    }),
    false
  );
  assert.equal(
    canEditRegisteredMemberProfile(livingMemberCreatedByU1, {
      uid: 'treas-uid',
      role: 'treasurer',
      isCoreFamily: true,
    }),
    false
  );

  // External amigo/convidado cannot edit even if isCoreFamily is false
  assert.equal(
    canEditRegisteredMemberProfile(livingMemberCreatedByU1, {
      uid: 'u1',
      role: 'member',
      isCoreFamily: false,
    }),
    false
  );
});

// ---------------------------------------------------------------------------
// 7. Unified Name Suggestions (Members & Non-Members) Tests
// ---------------------------------------------------------------------------
test('buildUnifiedNameSuggestions deduplicates members and non-members and sorts alphabetically', () => {
  const memberList: FamilyMember[] = [
    {
      id: 'm1',
      familyId: 'ne-nkanga',
      memberCode: 'NK-001',
      fullName: 'Manuel Ngonga',
      normalizedName: 'manuel ngonga',
      familyName: 'Ngonga',
      originVillage: 'Tanga',
      generation: 2,
      branchName: 'Ramo Principal',
      lineageType: 'familia_materna',
      gender: 'M',
      birthDate: '1980-01-01',
      vitalStatus: 'alive',
      country: 'Angola',
      provinceOrCity: 'Luanda',
      residesInAngola: true,
      identitySignature: 'manuel ngonga|1980-01-01',
      photoUrl: '',
      biography: '',
      createdBy: 'u1',
      fatherName: 'António Nkanga',
    },
  ];

  const suggestions = buildUnifiedNameSuggestions({
    members: memberList,
    extraNames: [
      { name: 'Fornecedor Sol Nascente', source: 'expense', badge: 'Externo' },
      { name: 'manuel ngonga', source: 'other', badge: 'Duplicado' },
      { name: 'Dra. Beatriz Costa', source: 'other', badge: 'Externo' },
      { name: 'A', source: 'other' },
    ],
    includeCached: false,
  });

  assert.deepEqual(
    suggestions.map((s) => s.name),
    ['António Nkanga', 'Dra. Beatriz Costa', 'Fornecedor Sol Nascente', 'Manuel Ngonga']
  );
});

// ---------------------------------------------------------------------------
// 8. Security Guard & Anti-Bot Helper Tests
// ---------------------------------------------------------------------------
test('securityGuard neutralizes CSV formulas, blocks unsafe URLs, detects bot signals, checks password strength and formats version', () => {
  // CSV formula neutralization
  assert.equal(escapeSafeCsvCell('=CMD|"/C calc"!A0'), "'=CMD|\"/C calc\"!A0");
  assert.equal(escapeSafeCsvCell('+123456'), "'+123456");
  assert.equal(escapeSafeCsvCell('@SUM(A1:A2)'), "'@SUM(A1:A2)");
  assert.equal(escapeSafeCsvCell('-100'), "'-100");
  assert.equal(escapeSafeCsvCell('Quota Mensal 2026'), 'Quota Mensal 2026');

  // Safe URL validation
  assert.equal(isSafeMediaOrLinkUrl('javascript:alert(1)'), false);
  assert.equal(isSafeMediaOrLinkUrl('vbscript:msgbox(1)'), false);
  assert.equal(isSafeMediaOrLinkUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isSafeMediaOrLinkUrl('https://nkanga.ao/doc.pdf'), true);
  assert.equal(isSafeMediaOrLinkUrl('/docs/assets/logo.png'), true);
  assert.equal(
    isSafeMediaOrLinkUrl('data:image/png;base64,iVBORw0KGgo=', { allowDataImage: true }),
    true
  );
  assert.equal(isSafeMediaOrLinkUrl('data:image/png;base64,iVBORw0KGgo='), false);

  // Bot detection signals
  assert.equal(detectBotSubmissionSignals({ honeypotValue: 'http://spam.bot' }), true);
  assert.equal(
    detectBotSubmissionSignals({ honeypotValue: '', formOpenedAtMs: Date.now() - 100, minElapsedMs: 1200 }),
    true
  );
  assert.equal(
    detectBotSubmissionSignals({ honeypotValue: '', formOpenedAtMs: Date.now() - 5000, minElapsedMs: 1200 }),
    false
  );

  // Password strength
  assert.ok(validateStrongPassword('123456'));
  assert.ok(validateStrongPassword('abcdefgh'));
  assert.ok(validateStrongPassword('12345678'));
  assert.equal(validateStrongPassword('Familia2026'), null);

  // Display version formatting
  assert.equal(formatDisplayVersion('1.4.0-2026-12-22T15-00-00-000Z'), 'v1.4.0');
  assert.equal(formatDisplayVersion(''), '');

  // Strict newer-version comparison (never prompt downgrade to stale overwritten version.json)
  assert.equal(
    isRemoteVersionNewer('1.4.1-2026-12-22T15-20-00-000Z', '0.0.0-2026-12-17T13-11-54-332Z'),
    false
  );
  assert.equal(
    isRemoteVersionNewer('1.4.1-2026-12-22T15-20-00-000Z', '1.4.0-2026-12-22T15-07-05-398Z'),
    false
  );
  assert.equal(
    isRemoteVersionNewer('1.4.1-2026-12-22T15-20-00-000Z', '1.4.1-2026-12-22T15-20-00-000Z'),
    false
  );
  assert.equal(
    isRemoteVersionNewer('1.4.1-2026-12-22T15-20-00-000Z', '1.4.1-2026-12-22T16-00-00-000Z'),
    true
  );
  assert.equal(
    isRemoteVersionNewer('1.4.1-2026-12-22T15-20-00-000Z', '1.4.2-2026-12-22T10-00-00-000Z'),
    true
  );
});

test('applyReplayOpsToList overlays offline set, update (with __deleteField__), and delete over stale snapshots', () => {
  interface MockDoc {
    id: string;
    name: string;
    note?: string;
    amount?: number;
  }

  const baseList: MockDoc[] = [
    { id: 'd1', name: 'Original 1', note: 'keep', amount: 100 },
    { id: 'd2', name: 'Delete Me', amount: 200 },
    { id: 'd3', name: 'Untouched', amount: 300 },
  ];

  const ops: OfflineReplayOperation[] = [
    {
      id: 'op1',
      label: 'Create d4',
      collectionName: 'contributions',
      docId: 'd4',
      opType: 'set',
      payload: { name: 'Created Offline', amount: 400 },
      createdAt: 1,
    },
    {
      id: 'op2',
      label: 'Update d1',
      collectionName: 'contributions',
      docId: 'd1',
      opType: 'update',
      payload: { name: 'Updated Offline', note: '__deleteField__', amount: 150 },
      createdAt: 2,
    },
    {
      id: 'op3',
      label: 'Delete d2',
      collectionName: 'contributions',
      docId: 'd2',
      opType: 'delete',
      createdAt: 3,
    },
    {
      id: 'op4',
      label: 'Permanent failed op ignored',
      collectionName: 'contributions',
      docId: 'd3',
      opType: 'delete',
      failedPermanent: true,
      createdAt: 4,
    },
    {
      id: 'op5',
      label: 'Other collection ignored',
      collectionName: 'expenses',
      docId: 'd3',
      opType: 'delete',
      createdAt: 5,
    },
  ];

  const merged = applyReplayOpsToList<MockDoc>('contributions', baseList, ops);
  assert.equal(merged.length, 3);
  const d1 = merged.find((x) => x.id === 'd1')!;
  assert.equal(d1.name, 'Updated Offline');
  assert.equal(d1.amount, 150);
  assert.equal('note' in d1, false);
  assert.equal(merged.find((x) => x.id === 'd2'), undefined);
  assert.equal(merged.find((x) => x.id === 'd3')?.name, 'Untouched');
  assert.equal(merged.find((x) => x.id === 'd4')?.name, 'Created Offline');
});

// ---------------------------------------------------------------------------
// 9. Offline Sync Queue Safety (Pruning & Concurrent Replay Merge) Tests
// ---------------------------------------------------------------------------
test('pruneReplayOpsSafe keeps active unsynced ops ahead of permanently failed ones', () => {
  const mkOp = (id: string, createdAt: number, failedPermanent = false): OfflineReplayOperation => ({
    id,
    label: `Op ${id}`,
    collectionName: 'contributions',
    docId: id,
    opType: 'set',
    payload: { amountAOA: 1000 },
    createdAt,
    failedPermanent,
  });

  const ops = [
    mkOp('fail_old', 1, true),
    mkOp('active_1', 2, false),
    mkOp('fail_mid', 3, true),
    mkOp('active_2', 4, false),
    mkOp('fail_new', 5, true),
    mkOp('active_3', 6, false),
  ];

  // Limit to 4 items: all 3 active ops MUST survive; only newest 1 failed op kept
  const pruned = pruneReplayOpsSafe(ops, 4);
  assert.equal(pruned.length, 4);
  assert.deepEqual(
    pruned.map((op) => op.id),
    ['active_1', 'active_2', 'fail_new', 'active_3']
  );

  // Deduplication keeps latest entry for same ID
  const deduped = pruneReplayOpsSafe([mkOp('dup', 10), { ...mkOp('dup', 10), label: 'Updated' }], 10);
  assert.equal(deduped.length, 1);
  assert.equal(deduped[0].label, 'Updated');
});

test('mergeReplayResultsWithConcurrentOps preserves new offline ops queued during replay', () => {
  const op1: OfflineReplayOperation = {
    id: 'op_batch_ok',
    label: 'Synced ok',
    collectionName: 'contributions',
    docId: 'c1',
    opType: 'set',
    createdAt: 1,
  };
  const op2: OfflineReplayOperation = {
    id: 'op_batch_retry',
    label: 'Needs retry',
    collectionName: 'contributions',
    docId: 'c2',
    opType: 'set',
    createdAt: 2,
    retryCount: 1,
  };
  const opConcurrent: OfflineReplayOperation = {
    id: 'op_added_mid_replay',
    label: 'Added offline mid-replay',
    collectionName: 'expenses',
    docId: 'e1',
    opType: 'set',
    createdAt: 3,
  };

  const processedIds = new Set([op1.id, op2.id]);
  const remainingFromBatch = [op2];
  const currentLiveOps = [op1, op2, opConcurrent];

  const merged = mergeReplayResultsWithConcurrentOps(processedIds, remainingFromBatch, currentLiveOps);
  assert.deepEqual(
    merged.map((op) => op.id),
    ['op_batch_retry', 'op_added_mid_replay']
  );
});

// ---------------------------------------------------------------------------
// 10. Treasury Wave Charts & Member Matching Tests
// ---------------------------------------------------------------------------
test('treasuryChartUtils builds continuous monthly wave comparisons, member timelines, and smooth SVG paths', () => {
  const comparison = buildMonthlyComparisonWaveSeries(
    SAMPLE_CONTRIBUTIONS,
    SAMPLE_EXPENSES,
    SAMPLE_LOANS,
    [
      {
        id: 'ent1',
        familyId: 'ne-nkanga',
        name: 'Comércio Tanga',
        sector: 'Comércio',
        location: 'Luanda',
        inAngola: true,
        managerName: 'Manuel Ngonga',
        annualContributionAOA: 120000,
        status: 'active',
        createdBy: 'u1',
      },
    ]
  );

  // Continuous months covering 2026-03 and 2026-04
  assert.deepEqual(
    comparison.map((p) => p.periodKey),
    ['2026-03', '2026-04']
  );
  assert.equal(comparison[0].label, 'Mar/26');
  assert.equal(comparison[0].values.receitas, 50000);
  assert.equal(comparison[0].values.despesas, 30000);
  assert.equal(comparison[0].values.emprestimos, 40000);
  // 20000 divida_contraida + 10000 monthly enterprise avg (120000 / 12)
  assert.equal(comparison[0].values.outros, 30000);

  assert.equal(comparison[1].values.receitas, 100000);
  assert.equal(comparison[1].values.despesas, 20000);
  assert.equal(comparison[1].values.emprestimos, 0);
  assert.equal(comparison[1].values.outros, 10000);

  // Member matching by memberId, debtorUid, and normalized name
  assert.equal(
    matchesMemberTreasuryRecord(SAMPLE_CONTRIBUTIONS[0], { memberId: 'm1', fullName: 'Outro Nome' }),
    true
  );
  assert.equal(
    matchesMemberTreasuryRecord(SAMPLE_LOANS[0], { linkedUid: 'u1', fullName: 'Outro Nome' }),
    true
  );
  assert.equal(
    matchesMemberTreasuryRecord(SAMPLE_CONTRIBUTIONS[1], { fullName: 'manuel ngonga' }),
    true
  );
  assert.equal(
    matchesMemberTreasuryRecord(SAMPLE_CONTRIBUTIONS[2], { memberId: 'm1', fullName: 'Manuel Ngonga' }),
    false
  );

  const memberTimeline = buildMemberTreasuryWaveTimeline(
    { memberId: 'm1', linkedUid: 'u1', displayName: 'Manuel Ngonga' },
    SAMPLE_CONTRIBUTIONS,
    SAMPLE_LOANS,
    [
      {
        id: 'ev_m1',
        eventType: 'Assembleia',
        title: 'Assembleia 2026',
        eventStatus: 'planned',
      },
    ],
    {
      ev_m1: [{ memberId: 'm1', fullName: 'Manuel Ngonga' }],
    },
    SAMPLE_MEMBERS
  );
  assert.equal(memberTimeline.totalContributedAOA, 75000);
  assert.equal(memberTimeline.confirmedAOA, 50000);
  assert.equal(memberTimeline.pendingAOA, 25000);
  assert.equal(memberTimeline.contributionCount, 2);
  assert.equal(memberTimeline.openLoansAOA, 15000);
  assert.equal(memberTimeline.meetingsAttended, 1);
  assert.equal(memberTimeline.totalMeetings, 1);
  assert.equal(memberTimeline.attendancePct, 100);
  // 2026-03 family avg = 50000 / 1 contributor = 50000
  assert.equal(memberTimeline.points[0].values.membro, 50000);
  assert.equal(memberTimeline.points[0].values.mediaFamilia, 50000);
  assert.equal(memberTimeline.points[0].values.emprestimos, 20000);
  // 2026-04 family avg = (25000 + 100000) / 2 contributors = 62500
  assert.equal(memberTimeline.points[1].values.membro, 25000);
  assert.equal(memberTimeline.points[1].values.mediaFamilia, 62500);

  // Smooth SVG path generation
  assert.equal(buildSmoothWavePath([]), '');
  assert.equal(buildSmoothWavePath([{ x: 10, y: 20 }]), 'M 10.0 20.0');
  const twoPt = buildSmoothWavePath([
    { x: 0, y: 100 },
    { x: 100, y: 20 },
  ]);
  assert.ok(twoPt.startsWith('M 0.0 100.0 C'));
  const multiPt = buildSmoothWavePath([
    { x: 0, y: 100 },
    { x: 50, y: 20 },
    { x: 100, y: 60 },
  ]);
  assert.equal((multiPt.match(/ C /g) || []).length, 2);
});

test('treasuryChartUtils builds KPI sparklines for Home and Treasury cards and safely skips PDF canvas in Node', () => {
  const kpiWaves = buildTreasuryKpiSparklines(
    SAMPLE_CONTRIBUTIONS,
    SAMPLE_EXPENSES,
    SAMPLE_LOANS,
    [
      {
        id: 'ent1',
        familyId: 'ne-nkanga',
        name: 'Comércio Tanga',
        sector: 'Comércio',
        location: 'Luanda',
        inAngola: true,
        managerName: 'Manuel Ngonga',
        annualContributionAOA: 120000,
        status: 'active',
        createdBy: 'u1',
      },
    ]
  );

  assert.deepEqual(kpiWaves.labels, ['Mar/26', 'Abr/26']);
  // Running balance: Mar = 50000 - 30000 = 20000; Abr = 20000 + (100000 - 20000) = 100000
  assert.deepEqual(kpiWaves.balance, [20000, 100000]);
  assert.deepEqual(kpiWaves.totalIn, [50000, 100000]);
  assert.deepEqual(kpiWaves.pendingIn, [0, 25000]);
  assert.deepEqual(kpiWaves.totalOut, [30000, 20000]);
  assert.deepEqual(kpiWaves.openLoans, [40000, 40000]);
  assert.deepEqual(kpiWaves.openDebts, [15000, 15000]);
  assert.deepEqual(kpiWaves.interestAndOthers, [30000, 10000]);

  const memGrowth = buildMemberGrowthWaveSeries([
    { country: 'Angola', residesInAngola: true, birthDate: '1980-01-10', createdAt: '2026-01-05' },
    { country: 'Portugal', residesInAngola: false, birthDate: '1990-05-12', createdAt: '2026-03-02' },
    { country: 'Angola', residesInAngola: true, birthDate: '1995-07-01', createdAt: '2026-03-20' },
  ]);
  assert.deepEqual(memGrowth.labels, ['Jan/26', 'Fev/26', 'Mar/26']);
  assert.deepEqual(memGrowth.total, [1, 1, 3]);
  assert.deepEqual(memGrowth.angola, [1, 1, 2]);
  assert.deepEqual(memGrowth.diaspora, [0, 0, 1]);
  assert.deepEqual(memGrowth.countries, [1, 1, 2]);

  const actGrowth = buildActivityGrowthWaveSeries(
    [{ status: 'active', createdAt: '2026-02-01' }],
    [{ date: '2026-04-01' }]
  );
  assert.deepEqual(actGrowth.labels, ['Fev/26', 'Mar/26', 'Abr/26']);
  assert.deepEqual(actGrowth.enterprises, [1, 1, 1]);
  assert.deepEqual(actGrowth.events, [0, 0, 1]);
  assert.deepEqual(actGrowth.combined, [1, 1, 2]);

  // No DOM in Node test environment -> returns null cleanly
  const png = renderWaveChartToPngDataUrl(
    [{ periodKey: '2026-03', label: 'Mar/26', values: { receitas: 50000, despesas: 30000, emprestimos: 0, outros: 0 } }],
    COMPARISON_WAVE_SERIES
  );
  assert.equal(png, null);
});

test('computeSyncProgress reports exact item-by-item percentages and handles empty queues safely', () => {
  assert.equal(computeSyncProgress(0, 0, 0, 0), 100);
  assert.equal(computeSyncProgress(0, 0, 0, 4), 0);
  assert.equal(computeSyncProgress(5, 0, 0, 5), 0);
  assert.equal(computeSyncProgress(5, 1, 0, 4), 20);
  assert.equal(computeSyncProgress(5, 3, 0, 2), 60);
  assert.equal(computeSyncProgress(5, 4, 1, 0), 100);
  // Clamps gracefully when done+failed exceeds total
  assert.equal(computeSyncProgress(2, 5, 1, 0), 100);
  // Handles negative/invalid inputs defensively
  assert.equal(computeSyncProgress(-3, -1, Number.NaN, 2), 0);
});

test('buildAlternatingEventSequence inserts each future event only after 2 to 4 random past events', () => {
  const past = Array.from({ length: 6 }, (_, i) => ({ id: `past_${i + 1}` }));
  const future = [{ id: 'fut_1' }, { id: 'fut_2' }];
  // Deterministic RNG yielding 0.0 -> 2, 0.5 -> 3, 0.99 -> 4
  const vals = [0.0, 0.99, 0.5];
  let idx = 0;
  const seq = buildAlternatingEventSequence(future, past, () => vals[idx++ % vals.length]);

  assert.equal(seq[0].kind, 'past');
  assert.equal(seq[1].kind, 'past');
  assert.equal(seq[2].kind, 'future');
  assert.equal(seq[2].event.id, 'fut_1');
  assert.equal(seq[2].pastRunLength, 2);

  assert.equal(seq[3].kind, 'past');
  assert.equal(seq[4].kind, 'past');
  assert.equal(seq[5].kind, 'past');
  assert.equal(seq[6].kind, 'past');
  assert.equal(seq[7].kind, 'future');
  assert.equal(seq[7].event.id, 'fut_2');
  assert.equal(seq[7].pastRunLength, 4);

  // Edge cases
  assert.equal(buildAlternatingEventSequence([], [], () => 0.5).length, 0);
  assert.deepEqual(
    buildAlternatingEventSequence(future, [], () => 0.5).map((x) => x.kind),
    ['future', 'future']
  );
  assert.equal(buildAlternatingEventSequence([], past, () => 0.5).every((x) => x.kind === 'past'), true);
});

test('resolveDateStringMs and buildUnifiedHomeFeed merge all 4 content types newest-first (oldest at bottom)', () => {
  assert.equal(resolveDateStringMs(undefined), 0);
  assert.equal(resolveDateStringMs('sem data'), 0);
  assert.ok(resolveDateStringMs('2026-05-10') > resolveDateStringMs('2025-12-01'));
  assert.ok(resolveDateStringMs('15/08/2024') > resolveDateStringMs('Anos 1980'));

  const feed = buildUnifiedHomeFeed({
    posts: [
      { id: 'p_new', createdAt: { seconds: 1780000000 }, referenceDate: '2026-05-28' },
      { id: 'p_mid', createdAt: { seconds: 1750000000 }, referenceDate: '2025-06-15' },
    ],
    events: [
      { id: 'e_future', date: '2027-01-10', createdAt: { seconds: 1760000000 } },
      { id: 'e_old', date: '2018-03-04', createdAt: { seconds: 1700000000 } },
    ],
    stories: [
      { id: 's_1980', eraOrDate: 'Anos 1980', createdAt: { seconds: 1770000000 } },
      { id: 's_2026', eraOrDate: '2026-01-05', createdAt: { seconds: 1740000000 } },
    ],
    remedies: [
      { id: 'r_recent', createdAt: { seconds: 1775000000 } },
      { id: 'r_updated', updatedAt: { seconds: 1765000000 } },
    ],
  });

  assert.equal(feed.length, 8);
  assert.deepEqual(
    feed.map((entry) => entry.key),
    [
      'event:e_future',
      'post:p_new',
      'remedy:r_recent',
      'story:s_2026',
      'remedy:r_updated',
      'post:p_mid',
      'event:e_old',
      'story:s_1980',
    ]
  );

  // Confirm strictly descending sortMs from top (newest) to bottom (oldest)
  for (let i = 1; i < feed.length; i++) {
    assert.ok(feed[i - 1].sortMs >= feed[i].sortMs);
  }
});

test('computeTreasuryLedger prevents loan principal duplication and reconciles revenues, expenses, loans, debts & interest', () => {
  assert.equal(isLoanContributionCategory('Liquidacao Emprestimo'), true);
  assert.equal(isLoanContributionCategory('Emprestimo Recebido'), true);
  assert.equal(isLoanContributionCategory('Quota Mensal'), false);
  assert.equal(isLoanExpenseCategory('Concessao Emprestimo'), true);
  assert.equal(isLoanExpenseCategory('Liquidacao Divida'), true);
  assert.equal(isLoanExpenseCategory('Saude'), false);

  const baseContrib: Contribution = {
    id: 'c_base',
    familyId: 'ne-nkanga',
    memberId: 'm1',
    memberName: 'Manuel Ngonga',
    originRegion: 'Angola',
    country: 'Angola',
    category: 'Quota Mensal',
    amount: 500000,
    currency: 'AOA',
    amountAOA: 500000,
    date: '2026-01-10',
    status: 'confirmed',
    recordedBy: 'u1',
  };

  // Scenario 1: Normal loan (100k out, repaid 120k = 100k principal + 20k interest)
  const loan1: FamilyLoan = {
    id: 'loan_1',
    familyId: 'ne-nkanga',
    loanType: 'emprestimo_concedido',
    partyName: 'Maria Tanga',
    memberId: 'm2',
    principalAOA: 100000,
    paidAmountAOA: 120000,
    remainingAmountAOA: 0,
    date: '2026-02-01',
    settledDate: '2026-03-01',
    purpose: 'Apoio negócio',
    status: 'settled',
    recordedBy: 'u1',
  };
  const expDisb1: Expense = {
    id: 'exp_d1',
    familyId: 'ne-nkanga',
    title: 'Empréstimo: Maria Tanga',
    category: 'Concessao Emprestimo',
    amountAOA: 100000,
    date: '2026-02-01',
    beneficiary: 'Maria Tanga',
    status: 'paid',
    loanId: 'loan_1',
    recordedBy: 'u1',
  };
  const cntRepay1: Contribution = {
    id: 'cnt_r1',
    familyId: 'ne-nkanga',
    memberId: 'm2',
    memberName: 'Maria Tanga',
    originRegion: 'Angola',
    country: 'Angola',
    category: 'Liquidacao Emprestimo',
    amount: 120000,
    currency: 'AOA',
    amountAOA: 120000,
    date: '2026-03-01',
    status: 'confirmed',
    loanId: 'loan_1',
    principalPortionAOA: 100000,
    interestPortionAOA: 20000,
    recordedBy: 'u1',
  };

  const ledger1 = computeTreasuryLedger([baseContrib, cntRepay1], [expDisb1], [loan1]);
  assert.equal(ledger1.operatingInAOA, 500000);
  assert.equal(ledger1.operatingOutAOA, 0);
  assert.equal(ledger1.loanPrincipalOutAOA, 100000);
  assert.equal(ledger1.loanPrincipalRecoveredAOA, 100000);
  assert.equal(ledger1.loanInterestEarnedAOA, 20000);
  assert.equal(ledger1.totalRevenueWithInterestAOA, 520000);
  assert.equal(ledger1.balanceAOA, 520000); // Original 500k + 20k interest ONLY!

  // Scenario 2: Legacy loan repaid WITHOUT recorded disbursement expense -> ZERO duplication!
  const ledgerNoExpense = computeTreasuryLedger([baseContrib, cntRepay1], [], [loan1]);
  assert.equal(ledgerNoExpense.loanPrincipalOutAOA, 0);
  assert.equal(ledgerNoExpense.loanPrincipalRecoveredAOA, 0);
  assert.equal(ledgerNoExpense.loanInterestEarnedAOA, 20000);
  assert.equal(ledgerNoExpense.unmatchedLoanRepaymentAOA, 100000);
  assert.equal(ledgerNoExpense.balanceAOA, 520000); // STILL 520k, NOT 620k!

  // Scenario 3: Legacy 0% interest loan repaid without expense -> exact 500k!
  const loanZero: FamilyLoan = { ...loan1, id: 'loan_0', paidAmountAOA: 100000 };
  const repayZero: Contribution = {
    ...cntRepay1,
    id: 'cnt_r0',
    loanId: 'loan_0',
    amount: 100000,
    amountAOA: 100000,
    principalPortionAOA: undefined,
    interestPortionAOA: undefined,
  };
  const ledgerZero = computeTreasuryLedger([baseContrib, repayZero], [], [loanZero]);
  assert.equal(ledgerZero.balanceAOA, 500000);
  assert.equal(ledgerZero.loanInterestEarnedAOA, 0);

  // Scenario 4: Partial repayment (60k = 20k interest + 40k principal) -> 500k - 100k + 40k + 20k = 460k
  const partialLoan: FamilyLoan = {
    ...loan1,
    id: 'loan_p',
    paidAmountAOA: 60000,
    remainingAmountAOA: 60000,
    status: 'partially_paid',
  };
  const partialDisb: Expense = { ...expDisb1, id: 'exp_dp', loanId: 'loan_p' };
  const partialRepay: Contribution = {
    ...cntRepay1,
    id: 'cnt_rp',
    loanId: 'loan_p',
    amount: 60000,
    amountAOA: 60000,
    principalPortionAOA: 40000,
    interestPortionAOA: 20000,
  };
  const ledgerPartial = computeTreasuryLedger([baseContrib, partialRepay], [partialDisb], [partialLoan]);
  assert.equal(ledgerPartial.balanceAOA, 460000);
  assert.equal(ledgerPartial.loanInterestEarnedAOA, 20000);
  assert.equal(ledgerPartial.loanPrincipalRecoveredAOA, 40000);

  // Scenario 5: Duplicate repayment & duplicate disbursement expenses are clamped safely
  const ledgerDup = computeTreasuryLedger(
    [baseContrib, cntRepay1, { ...cntRepay1, id: 'cnt_r1_dup' }],
    [expDisb1, { ...expDisb1, id: 'exp_d1_dup' }],
    [loan1]
  );
  assert.equal(ledgerDup.loanPrincipalOutAOA, 100000);
  assert.equal(ledgerDup.loanPrincipalRecoveredAOA, 100000);
  assert.equal(ledgerDup.loanInterestEarnedAOA, 20000);
  assert.equal(ledgerDup.balanceAOA, 520000);

  // Scenario 6: Contracted debt (borrow 200k, repay 230k = 200k principal + 30k interest) -> 500k - 30k = 470k
  const debt1: FamilyLoan = {
    id: 'debt_1',
    familyId: 'ne-nkanga',
    loanType: 'divida_contraida',
    partyName: 'Banco Familiar',
    principalAOA: 200000,
    paidAmountAOA: 230000,
    remainingAmountAOA: 0,
    date: '2026-02-05',
    purpose: 'Obra urgente',
    status: 'settled',
    recordedBy: 'u1',
  };
  const debtIn: Contribution = {
    id: 'cnt_din',
    familyId: 'ne-nkanga',
    memberName: 'Banco Familiar',
    originRegion: 'Angola',
    country: 'Angola',
    category: 'Emprestimo Recebido',
    amount: 200000,
    currency: 'AOA',
    amountAOA: 200000,
    date: '2026-02-05',
    status: 'confirmed',
    loanId: 'debt_1',
    recordedBy: 'u1',
  };
  const debtOut: Expense = {
    id: 'exp_dout',
    familyId: 'ne-nkanga',
    title: 'Liquidação Dívida: Banco Familiar',
    category: 'Liquidacao Divida',
    amountAOA: 230000,
    date: '2026-03-10',
    beneficiary: 'Banco Familiar',
    status: 'paid',
    loanId: 'debt_1',
    principalPortionAOA: 200000,
    interestPortionAOA: 30000,
    recordedBy: 'u1',
  };
  const ledgerDebt = computeTreasuryLedger([baseContrib, debtIn], [debtOut], [debt1]);
  assert.equal(ledgerDebt.operatingInAOA, 500000);
  assert.equal(ledgerDebt.operatingOutAOA, 0);
  assert.equal(ledgerDebt.debtPrincipalInAOA, 200000);
  assert.equal(ledgerDebt.debtPrincipalOutAOA, 200000);
  assert.equal(ledgerDebt.debtInterestPaidAOA, 30000);
  assert.equal(ledgerDebt.balanceAOA, 470000);

  // Member contribution summaries must NEVER count loan repayments or borrowed cash as contributions
  const memberSummaries = buildMemberContributionSummaries(
    [baseContrib, cntRepay1, debtIn],
    SAMPLE_MEMBERS
  );
  assert.equal(memberSummaries.length, 1);
  assert.equal(memberSummaries[0].displayName, 'Manuel Ngonga');
  assert.equal(memberSummaries[0].confirmedAOA, 500000);

  // Operating expense breakdown excludes loan principal transfers
  const expBreak = buildExpenseSummaryBreakdown([expDisb1, debtOut]);
  assert.equal(expBreak.totalEffectiveAOA, 0);

  // Sparkline ending balance MUST match canonical ledger balance exactly
  const spark = buildTreasuryKpiSparklines([baseContrib, cntRepay1], [expDisb1], [loan1]);
  assert.equal(spark.balance[spark.balance.length - 1], ledger1.balanceAOA);

  // Monthly cashflow counts only real revenue + earned interest and real expenses + paid interest
  const monthly = buildMonthlyTreasurySummary([baseContrib, cntRepay1, debtIn], [expDisb1, debtOut], [loan1, debt1]);
  const march = monthly.find((m) => m.monthKey === '2026-03');
  assert.ok(march);
  assert.equal(march.confirmedInAOA, 20000);
  assert.equal(march.effectiveOutAOA, 30000);
  assert.equal(march.netAOA, -10000);
});

test('memberAge parses birth dates, computes ages, formats labels, and sorts oldest to youngest', () => {
  const ref = new Date(Date.UTC(2026, 11, 26)); // 2026-12-26

  assert.equal(parseBirthDateMs('1950-05-10'), Date.UTC(1950, 4, 10));
  assert.equal(parseBirthDateMs('10/05/1950'), Date.UTC(1950, 4, 10));
  assert.equal(parseBirthDateMs('1948'), Date.UTC(1948, 0, 1));
  assert.equal(parseBirthDateMs('2026-02-31'), null);
  assert.equal(parseBirthDateMs(''), null);

  assert.equal(calculateMemberAge('1950-05-10', 'alive', undefined, ref), 76);
  assert.equal(calculateMemberAge('1950-12-27', 'alive', undefined, ref), 75);
  assert.equal(calculateMemberAge('1930-01-01', 'deceased', '2005-06-15', ref), 75);
  assert.equal(calculateMemberAge('1930-01-01', 'deceased', undefined, ref), null);

  assert.equal(
    formatMemberAgeLabel({ birthDate: '1950-05-10', vitalStatus: 'alive' }, ref),
    '76 anos'
  );
  assert.equal(
    formatMemberAgeLabel({ birthDate: '1948', vitalStatus: 'alive' }, ref),
    '~78 anos'
  );
  assert.equal(
    formatMemberAgeLabel(
      { birthDate: '1930-01-01', vitalStatus: 'deceased', deathDate: '2005-06-15' },
      ref
    ),
    'Falecido (75 anos)'
  );
  assert.equal(
    formatMemberAgeLabel({ birthDate: '', vitalStatus: 'alive' }, ref),
    'Sem data'
  );

  assert.equal(formatMemberBirthDateDisplay('1968-03-07'), '07/03/1968');
  assert.equal(formatMemberBirthDateDisplay('1948'), '1948');
  assert.equal(getMemberInitials('Manuel Ngonga Nkanga'), 'MN');
  assert.equal(getMemberInitials('Ana'), 'AN');

  const sorted = sortMembersOldestFirst([
    { fullName: 'Jovem Sem Data', birthDate: '' },
    { fullName: 'Neto Pedro', birthDate: '2008-09-12' },
    { fullName: 'Ana Sem Data', birthDate: '' },
    { fullName: 'Avô Nkanga', birthDate: '1938' },
    { fullName: 'Tia Maria', birthDate: '15/03/1965' },
    { fullName: 'Pai João', birthDate: '1965-03-14' },
  ]);

  assert.deepEqual(
    sorted.map((m) => m.fullName),
    [
      'Avô Nkanga',
      'Pai João',
      'Tia Maria',
      'Neto Pedro',
      'Ana Sem Data',
      'Jovem Sem Data',
    ]
  );
});







