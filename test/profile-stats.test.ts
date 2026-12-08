import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { hasAdvancedStats, normalizeStatsUrl, parseAdvancedStats, parseProfileStats, sampleStats, StatsCache } from '../src/main/autodarts/profile-stats';

const URL_X01 = 'https://api.autodarts.com/us/v0/profile/stats/x01?limit=10';
const body = JSON.stringify(sampleStats(1).x01?.data);
const A = '11111111-2222-3333-4444-555555555555';
const B = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

let tmp: string;
beforeEach(() => (tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adapt-stats-'))));
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('profile stats', () => {
  it('normalizes the stats URL: origin, path and limit only', () => {
    expect(normalizeStatsUrl(URL_X01)).toEqual({ url: URL_X01, mode: 'x01', limit: 10 });
    expect(normalizeStatsUrl('https://api.autodarts.com/us/v0/profile/stats/x01?limit=10&token=abc&x=1')?.url).toBe(URL_X01);
    expect(normalizeStatsUrl('https://api.autodarts.com/us/v0/profile/stats/x01')).toMatchObject({ limit: null });
    expect(normalizeStatsUrl('https://api.autodarts.com/as/v0/matches/x')).toBeNull();
    expect(normalizeStatsUrl('https://evil.example/us/v0/profile/stats/x01')).toBeNull();
  });

  it('keeps only numbers, under Autodarts’ field names', () => {
    const raw = { numLegs: 5, average: { average: 50.5, checkoutPercent: 30, note: 'x', nested: { a: { b: { c: 1 } } } }, name: 'Me', list: [1, 2], bad: Number.NaN };
    const s = parseProfileStats(URL_X01, JSON.stringify(raw), 7, 'page');
    expect(s).toEqual({ mode: 'x01', limit: 10, fetchedAt: 7, source: 'page', data: { numLegs: 5, average: { average: 50.5, checkoutPercent: 30 } } });
    expect(parseProfileStats(URL_X01, '{"name":"Me"}', 7, 'page')).toBeNull();
    expect(parseProfileStats(URL_X01, 'not json', 7, 'page')).toBeNull();
  });

  it('keeps the per-target figures of Random Checkout and Bob’s 27 (verified 2026-12-05)', () => {
    const per = { total: 12, averageDartsThrown: 4.5, checkoutPercent: 41.7 };
    const rc = parseProfileStats('https://api.autodarts.com/us/v0/profile/stats/random-checkout?limit=100',
      JSON.stringify({ numLegs: 3, averagePerTarget: { '1-20': per, '161-180': per }, averageLastPerTarget: { '1-20': per } }), 1, 'page');
    expect(rc?.data).toEqual({ numLegs: 3, averagePerTarget: { '1-20': per, '161-180': per }, averageLastPerTarget: { '1-20': per } });
    const t = { number: 20, hits: 5, dartsThrown: 15, hitRate: 33.3 };
    const b = parseProfileStats('https://api.autodarts.com/us/v0/profile/stats/bobs27?limit=100',
      JSON.stringify({ average: { average: 40, targetStats: { 20: t, 25: t } }, best: { average: 90, targetStats: null } }), 1, 'page');
    expect(b?.data).toEqual({ average: { average: 40, targetStats: { 20: t, 25: t } }, best: { average: 90 } });
  });

  it('caches per account, survives a restart and forgets on sign-out', () => {
    const file = path.join(tmp, 'stats-cache.json');
    const c = new StatsCache(file);
    c.setAccount(A);
    expect(c.put(URL_X01, body, 100, 'page')?.data.numLegs).toBe(240);
    expect(c.urlFor('x01')).toBe(URL_X01);

    const again = new StatsCache(file);
    expect(again.stats.x01?.fetchedAt).toBe(100);
    again.setAccount(A);
    expect(again.modes()).toEqual(['x01']);
    again.setAccount(B); // someone else signed in
    expect(again.modes()).toEqual([]);

    again.put(URL_X01, body, 200, 'page');
    again.clear();
    expect(new StatsCache(file).modes()).toEqual([]);
  });

  it('adopts stats that arrived before the account was known', () => {
    const c = new StatsCache(path.join(tmp, 'c.json'));
    c.put(URL_X01, body, 1, 'page');
    c.setAccount(A);
    expect(c.modes()).toEqual(['x01']);
  });

  describe('Advanced Statistics (Plus)', () => {
    const ADV = 'https://api.autodarts.com/us/v0/profile/stats/x01/advanced?start=2026-11-05&end=2026-12-05&interval=daily';
    // The verified shape (2026-12-05), numbers made up; lists stand in for bestGames, graphs, etc.
    const advBody = JSON.stringify({
      numDarts: 5400, numGames: 70, numLegsPlayed: 180, numLegsWon: 101,
      fun: { playtime: 151200, walkingDistance: 9800 },
      performance: { average: 53.2, averageFirst9: 58.1, averageUntil170: 54.4, checkoutPercent: 32.5 },
      doublePerformance: { d20: { hits: 40, darts: 160, percent: 25 }, bull: { hits: 5, darts: 20, percent: 25 } },
      gameCounts: { Tournament: 4, Local: 30, 'Match Making': 20, Online: 16 },
      bestGames: [{ id: 'm1', opponent: 'Someone', average: 80 }],
      graphs: [{ date: '2026-12-01', average: 50 }],
      dartsPerLeg: [{ darts: 15, count: 2 }],
      checkouts: { less60: [12, 20], plus100: [121] },
    });
    const perms = (on: boolean) => JSON.stringify({ 'autodarts-play': { 'feature-advanced-statistics': on, 'plus-member': on }, 'autodarts-web': {} });

    it('keeps the summary figures and per-double performance, drops game lists and graphs', () => {
      const a = parseAdvancedStats(ADV, advBody, 9);
      expect(a).toMatchObject({ mode: 'x01', range: { start: '2026-11-05', end: '2026-12-05', interval: 'daily' }, fetchedAt: 9 });
      expect(a?.data).toMatchObject({ numDarts: 5400, performance: { average: 53.2 }, doublePerformance: { d20: { hits: 40 } }, gameCounts: { 'Match Making': 20 } });
      for (const k of ['bestGames', 'graphs', 'dartsPerLeg', 'checkouts']) expect(a?.data).not.toHaveProperty(k);
      expect(JSON.stringify(a)).not.toContain('Someone');
      expect(parseAdvancedStats(URL_X01, advBody, 9)).toBeNull();
      expect(parseProfileStats(ADV, advBody, 9, 'page')).toBeNull(); // never mistaken for a mode
    });

    it('reads only the Advanced Statistics flag from the permissions', () => {
      expect(hasAdvancedStats(perms(true))).toBe(true);
      expect(hasAdvancedStats(perms(false))).toBe(false);
      expect(hasAdvancedStats(JSON.stringify({ 'autodarts-play': { 'plus-member': true } }))).toBe(false);
      expect(hasAdvancedStats('{}')).toBeNull();
      expect(hasAdvancedStats('nope')).toBeNull();
    });

    it('shows them to mods only while the account has them, and deletes them when it doesn’t', () => {
      const file = path.join(tmp, 'c.json');
      const c = new StatsCache(file);
      c.setAccount(A);
      expect(c.put(ADV, advBody, 1, 'page')).not.toBeNull();
      expect(c.forMods.advanced).toEqual({}); // not confirmed in this session yet
      c.setAdvancedAllowed(true);
      expect(c.forMods.advanced.x01?.data).toMatchObject({ numDarts: 5400 });
      expect(c.modes()).toEqual([]); // not a stats mode: never refreshed
      // Restart: kept on disk, hidden until the permissions confirm again.
      const again = new StatsCache(file);
      again.setAccount(A);
      expect(again.forMods.advanced).toEqual({});
      again.setAdvancedAllowed(true);
      expect(again.forMods.advanced.x01).toBeDefined();
      // Plus ended: deleted, and new ones are refused.
      again.setAdvancedAllowed(false);
      expect(again.forMods.advanced).toEqual({});
      expect(again.put(ADV, advBody, 2, 'page')).toBeNull();
      expect(JSON.parse(fs.readFileSync(file, 'utf8')).advanced).toEqual({});
    });

    it('never takes them from a refresh, and forgets them with the account', () => {
      const c = new StatsCache(path.join(tmp, 'c.json'));
      c.setAccount(A);
      c.setAdvancedAllowed(true);
      expect(c.put(ADV, advBody, 1, 'refresh')).toBeNull();
      c.put(ADV, advBody, 1, 'page');
      c.setAccount(B);
      c.setAdvancedAllowed(true);
      expect(c.forMods.advanced).toEqual({});
    });
  });
});

