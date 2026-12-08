// Built-in local web server (spec §5.E). The app owns all network listening; mods only ship static files.
//   GET  /adapt/client.js                 display client library (auto-reconnect, adapt.on(...), adapt.state)
//   GET  /adapt/board.js                  virtual dartboard for pages and displays (AdaptBoard.create(...))
//   GET  /display/<id>/_camera/<imageId>  a recent board camera image (mods with "camera" only; memory, never disk)
//   GET  /display/<modId>/<file>          static files from the mod's displays/ folder
//   GET  /display/<modId>/feed            Server-Sent Events feed for that mod
//   GET  /adapt/page.js                   mod-page client library (adaptPage.call(...))
//   GET  /mod/<modId>/<file>              static files from the mod's pages/ folder         (this computer only)
//   POST /mod/<modId>/api                 {method, params} → the mod's ctx.pages.handle()    (this computer only + key)
// Displays are localhost-only by default; "LAN mode" binds 0.0.0.0 and requires a token for non-local clients.
// Mod pages are never reachable from other devices, and their API needs the per-run key the app hands to its windows.

import { createHmac } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { eventPermission, type AdaptEventEnvelope } from '../../shared/events';
import type { ModPermission, ModStatus, DisplayDef, PageDef } from '../../shared/mods';
import type { Logger } from '../logger';

export interface DisplayModInfo {
  id: string;
  name: string;
  dir: string;
  status: ModStatus;
  permissions: ModPermission[];
  displays: DisplayDef[];
  pages: PageDef[];
}

export interface DisplayServerDeps {
  log: Logger;
  getMod: (id: string) => DisplayModInfo | null;
  clientScript: string;
  pageClientScript: string;
  /** Folder with adapt-ui.css, adapt-ui.js, ui-kit.html, ui-kit.js. */
  kitDir: string;
  matchState: () => AdaptEventEnvelope<'match_state'> | null;
  /** Forward a page request to the mod's main.js. */
  callMod: (modId: string, method: string, params: unknown) => Promise<unknown>;
  /** Per-run secret; each mod's page gets its own key derived from it (handed only to windows the app opens). */
  pageSecret: string;
  /** A recent board camera image (in memory only), for displays of mods with the "camera" permission. */
  getImage?: (id: string) => { mime: string; data: Buffer } | null;
}

export interface DisplaySettings {
  port: number;
  lan: boolean;
  token: string;
}

export interface DisplayServerStatus {
  running: boolean;
  port: number;
  lan: boolean;
  error: string | null;
  clients: Record<string, number>;
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

const MAX_CLIENTS_PER_MOD = 10;
const MAX_BUFFERED = 1024 * 1024;
const KEEPALIVE_MS = 15_000;
const LOCAL_ADDRS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const MOD_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const ACTIVE: readonly ModStatus[] = ['active', 'starting'];
const MAX_API_BODY = 256 * 1024;
/** UI kit files served to mod pages and displays (and the gallery for mod authors). */
const KIT_FILES: Record<string, string> = {
  '/adapt/ui.css': 'adapt-ui.css',
  '/adapt/ui.js': 'adapt-ui.js',
  '/adapt/board.js': 'adapt-board.js',
  '/adapt/ui-kit.html': 'ui-kit.html',
  '/adapt/ui-kit.js': 'ui-kit.js',
};
const PAGE_CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

const PLACEHOLDER_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Display unavailable</title>
<style>html,body{margin:0;background:transparent}</style></head><body><!-- This display's mod is not installed or not enabled in Adapt. --></body></html>`;

interface Client {
  modId: string;
  res: http.ServerResponse;
}

export class DisplayServer extends EventEmitter<{ change: [] }> {
  private server: http.Server | null = null;
  private settings: DisplaySettings = { port: 41780, lan: false, token: '' };
  private error: string | null = null;
  private readonly clients = new Set<Client>();
  private readonly lastData = new Map<string, unknown>();
  private readonly lastStatus = new Map<string, ModStatus>();
  private keepalive: NodeJS.Timeout | null = null;

