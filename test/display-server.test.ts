import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLogger } from '../src/main/logger';
import { DisplayServer, type DisplayModInfo } from '../src/main/display/display-server';
import type { AdaptEventEnvelope } from '../src/shared/events';

let dir: string;
const mods = new Map<string, DisplayModInfo>();
let server: DisplayServer;
let port = 0;
const matchState: AdaptEventEnvelope<'match_state'> = {
  apiVersion: 1, seq: 1, t: 1, name: 'match_state',
  data: { matchId: 'm', variant: 'X01', players: [{ name: 'P1', remaining: 501, legs: 0, sets: 0 }], currentTurn: { points: 0, busted: false, darts: [] }, finished: false, updatedAt: 1 },
};

function get(p: string, opts: { host?: string; headers?: Record<string, string> } = {}): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    http.get({ host: opts.host ?? '127.0.0.1', port, path: p, headers: opts.headers }, (res) => {
      let body = '';
      res.on('data', (c: Buffer) => (body += c.toString()));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    }).on('error', reject);
  });
}

/** Opens a feed and collects parsed SSE messages. */
function feed(modId: string) {
  const msgs: { type: string; name?: string; status?: string; data?: unknown }[] = [];
  const req = http.get({ host: '127.0.0.1', port, path: `/display/${modId}/feed` }, (res) => {
    let buf = '';
    res.on('data', (c: Buffer) => {
      buf += c.toString();
      let i: number;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const line = chunk.split('\n').find((l) => l.startsWith('data: '));
        if (line) msgs.push(JSON.parse(line.slice(6)));
      }
    });
  });
  const until = async (pred: () => boolean) => {
    const t0 = Date.now();
    while (!pred()) {
      if (Date.now() - t0 > 3000) throw new Error(`timeout; got ${JSON.stringify(msgs)}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  };
  return { msgs, until, close: () => req.destroy() };
}

const IMAGE_ID = '0b8f3a52-6f7e-4c1e-9a43-2d5e6f708192';

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adapt-display-'));
  const modDir = path.join(dir, 'board');
  fs.mkdirSync(path.join(modDir, 'displays', 'img'), { recursive: true });
  fs.writeFileSync(path.join(modDir, 'displays', 'index.html'), '<h1>board</h1>');
  fs.writeFileSync(path.join(modDir, 'displays', 'app.js'), 'console.log(1)');
  fs.writeFileSync(path.join(modDir, 'displays', 'tool.exe'), 'MZ');
  fs.writeFileSync(path.join(modDir, 'secret.txt'), 'top secret');
  fs.writeFileSync(path.join(dir, 'client.js'), '/* client */');
  fs.writeFileSync(path.join(dir, 'adapt-ui.css'), '.a-btn{}');
  fs.writeFileSync(path.join(dir, 'adapt-ui.js'), '/* kit */');
  fs.writeFileSync(path.join(dir, 'adapt-board.js'), '/* board */');
  fs.writeFileSync(path.join(dir, 'ui-kit.html'), '<h1>kit</h1>');
  fs.symlinkSync(path.join(modDir, 'secret.txt'), path.join(modDir, 'displays', 'link.html'));
  fs.mkdirSync(path.join(modDir, 'pages'));
  fs.writeFileSync(path.join(modDir, 'pages', 'config.html'), '<h1>config</h1>');
  const displays = [{ id: 'main', entry: 'displays/index.html', title: 'Board', width: 800, height: 200, transparent: true }];
  mods.set('board', { id: 'board', name: 'Board', dir: modDir, status: 'active', permissions: ['events', 'display'], displays, pages: [] });
  mods.set('cfg', { id: 'cfg', name: 'Cfg', dir: modDir, status: 'active', permissions: [], displays: [], pages: [{ id: 'config', entry: 'pages/config.html', title: 'Config', width: 900, height: 700 }] });
  mods.set('blind', { id: 'blind', name: 'Blind', dir: modDir, status: 'active', permissions: ['display'], displays, pages: [] });
  mods.set('cam', { id: 'cam', name: 'Cam', dir: modDir, status: 'active', permissions: ['events', 'display', 'camera'], displays, pages: [] });
  mods.set('off', { id: 'off', name: 'Off', dir: modDir, status: 'disabled', permissions: ['events', 'display'], displays, pages: [] });
  server = new DisplayServer({
    log: createLogger({ echo: false }),
    getMod: (id) => mods.get(id) ?? null,
    clientScript: path.join(dir, 'client.js'),
    pageClientScript: path.join(dir, 'client.js'),
    kitDir: dir,
    matchState: () => matchState,
    callMod: (id, method, params) => (method === 'echo' ? Promise.resolve({ id, params }) : Promise.reject(new Error('nope'))),
    pageSecret: 'test-secret',
    getImage: (id) => (id === IMAGE_ID ? { mime: 'image/jpeg', data: Buffer.from([0xff, 0xd8, 0xff, 0xd9]) } : null),
  });
  await server.configure({ port: 0, lan: false, token: 'tok' }, true);
  port = server.boundPort!;
});
afterAll(async () => {
  await server.stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('display server: board camera images', () => {
  it('serves a recent image only to displays of mods with the camera permission', async () => {
    const r = await get(`/display/cam/_camera/${IMAGE_ID}`);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('image/jpeg');
    expect(r.headers['cache-control']).toBe('no-store');
    expect((await get(`/display/board/_camera/${IMAGE_ID}`)).status).toBe(404); // display + events, no camera
    expect((await get(`/display/cam/_camera/00000000-0000-4000-8000-000000000000`)).status).toBe(404); // gone or unknown
  });
});

describe('display server: static files', () => {
  it('serves display files with a strict CSP and no caching', async () => {
    const r = await get('/display/board/index.html');
    expect(r.status).toBe(200);
    expect(r.body).toBe('<h1>board</h1>');
    expect(r.headers['content-security-policy']).toMatch(/script-src 'self'/);
    expect(r.headers['cache-control']).toBe('no-store');
    expect((await get('/display/board/app.js')).headers['content-type']).toMatch(/javascript/);
    expect((await get('/adapt/client.js')).body).toBe('/* client */');
  });

  it('serves the UI kit (css/js) and its gallery page', async () => {
    const css = await get('/adapt/ui.css');
    expect(css.status).toBe(200);
    expect(css.headers['content-type']).toMatch(/text\/css/);
    expect((await get('/adapt/ui.js')).headers['content-type']).toMatch(/javascript/);
    expect((await get('/adapt/board.js')).headers['content-type']).toMatch(/javascript/);
    const gallery = await get('/adapt/ui-kit.html');
    expect(gallery.status).toBe(200);
    expect(gallery.headers['content-security-policy']).toMatch(/script-src 'self'/);
    expect((await get('/adapt/other.js')).status).toBe(404);
  });

  it('blocks path traversal, symlink escapes and unknown file types', async () => {
    expect((await get('/display/board/..%2Fsecret.txt')).status).toBe(404);
    expect((await get('/display/board/%2e%2e/secret.txt')).status).toBe(404);
    expect((await get('/display/board/link.html')).status).toBe(404);
    expect((await get('/display/board/tool.exe')).status).toBe(403);
    expect((await get('/display/BAD!/index.html')).status).toBe(404);
  });

  it('keeps URLs of disabled/missing mods alive with a blank placeholder page', async () => {
    const r = await get('/display/off/index.html');
    expect(r.status).toBe(200);
    expect(r.body).toMatch(/not installed or not enabled/);
    expect((await get('/display/missing/index.html')).status).toBe(200);
    expect((await get('/display/off/app.js')).status).toBe(404);
  });

  it('rejects non-GET methods', async () => {
    const status = await new Promise<number>((resolve) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/display/board/index.html', method: 'POST' }, (res) => resolve(res.statusCode ?? 0));
      req.end();
    });
    expect(status).toBe(405);
  });
});

describe('display server: feed', () => {
  it('sends hello + current match_state, then live events', async () => {
    const f = feed('board');
    await f.until(() => f.msgs.some((m) => m.name === 'match_state'));
    expect(f.msgs[0]).toMatchObject({ type: 'hello', status: 'active' });
    server.publish({ apiVersion: 1, seq: 2, t: 2, name: 'takeout', data: { phase: 'started' } });
    server.publish({ apiVersion: 1, seq: 3, t: 3, name: 'raw_ws_frame', data: { direction: 'in', url: '', timestamp: 0, payload: {} } });
    await f.until(() => f.msgs.some((m) => m.name === 'takeout'));
    expect(f.msgs.some((m) => m.name === 'raw_ws_frame')).toBe(false);
    expect(server.status.clients.board).toBe(1);
    f.close();
  });

  it('withholds game events from mods without the events permission but relays their own data', async () => {
    const f = feed('blind');
    await f.until(() => f.msgs.some((m) => m.type === 'hello'));
    server.publish({ apiVersion: 1, seq: 4, t: 4, name: 'takeout', data: { phase: 'finished' } });
    server.sendData('blind', { hello: 'world' });
    await f.until(() => f.msgs.some((m) => m.type === 'data'));
    expect(f.msgs.some((m) => m.type === 'event')).toBe(false);
    f.close();
  });

  it('announces pause/resume and stops events while paused', async () => {
    const f = feed('board');
    await f.until(() => f.msgs.some((m) => m.type === 'hello'));
    mods.get('board')!.status = 'paused-update';
    server.refreshStatuses();
    await f.until(() => f.msgs.some((m) => m.type === 'status' && m.status === 'paused-update'));
    const before = f.msgs.length;
    server.publish({ apiVersion: 1, seq: 5, t: 5, name: 'takeout', data: { phase: 'started' } });
    await new Promise((r) => setTimeout(r, 100));
    expect(f.msgs.length).toBe(before);
    mods.get('board')!.status = 'active';
    server.refreshStatuses();
    await f.until(() => f.msgs.filter((m) => m.name === 'match_state').length >= 2);
    f.close();
  });
});

describe('display server: LAN mode', () => {
  const lanIp = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;

  it.skipIf(!lanIp)('requires the token for non-local clients and accepts it via query or cookie', async () => {
    await server.configure({ port, lan: true, token: 'sekret' }, true);
    expect((await get('/display/board/index.html', { host: lanIp })).status).toBe(403);
    const ok = await get('/display/board/index.html?t=sekret', { host: lanIp });
    expect(ok.status).toBe(200);
    const cookie = String(ok.headers['set-cookie']).split(';')[0]!;
    expect((await get('/display/board/app.js', { host: lanIp, headers: { Cookie: cookie } })).status).toBe(200);
    expect((await get('/display/board/app.js', { host: lanIp, headers: { Cookie: 'adapt_t=wrong' } })).status).toBe(403);
    expect((await get('/display/board/index.html')).status).toBe(200); // localhost never needs it
    await server.configure({ port, lan: false, token: 'sekret' }, true);
  });
});

function post(p: string, body: string, headers: Record<string, string>, host = '127.0.0.1'): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port, path: p, method: 'POST', headers }, (res) => {
      let b = '';
      res.on('data', (c: Buffer) => (b += c.toString()));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: b }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

describe('mod pages + page API', () => {
  const key = () => server.pageKey('cfg');
  const json = { 'Content-Type': 'application/json' };

  it('serves pages locally with a CSP, and only for mods that declare pages', async () => {
    const r = await get('/mod/cfg/config.html');
    expect(r.status).toBe(200);
    expect(r.headers['content-security-policy']).toMatch(/connect-src 'self'/);
    expect((await get('/mod/board/config.html')).status).toBe(404);
    expect(server.pageUrl('cfg', { id: 'config', entry: 'pages/config.html', title: '', width: 1, height: 1 })).toMatch(/\/mod\/cfg\/config\.html#key=/);
  });

  it('rejects requests with a foreign Host header (DNS rebinding)', async () => {
    expect((await get('/mod/cfg/config.html', { headers: { Host: 'evil.example:80' } })).status).toBe(403);
  });

  it('relays API calls with the right key and rejects everything else', async () => {
    const ok = await post('/mod/cfg/api', JSON.stringify({ method: 'echo', params: { a: 1 } }), { ...json, 'X-Adapt-Key': key() });
    expect(JSON.parse(ok.body)).toEqual({ ok: true, value: { id: 'cfg', params: { a: 1 } } });
    const err = await post('/mod/cfg/api', JSON.stringify({ method: 'fail' }), { ...json, 'X-Adapt-Key': key() });
    expect(JSON.parse(err.body)).toEqual({ ok: false, error: 'nope' });
    expect((await post('/mod/cfg/api', '{"method":"echo"}', json)).status).toBe(403);
    expect((await post('/mod/cfg/api', '{"method":"echo"}', { ...json, 'X-Adapt-Key': server.pageKey('board') })).status).toBe(403);
    expect((await post('/mod/cfg/api', '{"method":"echo"}', { ...json, 'X-Adapt-Key': key(), Origin: 'https://evil.example' })).status).toBe(403);
    expect((await post('/mod/cfg/api', '{"method":"echo"}', { 'Content-Type': 'text/plain', 'X-Adapt-Key': key() })).status).toBe(415);
    expect((await post('/mod/cfg/api', 'x'.repeat(300 * 1024), { ...json, 'X-Adapt-Key': key() }).catch(() => ({ status: 413 }))).status).toBe(413);
  });

  const lanIp = Object.values(os.networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;
  it.skipIf(!lanIp)('is never reachable from other devices, even in LAN mode with a valid token', async () => {
    await server.configure({ port, lan: true, token: 'sekret' }, true);
    expect((await get('/mod/cfg/config.html?t=sekret', { host: lanIp, headers: { Host: `127.0.0.1:${port}` } })).status).toBe(403);
    expect((await post('/mod/cfg/api', '{"method":"echo"}', { ...json, 'X-Adapt-Key': key(), Host: `127.0.0.1:${port}` }, lanIp)).status).toBe(403);
    await server.configure({ port, lan: false, token: 'sekret' }, true);
  });
});
