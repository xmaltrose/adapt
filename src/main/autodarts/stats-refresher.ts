// Keeps the cached stats fresh for mods, with as little load on Autodarts as possible:
//
// - Only while a running mod uses stats, and only for game modes the Statistics page itself loaded (same URL).
// - Never during a match.
// - After a match: the mode that was played, once 15 minutes have passed since that mode's last update.
// - In the background (for games played elsewhere): each mode at most once per interval (≥ 15 min), or never.
// - Staggered: never two stats requests within STATS_STAGGER_MS. Background refreshes of several modes are spread
//   over the interval.
// - The page counts too: when the user opens a mode on the Statistics page, that mode's timers start over, a pending
//   after-match refresh of it is dropped, and nothing else goes out within STATS_STAGGER_MS.
//
// THE ONE EXCEPTION TO "ADAPT NEVER TOUCHES CREDENTIALS" (design principle 4, docs/GUIDELINES.md):
// the Autodarts API needs the page's sign-in. Adapt borrows the `Authorization` header from the page's own latest
// request to the Autodarts API:
// - it is kept in memory only, never stored, logged, recorded, shown or passed to mods;
// - it is only ever sent to AUTODARTS_API_ORIGIN, with the stats URL the page itself used;
// - only its expiry (`exp`) is read, so an expired sign-in is never sent;
// - it is dropped on sign-out and when Autodarts rejects it.

import { STATS_MIN_REFRESH_MS, STATS_STAGGER_MS } from '../../shared/stats';
import type { Logger } from '../logger';
import type { CdpSniffer } from './cdp-sniffer';
import { AUTODARTS_API_ORIGIN } from './constants';
import type { StatsCache } from './profile-stats';

export type RefreshState = 'off' | 'idle' | 'no-page' | 'in-match' | 'waiting-signin' | 'ok' | 'error';

export interface RefreshStatus {
  state: RefreshState;
  /** Plain-language detail for the UI. */
  detail: string;
  lastAttemptAt: number | null;
  /** When the next stats request may go out, if one is planned. */
  nextAt: number | null;
}

export interface RefresherDeps {
  cache: StatsCache;
  /** One GET with the given headers. Never logs headers. */
  fetch: (url: string, headers: Record<string, string>) => Promise<{ status: number; body: string }>;
  now: () => number;
  /** "Keep them up to date" is on. */
  enabled: () => boolean;
  /** Is a running mod using stats right now? Without one, Adapt sends nothing. */
  wanted: () => boolean;
  /** Is the user playing a match right now? Nothing is refreshed then. */
  inMatch: () => boolean;
  /** Background refresh interval in ms (never below STATS_MIN_REFRESH_MS), or null for "only after matches". */
  intervalMs: () => number | null;
  log: Logger;
  onStatus?: () => void;
}

/** Only the `exp` claim of a JWT (seconds), or null. Nothing else is read from the token. */
export function jwtExpiry(authorization: string): number | null {
  const part = authorization.replace(/^Bearer\s+/i, '').split('.')[1];
  if (!part) return null;
  try {
    const exp = (JSON.parse(Buffer.from(part, 'base64url').toString('utf8')) as { exp?: unknown }).exp;
    return typeof exp === 'number' && Number.isFinite(exp) ? exp : null;
  } catch {
    return null;
  }
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * The stats mode of a match variant ("X01" → "x01", "CountUp" → "countup", "Random Checkout" → "random-checkout",
 * "Bob's 27" → "bobs27"; all six verified 2026-12-05), among the modes whose stats URL is known. Compared without case
 * and punctuation, so no mode names are guessed.
 */
export function statsModeForVariant(variant: string, modes: readonly string[]): string | null {
  const v = norm(variant);
  return (v && modes.find((m) => norm(m) === v)) || null;
}

function isApiUrl(url: unknown): boolean {
  return typeof url === 'string' && (url === AUTODARTS_API_ORIGIN || url.startsWith(`${AUTODARTS_API_ORIGIN}/`));
}

function bearer(headers: unknown): string | null {
  if (!headers || typeof headers !== 'object') return null;
  for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
    if (k.toLowerCase() === 'authorization' && typeof v === 'string' && /^Bearer [A-Za-z0-9._~+/=-]{10,8000}$/.test(v)) return v;
  }
  return null;
}

