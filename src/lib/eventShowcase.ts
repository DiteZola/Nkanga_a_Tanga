export interface AlternatingEventItem<T> {
  event: T;
  kind: 'future' | 'past';
  /** Number of past events preceding this future event (for diagnostics/badges). */
  pastRunLength?: number;
}

/**
 * Builds an alternating showcase sequence where each upcoming/future event
 * appears ONLY after a random run of 2 to 4 past events has been shown.
 *
 * Edge cases:
 * - No future events -> cycles through past events cleanly.
 * - No past events -> cycles through future events cleanly.
 * - Fewer than 2 past events -> shows all available past events, then a future event.
 */
export function buildAlternatingEventSequence<T extends { id: string }>(
  futureEvents: readonly T[],
  pastEvents: readonly T[],
  rng: () => number = Math.random
): AlternatingEventItem<T>[] {
  if (futureEvents.length === 0 && pastEvents.length === 0) return [];
  if (futureEvents.length === 0) {
    return pastEvents.map((event) => ({ event, kind: 'past' }));
  }
  if (pastEvents.length === 0) {
    return futureEvents.map((event) => ({ event, kind: 'future' }));
  }

  const out: AlternatingEventItem<T>[] = [];
  let pastCursor = 0;
  let futureCursor = 0;
  let shownPastCount = 0;

  // Ensure every future event appears after 2-4 random past events, and all past events are covered
  const minCycles = Math.max(futureEvents.length, Math.ceil(pastEvents.length / 3));
  for (let cycle = 0; cycle < minCycles; cycle++) {
    const rawRand = rng();
    const clampedRand = Number.isFinite(rawRand) ? Math.min(0.9999, Math.max(0, rawRand)) : 0.5;
    const runLength =
      pastEvents.length < 2 ? pastEvents.length : 2 + Math.floor(clampedRand * 3); // 2, 3, or 4

    for (let i = 0; i < runLength; i++) {
      out.push({
        event: pastEvents[pastCursor % pastEvents.length],
        kind: 'past',
      });
      pastCursor += 1;
      shownPastCount += 1;
    }

    out.push({
      event: futureEvents[futureCursor % futureEvents.length],
      kind: 'future',
      pastRunLength: runLength,
    });
    futureCursor += 1;

    if (futureCursor >= futureEvents.length && shownPastCount >= pastEvents.length) {
      break;
    }
  }

  return out;
}
