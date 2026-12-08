// The logged-in user's statistics from Autodarts' own stats endpoints, for mods.
//
// - watchProfileStats: picks up the responses when the Statistics page loads them in the Autodarts view (no extra
//   requests): the stats per game mode, and Advanced Statistics (Plus).
// - watchAdvancedStatsPermission: whether the account has Advanced Statistics, from the permissions the page loads.
// - StatsCache: keeps the latest of each in userData/stats-cache.json, for one account only.
//
// Only numbers are kept, under the field names Autodarts uses. Adapt never computes statistics itself
// (docs/GUIDELINES.md). Advanced Statistics are only shown to mods while the account has the feature, and only
// ever come from the page (Adapt never refreshes them).

import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import type { AdvancedStatsByMode, AdvancedStatsSnapshot, StatsByMode, StatsData, StatsSnapshot, StatValue } from '../../shared/stats';
import type { CdpSniffer } from './cdp-sniffer';
import { ADVANCED_STATS_URL_RE, PERMISSIONS_URL_RE, PROFILE_STATS_URL_RE } from './constants';

/** Field names as Autodarts sends them: "average", "Match Making", targets "20", ranges "1-20". */
const FIELD_RE = /^[A-Za-z0-9][A-Za-z0-9_ -]{0,47}$/;
const MAX_FIELDS = 64;
const MAX_BODY = 4 * 1024 * 1024; // Advanced Statistics carry long graphs, which are dropped
const MAX_MODES = 8;
const RANGE_RE = /^[\w:.+ -]{1,40}$/;

/** The stats URL Adapt may ask for again: origin + path + only the `limit` parameter. Null if it isn't one. */
export function normalizeStatsUrl(url: string): { url: string; mode: string; limit: number | null } | null {
  const m = PROFILE_STATS_URL_RE.exec(url);
  if (!m?.[1]) return null;
  const u = new URL(url);
  const raw = u.searchParams.get('limit');
  const n = raw !== null && /^\d{1,4}$/.test(raw) ? Number(raw) : null;
  const limit = n !== null && n >= 1 && n <= 1000 ? n : null;
  return { url: `${u.origin}${u.pathname}${limit !== null ? `?limit=${limit}` : ''}`, mode: m[1].toLowerCase(), limit };
}

/** Numbers, and objects of numbers up to `depth` levels. Arrays and text are dropped. */
function numbersOnly(v: unknown, depth: number): StatValue | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (depth === 0 || !v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: Record<string, StatValue> = {};
  let n = 0;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (n >= MAX_FIELDS || !FIELD_RE.test(k)) continue;
    const kept = numbersOnly(x, depth - 1);
    if (kept === undefined) continue;
    out[k] = kept;
    n++;
  }
  return n ? out : undefined;
}

function parseData(body: string | null, depth: number): Record<string, StatValue> | null {
  if (!body || body.length > MAX_BODY) return null;
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return null;
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  const data = numbersOnly(json, depth);
  return data && typeof data === 'object' ? (data as Record<string, StatValue>) : null;
}

/**
 * Pure: turn a stats response into a snapshot, or null when it isn't one. Numbers only, in groups up to three levels
 * deep (bobs27: average.targetStats["20"].hitRate; random-checkout: averagePerTarget["1-20"].checkoutPercent).
 */
export function parseProfileStats(url: string, body: string | null, now: number, source: StatsSnapshot['source']): StatsSnapshot | null {
  const target = normalizeStatsUrl(url);
  const data = target ? parseData(body, 4) : null;
  return target && data ? { mode: target.mode, limit: target.limit, fetchedAt: now, source, data } : null;
}

/** Pure: Advanced Statistics → summary figures and per-double performance (numbers, two levels); lists dropped. */
export function parseAdvancedStats(url: string, body: string | null, now: number): AdvancedStatsSnapshot | null {
  const m = ADVANCED_STATS_URL_RE.exec(url);
  const data = m?.[1] ? parseData(body, 3) : null;
  if (!m?.[1] || !data) return null;
  const q = new URL(url).searchParams;
  const range = (k: string) => {
    const v = q.get(k);
    return v !== null && RANGE_RE.test(v) ? v : null;
  };
  return { mode: m[1].toLowerCase(), range: { start: range('start'), end: range('end'), interval: range('interval') }, fetchedAt: now, data };
}

/** Pure: does the account have Advanced Statistics? Reads only that one flag; null when it isn't a permissions body. */
export function hasAdvancedStats(body: string | null): boolean | null {
  if (!body) return null;
  try {
    const play = (JSON.parse(body) as Record<string, unknown>)['autodarts-play'];
    if (!play || typeof play !== 'object') return null;
    return (play as Record<string, unknown>)['feature-advanced-statistics'] === true;
  } catch {
    return null;
  }
}

/** Picks up stats responses the Autodarts page loads itself (Statistics page). Read-only. */
export function watchProfileStats(sniffer: CdpSniffer, onResponse: (url: string, body: string) => void): void {
  watchGet(sniffer, (url) => PROFILE_STATS_URL_RE.test(url) || ADVANCED_STATS_URL_RE.test(url), onResponse);
}