const clock = (t: number) => new Date(t).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });

export class StatsRefresher {
  private auth: { value: string; exp: number | null } | null = null;
  private readonly lastAttempt = new Map<string, number>();
  /** Modes played in Adapt that wait for their after-match refresh (mode → when the match ended). */
  private readonly afterMatch = new Map<string, number>();
  /** A played variant whose stats mode isn't known yet (the Statistics page never showed it). */
  private unknownVariant: string | null = null;
  private lastRequestAt = 0;
  /** When the page itself last loaded stats (the user opened the Statistics page). */
  private lastPageAt = 0;
  private busy = false;
  private timer: NodeJS.Timeout | null = null;
  status: RefreshStatus = { state: 'idle', detail: '', lastAttemptAt: null, nextAt: null };

  constructor(private readonly d: RefresherDeps) {}

  /** Follow the page's sign-in: the Authorization header of its requests to the Autodarts API. */
  watch(sniffer: CdpSniffer): void {
    const apiRequests = new Set<string>();
    sniffer.on('cdp', (method, params, sessionId) => {
      if (sessionId) return;
      if (method === 'Network.requestWillBeSent') {
        const r = params.request as { url?: string; headers?: unknown } | undefined;
        if (!isApiUrl(r?.url)) return;
        apiRequests.add(String(params.requestId));
        if (apiRequests.size > 500) apiRequests.clear();
        this.take(bearer(r?.headers));
      } else if (method === 'Network.requestWillBeSentExtraInfo' && apiRequests.has(String(params.requestId))) {
        this.take(bearer(params.headers));
      }
    });
  }

  private take(value: string | null): void {
    if (value) this.auth = { value, exp: jwtExpiry(value) };
  }

  /** The user finished (or left) a match of this variant in Adapt: refresh that mode once it may be. */
  matchEnded(variant: string): void {
    const mode = statsModeForVariant(variant, this.d.cache.modes());
    if (mode) {
      this.afterMatch.set(mode, this.d.now());
      this.unknownVariant = null;
    } else {
      this.unknownVariant = variant;
    }
  }

  /**
   * The Statistics page loaded this mode itself (already in the cache). Its background timer starts over by itself
   * (it counts from the last update); here: no after-match refresh is needed anymore, and other modes keep their
   * distance from this request.
   */
  pageLoaded(mode: string, at: number): void {
    const ended = this.afterMatch.get(mode);
    if (ended !== undefined && ended <= at) this.afterMatch.delete(mode);
    this.lastPageAt = Math.max(this.lastPageAt, at);
  }

  /** Sign-out: forget the borrowed sign-in and everything planned. */
  forget(): void {
    this.auth = null;
    this.lastAttempt.clear();
    this.afterMatch.clear();
    this.unknownVariant = null;
    this.lastPageAt = 0;
  }

