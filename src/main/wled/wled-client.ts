// WLED client shared by all mods (runs in the mod host process).
// Persistent WebSocket per device (ws://<host>/ws) for low latency, HTTP fallback (POST /json/state),
// automatic reconnect with back-off. Uses Node's built-in WebSocket/fetch — no extra dependencies.

const HOST_RE = /^(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)*[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?::\d{1,5})?$/;
const HTTP_TIMEOUT_MS = 2000;
const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10000, 30000];
const IDLE_CLOSE_MS = 10 * 60_000;
const GET_PATHS: readonly string[] = ['/json/info', '/json/state', '/json/eff', '/json/pal', '/json/fxdata', '/presets.json'];

export type WledTransport = 'ws' | 'http';

export interface WledDeviceStatus {
  host: string;
  connected: boolean;
  lastError: string | null;
  lastSentAt: number | null;
  via: WledTransport | null;
}

interface Conn {
  host: string;
  ws: WebSocket | null;
  open: boolean;
  retry: number;
  retryTimer: ReturnType<typeof setTimeout> | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  status: WledDeviceStatus;
}

/** Normalizes "http://10.0.0.5/", "wled.local", "10.0.0.5:80" → "10.0.0.5" / "wled.local" / "10.0.0.5:80". */
export function normalizeHost(input: unknown): string {
  if (typeof input !== 'string') throw new Error('WLED host must be a string');
  const h = input.trim().replace(/^(https?|wss?):\/\//i, '').replace(/\/.*$/, '');
  if (!h || !HOST_RE.test(h)) throw new Error(`Invalid WLED host "${input}"`);
  return h.toLowerCase();
}

type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal: AbortSignal },
) => Promise<{ ok: boolean; status: number; json?: () => Promise<unknown> }>;

export class WledClient {
  private readonly conns = new Map<string, Conn>();

  constructor(
    private readonly opts: {
      WebSocketImpl?: typeof WebSocket | undefined;
      fetchImpl?: FetchLike;
    } = {},
  ) {}