/** Follows whether the account has Advanced Statistics, from the permissions the page loads. Read-only. */
export function watchAdvancedStatsPermission(sniffer: CdpSniffer, onChange: (allowed: boolean) => void): void {
  watchGet(sniffer, (url) => PERMISSIONS_URL_RE.test(url), (_url, body) => {
    const allowed = hasAdvancedStats(body);
    if (allowed !== null) onChange(allowed);
  });
}

function watchGet(sniffer: CdpSniffer, wanted: (url: string) => boolean, onBody: (url: string, body: string) => void): void {
  const pending = new Map<string, string>();
  sniffer.on('cdp', (method, params, sessionId) => {
    if (sessionId) return;
    if (method === 'Network.requestWillBeSent') {
      const r = params.request as { url?: string; method?: string } | undefined;
      if (r?.method === 'GET' && wanted(r.url ?? '')) pending.set(String(params.requestId), r.url ?? '');
    } else if (method === 'Network.loadingFinished') {
      const id = String(params.requestId);
      const url = pending.get(id);
      if (url === undefined) return;
      pending.delete(id);
      void sniffer.getResponseBody(id).then((body) => {
        if (body) onBody(url, body);
      });
    } else if (method === 'Network.loadingFailed') {
      pending.delete(String(params.requestId));
    }
  });
}

interface CacheFile {
  version: 1;
  accountId: string | null;
  stats: Record<string, StatsSnapshot>;
  /** Per mode: the URL the page used (normalized), which the refresh asks for again. */
  urls: Record<string, string>;
  advanced: Record<string, AdvancedStatsSnapshot>;
}

const emptyCache = (accountId: string | null = null): CacheFile => ({ version: 1, accountId, stats: {}, urls: {}, advanced: {} });

function readCache(file: string): CacheFile {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return emptyCache();
  }
  if (!raw || typeof raw !== 'object') return emptyCache();
  const r = raw as Partial<CacheFile>;
  const out = emptyCache(typeof r.accountId === 'string' && /^[0-9a-f-]{36}$/.test(r.accountId) ? r.accountId : null);
  for (const [mode, url] of Object.entries(r.urls ?? {})) {
    const t = typeof url === 'string' ? normalizeStatsUrl(url) : null;
    if (t && t.mode === mode) out.urls[mode] = t.url;
  }
  for (const [mode, s] of Object.entries(r.stats ?? {})) {
    const url = out.urls[mode];
    if (!url || !s || typeof s !== 'object' || typeof s.fetchedAt !== 'number') continue;
    const again = parseProfileStats(url, JSON.stringify(s.data ?? null), s.fetchedAt, s.source === 'refresh' ? 'refresh' : 'page');
    if (again) out.stats[mode] = again;
  }
  for (const [mode, a] of Object.entries(r.advanced ?? {})) {
    if (!/^[a-z0-9-]{1,32}$/.test(mode) || !a || typeof a !== 'object' || typeof a.fetchedAt !== 'number') continue;
    const q = new URLSearchParams(Object.entries(a.range ?? {}).filter((e): e is [string, string] => typeof e[1] === 'string'));
    const again = parseAdvancedStats(`https://api.autodarts.com/us/v0/profile/stats/${mode}/advanced?${q}`, JSON.stringify(a.data ?? null), a.fetchedAt);
    if (again) out.advanced[mode] = again;
  }
  return out;
}

/** The latest stats per game mode, for the signed-in account only. Emits "change". */
export class StatsCache extends EventEmitter<{ change: [] }> {
  private data: CacheFile;
  /** Has the account Advanced Statistics (Plus)? Per session: null until the page loaded its permissions. */
  private advancedAllowed: boolean | null = null;

  constructor(private readonly file: string) {
    super();
    this.data = readCache(file);
  }

  /** The stats per game mode. */
  get stats(): StatsByMode {
    return this.data.stats;
  }

  /** What mods may see: Advanced Statistics only once this session confirmed the account has them. */
  get forMods(): StatsData {
    return { modes: this.data.stats, advanced: this.advancedAllowed === true ? this.data.advanced : {} };
  }

  get advanced(): AdvancedStatsByMode {
    return this.advancedAllowed === true ? this.data.advanced : {};
  }

  /** The URL to refresh a mode from, as the page last asked for it. */
  urlFor(mode: string): string | null {
    return this.data.urls[mode] ?? null;
  }

  modes(): string[] {
    return Object.keys(this.data.urls);
  }

  /** When this mode was last fetched (page or refresh), or null. */
  lastFetched(mode: string): number | null {
    return this.data.stats[mode]?.fetchedAt ?? null;
  }

