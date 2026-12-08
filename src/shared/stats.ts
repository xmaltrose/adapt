// The logged-in user's Autodarts statistics, as the Autodarts stats page shows them. Shared by main, mod host, mods
// and UI. No runtime dependencies.
//
// Adapt never builds statistics itself (docs/GUIDELINES.md). It caches what Autodarts' own stats endpoint returns,
// keeps only numbers, and refreshes it at most every STATS_MIN_REFRESH_MS.

/**
 * A number, or a group of numbers (e.g. `average: { average, first9Average, checkoutPercent, … }`), up to three levels
 * deep (Bob's 27: `average.targetStats["20"].hitRate`; Advanced Statistics: `doublePerformance.d20`).
 */
export type StatValue = number | { readonly [field: string]: StatValue };

export interface StatsSnapshot {
  /** Game mode from the endpoint path, e.g. "x01". */
  mode: string;
  /** The page's `limit` query value (how many recent games the "…Last" figures cover; UNVERIFIED). */
  limit: number | null;
  /** When Adapt received it (ms since epoch). */
  fetchedAt: number;
  /** "page": you opened the stats page in Adapt. "refresh": Adapt refreshed it in the background. */
  source: 'page' | 'refresh';
  /** Fields exactly as Autodarts names them, numbers only. */
  data: { readonly [field: string]: StatValue };
}

export type StatsByMode = { readonly [mode: string]: StatsSnapshot };

/**
 * Advanced Statistics (Autodarts Plus) as the Statistics page loaded them for the chosen timeframe. Only kept while
 * the account has the feature, never refreshed by Adapt, and only numbers: the summary figures and per-double
 * performance. Game lists and graphs are left out.
 */
export interface AdvancedStatsSnapshot {
  mode: string;
  /** The timeframe the page asked for, as Autodarts sent it, e.g. start "2026-11-05", end "2026-12-05", interval "daily". */
  range: { start: string | null; end: string | null; interval: string | null };
  fetchedAt: number;
  data: { readonly [field: string]: StatValue };
}

export type AdvancedStatsByMode = { readonly [mode: string]: AdvancedStatsSnapshot };

/** Everything a mod with the "stats" permission can see. */
export interface StatsData {
  modes: StatsByMode;
  /** Empty unless the account has Advanced Statistics (Plus) in this session. */
  advanced: AdvancedStatsByMode;
}

/**
 * Game modes with a stats endpoint, as the Statistics page loads them (verified 2026-12-05). For display only:
 * Adapt handles any mode the page loads, so a new one works without changes here.
 * Every mode has numLegs, numLegsWon, numLegsLast, totalLegs, legsWon, soloGame, plus average / averageLast / best /
 * bestLast objects with the mode's own figures (listed in docs/MODDING.md).
 */
export const STATS_MODE_NAMES: { readonly [mode: string]: string } = {
  x01: 'X01',
  cricket: 'Cricket',
  countup: 'Count Up',
  'random-checkout': 'Random Checkout',
  killer: 'Killer',
  bobs27: 'Bob’s 27',
};

/** Never ask Autodarts for the same stats more often than this (agreed with Autodarts: every 15 minutes is fine). */
export const STATS_MIN_REFRESH_MS = 15 * 60_000;
/** Never two stats requests closer together than this, whatever the modes. */
export const STATS_STAGGER_MS = 2 * 60_000;
/** Background check choices in minutes. 0 = only after matches played in Adapt. */
export const STATS_REFRESH_CHOICES_MIN: readonly number[] = [0, 15, 30, 60, 120];
export const STATS_REFRESH_DEFAULT_MIN = 60;
