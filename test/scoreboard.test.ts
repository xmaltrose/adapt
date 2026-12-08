import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { validateManifest } from '../src/main/mods/manifest';
import { ModHostCore } from '../src/main/mods/mod-host-core';
import type { HostToMain } from '../src/main/mods/protocol';

const modDir = path.join(__dirname, '../resources/mods/stream-scoreboard');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const S = require('../resources/mods/stream-scoreboard/displays/render.js') as any;

describe('stream-scoreboard style model', () => {
  it('has a valid manifest', () => {
    const raw = JSON.parse(fs.readFileSync(path.join(modDir, 'manifest.json'), 'utf8')) as unknown;
    const r = validateManifest(raw, 'stream-scoreboard', (rel) => fs.existsSync(path.join(modDir, rel)));
    expect(r.ok, JSON.stringify(r)).toBe(true);
  });

  it('falls back to defaults and clamps untrusted input', () => {
    expect(S.normalizeStyle(null)).toEqual(S.DEFAULT_STYLE);
    const s = S.normalizeStyle({
      colors: { accent: 'red', panel: '#ABCDEF', panelOpacity: 400 },
      shape: { radius: -3, scale: 9999 },
      active: { indicator: 'laser' },
      font: { family: 'Comic Sans' },
      event: { enabled: true, title: 'x'.repeat(500), position: 'left' },
      extra: { evil: true },
    });
    expect(s.colors.accent).toBe(S.DEFAULT_STYLE.colors.accent);
    expect(s.colors.panel).toBe('#abcdef');
    expect(s.colors.panelOpacity).toBe(100);
    expect(s.shape.radius).toBe(0);
    expect(s.shape.scale).toBe(300);
    expect(s.active.indicator).toBe('none');
    expect(s.starter).toEqual({ show: true, shape: 'dot' });
    expect(s.font.family).toBe('system');
    expect(s.event.title).toHaveLength(80);
    expect(s.event.position).toBe('top');
    expect(s.extra).toBeUndefined();
  });

  it('applies themes without touching layout choices', () => {
    const custom = S.normalizeStyle({ show: { averages: false }, event: { enabled: true, title: 'Night 7' }, shape: { scale: 150 } });
    const b = S.applyTheme(custom, 'broadcast');
    expect(b.theme).toBe('broadcast');
    expect(b.colors.accent).toBe('#e10600');
    expect(b.font).toEqual({ family: 'condensed', uppercase: true });
    expect(b.show.averages).toBe(false);
    expect(b.event.title).toBe('Night 7');
    expect(b.shape.scale).toBe(150);
  });

  it('validates event bar colours, alignment and all text sizes', () => {
    const s = S.normalizeStyle({
      event: { style: 'custom', bg: '#112233', bgOpacity: 70, titleColor: 'nope', align: 'center', titleSize: 500, subtitleSize: 2 },
      sizes: { name: 30, remaining: 1000, stats: 'big', nameWeight: 333 },
    });
    expect(s.event).toMatchObject({ style: 'custom', bg: '#112233', bgOpacity: 70, titleColor: S.DEFAULT_STYLE.event.titleColor, align: 'center', titleSize: 72, subtitleSize: 8 });
    expect(s.sizes).toEqual({ ...S.DEFAULT_STYLE.sizes, name: 30, remaining: 120 });
    expect(S.normalizeStyle({ event: { style: 'rainbow' } }).event.style).toBe('panel');
  });

  it('overrides your own name and hides opponents on request', () => {
    const st = { players: [{ name: 'Me', isSelf: true }, { name: 'Phil' }, { name: 'Bob' }] };
    const hidden = S.normalizeStyle({ names: { selfName: ' The Power ', hideOpponents: true } });
    expect([0, 1, 2].map((i) => S.displayName(hidden, st, i))).toEqual(['The Power', 'Opponent 1', 'Opponent 2']);
    expect(S.displayName(S.normalizeStyle(null), st, 0)).toBe('Me');
    expect(S.displayName(S.normalizeStyle(null), st, 1)).toBe('Phil');
    const one = { players: [{ name: 'A' }, { name: 'B', isSelf: true }] };
    expect(S.displayName(S.normalizeStyle({ names: { hideOpponents: true, opponentLabel: '' } }), one, 0)).toBe('Opponent');
  });

  it('picks readable text colours for accent backgrounds', () => {
    expect(S.readableOn('#ffd200')).toBe('#0b0d10');
    expect(S.readableOn('#0b1d3a')).toBe('#ffffff');
  });
});

describe('stream-scoreboard main.js (page API → displays)', () => {
  let tmp: string;
  let workerScript: string;
  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adapt-sb-'));
    workerScript = path.join(tmp, 'mod-worker.js');
    await build({ entryPoints: [path.join(__dirname, '../src/main/mods/mod-worker.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: workerScript, logLevel: 'silent' });
  });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('pushes the saved style to displays on start and on every save', async () => {
    const msgs: HostToMain[] = [];
    const host = new ModHostCore((m) => msgs.push(m), workerScript);
    const storageFile = path.join(tmp, 'sb.json');
    fs.writeFileSync(storageFile, JSON.stringify({ style: { theme: 'neon', colors: { accent: '#123456' } } }));
    host.handle({ type: 'start', mod: { id: 'stream-scoreboard', dir: modDir, mainPath: path.join(modDir, 'main.js'), permissions: ['events', 'display', 'storage'], settings: {}, storageFile } });
    const until = async (pred: () => boolean) => {
      const t0 = Date.now();
      while (!pred()) {
        if (Date.now() - t0 > 8000) throw new Error('timeout');
        await new Promise((r) => setTimeout(r, 10));
      }
    };
    await until(() => msgs.some((m) => m.type === 'status' && m.status === 'running'));
    const displays = () => msgs.filter((m): m is Extract<HostToMain, { type: 'display' }> => m.type === 'display').map((m) => m.data as { type: string; style: any });
    expect(displays()[0]).toMatchObject({ type: 'style', style: { theme: 'neon', colors: { accent: '#123456' } } });

    host.handle({ type: 'request', id: 'stream-scoreboard', reqId: 1, method: 'saveStyle', params: { event: { enabled: true, title: 'Friday Night Darts', subtitle: 'Live from the garage' }, active: { indicator: 'bar' } } });
    await until(() => msgs.some((m) => m.type === 'response' && m.reqId === 1));
    expect(displays().at(-1)?.style.event).toMatchObject({ enabled: true, title: 'Friday Night Darts', subtitle: 'Live from the garage', position: 'top', style: 'panel' });
    expect(displays().at(-1)?.style.active.indicator).toBe('bar');
    await host.shutdown();
    await new Promise((r) => setTimeout(r, 300));
    expect(JSON.parse(fs.readFileSync(storageFile, 'utf8')).style.event.title).toBe('Friday Night Darts');
  }, 20000);
});