  private get WS(): typeof WebSocket | undefined {
    return 'WebSocketImpl' in this.opts ? this.opts.WebSocketImpl : (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
  }

  async sendJson(rawHost: unknown, payload: unknown): Promise<{ via: WledTransport }> {
    const host = normalizeHost(rawHost);
    if (payload === null || typeof payload !== 'object') throw new Error('WLED payload must be a JSON object');
    const body = JSON.stringify(payload);
    if (body.length > 16 * 1024) throw new Error('WLED payload too large');
    const c = this.conn(host);
    this.touch(c);
    if (c.open && c.ws) {
      try {
        c.ws.send(body);
        this.mark(c, 'ws', null);
        return { via: 'ws' };
      } catch (err) {
        c.open = false;
        this.mark(c, null, String(err));
      }
    }
    this.connect(c);
    await this.httpPost(c, body);
    return { via: 'http' };
  }

  triggerPreset(host: unknown, presetId: unknown): Promise<{ via: WledTransport }> {
    if (typeof presetId !== 'number' || !Number.isInteger(presetId) || presetId < 1 || presetId > 250) {
      return Promise.reject(new Error('presetId must be an integer 1–250'));
    }
    return this.sendJson(host, { ps: presetId });
  }

  /** Read-only GET of a whitelisted WLED JSON endpoint (presets, effects, palettes, info). */
  async getJson(rawHost: unknown, rawPath: unknown): Promise<unknown> {
    const host = normalizeHost(rawHost);
    if (typeof rawPath !== 'string' || !GET_PATHS.includes(rawPath)) throw new Error(`WLED path not allowed: ${String(rawPath)} (allowed: ${GET_PATHS.join(', ')})`);
    const c = this.conn(host);
    const f = this.opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), HTTP_TIMEOUT_MS * 2);
    try {
      const res = await f(`http://${host}${rawPath}`, { method: 'GET', headers: {}, signal: ctrl.signal });
      if (!res.ok || !res.json) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      c.status.lastError = null;
      return data;
    } catch (err) {
      const msg = ctrl.signal.aborted ? `no answer from ${host}` : err instanceof Error ? err.message : String(err);
      c.status.lastError = msg;
      throw new Error(`WLED ${host}: ${msg}`);
    } finally {
      clearTimeout(t);
    }
  }

  status(rawHost?: unknown): WledDeviceStatus[] {
    if (rawHost !== undefined) {
      const c = this.conns.get(normalizeHost(rawHost));
      return c ? [{ ...c.status }] : [];
    }
    return [...this.conns.values()].map((c) => ({ ...c.status }));
  }

  close(): void {
    for (const c of this.conns.values()) this.drop(c);
    this.conns.clear();
  }

  // ------------------------------------------------------------------ internals

  private conn(host: string): Conn {
    let c = this.conns.get(host);
    if (!c) {
      c = { host, ws: null, open: false, retry: 0, retryTimer: null, idleTimer: null, status: { host, connected: false, lastError: null, lastSentAt: null, via: null } };
      this.conns.set(host, c);
    }
    return c;
  }

  private mark(c: Conn, via: WledTransport | null, error: string | null): void {
    if (via) {
      c.status.via = via;
      c.status.lastSentAt = Date.now();
    }
    c.status.lastError = error;
    c.status.connected = c.open;
  }

  /** Close idle connections so unused devices don't keep sockets open forever. */
  private touch(c: Conn): void {
    if (c.idleTimer) clearTimeout(c.idleTimer);
    c.idleTimer = setTimeout(() => this.drop(c), IDLE_CLOSE_MS);
    (c.idleTimer as { unref?: () => void }).unref?.();
  }

  private drop(c: Conn): void {
    if (c.retryTimer) clearTimeout(c.retryTimer);
    if (c.idleTimer) clearTimeout(c.idleTimer);
    c.retryTimer = null;
    try {
      c.ws?.close();
    } catch {
      /* ignore */
    }
    c.ws = null;
    c.open = false;
    c.status.connected = false;
  }

  private connect(c: Conn): void {
    const WS = this.WS;
    if (!WS || c.ws || c.retryTimer) return;
    let ws: WebSocket;
    try {
      ws = new WS(`ws://${c.host}/ws`);
    } catch (err) {
      this.mark(c, null, String(err));
      return;
    }
    c.ws = ws;
    ws.onopen = () => {
      c.open = true;
      c.retry = 0;
      c.status.connected = true;
    };
    ws.onmessage = () => {
      /* WLED pushes state updates; not needed */
    };
    ws.onerror = () => {
      c.status.lastError = 'WebSocket error';
    };
    ws.onclose = () => {
      const wasActive = c.ws === ws;
      c.ws = null;
      c.open = false;
      c.status.connected = false;
      if (!wasActive || !c.idleTimer) return;
      const delay = RECONNECT_DELAYS_MS[Math.min(c.retry, RECONNECT_DELAYS_MS.length - 1)] ?? 30000;
      c.retry++;
      c.retryTimer = setTimeout(() => {
        c.retryTimer = null;
        this.connect(c);
      }, delay);
      (c.retryTimer as { unref?: () => void }).unref?.();
    };
  }

  private async httpPost(c: Conn, body: string): Promise<void> {
    const f = this.opts.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), HTTP_TIMEOUT_MS);
    try {
      const res = await f(`http://${c.host}/json/state`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      this.mark(c, 'http', null);
    } catch (err) {
      const msg = ctrl.signal.aborted ? `no answer from ${c.host} within ${HTTP_TIMEOUT_MS} ms` : err instanceof Error ? err.message : String(err);
      this.mark(c, null, msg);
      throw new Error(`WLED ${c.host}: ${msg}`);
    } finally {
      clearTimeout(t);
    }
  }
}
