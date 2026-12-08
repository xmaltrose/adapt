// Integration tests for mod isolation: real worker threads running deliberately broken mods.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdaptEventEnvelope } from '../src/shared/events';
import { ModHostCore } from '../src/main/mods/mod-host-core';
import type { HostToMain, ModStartSpec } from '../src/main/mods/protocol';
import type { ModPermission } from '../src/shared/mods';
import { sampleAdvancedStats, sampleStats } from '../src/main/autodarts/profile-stats';

let dir: string;
let workerScript: string;

const MODS: Record<string, string> = {
  good: `
    let count = 0;
    module.exports = {
      init(ctx) {
        ctx.on('throw', (t) => { count++; ctx.storage.set('count', count); ctx.log.info('throw ' + t.segment); });
        ctx.onSettingsChange((s) => ctx.log.info('settings ' + s.color));
        console.log('hello from console');
      },
      destroy() { /* fine */ },
    };`,
  thrower: `module.exports = { init(ctx) { ctx.on('throw', () => { throw new Error('boom'); }); } };`,
  looper: `module.exports = { init(ctx) { ctx.on('throw', () => { for (;;) {} }); } };`,
  hog: `module.exports = { init(ctx) { ctx.on('throw', () => { const a = []; for (;;) a.push(new Array(1e6).fill(1)); }); } };`,
  badinit: `module.exports = { init() { throw new Error('nope'); } };`,
  noinit: `module.exports = {};`,
  sneaky: `module.exports = { init(ctx) { ctx.on('raw_ws_frame', () => {}); } };`,
  asyncfail: `module.exports = { init(ctx) { ctx.on('throw', async () => { throw new Error('async boom'); }); } };`,
  statsmod: `module.exports = { init(ctx) {
    ctx.log.info('avg ' + ctx.stats.get().data.average.average);
    ctx.stats.onChange((s) => ctx.log.info('changed ' + s.x01.data.numLegs));
    try { ctx.stats.get().data.numLegs = 1; } catch (e) { /* strict mode */ }
    ctx.log.info('still ' + ctx.stats.get().data.numLegs);
    const adv = ctx.stats.advanced();
    ctx.log.info('advanced ' + (adv ? adv.data.performance.average : 'none'));
    ctx.stats.onChange(() => ctx.log.info('advanced now ' + (ctx.stats.advanced() ? 'yes' : 'none')));
    ctx.on('throw', () => {});
  } };`,
  nostats: `module.exports = { init(ctx) { try { ctx.stats.get(); } catch (e) { ctx.log.info(e.message); } ctx.on('throw', () => {}); } };`,
  slowdestroy: `module.exports = { init(ctx) { ctx.on('throw', () => {}); }, destroy() { return new Promise(() => {}); } };`,
};

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adapt-host-'));
  workerScript = path.join(dir, 'mod-worker.js');
  await build({ entryPoints: [path.join(__dirname, '../src/main/mods/mod-worker.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: workerScript, logLevel: 'silent' });
  for (const [id, code] of Object.entries(MODS)) {
    fs.mkdirSync(path.join(dir, 'mods', id), { recursive: true });
    fs.writeFileSync(path.join(dir, 'mods', id, 'main.js'), code);
  }
});
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

function spec(id: string, permissions: ModPermission[] = ['events', 'storage']): ModStartSpec {
  return { id, dir: path.join(dir, 'mods', id), mainPath: path.join(dir, 'mods', id, 'main.js'), permissions, settings: { color: 'red' }, storageFile: path.join(dir, 'storage', `${id}.json`) };
}

const throwEnv = (seq: number): AdaptEventEnvelope => ({
  apiVersion: 1,
  seq,
  t: Date.now(),
  name: 'throw',
  data: { matchId: 'm', segment: 'T20', number: 20, multiplier: 3, bed: 'Triple', score: 60, dartNumber: 1, turnTotal: 60, isBull: false, isMiss: false },
});

function harness(opts = {}) {
  const msgs: HostToMain[] = [];
  const host = new ModHostCore((m) => msgs.push(m), workerScript, {}, { heartbeatMs: 100, unresponsiveMs: 600, destroyTimeoutMs: 300, memoryLimitMb: 32, ...opts });
  const until = async (pred: () => boolean, ms = 5000) => {
    const start = Date.now();
    while (!pred()) {
      if (Date.now() - start > ms) throw new Error('timeout');
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  const status = (id: string) => msgs.filter((m): m is Extract<HostToMain, { type: 'status' }> => m.type === 'status' && m.id === id).at(-1);
  const logs = (id: string) => msgs.filter((m): m is Extract<HostToMain, { type: 'log' }> => m.type === 'log' && m.id === id).map((m) => m.message);
  const startAndWait = async (s: ModStartSpec) => {
    host.handle({ type: 'start', mod: s });
    await until(() => status(s.id) !== undefined);
    await until(() => msgs.some((m) => m.type === 'subscriptions' && m.id === s.id) || status(s.id)?.status === 'error');
  };
  return { host, msgs, until, status, logs, startAndWait };
}

describe('mod host isolation', () => {
  it('gives mods with the "stats" permission read-only stats and their updates, and nobody else', async () => {
    const h = harness();
    const all = { modes: sampleStats(), advanced: sampleAdvancedStats() };
    await h.startAndWait({ ...spec('statsmod', ['events', 'stats']), stats: all });
    await h.startAndWait({ ...spec('nostats', ['events']), stats: all });
    await h.until(() => h.logs('statsmod').includes('avg 52.3') && h.logs('statsmod').includes('still 240') && h.logs('statsmod').includes('advanced 53.2'));
    const next = sampleStats();
    // Plus ended: Advanced Statistics disappear for the mod.
    h.host.handle({ type: 'stats', stats: { modes: { x01: { ...next.x01!, data: { ...next.x01!.data, numLegs: 241 } } }, advanced: {} } });
    await h.until(() => h.logs('statsmod').includes('changed 241') && h.logs('statsmod').includes('advanced now none'));
    await h.until(() => h.logs('nostats').some((l) => /Permission "stats" is not declared/.test(l)));
    await h.host.shutdown();
  });

  it('runs a well-behaved mod: events, logs, console, settings, storage', async () => {
    const h = harness();
    await h.startAndWait(spec('good'));
    expect(h.status('good')?.status).toBe('running');
    h.host.handle({ type: 'event', env: throwEnv(1), targets: ['good'] });
    h.host.handle({ type: 'settings', id: 'good', settings: { color: 'blue' } });
    await h.until(() => h.logs('good').includes('throw T20') && h.logs('good').includes('settings blue') && h.logs('good').includes('hello from console'));
    h.host.handle({ type: 'stop', id: 'good', reason: 'disabled' });
    await h.until(() => h.status('good')?.status === 'stopped');
    expect(JSON.parse(fs.readFileSync(spec('good').storageFile, 'utf8'))).toEqual({ count: 1 });
    await h.host.shutdown();
  });

  it('stops a mod after 5 consecutive errors', async () => {
    const h = harness();
    await h.startAndWait(spec('thrower'));
    for (let i = 0; i < 5; i++) h.host.handle({ type: 'event', env: throwEnv(i), targets: ['thrower'] });
    await h.until(() => h.status('thrower')?.status === 'error');
    expect(h.status('thrower')?.detail).toMatch(/5 errors in a row.*boom/);
    await h.host.shutdown();
  });

  it('counts async rejections as errors too', async () => {
    const h = harness();
    await h.startAndWait(spec('asyncfail'));
    for (let i = 0; i < 5; i++) h.host.handle({ type: 'event', env: throwEnv(i), targets: ['asyncfail'] });
    await h.until(() => h.status('asyncfail')?.status === 'error');
    await h.host.shutdown();
  });

  it('terminates a mod stuck in an infinite loop, while others keep working', async () => {
    const h = harness();
    await h.startAndWait(spec('looper'));
    await h.startAndWait(spec('good'));
    h.host.handle({ type: 'event', env: throwEnv(1), targets: ['looper'] });
    await h.until(() => h.status('looper')?.status === 'error');
    expect(h.status('looper')?.detail).toMatch(/stopped responding/);
    h.host.handle({ type: 'event', env: throwEnv(2), targets: ['good'] });
    await h.until(() => h.logs('good').includes('throw T20'));
    expect(h.status('good')?.status).toBe('running');
    await h.host.shutdown();
  });

  it('kills a mod that exceeds its memory limit', async () => {
    const h = harness({ unresponsiveMs: 20000 });
    await h.startAndWait(spec('hog'));
    h.host.handle({ type: 'event', env: throwEnv(1), targets: ['hog'] });
    await h.until(() => h.status('hog')?.status === 'error', 20000);
    expect(h.status('hog')?.detail).toMatch(/memory|crashed|exited/);
    await h.host.shutdown();
  }, 30000);

  it('reports init failures and missing init()', async () => {
    const h = harness();
    await h.startAndWait(spec('badinit'));
    await h.startAndWait(spec('noinit'));
    expect(h.status('badinit')?.detail).toMatch(/init failed: .*nope/);
    expect(h.status('noinit')?.detail).toMatch(/must export init/);
    await h.host.shutdown();
  });

  it('enforces declared permissions', async () => {
    const h = harness();
    await h.startAndWait(spec('sneaky', ['events']));
    expect(h.status('sneaky')?.status).toBe('error');
    expect(h.status('sneaky')?.detail).toMatch(/Permission "raw_frames" is not declared/);
    await h.host.shutdown();
  });

  it('forces termination when destroy() never resolves', async () => {
    const h = harness();
    await h.startAndWait(spec('slowdestroy'));
    h.host.handle({ type: 'stop', id: 'slowdestroy', reason: 'paused' });
    await h.until(() => h.status('slowdestroy')?.status === 'stopped', 3000);
    await h.host.shutdown();
  });

  it('only delivers events a mod subscribed to and is targeted for', async () => {
    const h = harness();
    await h.startAndWait(spec('good'));
    h.host.handle({ type: 'event', env: throwEnv(1), targets: [] });
    h.host.handle({ type: 'event', env: { ...throwEnv(2), name: 'takeout', data: { phase: 'started' } }, targets: ['good'] });
    await new Promise((r) => setTimeout(r, 200));
    expect(h.logs('good').filter((l) => l.startsWith('throw'))).toHaveLength(0);
    await h.host.shutdown();
  });
});
