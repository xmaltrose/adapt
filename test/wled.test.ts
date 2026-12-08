import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EventParser } from '../src/main/autodarts/event-parser';
import { createHostServices } from '../src/main/mods/host-services';
import { ModHostCore } from '../src/main/mods/mod-host-core';
import { validateManifest } from '../src/main/mods/manifest';
import type { HostToMain } from '../src/main/mods/protocol';
import { normalizeHost, WledClient } from '../src/main/wled/wled-client';
import type { AdaptEventEnvelope, MatchEvent, ThrowEvent } from '../src/shared/events';

// ---- fake WLED device (HTTP JSON API)
let server: http.Server;
let port = 0;
let received: unknown[] = [];
beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      const json = (o: unknown) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(o));
      if (req.method === 'POST' && req.url === '/json/state') {
        received.push(JSON.parse(body));
        json({ success: true });
      } else if (req.method === 'GET' && req.url === '/json/info') json({ ver: '0.15.4', name: 'Test strip', leds: { count: 41 } });
      else if (req.method === 'GET' && req.url === '/presets.json') json({ '0': {}, '1': { n: 'Idle glow' }, '5': { n: '180' }, '7': { n: 'Party', playlist: { ps: [1, 5] } } });
      else if (req.method === 'GET' && req.url === '/json/eff') json(['Solid', 'Blink', 'RSVD', 'Rainbow']);
      else if (req.method === 'GET' && req.url === '/json/pal') json(['Default', 'Party']);
      else if (req.method === 'GET' && req.url === '/json/fxdata') json(['', '!,Duty cycle;!,!;!;01', '', '!,Size;;!;;sx=200']);
      else res.writeHead(404).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as { port: number }).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('WledClient', () => {
  it('normalizes hosts and rejects junk', () => {
    expect(normalizeHost(' http://10.0.0.5/ ')).toBe('10.0.0.5');
    expect(normalizeHost('WLED-Living.local')).toBe('wled-living.local');
    expect(normalizeHost('10.0.0.5:8080')).toBe('10.0.0.5:8080');
    expect(() => normalizeHost('a b')).toThrow();
    expect(() => normalizeHost('')).toThrow();
    expect(() => normalizeHost(42)).toThrow();
  });

  it('falls back to HTTP when no WebSocket is available', async () => {
    received = [];
    const c = new WledClient({ WebSocketImpl: undefined });
    await expect(c.triggerPreset(`127.0.0.1:${port}`, 7)).resolves.toEqual({ via: 'http' });
    expect(received).toEqual([{ ps: 7 }]);
    expect(c.status()[0]).toMatchObject({ via: 'http', lastError: null });
    c.close();
  });

  it('uses an open WebSocket when there is one', async () => {
    const sent: string[] = [];
    class FakeWS {
      onopen: (() => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onmessage: (() => void) | null = null;
      constructor() {
        setTimeout(() => this.onopen?.(), 0);
      }
      send(d: string) {
        sent.push(d);
      }
      close() {
        this.onclose?.();
      }
    }
    received = [];
    const c = new WledClient({ WebSocketImpl: FakeWS as unknown as typeof WebSocket });
    await c.triggerPreset(`127.0.0.1:${port}`, 1); // first call: HTTP while the socket connects
    await new Promise((r) => setTimeout(r, 10));
    await expect(c.sendJson(`127.0.0.1:${port}`, { on: true })).resolves.toEqual({ via: 'ws' });
    expect(sent).toEqual(['{"on":true}']);
    expect(received).toEqual([{ ps: 1 }]);
    c.close();
  });

  it('reports unreachable devices with a clear error', async () => {
    const c = new WledClient({ WebSocketImpl: undefined });
    await expect(c.triggerPreset('127.0.0.1:1', 1)).rejects.toThrow(/WLED 127\.0\.0\.1:1/);
    await expect(c.triggerPreset('127.0.0.1:1', 0)).rejects.toThrow(/1–250/);
    c.close();
  });
});

describe('bundled wled-controller mod (end-to-end with the recorded session)', () => {
  const modDir = path.join(__dirname, '../resources/mods/wled-controller');
  let tmp: string;
  let workerScript: string;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adapt-wled-'));
    workerScript = path.join(tmp, 'mod-worker.js');
    await build({ entryPoints: [path.join(__dirname, '../src/main/mods/mod-worker.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: workerScript, logLevel: 'silent' });
  });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('has a valid manifest', () => {
    const raw = JSON.parse(fs.readFileSync(path.join(modDir, 'manifest.json'), 'utf8')) as unknown;
    const r = validateManifest(raw, 'wled-controller', (rel) => fs.existsSync(path.join(modDir, rel)));
    expect(r.ok, JSON.stringify(r)).toBe(true);
  });

  it('sends the right presets for triples, busts, match wins and takeouts', async () => {
    received = [];
    const msgs: HostToMain[] = [];
    const host = new ModHostCore((m) => msgs.push(m), workerScript, createHostServices(new WledClient({ WebSocketImpl: undefined })));
    const storageFile = path.join(tmp, 's.json');
    fs.writeFileSync(
      storageFile,
      JSON.stringify({
        config: {
          devices: [`127.0.0.1:${port}`],
          revertMs: 0,
          effects: {
            triple: { action: { type: 'color', color: [255, 0, 0] } },
            bust: { action: { type: 'effect', fx: 9, speed: 200, palette: 6 } },
            match_won: { action: { type: 'preset', id: 9 } },
            takeout_started: { action: { type: 'off' } },
          },
        },
      }),
    );
    host.handle({ type: 'start', mod: { id: 'wled-controller', dir: modDir, mainPath: path.join(modDir, 'main.js'), permissions: ['events', 'wled', 'storage'], settings: {}, storageFile } });
    const until = async (pred: () => boolean, ms = 8000) => {
      const t0 = Date.now();
      while (!pred()) {
        if (Date.now() - t0 > ms) throw new Error('timeout');
        await new Promise((r) => setTimeout(r, 20));
      }
    };
    await until(() => msgs.some((m) => m.type === 'status' && m.status === 'running'));

    // Replay the anonymized real session through the parser and forward events to the mod.
    const lines = fs.readFileSync(path.join(__dirname, 'fixtures/session-x01.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { kind: string; t: number; dir: 'in' | 'out'; url: string; payload: unknown });
    let now = 0;
    const parser = new EventParser({ setTimer: () => () => undefined, now: () => now });
    const events: AdaptEventEnvelope[] = [];
    parser.on('event', (e) => events.push(e));
    for (const f of lines.filter((l) => l.kind === 'frame')) {
      now = f.t;
      parser.handle(f);
    }
    parser.flush();
    for (const env of events) if (env.name !== 'raw_ws_frame') host.handle({ type: 'event', env, targets: ['wled-controller'] });

    const triples = events.filter((e) => e.name === 'throw' && (e.data as ThrowEvent).multiplier === 3 && !(e.data as ThrowEvent).isBull).length;
    const busts = events.filter((e) => e.name === 'match_event' && (e.data as MatchEvent).type === 'bust').length;
    const wins = events.filter((e) => e.name === 'match_event' && (e.data as MatchEvent).type === 'match_won').length;
    const takeouts = events.filter((e) => e.name === 'takeout' && (e.data as { phase: string }).phase === 'started').length;
    const expected = triples + busts + wins + takeouts;
    await until(() => received.length >= expected);
    await new Promise((r) => setTimeout(r, 200));

    type St = { ps?: number; on?: boolean; tt?: number; seg?: { fx?: number; sx?: number; pal?: number; col?: number[][] } };
    const st = received as St[];
    expect(st.filter((b) => b.seg?.fx === 0 && JSON.stringify(b.seg.col) === '[[255,0,0]]' && b.on === true).length).toBe(triples);
    expect(st.filter((b) => b.seg?.fx === 9 && b.seg.sx === 200 && b.seg.pal === 6).length).toBe(busts);
    expect(st.filter((b) => b.ps === 9).length).toBe(wins);
    expect(st.filter((b) => b.on === false).length).toBe(takeouts);
    expect(st.every((b) => b.tt === 0)).toBe(true); // instant switching is the default
    expect(received.length).toBe(expected);
    expect(msgs.some((m) => m.type === 'status' && m.status === 'error')).toBe(false);
    await host.shutdown();
  }, 30000);

  it('shows board stopped / offline until the board is started again, and the calibration looks', async () => {
    received = [];
    const msgs: HostToMain[] = [];
    const host = new ModHostCore((m) => msgs.push(m), workerScript, createHostServices(new WledClient({ WebSocketImpl: undefined })));
    const storageFile = path.join(tmp, 's-board.json');
    fs.writeFileSync(
      storageFile,
      JSON.stringify({
        config: {
          devices: [`127.0.0.1:${port}`],
          revertMs: 0,
          idle: { type: 'preset', id: 1 },
          effects: {
            board_stopped: { action: { type: 'preset', id: 2 } },
            board_offline: { action: { type: 'preset', id: 3 } },
            calibration_started: { action: { type: 'preset', id: 4 } },
            calibration_finished: { action: { type: 'preset', id: 5 } },
          },
        },
      }),
    );
    host.handle({ type: 'start', mod: { id: 'wled-controller', dir: modDir, mainPath: path.join(modDir, 'main.js'), permissions: ['events', 'wled', 'storage'], settings: {}, storageFile } });
    const t0 = Date.now();
    while (!msgs.some((m) => m.type === 'status' && m.status === 'running') && Date.now() - t0 < 8000) await new Promise((r) => setTimeout(r, 20));
    // What the board sent on 2026-12-05 (stop, start, calibrate, then a restart that briefly went offline).
    const seq: [string, string, boolean][] = [
      ['Stopping', 'Stopping', true],
      ['Stopped', 'Stopped', true],
      ['Starting', 'Starting', true],
      ['Throw', 'Started', true],
      ['Calibrating', 'Calibration started', true],
      ['Throw', 'Calibration finished', true],
      ['Stopped', 'Stopped', true],
      ['Offline', 'Disconnected', false],
      ['Starting', 'Starting', true],
      ['Throw', 'Started', true],
    ];
    let n = 0;
    for (const [status, event, connected] of seq) {
      host.handle({ type: 'event', env: { apiVersion: 1, seq: ++n, t: n, name: 'board_status', data: { boardId: 'b', status, event, connected, numThrows: 0 } }, targets: ['wled-controller'] });
      await new Promise((r) => setTimeout(r, 120));
    }
    await new Promise((r) => setTimeout(r, 300));
    // stopped → (started: no board_started look, so back to idle) → calibration started → finished → stopped → offline → idle
    expect((received as { ps?: number }[]).map((b) => b.ps)).toEqual([2, 1, 4, 5, 2, 3, 1]);
    await host.shutdown();
  }, 20000);

  it('survives an unreachable device without hitting the error limit', async () => {
    const msgs: HostToMain[] = [];
    const host = new ModHostCore((m) => msgs.push(m), workerScript, createHostServices(new WledClient({ WebSocketImpl: undefined })));
    const storageFile = path.join(tmp, 's2.json');
    fs.writeFileSync(storageFile, JSON.stringify({ config: { devices: ['127.0.0.1:1'], effects: { throw: { action: { type: 'preset', id: 1 } } } } }));
    host.handle({ type: 'start', mod: { id: 'wled-controller', dir: modDir, mainPath: path.join(modDir, 'main.js'), permissions: ['events', 'wled', 'storage'], settings: {}, storageFile } });
    const t0 = Date.now();
    while (!msgs.some((m) => m.type === 'status' && m.status === 'running') && Date.now() - t0 < 8000) await new Promise((r) => setTimeout(r, 20));
    const env: AdaptEventEnvelope = { apiVersion: 1, seq: 1, t: 0, name: 'throw', data: { matchId: 'm', segment: 'S1', number: 1, multiplier: 1, bed: 'SingleInner', score: 1, dartNumber: 1, turnTotal: 1, isBull: false, isMiss: false } };
    for (let i = 0; i < 8; i++) host.handle({ type: 'event', env: { ...env, seq: i }, targets: ['wled-controller'] });
    await new Promise((r) => setTimeout(r, 1500));
    expect(msgs.some((m) => m.type === 'status' && m.status === 'error')).toBe(false);
    const warn = msgs.filter((m) => m.type === 'log' && m.level === 'warn');
    expect(warn.length).toBe(1); // logged once, not per dart
    expect(msgs.some((m) => m.type === 'status-text' && /unreachable/.test(m.text ?? ''))).toBe(true);
    await host.shutdown();
  }, 20000);
});

describe('wled-controller page API (as called by pages/config.html)', () => {
  const modDir = path.join(__dirname, '../resources/mods/wled-controller');
  let tmp: string;
  let workerScript: string;
  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adapt-wledpage-'));
    workerScript = path.join(tmp, 'mod-worker.js');
    await build({ entryPoints: [path.join(__dirname, '../src/main/mods/mod-worker.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: workerScript, logLevel: 'silent' });
  });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('lists presets/effects from the device, saves config and previews actions', async () => {
    received = [];
    const msgs: HostToMain[] = [];
    const host = new ModHostCore((m) => msgs.push(m), workerScript, createHostServices(new WledClient({ WebSocketImpl: undefined })));
    const storageFile = path.join(tmp, 'p.json');
    host.handle({ type: 'start', mod: { id: 'wled-controller', dir: modDir, mainPath: path.join(modDir, 'main.js'), permissions: ['events', 'wled', 'storage'], settings: {}, storageFile } });
    const t0 = Date.now();
    while (!msgs.some((m) => m.type === 'status' && m.status === 'running') && Date.now() - t0 < 8000) await new Promise((r) => setTimeout(r, 20));
    let seq = 0;
    const call = async (method: string, params: unknown = null) => {
      const reqId = ++seq;
      host.handle({ type: 'request', id: 'wled-controller', reqId, method, params });
      const t1 = Date.now();
      for (;;) {
        const r = msgs.find((m): m is Extract<HostToMain, { type: 'response' }> => m.type === 'response' && m.reqId === reqId);
        if (r) {
          if (!r.ok) throw new Error(r.error);
          return r.value as any;
        }
        if (Date.now() - t1 > 5000) throw new Error('timeout');
        await new Promise((res) => setTimeout(res, 10));
      }
    };
    const dev = `127.0.0.1:${port}`;
    expect((await call('getConfig')).config.devices).toEqual([]);
    expect(await call('device', { host: dev })).toMatchObject({ name: 'Test strip', leds: 41, version: '0.15.4' });
    expect(await call('presets', { host: dev })).toEqual([
      { id: 1, name: 'Idle glow', playlist: false },
      { id: 5, name: '180', playlist: false },
      { id: 7, name: 'Party', playlist: true },
    ]);
    const fx = await call('effects', { host: dev });
    expect(fx.effects.map((e: { name: string }) => e.name)).toEqual(['Solid', 'Blink', 'Rainbow']);
    expect(fx.effects[2]).toMatchObject({ id: 3, sliders: ['Speed', 'Size'], colors: [], palette: true, defaults: { speed: 200 } });
    expect(fx.palettes).toEqual([{ id: 0, name: 'Default' }, { id: 1, name: 'Party' }]);

    await expect(call('preview', { action: { type: 'off' } })).rejects.toThrow(/Add a WLED device/);
    const saved = await call('saveConfig', { devices: [dev, 'bad host!'], effects: { one_eighty: { action: { type: 'color', color: [1, 2, 3], brightness: 99 }, holdMs: 8000 } }, bogus: 1 });
    expect(saved.devices).toEqual([dev]);
    expect(saved.effects.one_eighty).toEqual({ action: { type: 'color', color: [1, 2, 3], brightness: 99 }, holdMs: 8000 });
    expect(saved.bogus).toBeUndefined();
    await call('preview', { action: { type: 'effect', fx: 3, name: 'Rainbow', speed: 10 } });
    expect(received.at(-1)).toEqual({ on: true, tt: 0, seg: { fx: 3, sx: 10 } });
    await expect(call('nope')).rejects.toThrow(/unknown method/);
    expect(msgs.some((m) => m.type === 'status' && m.status === 'error')).toBe(false); // page errors don't count as mod errors
    await host.shutdown();
    await new Promise((r) => setTimeout(r, 300));
    expect(JSON.parse(fs.readFileSync(storageFile, 'utf8')).config.effects.one_eighty.holdMs).toBe(8000);
  }, 20000);
});

describe('wled-controller internals', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { _internals: i } = require('../resources/mods/wled-controller/main.js') as { _internals: any };
  it('normalizes junk config to safe defaults', () => {
    const c = i.normalizeConfig({ devices: 'x', revertMs: -5, effects: { throw: { action: { type: 'preset', id: 999 } } } });
    expect(c.devices).toEqual([]);
    expect(c.revertMs).toBe(3000);
    expect(c.effects.throw.action).toBeNull();
    expect(Object.keys(c.effects)).toHaveLength(i.EVENTS.length);
  });
  it('picks the most specific configured effect', () => {
    const c = i.normalizeConfig({ effects: { throw: { action: { type: 'off' } }, bullseye: { action: { type: 'off' } }, high_turn: { action: { type: 'off' } } } });
    expect(i.effectFor('throw', { isBull: true, isMiss: false, multiplier: 2 }, c)).toBe('bullseye');
    expect(i.effectFor('throw', { isBull: false, isMiss: false, multiplier: 3 }, c)).toBe('throw');
    expect(i.effectFor('turn_complete', { total: 140, busted: false }, c)).toBe('high_turn');
    expect(i.effectFor('turn_complete', { total: 180, busted: false }, c)).toBeNull();
    expect(i.effectFor('match_event', { type: 'set_won' }, c)).toBeNull();
  });
  it('picks the idle look by player name, then your/opponent turn, then the fallback', () => {
    const red = { type: 'color', color: [255, 0, 0] };
    const blue = { type: 'color', color: [0, 0, 255] };
    const green = { type: 'color', color: [0, 255, 0] };
    const gold = { type: 'preset', id: 1 };
    const c = i.normalizeConfig({ idle: gold, idleSelf: green, idleOpponent: red, playerLooks: [{ name: 'Phil', action: blue }, { name: '', action: null }] });
    const st = (cur: number, self?: number) => ({ currentPlayerIndex: cur, selfIndex: self, players: [{ name: 'Me', isSelf: self === 0 }, { name: 'phil ' }, { name: 'Bob' }] });
    expect(i.idleFor(st(0, 0), c)).toEqual(green);
    expect(i.idleFor(st(1, 0), c)).toEqual(blue);
    expect(i.idleFor(st(2, 0), c)).toEqual(red);
    expect(i.idleFor(st(2), c)).toEqual(gold); // who you are is unknown → no "opponent" look
    expect(i.idleFor(null, c)).toEqual(gold);
    expect(i.idleFor({ ...st(0, 0), finished: true }, c)).toEqual(gold);
  });

  it('builds WLED states', () => {
    expect(i.toState({ type: 'preset', id: 4 }, false)).toEqual({ ps: 4 });
    expect(i.toState({ type: 'color', color: [0, 255, 0], brightness: 50 }, true)).toEqual({ on: true, bri: 50, tt: 0, seg: { fx: 0, col: [[0, 255, 0]] } });
    expect(i.toState({ type: 'off' }, false)).toEqual({ on: false });
  });
});

describe('wled-controller turn-based idle (end-to-end with the recorded session)', () => {
  const modDir = path.join(__dirname, '../resources/mods/wled-controller');
  let tmp: string;
  let workerScript: string;
  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adapt-wledidle-'));
    workerScript = path.join(tmp, 'mod-worker.js');
    await build({ entryPoints: [path.join(__dirname, '../src/main/mods/mod-worker.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: workerScript, logLevel: 'silent' });
  });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it('switches the idle look when the turn changes — once per change, not per dart', async () => {
    received = [];
    const msgs: HostToMain[] = [];
    const host = new ModHostCore((m) => msgs.push(m), workerScript, createHostServices(new WledClient({ WebSocketImpl: undefined })));
    const storageFile = path.join(tmp, 'idle.json');
    const green = { type: 'color', color: [0, 255, 0] };
    const red = { type: 'color', color: [255, 0, 0] };
    fs.writeFileSync(storageFile, JSON.stringify({ config: { devices: [`127.0.0.1:${port}`], idle: { type: 'preset', id: 1 }, idleSelf: green, idleOpponent: red, effects: {} } }));
    host.handle({ type: 'start', mod: { id: 'wled-controller', dir: modDir, mainPath: path.join(modDir, 'main.js'), permissions: ['events', 'wled', 'storage'], settings: {}, storageFile } });
    const t0 = Date.now();
    while (!msgs.some((m) => m.type === 'status' && m.status === 'running') && Date.now() - t0 < 8000) await new Promise((r) => setTimeout(r, 20));

    const lines = fs.readFileSync(path.join(__dirname, 'fixtures/session-x01.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { kind: string; t: number; dir: 'in' | 'out'; url: string; payload: unknown });
    let now = 0;
    const parser = new EventParser({ setTimer: () => () => undefined, now: () => now });
    const states: AdaptEventEnvelope[] = [];
    parser.on('event', (e) => e.name === 'match_state' && states.push(e));
    for (const f of lines.filter((l) => l.kind === 'frame')) {
      now = f.t;
      parser.handle(f);
    }
    for (const env of states) host.handle({ type: 'event', env, targets: ['wled-controller'] });

    // Expected: one send whenever the resolved idle look changes.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { _internals: i } = require('../resources/mods/wled-controller/main.js') as { _internals: any };
    const cfg = i.normalizeConfig({ idle: { type: 'preset', id: 1 }, idleSelf: green, idleOpponent: red });
    let last: string | null = null;
    let expected = 0;
    const seen = { green: 0, red: 0 };
    for (const e of states) {
      const look = JSON.stringify(i.idleFor(e.data, cfg));
      if (look !== last) {
        expected++;
        last = look;
      }
    }
    const t1 = Date.now();
    while (received.length < expected && Date.now() - t1 < 8000) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 300));
    for (const b of received as { seg?: { col?: number[][] } }[]) {
      const col = JSON.stringify(b.seg?.col);
      if (col === '[[0,255,0]]') seen.green++;
      if (col === '[[255,0,0]]') seen.red++;
    }
    expect(states.length).toBeGreaterThan(100);
    expect(received.length).toBe(expected);
    expect(expected).toBeLessThan(states.length / 3);
    expect(seen.green).toBeGreaterThan(0);
    expect(seen.red).toBeGreaterThan(0);
    await host.shutdown();
  }, 30000);
});

describe('wled-controller takeout look', () => {
  const modDir = path.join(__dirname, '../resources/mods/wled-controller');
  let tmp: string;
  let workerScript: string;
  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adapt-wledtakeout-'));
    workerScript = path.join(tmp, 'mod-worker.js');
    await build({ entryPoints: [path.join(__dirname, '../src/main/mods/mod-worker.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: workerScript, logLevel: 'silent' });
  });
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const BLUE = '[[0,0,255]]';
  const GREEN = '[[0,255,0]]';
  const RED = '[[255,0,0]]';
  const GOLD = '[[255,200,0]]';
  let seq = 0;
  const env = (name: string, data: unknown): AdaptEventEnvelope => ({ apiVersion: 1, seq: ++seq, t: Date.now(), name: name as never, data: data as never });
  const state = (current: number, round: number, finished = false) =>
    env('match_state', { matchId: 'm', variant: 'X01', set: 1, leg: 1, round, currentPlayerIndex: current, selfIndex: 0, finished, players: [{ name: 'Me', isSelf: true }, { name: 'Opp' }], currentTurn: { points: 0, busted: false, darts: [] }, updatedAt: 0 });
  const takeout = (phase: string) => env('takeout', { phase });
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const colours = () => (received as { seg?: { col?: number[][] } }[]).map((b) => JSON.stringify(b.seg?.col));

  async function start(extra: object = {}) {
    received = [];
    const msgs: HostToMain[] = [];
    const host = new ModHostCore((m) => msgs.push(m), workerScript, createHostServices(new WledClient({ WebSocketImpl: undefined })));
    const storageFile = path.join(tmp, `t${++seq}.json`);
    fs.writeFileSync(
      storageFile,
      JSON.stringify({
        config: {
          devices: [`127.0.0.1:${port}`],
          revertMs: 200,
          idle: { type: 'color', color: [255, 200, 0] },
          idleSelf: { type: 'color', color: [0, 255, 0] },
          idleOpponent: { type: 'color', color: [255, 0, 0] },
          effects: { takeout_started: { action: { type: 'color', color: [0, 0, 255] } } },
          ...extra,
        },
      }),
    );
    host.handle({ type: 'start', mod: { id: 'wled-controller', dir: modDir, mainPath: path.join(modDir, 'main.js'), permissions: ['events', 'wled', 'storage'], settings: {}, storageFile } });
    const t0 = Date.now();
    while (!msgs.some((m) => m.type === 'status' && m.status === 'running') && Date.now() - t0 < 8000) await sleep(20);
    const send = async (...envs: AdaptEventEnvelope[]) => {
      for (const e of envs) host.handle({ type: 'event', env: e, targets: ['wled-controller'] });
      await sleep(150);
    };
    return { host, send };
  }

  it('lingers past the hold time while the switch has not happened, and ends the moment the next player is up', async () => {
    const { host, send } = await start();
    await send(state(0, 3)); // my turn → green idle
    await send(takeout('started'));
    await send(takeout('finished')); // finished, but no switch yet → stuck, keep blue
    await sleep(500); // > revertMs
    expect(colours()).toEqual([GREEN, BLUE]);
    await send(env('turn_start', { matchId: 'm' }), state(1, 3)); // next player (opponent) is up
    expect(colours()).toEqual([GREEN, BLUE, RED]);
    await host.shutdown();
  }, 20000);

  it('stays on indefinitely when a takeout never finishes', async () => {
    const { host, send } = await start();
    await send(state(1, 2), takeout('started'));
    await sleep(700);
    expect(colours()).toEqual([RED, BLUE]);
    await host.shutdown();
  }, 20000);

  it('ends when play continues after pulling darts mid-turn', async () => {
    const { host, send } = await start();
    await send(state(0, 4), takeout('started'), takeout('finished'));
    await send(env('throw', { matchId: 'm', segment: 'S20', number: 20, multiplier: 1, bed: 'SingleOuter', score: 20, dartNumber: 2, turnTotal: 40, isBull: false, isMiss: false }));
    expect(colours()).toEqual([GREEN, BLUE, GREEN]);
    await host.shutdown();
  }, 20000);

  it('plays "takeout finished" instead of idle when it is set', async () => {
    const { host, send } = await start({
      effects: { takeout_started: { action: { type: 'color', color: [0, 0, 255] } }, takeout_finished: { action: { type: 'color', color: [255, 255, 255] } } },
    });
    await send(state(0, 1), takeout('started'), takeout('finished'), state(1, 1));
    expect(colours()).toEqual([GREEN, BLUE, '[[255,255,255]]']);
    await host.shutdown();
  }, 20000);

  it('on the real session: every in-match takeout ends at the switch to the next player (never by timer)', async () => {
    const { host, send } = await start({ revertMs: 60000 });
    const lines = fs.readFileSync(path.join(__dirname, 'fixtures/session-x01.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { kind: string; t: number; dir: 'in' | 'out'; url: string; payload: unknown });
    let now = 0;
    const parser = new EventParser({ setTimer: () => () => undefined, now: () => now });
    const events: AdaptEventEnvelope[] = [];
    parser.on('event', (e) => e.name !== 'raw_ws_frame' && events.push(e));
    for (const f of lines.filter((l) => l.kind === 'frame')) {
      now = f.t;
      parser.handle(f);
    }
    parser.flush();
    // Feed in original order; a short pause after each turn_start mirrors the real gap before the next state.
    for (const e of events) await (e.name === 'turn_start' ? send(e) : Promise.resolve(host.handle({ type: 'event', env: e, targets: ['wled-controller'] })));
    await sleep(600);
    const c = colours();
    const blues = c.map((x, i) => (x === BLUE ? i : -1)).filter((i) => i >= 0);
    expect(blues.length).toBeGreaterThan(10);
    // every blue except the ones after the final takeouts of a finished match is followed by a player's idle look
    const followedByIdle = blues.filter((i) => c[i + 1] === GREEN || c[i + 1] === RED).length;
    expect(followedByIdle).toBeGreaterThanOrEqual(blues.length - 2);
    // never the same look twice in a row (no flicker / duplicate sends)
    // an idle look is never sent twice in a row (two takeouts back to back — e.g. after a match and at the next one — may both show)
    const dupes = c.filter((x, i) => i > 0 && x === c[i - 1] && x !== BLUE);
    expect(dupes).toEqual([]);
    await host.shutdown();
  }, 60000);

  it('uses the normal hold time after the match is over, and when lingering is switched off', async () => {
    const over = await start();
    await over.send(state(0, 9, true), takeout('started'));
    await sleep(400);
    expect(colours()).toEqual([GOLD, BLUE, GOLD]);
    await over.host.shutdown();

    const off = await start({ takeoutHold: false });
    await off.send(state(0, 2), takeout('started'));
    await sleep(400);
    expect(colours()).toEqual([GREEN, BLUE, GREEN]);
    await off.host.shutdown();
  }, 20000);
});