  constructor(private readonly d: DisplayServerDeps) {
    super();
  }

  get status(): DisplayServerStatus {
    const clients: Record<string, number> = {};
    for (const c of this.clients) clients[c.modId] = (clients[c.modId] ?? 0) + 1;
    return { running: this.server?.listening ?? false, port: this.settings.port, lan: this.settings.lan, error: this.error, clients };
  }

  /** Actual bound port (differs from settings when configured with port 0, e.g. in tests). */
  get boundPort(): number | null {
    const a = this.server?.address();
    return a && typeof a === 'object' ? a.port : null;
  }

  /** Base URL for OBS (localhost; LAN mode adds the token and the caller substitutes the LAN IP). */
  url(modId: string, display: DisplayDef, opts: { host?: string; withToken?: boolean } = {}): string {
    const rel = display.entry.replace(/^displays\//, '');
    const q = opts.withToken && this.settings.lan ? `?t=${encodeURIComponent(this.settings.token)}` : '';
    return `http://${opts.host ?? '127.0.0.1'}:${this.settings.port}/display/${modId}/${rel}${q}`;
  }

  /** Key for one mod's page API — a mod's page can't call another mod's API. */
  pageKey(modId: string): string {
    return createHmac('sha256', this.d.pageSecret).update(modId).digest('base64url').slice(0, 32);
  }

  /** URL of a mod page for an app window (the key travels in the fragment, never in requests). */
  pageUrl(modId: string, page: PageDef): string {
    const rel = page.entry.replace(/^pages\//, '');
    return `http://127.0.0.1:${this.boundPort ?? this.settings.port}/mod/${modId}/${rel}#key=${encodeURIComponent(this.pageKey(modId))}`;
  }

  /** Apply settings; (re)binds only when something relevant changed. */
  async configure(next: DisplaySettings, shouldRun: boolean): Promise<void> {
    const changed = next.port !== this.settings.port || next.lan !== this.settings.lan;
    this.settings = { ...next };
    if (!shouldRun) {
      await this.stop();
      return;
    }
    if (this.server && !changed) return;
    await this.stop();
    await this.listen();
  }

  async stop(): Promise<void> {
    for (const c of this.clients) c.res.end();
    this.clients.clear();
    if (this.keepalive) clearInterval(this.keepalive);
    this.keepalive = null;
    const s = this.server;
    this.server = null;
    if (s) await new Promise<void>((r) => s.close(() => r()));
    this.emit('change');
  }

  /** Forward a normalized event to every feed whose mod may see it. */
  publish(env: AdaptEventEnvelope): void {
    if (env.name === 'raw_ws_frame' || this.clients.size === 0) return;
    for (const c of this.clients) {
      const mod = this.d.getMod(c.modId);
      if (!mod || !ACTIVE.includes(mod.status) || !mod.permissions.includes(eventPermission(env.name))) continue;
      this.write(c, { type: 'event', name: env.name, t: env.t, seq: env.seq, apiVersion: env.apiVersion, data: env.data });
    }
  }

  /** Data a mod pushed with ctx.display.send(). */
  sendData(modId: string, data: unknown): void {
    this.lastData.set(modId, data);
    for (const c of this.clients) if (c.modId === modId) this.write(c, { type: 'data', data });
  }

  /** Tell connected displays when their mod is paused / resumed / disabled. */
  refreshStatuses(): void {
    const ids = new Set([...this.clients].map((c) => c.modId));
    for (const id of ids) {
      const status = this.d.getMod(id)?.status ?? 'invalid';
      if (this.lastStatus.get(id) === status) continue;
      this.lastStatus.set(id, status);
      for (const c of this.clients) {
        if (c.modId !== id) continue;
        this.write(c, { type: 'status', status, active: ACTIVE.includes(status) });
        if (ACTIVE.includes(status)) this.sendState(c);
      }
    }
  }

  // ------------------------------------------------------------------ http

  private listen(): Promise<void> {
    const host = this.settings.lan ? '0.0.0.0' : '127.0.0.1';
    return new Promise((resolve) => {
      const server = http.createServer((req, res) => {
        try {
          this.route(req, res);
        } catch (err) {
          this.d.log.warn('display request failed', err);
          if (!res.headersSent) res.writeHead(500).end();
        }
      });
      server.on('error', (err: NodeJS.ErrnoException) => {
        this.error = err.code === 'EADDRINUSE' ? `Port ${this.settings.port} is already in use — pick another port` : err.message;
        this.d.log.warn('display server error:', this.error);
        this.server = null;
        this.emit('change');
        resolve();
      });
      server.listen(this.settings.port, host, () => {
        this.server = server;
        this.error = null;
        this.d.log.info(`display server on http://${host}:${this.settings.port}`);
        this.keepalive = setInterval(() => {
          for (const c of this.clients) c.res.write(': ping\n\n');
        }, KEEPALIVE_MS);
        this.keepalive.unref?.();
        this.emit('change');
        resolve();
      });
    });
  }

  private authorized(req: http.IncomingMessage, url: URL): { ok: boolean; setCookie: boolean } {
    if (!this.settings.lan || LOCAL_ADDRS.has(req.socket.remoteAddress ?? '')) return { ok: true, setCookie: false };
    const token = this.settings.token;
    if (!token) return { ok: false, setCookie: false };
    if (url.searchParams.get('t') === token) return { ok: true, setCookie: true };
    const cookie = (req.headers.cookie ?? '').split(';').map((s) => s.trim()).find((s) => s.startsWith('adapt_t='));
    return { ok: cookie === `adapt_t=${encodeURIComponent(token)}`, setCookie: false };
  }

  private isLocal(req: http.IncomingMessage): boolean {
    return LOCAL_ADDRS.has(req.socket.remoteAddress ?? '');
  }

  /** Host header must name this server (defeats DNS-rebinding attacks from web pages). */
  private validHost(req: http.IncomingMessage): boolean {
    const port = this.boundPort ?? this.settings.port;
    const host = (req.headers.host ?? '').toLowerCase();
    return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
  }

  private route(req: http.IncomingMessage, res: http.ServerResponse): void {
    const url = new URL(req.url ?? '/', 'http://display.local');
    if (url.pathname.startsWith('/mod/') || url.pathname === '/adapt/page.js') return this.routePage(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    const auth = this.authorized(req, url);
    if (!auth.ok) return void res.writeHead(403, { 'Content-Type': 'text/plain' }).end('Access token required (see Adapt → Displays).');
    const baseHeaders: Record<string, string> = {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cross-Origin-Resource-Policy': 'same-origin',
    };
    if (auth.setCookie) baseHeaders['Set-Cookie'] = `adapt_t=${encodeURIComponent(this.settings.token)}; Path=/; HttpOnly; SameSite=Strict`;

    if (url.pathname === '/adapt/client.js') return this.sendFile(res, this.d.clientScript, baseHeaders);
    const kitFile = KIT_FILES[url.pathname];
    if (kitFile) {
      const headers = { ...baseHeaders };
      if (kitFile.endsWith('.html')) headers['Content-Security-Policy'] = PAGE_CSP;
      return this.sendFile(res, path.join(this.d.kitDir, kitFile), headers);
    }

    const m = /^\/display\/([^/]+)\/(.*)$/.exec(url.pathname);
    if (!m) return void res.writeHead(404, baseHeaders).end();
    const modId = m[1] ?? '';
    let rel: string;
    try {
      rel = decodeURIComponent(m[2] ?? '');
    } catch {
      return void res.writeHead(400, baseHeaders).end();
    }
    if (!MOD_ID_RE.test(modId)) return void res.writeHead(404, baseHeaders).end();
    if (rel === 'feed') return this.openFeed(modId, req, res, baseHeaders);

    const mod = this.d.getMod(modId);
    const ext = path.extname(rel).toLowerCase();
    if (!mod || !mod.permissions.includes('display') || mod.status === 'disabled' || mod.status === 'invalid') {
      // Keep OBS sources alive (blank) instead of showing an error page.
      if (ext === '.html' || ext === '.htm' || rel === '') return void res.writeHead(200, { ...baseHeaders, 'Content-Type': MIME['.html'] as string }).end(PLACEHOLDER_HTML);
      return void res.writeHead(404, baseHeaders).end();
    }
    // Board camera images: /display/<id>/_camera/<imageId> (displays get the URL from adapt.imageUrl(event)).
    const cam = /^_camera\/([0-9a-f-]{36})$/.exec(rel);
    if (cam) {
      const img = mod.permissions.includes('camera') && ACTIVE.includes(mod.status) ? this.d.getImage?.(cam[1] as string) : null;
      if (!img) return void res.writeHead(404, baseHeaders).end();
      return void res.writeHead(200, { ...baseHeaders, 'Content-Type': img.mime, 'Content-Length': String(img.data.length) }).end(req.method === 'HEAD' ? undefined : img.data);
    }
    const file = this.resolveInside(path.join(mod.dir, 'displays'), rel || 'index.html');
    if (!file) return void res.writeHead(404, baseHeaders).end();
    const mime = MIME[path.extname(file).toLowerCase()];
    if (!mime) return void res.writeHead(403, baseHeaders).end();
    const headers = { ...baseHeaders };
    if (mime.startsWith('text/html')) {
      headers['Content-Security-Policy'] =
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; media-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
    }
    this.sendFile(res, file, headers, mime);
  }

  // ------------------------------------------------------------------ mod pages

  private routePage(req: http.IncomingMessage, res: http.ServerResponse, url: URL): void {
    const headers: Record<string, string> = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin' };
    if (!this.isLocal(req) || !this.validHost(req)) return void res.writeHead(403, headers).end('Mod pages are only available on this computer.');
    if (url.pathname === '/adapt/page.js') {
      if (req.method !== 'GET') return void res.writeHead(405, headers).end();
      return this.sendFile(res, this.d.pageClientScript, headers);
    }
    const m = /^\/mod\/([^/]+)\/(.*)$/.exec(url.pathname);
    const modId = m?.[1] ?? '';
    if (!m || !MOD_ID_RE.test(modId)) return void res.writeHead(404, headers).end();
    const mod = this.d.getMod(modId);
    if (!mod || mod.pages.length === 0 || mod.status === 'invalid') return void res.writeHead(404, headers).end();

    if (m[2] === 'api') {
      if (req.method !== 'POST') return void res.writeHead(405, { ...headers, Allow: 'POST' }).end();
      return this.handleApi(modId, req, res, headers);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405, headers).end();
    let rel: string;
    try {
      rel = decodeURIComponent(m[2] ?? '');
    } catch {
      return void res.writeHead(400, headers).end();
    }
    const file = this.resolveInside(path.join(mod.dir, 'pages'), rel || 'index.html');
    if (!file) return void res.writeHead(404, headers).end();
    const mime = MIME[path.extname(file).toLowerCase()];
    if (!mime) return void res.writeHead(403, headers).end();
    if (mime.startsWith('text/html')) {
      headers['Content-Security-Policy'] =
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
    }
    this.sendFile(res, file, headers, mime);
  }

  private handleApi(modId: string, req: http.IncomingMessage, res: http.ServerResponse, headers: Record<string, string>): void {
    const json = (status: number, body: unknown) => res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(body));
    if (req.headers['x-adapt-key'] !== this.pageKey(modId)) return void json(403, { ok: false, error: 'Open this page from Adapt (missing or wrong key).' });
    const origin = req.headers.origin;
    if (origin !== undefined && origin !== `http://${req.headers.host ?? ''}`) return void json(403, { ok: false, error: 'Cross-origin requests are not allowed.' });
    if (!String(req.headers['content-type'] ?? '').startsWith('application/json')) return void json(415, { ok: false, error: 'Content-Type must be application/json' });
    let size = 0;
    const chunks: Buffer[] = [];
    let aborted = false;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_API_BODY && !aborted) {
        aborted = true;
        json(413, { ok: false, error: 'Request too large' });
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (aborted) return;
      let body: { method?: unknown; params?: unknown };
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { method?: unknown; params?: unknown };
      } catch {
        return void json(400, { ok: false, error: 'Body must be JSON' });
      }
      if (typeof body.method !== 'string' || !/^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/.test(body.method)) return void json(400, { ok: false, error: 'Invalid method' });
      this.d.callMod(modId, body.method, body.params ?? null).then(
        (value) => json(200, { ok: true, value: value ?? null }),
        (err: unknown) => json(200, { ok: false, error: err instanceof Error ? err.message : String(err) }),
      );
    });
  }

