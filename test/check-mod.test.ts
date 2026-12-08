import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkMod, unusedPermissions } from '../src/main/mods/check-mod';

let tmp: string;
let workerScript: string;
const recording = path.join(__dirname, 'fixtures/session-x01.jsonl');

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adapt-checkmod-'));
  workerScript = path.join(tmp, 'mod-worker.js');
  await build({ entryPoints: [path.join(__dirname, '../src/main/mods/mod-worker.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: workerScript, logLevel: 'silent' });
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('check-mod', () => {
  it('passes the starter template, exercises it with a real match and calls page methods', async () => {
    const r = await checkMod(path.join(__dirname, '../templates/my-mod'), { workerScript, recording, calls: ['getLook'] });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]); // it uses every permission it asks for, and nothing hints at forbidden things
    expect(r.ok).toBe(true);
    expect(r.runtime?.subscriptions).toEqual(['turn_complete']);
    expect(r.runtime?.calls[0]).toMatchObject({ method: 'getLook', ok: true });
    expect(r.info).toContain('action "Test celebration" ran');
    expect(r.runtime?.statusText).toBe('180! Test'); // the action ran last; the recording's 180 came before it
    expect(r.runtime?.logs.some((l) => /^180! (?!Test).+/.test(l.message))).toBe(true); // the recording has a 180
    expect(r.runtime?.displaySends).toBeGreaterThan(1);
  }, 30000);

  it('warns about permissions the code never uses', () => {
    const files = (main: string) => [{ rel: 'main.js', code: main }, { rel: 'pages/config.js', code: "ctx.storage.get('x')" }];
    const m = (permissions: string[], displays: unknown[] = []) => ({ permissions, displays });
    expect(unusedPermissions(m(['events', 'storage', 'stats']), files("ctx.on('throw', f); ctx.storage.set('a', 1); ctx.stats.get('x01')"))).toEqual([]);
    const w = unusedPermissions(m(['events', 'storage', 'stats', 'wled', 'display', 'network', 'raw_frames']), files('module.exports = { init() {} }'));
    expect(w).toHaveLength(7);
    expect(w.join('\n')).toMatch(/"storage" looks unused/); // pages can't use ctx: storage there doesn't count
    expect(w.join('\n')).toMatch(/"network" has no API yet/);
    expect(w.join('\n')).toMatch(/no "displays" in the manifest/);
    // A display listening to game events uses "events"; a renamed ctx still counts.
    expect(unusedPermissions(m(['events', 'display'], [{}]), [{ rel: 'displays/x.js', code: "adapt.on('turn_complete', f)" }])).toEqual([]);
    expect(unusedPermissions(m(['storage']), [{ rel: 'main.js', code: 'init(c) { c.storage.keys() }' }])).toEqual([]);
    // Camera images need "camera", not "events".
    const cam = [{ rel: 'displays/x.js', code: "adapt.on('board_image', f)" }];
    expect(unusedPermissions(m(['camera', 'display'], [{}]), cam)).toEqual([]);
    expect(unusedPermissions(m(['events', 'camera', 'display'], [{}]), cam)).toEqual([expect.stringMatching(/"events" looks unused/)]);
  });

  it.each(['wled-controller', 'stream-scoreboard'])('passes the bundled %s', async (id) => {
    const r = await checkMod(path.join(__dirname, '../resources/mods', id), { workerScript, recording });
    expect(r.errors).toEqual([]);
    expect(r.warnings.filter((w) => w.startsWith('guidelines:'))).toEqual([]);
    expect(r.warnings.filter((w) => w.startsWith('permission'))).toEqual([]);
  }, 30000);

  it('checks the guidelines: Autodarts servers and saving game data fail, Plus feature words warn', async () => {
    const dir = path.join(tmp, 'statsmod');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id: 'statsmod', name: 'Dart Stats', version: '1.0.0', sdkVersion: 1, description: 'Keeps your match history.', permissions: ['events', 'storage'] }));
    fs.writeFileSync(
      path.join(dir, 'main.js'),
      `const API = 'https://api.autodarts.io/as/v0';
       module.exports = { init(ctx) { ctx.storage.set('seen', true); ctx.on('throw', (t) => { const h = ctx.storage.get('h') ?? []; h.push(t.segment); ctx.storage.set('h', h); }); } };`,
    );
    const r = await checkMod(dir, { workerScript, recording });
    expect(r.ok).toBe(false);
    const errors = r.errors.join('\n');
    expect(errors).toMatch(/guidelines: Contains Autodarts server addresses.*main\.js/);
    expect(errors).toMatch(/guidelines: Saved data to ctx\.storage while a match was played/);
    expect(r.warnings.join('\n')).toMatch(/guidelines: Mentions statistics.*manifest/);
  }, 30000);

  it('runs stats mods against example stats', async () => {
    const dir = path.join(tmp, 'mystats');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id: 'mystats', name: 'My stats', version: '1.0.0', sdkVersion: 1, description: 'Shows your Autodarts statistics.', permissions: ['stats'] }));
    fs.writeFileSync(path.join(dir, 'main.js'), `module.exports = { init(ctx) { const s = ctx.stats.get('x01'); ctx.status.set('Average ' + s.data.average.average); } };`);
    const r = await checkMod(dir, { workerScript, recording });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.runtime?.statusText).toBe('Average 52.3');
  }, 30000);

  it('does not count settings saved by init() as game data', async () => {
    const dir = path.join(tmp, 'settingsmod');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id: 'settingsmod', name: 'Lights', version: '1.0.0', sdkVersion: 1, permissions: ['events', 'storage'] }));
    fs.writeFileSync(path.join(dir, 'main.js'), `module.exports = { init(ctx) { ctx.storage.set('config', { color: 'red' }); ctx.on('throw', () => {}); } };`);
    const r = await checkMod(dir, { workerScript, recording });
    expect(r.ok).toBe(true);
    expect(r.warnings.filter((w) => w.startsWith('guidelines:'))).toEqual([]);
  }, 30000);

  it('reports blocked markup, runtime errors and missing page methods', async () => {
    const dir = path.join(tmp, 'badmod');
    fs.mkdirSync(path.join(dir, 'pages'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id: 'badmod', name: 'Bad', version: '1.0.0', sdkVersion: 1, permissions: ['events'], pages: [{ id: 'config', entry: 'pages/config.html', title: 'Config' }] }));
    fs.writeFileSync(path.join(dir, 'main.js'), `module.exports = { init(ctx) { ctx.on('throw', (t) => { if (t.multiplier === 3) throw new Error('triples break me'); }); } };`);
    fs.writeFileSync(path.join(dir, 'pages/config.html'), `<script src="https://cdn.example.com/x.js"></script><button onclick="go()">x</button><script>alert(1)</script><script src="config.js"></script>`);
    fs.writeFileSync(path.join(dir, 'pages/config.js'), `document.body.innerHTML = name;`);
    const r = await checkMod(dir, { workerScript, recording, calls: ['getConfig'] });
    expect(r.ok).toBe(false);
    const all = r.errors.join('\n');
    expect(all).toMatch(/remote script/);
    expect(all).toMatch(/inline <script>/);
    expect(all).toMatch(/inline event handlers/);
    expect(all).toMatch(/triples break me/);
    expect(all).toMatch(/page method "getConfig" failed/);
    expect(r.warnings.join('\n')).toMatch(/innerHTML/);
  }, 30000);

  it('rejects an invalid manifest and syntax errors without running anything', async () => {
    const dir = path.join(tmp, 'broken');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id: 'broken', name: 'Broken', version: '1.0.0', sdkVersion: 1, permissions: ['events'] }));
    fs.writeFileSync(path.join(dir, 'main.js'), 'module.exports = { init(ctx) { ctx.on( };');
    const r = await checkMod(dir, { workerScript, recording });
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toMatch(/^main\.js:/);
    expect(r.runtime).toBeNull();
    const wrongId = await checkMod(path.join(__dirname, '../templates/my-mod'), { workerScript, recording: null });
    expect(wrongId.ok).toBe(true); // folder "my-mod" matches its id
  }, 30000);
});
