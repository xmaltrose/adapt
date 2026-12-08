import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CdpSniffer } from '../src/main/autodarts/cdp-sniffer';
import { sampleStats, StatsCache } from '../src/main/autodarts/profile-stats';
import { jwtExpiry, statsModeForVariant, StatsRefresher } from '../src/main/autodarts/stats-refresher';
import type { Logger } from '../src/main/logger';

const MIN = 60_000;
const api = (mode: string) => `https://api.autodarts.com/us/v0/profile/stats/${mode}?limit=100`;
const body = JSON.stringify(sampleStats(1).x01?.data);
const jwt = (exp: number) => `Bearer h.${Buffer.from(JSON.stringify({ exp, sub: 'x' })).toString('base64url')}.sig`;
const log = { info: () => undefined, warn: () => undefined, error: () => undefined, debug: () => undefined, child: () => log } as unknown as Logger;
const T0 = 1_000_000_000_000;

let tmp: string;
beforeEach(() => (tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adapt-refresh-'))));
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

let n = 0;
function setup(o: { intervalMin?: number | null; status?: number; modes?: string[] } = {}) {
  let now = T0;
  const env = { enabled: true, wanted: true, inMatch: false, intervalMin: o.intervalMin === undefined ? 60 : o.intervalMin };
  const cache = new StatsCache(path.join(tmp, `cache-${++n}.json`));
  for (const m of o.modes ?? ['x01']) cache.put(api(m), body, now, 'page');
  const calls: { at: number; url: string; headers: Record<string, string> }[] = [];
  const sniffer = new EventEmitter();
  const r = new StatsRefresher({
    cache,
    fetch: async (url, headers) => {
      calls.push({ at: now, url, headers });
      return { status: o.status ?? 200, body };
    },
    now: () => now,
    enabled: () => env.enabled,
    wanted: () => env.wanted,
    inMatch: () => env.inMatch,
    intervalMs: () => (env.intervalMin === null ? null : env.intervalMin * MIN),
    log,
  });
  r.watch(sniffer as unknown as CdpSniffer);
  /** The page sends a request to the Autodarts API with its sign-in. */
  const pageRequest = (url: string, auth: string, id = String(Math.random())) =>
    sniffer.emit('cdp', 'Network.requestWillBeSent', { requestId: id, request: { url, method: 'GET', headers: { Authorization: auth } } }, '');
  const signIn = () => pageRequest('https://api.autodarts.com/user/v1/profile', jwt(T0 / 1000 + 24 * 3600));
  /** Advance time minute by minute, ticking like the app does. */
  const run = async (minutes: number) => {
    for (let i = 0; i < minutes; i++) {
      now += MIN;
      await r.tick();
    }
  };
  /** The user opens this mode on the Statistics page (what the app does when the page loads it). */
  const page = (mode: string) => {
    cache.put(api(mode), body, now, 'page');
    r.pageLoaded(mode, now);
  };
  const at = () => calls.map((c) => (c.at - T0) / MIN);
  return { r, cache, calls, env, pageRequest, signIn, run, page, at, mode: (c: { url: string }) => /stats\/([^?]+)/.exec(c.url)?.[1] };
}

describe('stats refresher', () => {
  it('reads only the expiry of a sign-in', () => {
    expect(jwtExpiry(jwt(123))).toBe(123);
    expect(jwtExpiry('Bearer nonsense')).toBeNull();
  });

  it('maps match variants to known stats modes without guessing names', () => {
    expect(statsModeForVariant('X01', ['x01', 'cricket'])).toBe('x01');
    // Stats modes and match variants exactly as Autodarts sends them (both verified 2026-12-05).
    const modes = ['x01', 'cricket', 'countup', 'random-checkout', 'killer', 'bobs27'];
    const variants = ['X01', 'Cricket', 'CountUp', 'Random Checkout', 'Killer', "Bob's 27"];
    expect(variants.map((v) => statsModeForVariant(v, modes))).toEqual(modes);
    expect(statsModeForVariant('Shanghai', modes)).toBeNull();
    expect(statsModeForVariant('Cricket', ['x01'])).toBeNull();
  });

  it('refreshes the played mode after a match, once 15 minutes passed since its last update, and nothing else', async () => {
    const t = setup({ intervalMin: null, modes: ['x01', 'cricket'] });
    t.signIn();
    t.env.inMatch = true;
    await t.run(5);
    t.env.inMatch = false;
    t.r.matchEnded('Cricket'); // 5 min after the page loaded the stats
    await t.run(9);
    expect(t.calls).toHaveLength(0);
    await t.run(1); // 15 min after the last update
    expect(t.calls.map(t.mode)).toEqual(['cricket']);
    expect(t.calls[0]?.at).toBe(T0 + 15 * MIN);
    expect(t.cache.stats.cricket?.source).toBe('refresh');
    await t.run(300); // only after matches: no background checks
    expect(t.calls).toHaveLength(1);
  });

  it('refreshes right after a match when the last update is older than 15 minutes', async () => {
    const t = setup({ intervalMin: null });
    t.signIn();
    await t.run(40);
    t.r.matchEnded('X01');
    await t.r.tick();
    expect(t.calls.map((c) => c.at)).toEqual([T0 + 40 * MIN]);
    expect(t.calls[0]?.headers).toEqual({ Authorization: jwt(T0 / 1000 + 24 * 3600), Accept: 'application/json' });
  });

  it('skips the after-match refresh when the user opened that mode’s stats after the match', async () => {
    const t = setup({ intervalMin: null });
    t.signIn();
    await t.run(5);
    t.r.matchEnded('X01');
    await t.run(3);
    t.page('x01');
    await t.run(120);
    expect(t.calls).toHaveLength(0);
  });

  it('keeps it when the page loaded the stats before the match ended, and counts from that load', async () => {
    const t = setup({ intervalMin: null });
    t.signIn();
    await t.run(3);
    t.page('x01');
    await t.run(2);
    t.r.matchEnded('X01');
    await t.run(60);
    expect(t.at()).toEqual([18]);
  });

  it('starts a mode’s background timer over when the page loads it, and keeps other modes 2 minutes away', async () => {
    const t = setup({ intervalMin: 15, modes: ['x01', 'cricket'] });
    t.signIn();
    await t.run(14);
    t.page('x01');
    await t.run(16);
    expect(t.calls.map(t.mode)).toEqual(['cricket', 'x01']);
    expect(t.at()).toEqual([16, 29]); // cricket: 2 min after the page; x01: 15 min after the page
  });

  it('never refreshes during a match', async () => {
    const t = setup({ intervalMin: 15 });
    t.signIn();
    t.env.inMatch = true;
    await t.run(120);
    expect(t.calls).toHaveLength(0);
    expect(t.r.status.state).toBe('in-match');
  });

  it('staggers background refreshes over the interval, never two within 2 minutes', async () => {
    const t = setup({ intervalMin: 60, modes: ['x01', 'cricket', 'count-up'] });
    t.signIn();
    await t.run(180);
    const at = t.calls.map((c) => (c.at - T0) / MIN);
    expect(at.slice(0, 3)).toEqual([60, 80, 100]); // all due at 60 min, spread 60/3 = 20 min apart
    expect(new Set(t.calls.slice(0, 3).map(t.mode))).toEqual(new Set(['x01', 'cricket', 'count-up']));
    for (let i = 1; i < at.length; i++) expect((at[i] ?? 0) - (at[i - 1] ?? 0)).toBeGreaterThanOrEqual(20);
  });

  it('keeps 2 minutes between an after-match refresh and anything else', async () => {
    const t = setup({ intervalMin: null, modes: ['x01', 'cricket'] });
    t.signIn();
    await t.run(30);
    t.r.matchEnded('X01');
    t.r.matchEnded('Cricket');
    await t.run(5);
    expect(t.calls.map((c) => (c.at - T0) / MIN)).toEqual([31, 33]);
  });

  it('never goes below 15 minutes in the background, even if asked to', async () => {
    const t = setup({ intervalMin: 1 });
    t.signIn();
    await t.run(14);
    expect(t.calls).toHaveLength(0);
    await t.run(1);
    expect(t.calls).toHaveLength(1);
  });

  it('sends nothing when off, when no mod needs stats, or before the page loaded any stats', async () => {
    for (const key of ['enabled', 'wanted'] as const) {
      const t = setup({ intervalMin: 15 });
      t.signIn();
      t.env[key] = false;
      t.r.matchEnded('X01');
      await t.run(120);
      expect(t.calls).toHaveLength(0);
    }
    const t = setup({ modes: [] });
    t.signIn();
    t.r.matchEnded('X01');
    await t.run(120);
    expect(t.calls).toHaveLength(0);
    expect(t.r.status.state).toBe('no-page');
  });

  it('remembers a played mode the Statistics page never showed, without guessing its URL', async () => {
    const t = setup({ intervalMin: null });
    t.signIn();
    t.r.matchEnded('Cricket');
    await t.run(60);
    expect(t.calls).toHaveLength(0);
    expect(t.r.status.detail).toMatch(/Open Cricket on your Statistics page once/);
  });

  it('only borrows sign-ins sent to the Autodarts API, never sends expired ones, and drops rejected ones', async () => {
    const t = setup({ status: 401, intervalMin: 15 });
    await t.run(20);
    t.pageRequest('https://example.com/api', jwt(T0 / 1000 + 3600));
    t.pageRequest('https://api.autodarts.com.evil.example/x', jwt(T0 / 1000 + 3600));
    await t.run(1);
    expect(t.calls).toHaveLength(0);
    expect(t.r.status.state).toBe('waiting-signin');

    t.pageRequest('https://api.autodarts.com/x', jwt(T0 / 1000 - 10)); // expired
    await t.run(1);
    expect(t.calls).toHaveLength(0);

    t.signIn();
    await t.run(1);
    expect(t.calls).toHaveLength(1); // rejected → dropped
    await t.run(60);
    expect(t.calls).toHaveLength(1);
    expect(t.r.status.state).toBe('waiting-signin');
  });

  it('forgets the sign-in and planned refreshes on sign-out', async () => {
    const t = setup({ intervalMin: 15 });
    t.signIn();
    t.r.matchEnded('X01');
    t.r.forget();
    await t.run(60);
    expect(t.calls).toHaveLength(0);
  });
});