  /** Resolve `rel` inside `base`, following symlinks only if they stay inside. Null if outside/missing. */
  private resolveInside(base: string, rel: string): string | null {
    if (rel.includes('\0') || rel.split(/[\\/]/).includes('..')) return null;
    let realBase: string;
    let real: string;
    try {
      realBase = fs.realpathSync(base);
      real = fs.realpathSync(path.resolve(base, rel));
    } catch {
      return null;
    }
    if (real !== realBase && !real.startsWith(realBase + path.sep)) return null;
    try {
      return fs.statSync(real).isFile() ? real : null;
    } catch {
      return null;
    }
  }

  private sendFile(res: http.ServerResponse, file: string, headers: Record<string, string>, mime = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream'): void {
    fs.readFile(file, (err, buf) => {
      if (err) return void res.writeHead(404, headers).end();
      res.writeHead(200, { ...headers, 'Content-Type': mime, 'Content-Length': String(buf.length) }).end(buf);
    });
  }

  // ------------------------------------------------------------------ feed (SSE)

  private openFeed(modId: string, req: http.IncomingMessage, res: http.ServerResponse, headers: Record<string, string>): void {
    const existing = [...this.clients].filter((c) => c.modId === modId).length;
    if (existing >= MAX_CLIENTS_PER_MOD) return void res.writeHead(429, headers).end('Too many display clients for this mod');
    res.writeHead(200, { ...headers, 'Content-Type': 'text/event-stream; charset=utf-8', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write('retry: 2000\n\n');
    const client: Client = { modId, res };
    this.clients.add(client);
    req.on('close', () => {
      this.clients.delete(client);
      this.emit('change');
    });
    const mod = this.d.getMod(modId);
    const status: ModStatus = mod?.status ?? 'invalid';
    this.lastStatus.set(modId, status);
    this.write(client, { type: 'hello', apiVersion: 1, mod: mod ? { id: mod.id, name: mod.name } : { id: modId, name: modId }, status, active: ACTIVE.includes(status) });
    if (ACTIVE.includes(status)) this.sendState(client);
    if (this.lastData.has(modId)) this.write(client, { type: 'data', data: this.lastData.get(modId) });
    this.emit('change');
  }

  private sendState(c: Client): void {
    const mod = this.d.getMod(c.modId);
    const st = this.d.matchState();
    if (st && mod?.permissions.includes('events')) this.write(c, { type: 'event', name: 'match_state', t: st.t, seq: st.seq, apiVersion: st.apiVersion, data: st.data });
  }

  private write(c: Client, msg: unknown): void {
    if (c.res.writableLength > MAX_BUFFERED) {
      // Slow client: drop it; EventSource reconnects and gets a fresh snapshot.
      c.res.destroy();
      this.clients.delete(c);
      return;
    }
    c.res.write(`data: ${JSON.stringify(msg)}\n\n`);
  }
}
