export interface ChronologicalSlice {
  id: string;
  rawDateTag?: string;
  displayDate: string;
  sortKey: string;
  text: string;
  hasExplicitDate: boolean;
}

/**
 * Normalizes flexible date expressions (`1980`, `@1980`, `12/04/2001`, `04-2001`, `2001-04-12`)
 * into an ISO-sortable `YYYY-MM-DD` key for oldest-to-newest chronological sorting.
 */
export function normalizeDateToSortKey(raw?: string): string {
  if (!raw) return '9999-99-99';
  const cleaned = raw.trim().replace(/^@+/, '').trim();
  if (!cleaned || cleaned.toLowerCase() === 'sem data') return '9999-99-99';

  // ISO YYYY-MM-DD or YYYY/MM/DD
  const isoMatch = cleaned.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    const [, y, m, d] = isoMatch;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }

  // DD/MM/YYYY or DD-MM-YYYY
  const dmyMatch = cleaned.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmyMatch) {
    const [, d, m, y] = dmyMatch;
    return `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  }

  // MM/YYYY or MM-YYYY
  const myMatch = cleaned.match(/^(\d{1,2})[-/](\d{4})/);
  if (myMatch) {
    const [, m, y] = myMatch;
    return `${y}-${m.padStart(2, '0')}-00`;
  }

  // YYYY-MM
  const ymMatch = cleaned.match(/^(\d{4})[-/](\d{1,2})/);
  if (ymMatch) {
    const [, y, m] = ymMatch;
    return `${y}-${m.padStart(2, '0')}-00`;
  }

  // Pure year YYYY anywhere inside string (e.g., "Anos 1980", "1975", "c. 1962")
  const yearMatch = cleaned.match(/\b(1[0-9]{3}|20[0-9]{2}|21[0-9]{2})\b/);
  if (yearMatch) {
    return `${yearMatch[1]}-00-00`;
  }

  return '9999-99-99';
}

export function compareChronologicalDatesAsc(a?: string, b?: string): number {
  const ka = normalizeDateToSortKey(a);
  const kb = normalizeDateToSortKey(b);
  if (ka !== kb) return ka.localeCompare(kb);
  return (a || '').localeCompare(b || '', 'pt');
}

export const compareChronologicalStrings = compareChronologicalDatesAsc;

const DATE_MARKER_REGEX =
  /@((?:\d{1,2}[-/]\d{1,2}[-/]\d{4})|(?:\d{4}[-/]\d{1,2}[-/]\d{1,2})|(?:\d{1,2}[-/]\d{4})|(?:\d{4}[-/]\d{1,2})|(?:1[0-9]{3}|20[0-9]{2}|21[0-9]{2}))(?=\s|$|[,.;:!?)\]-])/g;

/**
 * Splits a single unified editable field (containing optional `@1980` or `@12/04/2001` markers)
 * into chronologically ordered segments (oldest -> newest).
 *
 * Text placed before the first `@data` marker (if any) uses `fallbackDateLabel` or appears as an
 * introductory segment before dated segments (or alongside its date if `fallbackDateLabel` has a year).
 */
export function parseChronologicalSlices(
  rawText: string | undefined,
  fallbackDateLabel?: string
): ChronologicalSlice[] {
  const source = (rawText || '').trim();
  if (!source) return [];

  const matches: Array<{ index: number; fullMatch: string; dateToken: string }> = [];
  let match: RegExpExecArray | null;
  const rx = new RegExp(DATE_MARKER_REGEX.source, 'g');
  while ((match = rx.exec(source)) !== null) {
    matches.push({
      index: match.index,
      fullMatch: match[0],
      dateToken: match[1],
    });
  }

  if (matches.length === 0) {
    const cleanFallback = (fallbackDateLabel || '').trim();
    return [
      {
        id: 'slice_0',
        displayDate: cleanFallback || 'Registo Geral',
        sortKey: normalizeDateToSortKey(cleanFallback),
        text: source,
        hasExplicitDate: Boolean(cleanFallback && normalizeDateToSortKey(cleanFallback) !== '9999-99-99'),
      },
    ];
  }

  const slices: ChronologicalSlice[] = [];
  const introText = source.slice(0, matches[0].index).trim();
  if (introText) {
    const cleanFallback = (fallbackDateLabel || '').trim();
    slices.push({
      id: 'slice_intro',
      displayDate: cleanFallback || 'Introdução',
      sortKey: cleanFallback ? normalizeDateToSortKey(cleanFallback) : '0000-00-00',
      text: introText,
      hasExplicitDate: Boolean(cleanFallback),
    });
  }

  for (let i = 0; i < matches.length; i++) {
    const current = matches[i];
    const startAfterToken = current.index + current.fullMatch.length;
    const end = i + 1 < matches.length ? matches[i + 1].index : source.length;
    let body = source
      .slice(startAfterToken, end)
      .replace(/^[\s\-–—:]+/, '')
      .trim();

    // Handle cases where text ends right before next marker cleanly
    if (!body) {
      body = `Marco temporal registado em ${current.dateToken}.`;
    }

    slices.push({
      id: `slice_${i}_${current.dateToken}`,
      rawDateTag: current.fullMatch,
      displayDate: current.dateToken,
      sortKey: normalizeDateToSortKey(current.dateToken),
      text: body,
      hasExplicitDate: true,
    });
  }

  return slices.sort((a, b) => {
    if (a.sortKey !== b.sortKey) return a.sortKey.localeCompare(b.sortKey);
    return a.id.localeCompare(b.id);
  });
}

export function hasChronologicalMarkers(rawText?: string): boolean {
  if (!rawText) return false;
  return new RegExp(DATE_MARKER_REGEX.source).test(rawText);
}

/**
 * Formats parsed chronological slices cleanly as structured lines for unabbreviated PDFs.
 */
export function formatChronologicalSlicesText(
  rawText: string | undefined,
  fallbackDateLabel?: string
): string {
  const slices = parseChronologicalSlices(rawText, fallbackDateLabel);
  if (slices.length <= 1 && !hasChronologicalMarkers(rawText)) {
    return (rawText || '').trim();
  }
  return slices
    .map((s) => `[${s.displayDate}] ${s.text}`)
    .join('\n\n');
}

export type UnifiedHomeFeedKind = 'post' | 'event' | 'story' | 'remedy';

export interface UnifiedHomeFeedEntry<T = unknown> {
  kind: UnifiedHomeFeedKind;
  id: string;
  key: string;
  sortMs: number;
  displayDate?: string;
  item: T;
}

function getFirestoreSecondsMs(ts: unknown): number {
  if (ts && typeof ts === 'object' && 'seconds' in ts) {
    const sec = (ts as { seconds?: unknown }).seconds;
    if (typeof sec === 'number' && Number.isFinite(sec) && sec > 0) {
      return sec * 1000;
    }
  }
  if (ts && typeof ts === 'object' && 'toMillis' in ts) {
    try {
      const ms = (ts as { toMillis: () => number }).toMillis();
      if (typeof ms === 'number' && Number.isFinite(ms) && ms > 0) return ms;
    } catch {
      return 0;
    }
  }
  return 0;
}

/**
 * Resolves a numeric epoch timestamp (ms) from a flexible date string (`YYYY-MM-DD`, `DD/MM/YYYY`, `Anos 1980`, etc.).
 * Returns 0 when no valid date is found.
 */
export function resolveDateStringMs(raw?: string): number {
  const key = normalizeDateToSortKey(raw);
  if (key === '9999-99-99') return 0;
  const parts = key.split('-');
  const year = Number(parts[0]);
  if (!Number.isFinite(year) || year < 1000 || year > 2200) return 0;
  const month = Number(parts[1]) || 1;
  const day = Number(parts[2]) || 1;
  const safeMonth = Math.max(1, Math.min(12, month));
  const safeDay = Math.max(1, Math.min(28, day));
  const ms = Date.UTC(year, safeMonth - 1, safeDay, 12, 0, 0);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Builds a single unified Home feed merging published posts, events, stories, and traditional remedies.
 * Strictly ordered newest at top -> oldest at bottom (reverse chronological).
 */
export function buildUnifiedHomeFeed<
  P extends { id: string; createdAt?: unknown; referenceDate?: string },
  E extends { id: string; date?: string; createdAt?: unknown },
  S extends { id: string; eraOrDate?: string; createdAt?: unknown },
  R extends { id: string; createdAt?: unknown; updatedAt?: unknown },
>(input: {
  posts: P[];
  events: E[];
  stories: S[];
  remedies: R[];
}): Array<
  | { kind: 'post'; id: string; key: string; sortMs: number; displayDate?: string; item: P }
  | { kind: 'event'; id: string; key: string; sortMs: number; displayDate?: string; item: E }
  | { kind: 'story'; id: string; key: string; sortMs: number; displayDate?: string; item: S }
  | { kind: 'remedy'; id: string; key: string; sortMs: number; displayDate?: string; item: R }
> {
  const entries: Array<
    | { kind: 'post'; id: string; key: string; sortMs: number; displayDate?: string; item: P }
    | { kind: 'event'; id: string; key: string; sortMs: number; displayDate?: string; item: E }
    | { kind: 'story'; id: string; key: string; sortMs: number; displayDate?: string; item: S }
    | { kind: 'remedy'; id: string; key: string; sortMs: number; displayDate?: string; item: R }
  > = [];

  for (const item of input.posts) {
    const refMs = resolveDateStringMs(item.referenceDate);
    const createdMs = getFirestoreSecondsMs(item.createdAt);
    entries.push({
      kind: 'post',
      id: item.id,
      key: `post:${item.id}`,
      sortMs: createdMs || refMs,
      displayDate: item.referenceDate,
      item,
    });
  }

  for (const item of input.events) {
    const dateMs = resolveDateStringMs(item.date);
    const createdMs = getFirestoreSecondsMs(item.createdAt);
    entries.push({
      kind: 'event',
      id: item.id,
      key: `event:${item.id}`,
      sortMs: dateMs || createdMs,
      displayDate: item.date,
      item,
    });
  }

  for (const item of input.stories) {
    const eraMs = resolveDateStringMs(item.eraOrDate);
    const createdMs = getFirestoreSecondsMs(item.createdAt);
    entries.push({
      kind: 'story',
      id: item.id,
      key: `story:${item.id}`,
      sortMs: eraMs || createdMs,
      displayDate: item.eraOrDate,
      item,
    });
  }

  for (const item of input.remedies) {
    const createdMs = getFirestoreSecondsMs(item.createdAt) || getFirestoreSecondsMs(item.updatedAt);
    entries.push({
      kind: 'remedy',
      id: item.id,
      key: `remedy:${item.id}`,
      sortMs: createdMs,
      item,
    });
  }

  return entries.sort((a, b) => {
    if (b.sortMs !== a.sortMs) return b.sortMs - a.sortMs;
    return b.key.localeCompare(a.key);
  });
}