  start(everyMs = 30_000): void {
    this.timer = setInterval(() => void this.tick(), everyMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private set(state: RefreshState, detail: string, nextAt: number | null = null): void {
    const changed = state !== this.status.state || detail !== this.status.detail || nextAt !== this.status.nextAt;
    this.status = { ...this.status, state, detail, nextAt };
    if (changed) this.d.onStatus?.();
  }

  private last(mode: string): number {
    return Math.max(this.d.cache.lastFetched(mode) ?? 0, this.lastAttempt.get(mode) ?? 0);
  }

  /** What to refresh next and when it may go out. */
  private plan(now: number): { mode: string; at: number; kind: 'after-match' | 'background' } | null {
    const modes = this.d.cache.modes();
    for (const m of this.afterMatch.keys()) if (!modes.includes(m)) this.afterMatch.delete(m);
    const candidates: { mode: string; at: number; kind: 'after-match' | 'background' }[] = [];
    // After a match: that mode, 15 minutes after its last update.
    for (const mode of this.afterMatch.keys()) {
      candidates.push({ mode, at: Math.max(this.last(mode) + STATS_MIN_REFRESH_MS, this.lastRequestAt + STATS_STAGGER_MS, this.lastPageAt + STATS_STAGGER_MS), kind: 'after-match' });
    }
    // In the background: every mode once per interval, spread over the interval.
    const interval = this.d.intervalMs();
    if (interval !== null && modes.length) {
      const every = Math.max(STATS_MIN_REFRESH_MS, interval);
      const gap = Math.max(STATS_STAGGER_MS, every / modes.length);
      for (const mode of modes) {
        if (!this.afterMatch.has(mode)) {
          candidates.push({ mode, at: Math.max(this.last(mode) + every, this.lastRequestAt + gap, this.lastPageAt + STATS_STAGGER_MS), kind: 'background' });
        }
      }
    }
    // Earliest first; after-match wins a tie.
    candidates.sort((a, b) => a.at - b.at || (a.kind === 'after-match' ? -1 : 1));
    return candidates[0] ?? null;
  }

  /** Refresh at most one mode, if one is due. Safe to call often: every limit is enforced here. */
  async tick(): Promise<void> {
    if (this.busy) return;
    if (!this.d.enabled()) return this.set('off', 'Refreshing is off');
    if (!this.d.wanted()) return this.set('idle', 'No mod that uses your stats is running');
    if (this.d.cache.modes().length === 0) return this.set('no-page', 'Open your Statistics page in Autodarts once');
    if (this.d.inMatch()) return this.set('in-match', 'Paused while you play');
    const now = this.d.now();
    const next = this.plan(now);
    const unknown = this.unknownVariant ? ` Open ${this.unknownVariant} on your Statistics page once to have it updated after matches too.` : '';
    if (!next) return this.set('ok', `Updated after your matches.${unknown}`);
    if (next.at > now) {
      const what = next.kind === 'after-match' ? `Your ${next.mode} stats will be updated at ${clock(next.at)}` : `Next background check at ${clock(next.at)}`;
      return this.set(this.status.state === 'error' ? 'error' : 'ok', `${this.status.state === 'error' ? `${this.status.detail} ` : ''}${what}.${unknown}`, next.at);
    }
    const auth = this.auth;
    if (!auth || (auth.exp !== null && auth.exp * 1000 < now + 30_000)) {
      return this.set('waiting-signin', 'Waiting for Autodarts to be used again (the page refreshes your sign-in)');
    }
    const url = this.d.cache.urlFor(next.mode);
    if (!url?.startsWith(`${AUTODARTS_API_ORIGIN}/`)) return;
    this.busy = true;
    this.lastAttempt.set(next.mode, now);
    this.lastRequestAt = now;
    this.afterMatch.delete(next.mode); // one try; the background refresh covers a failure
    this.status.lastAttemptAt = now;
    try {
      const r = await this.d.fetch(url, { Authorization: auth.value, Accept: 'application/json' });
      if (r.status === 200 && this.d.cache.put(url, r.body, this.d.now(), 'refresh')) {
        this.set('ok', `Updated your ${next.mode} stats.${unknown}`);
      } else if (r.status === 401 || r.status === 403) {
        if (this.auth === auth) this.auth = null;
        this.set('waiting-signin', 'Autodarts didn’t accept the sign-in; waiting for the page to refresh it');
      } else {
        this.set('error', `Autodarts answered ${r.status}.`);
        this.d.log.info(`stats refresh for ${next.mode}: HTTP ${r.status}`);
      }
    } catch (err) {
      this.set('error', 'Couldn’t reach Autodarts.');
      this.d.log.info(`stats refresh for ${next.mode} failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.busy = false;
    }
  }
}