  /** The signed-in account (from /auth/v1/account/me). Stats of another account are dropped. */
  setAccount(id: string | null): void {
    if (id === this.data.accountId) return;
    const had = Object.keys(this.data.urls).length > 0 || Object.keys(this.data.advanced).length > 0;
    if (this.data.accountId !== null || id === null) {
      this.data = emptyCache(id);
      this.advancedAllowed = null;
    } else {
      this.data.accountId = id;
    }
    this.save();
    if (had) this.emit('change');
  }

  /** Whether the account has Advanced Statistics. Without them, cached ones are deleted. */
  setAdvancedAllowed(allowed: boolean): void {
    if (allowed === this.advancedAllowed) return;
    this.advancedAllowed = allowed;
    if (!allowed && Object.keys(this.data.advanced).length) {
      this.data.advanced = {};
      this.save();
    }
    this.emit('change');
  }

  /**
   * Store a stats response the page (or the refresh) loaded. Returns what was stored, or null when it wasn't usable.
   * Advanced Statistics are only taken from the page, and not when the account is known not to have them.
   */
  put(url: string, body: string, now: number, source: StatsSnapshot['source']): StatsSnapshot | AdvancedStatsSnapshot | null {
    if (ADVANCED_STATS_URL_RE.test(url)) {
      if (source !== 'page' || this.advancedAllowed === false) return null;
      const adv = parseAdvancedStats(url, body, now);
      if (!adv || (!(adv.mode in this.data.advanced) && Object.keys(this.data.advanced).length >= MAX_MODES)) return null;
      this.data.advanced = { ...this.data.advanced, [adv.mode]: adv };
      this.save();
      if (this.advancedAllowed) this.emit('change');
      return adv;
    }
    const target = normalizeStatsUrl(url);
    const snap = parseProfileStats(url, body, now, source);
    if (!target || !snap) return null;
    if (!(snap.mode in this.data.urls) && Object.keys(this.data.urls).length >= MAX_MODES) return null;
    this.data.urls[snap.mode] = target.url;
    this.data.stats = { ...this.data.stats, [snap.mode]: snap };
    this.save();
    this.emit('change');
    return snap;
  }

  clear(): void {
    this.data = emptyCache();
    this.advancedAllowed = null;
    this.save();
    this.emit('change');
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = `${this.file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.data));
      fs.renameSync(tmp, this.file);
    } catch {
      /* cache only: best effort */
    }
  }
}

/** Example stats with the verified shape (numbers made up), for --check-mod and tests. */
export function sampleStats(now = Date.now()): StatsByMode {
  const figures = (avg: number) => ({
    dartsThrown: 3120, average: avg, first9Average: avg + 4.2, checkouts: 96, checkoutPoints: 3650, less60: 410, plus60: 380,
    plus100: 160, plus140: 52, plus170: 4, total180: 11, score: Math.round(avg * 1040), first9Score: 31500,
    averageUntil170: avg + 1.1, dartsUntil170: 2400, scoreUntil170: 51000, checkoutsHit: 96, checkoutPercent: 31.4, checkoutPointsAverage: 38,
  });
  const cricket = (mpr: number) => ({ dartsThrown: 900, mpr, first9MPR: mpr + 0.3, mark5: 30, mark6: 12, mark7: 4, mark8: 1, mark9: 0, whiteHorse: 0, score: 4100 });
  const legs = { numLegs: 240, numLegsWon: 131, numLegsLast: 30, totalLegs: 240, legsWon: 131, soloGame: 12 };
  return {
    x01: { mode: 'x01', limit: 100, fetchedAt: now, source: 'page', data: { ...legs, average: figures(52.3), averageLast: figures(54.8), best: figures(71.2), bestLast: figures(66.5) } },
    cricket: { mode: 'cricket', limit: 100, fetchedAt: now, source: 'page', data: { ...legs, average: cricket(2.1), averageLast: cricket(2.3), best: cricket(3.4), bestLast: cricket(3.1) } },
  };
}

/** Example Advanced Statistics with the verified shape (numbers made up), for --check-mod and tests. */
export function sampleAdvancedStats(now = Date.now()): AdvancedStatsByMode {
  const double = (hits: number) => ({ hits, darts: hits * 4, percent: 25 });
  return {
    x01: {
      mode: 'x01',
      range: { start: '2026-11-05', end: '2026-12-05', interval: 'daily' },
      fetchedAt: now,
      data: {
        numDarts: 5400, numGames: 70, numLegsPlayed: 180, numLegsWon: 101,
        fun: { playtime: 151200, walkingDistance: 9800 },
        performance: { average: 53.2, averageFirst9: 58.1, averageUntil170: 54.4, checkoutPercent: 32.5 },
        performanceBest: { numDartsBest: 15, bestCheckout: 121, averageBest: 78.3, averageFirst9Best: 91.2, averageUntil170Best: 80.4 },
        highVisits: { less60: 700, plus60: 620, plus100: 260, plus140: 80, plus170: 6, total180: 14 },
        doublePerformance: { d20: double(40), d16: double(31), bull: double(5) },
        gameCounts: { Tournament: 4, Local: 30, 'Match Making': 20, Online: 16 },
      },
    },
  };
}
