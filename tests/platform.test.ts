import assert from 'node:assert/strict';
import test from 'node:test';

import {
  clearInMemoryOfflineSnapshots,
  readOfflineSnapshot,
  serializeOfflineValue,
  writeOfflineSnapshot,
} from '../src/lib/offlineCache';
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
  buildMonthlyTreasurySummary,
  canViewTreasuryOverview,
  computePersonalTreasurySummary,
  filterContributions,
  filterExpenses,
  resolveContributionMemberKey,
} from '../src/lib/treasuryUtils';
import type { Contribution, Expense, FamilyLoan, FamilyMember, UserAccount } from '../src/types/family';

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
  assert.equal(summaries[0].displayName, 'Maria Tanga');
  assert.equal(summaries[0].confirmedAOA, 100000);
  assert.equal(summaries[0].treasuryAccessRevoked, true);
  assert.equal(summaries[1].confirmedAOA, 50000);
  assert.equal(summaries[1].pendingAOA, 25000);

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

  // super_admin retains access even if flag were somehow set
  assert.equal(
    canViewTreasuryOverview({ ...activeMember, role: 'super_admin', treasuryAccessRevoked: true }),
    true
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
