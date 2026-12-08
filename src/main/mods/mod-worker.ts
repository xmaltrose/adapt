// Runs inside a worker_thread, one per mod. Builds the Mod SDK (`ctx`) and loads the mod's main.js.
// Everything the mod does goes through message passing — it shares no memory with the app.
// NOTE: this is failure isolation, not a security sandbox (Node built-ins are reachable from mod code).

import { createRequire } from 'node:module';
import { parentPort, workerData } from 'node:worker_threads';
import { EVENT_API_VERSION, ADAPT_EVENT_NAMES, eventPermission, type AdaptEventEnvelope, type AdaptEventName } from '../../shared/events';
import type { ModPermission } from '../../shared/mods';
import type { AdvancedStatsSnapshot, StatsByMode, StatsData, StatsSnapshot } from '../../shared/stats';
import type { HostToWorker, WorkerData, WorkerToHost } from './protocol';

const port = parentPort;
if (!port) throw new Error('mod-worker must run in a worker thread');
const data = workerData as WorkerData;
const post = (m: WorkerToHost) => port.postMessage(m);

type Handler = (payload: unknown, meta: { apiVersion: number; t: number; seq: number; name: string }) => unknown;
const handlers = new Map<string, Set<Handler>>();
const settingsListeners = new Set<(s: Record<string, unknown>) => unknown>();
const actionHandlers = new Map<string, Set<() => unknown>>();
const pageHandlers = new Map<string, (params: unknown) => unknown>();
let settings = Object.freeze({ ...data.settings });
const storage: Record<string, unknown> = { ...data.storage };
let stats: StatsData = deepFreeze({ modes: { ...data.stats?.modes }, advanced: { ...data.stats?.advanced } });
const statsListeners = new Set<(s: StatsByMode) => unknown>();
let consecutive = 0;
let destroyFn: (() => unknown) | undefined;

function fmt(err: unknown): string {
  if (err instanceof Error) return err.stack ? err.stack.split('\n').slice(0, 4).join('\n') : `${err.name}: ${err.message}`;
  try {
    return typeof err === 'string' ? err : JSON.stringify(err);
  } catch {
    return String(err);
  }
}

function reportError(err: unknown): void {
  consecutive++;
  post({ type: 'error', message: fmt(err), consecutive });
}

/** Run mod code: sync throws and async rejections both count as errors; success resets the counter. */
function guarded(fn: () => unknown): void {
  try {
    const r = fn();
    if (r && typeof (r as Promise<unknown>).then === 'function') {
      (r as Promise<unknown>).then(() => {
        consecutive = 0;
      }, reportError);
    } else {
      consecutive = 0;
    }
  } catch (err) {
    reportError(err);
  }
}

process.on('uncaughtException', reportError);
process.on('unhandledRejection', reportError);

function need(p: ModPermission): void {
  if (!data.permissions.includes(p)) throw new Error(`Permission "${p}" is not declared in this mod's manifest.json`);
}

// ---- rate limiting for chatty APIs
function limiter(perSecond: number): () => boolean {
  let windowStart = Date.now();
  let count = 0;
  return () => {
    const now = Date.now();
    if (now - windowStart >= 1000) {
      windowStart = now;
      count = 0;
    }
    return ++count <= perSecond;
  };
}
const logLimit = limiter(50);
const displayLimit = limiter(30);

// ---- service calls (wled, …) answered by the host
let callSeq = 0;
const calls = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
function call(api: string, args: unknown[]): Promise<unknown> {
  const callId = ++callSeq;
  return new Promise((resolve, reject) => {
    calls.set(callId, { resolve, reject });
    post({ type: 'call', callId, api, args });
  });
}

function logFn(level: 'info' | 'warn' | 'error') {
  return (...args: unknown[]) => {
    if (!logLimit()) return;
    const message = args.map((a) => (typeof a === 'string' ? a : fmt(a))).join(' ').slice(0, 4000);
    post({ type: 'log', level, message });
  };
}

function syncSubscriptions(): void {
  post({ type: 'subscriptions', events: [...handlers.entries()].filter(([, s]) => s.size > 0).map(([k]) => k) });
}

let storageTimer: NodeJS.Timeout | null = null;

const ctx = Object.freeze({
  id: data.id,
  apiVersion: EVENT_API_VERSION,
  get settings() {
    return settings;
  },
  onSettingsChange(fn: (s: Record<string, unknown>) => unknown) {
    settingsListeners.add(fn);
    return () => settingsListeners.delete(fn);
  },
  on(event: AdaptEventName, fn: Handler) {
    if (!ADAPT_EVENT_NAMES.includes(event)) throw new Error(`Unknown event "${String(event)}". Known: ${ADAPT_EVENT_NAMES.join(', ')}`);
    need(eventPermission(event));
    if (typeof fn !== 'function') throw new Error('ctx.on(event, handler): handler must be a function');
    let set = handlers.get(event);
    if (!set) handlers.set(event, (set = new Set()));
    set.add(fn);
    syncSubscriptions();
    return () => {
      set.delete(fn);
      syncSubscriptions();
    };
  },
  storage: Object.freeze({
    get(key: string): unknown {
      need('storage');
      const v = storage[key];
      return v === undefined ? undefined : (JSON.parse(JSON.stringify(v)) as unknown);
    },
    set(key: string, value: unknown): void {
      need('storage');
      if (typeof key !== 'string' || !key) throw new Error('storage key must be a non-empty string');
      if (value === undefined) delete storage[key];
      else storage[key] = JSON.parse(JSON.stringify(value)) as unknown;
      if (JSON.stringify(storage).length > 1024 * 1024) {
        delete storage[key];
        throw new Error('mod storage is limited to 1 MB');
      }
      if (storageTimer) clearTimeout(storageTimer);
      storageTimer = setTimeout(() => post({ type: 'storage', data: storage }), 200);
    },
    keys(): string[] {
      need('storage');
      return Object.keys(storage);
    },
  }),
  onAction(actionId: string, fn: () => unknown) {
    if (typeof fn !== 'function') throw new Error('ctx.onAction(id, handler): handler must be a function');
    let set = actionHandlers.get(actionId);
    if (!set) actionHandlers.set(actionId, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  },
  /** Answer requests from the mod's own pages (adaptPage.call(method, params)). */
  pages: Object.freeze({
    handle(method: string, fn: (params: unknown) => unknown) {
      if (typeof method !== 'string' || !method) throw new Error('ctx.pages.handle(method, handler): method must be a string');
      if (typeof fn !== 'function') throw new Error('ctx.pages.handle(method, handler): handler must be a function');
      pageHandlers.set(method, fn);
      return () => pageHandlers.delete(method);
    },
  }),
  status: Object.freeze({
    set(text: string | null) {
      post({ type: 'status-text', text: text === null || text === undefined ? null : String(text).slice(0, 200) });
    },
  }),
  wled: Object.freeze({
    triggerPreset(host: string, presetId: number) {
      need('wled');
      return call('wled.triggerPreset', [host, presetId]);
    },
    sendJson(host: string, payload: unknown) {
      need('wled');
      return call('wled.sendJson', [host, payload]);
    },
    discover() {
      need('wled');
      return call('wled.discover', []);
    },
    getJson(host: string, path: string) {
      need('wled');
      return call('wled.getJson', [host, path]);
    },
    status(host?: string) {
      need('wled');
      return call('wled.status', host === undefined ? [] : [host]);
    },
  }),
  display: Object.freeze({
    send(payload: unknown) {
      need('display');
      if (!displayLimit()) throw new Error('ctx.display.send: rate limit (30/s) exceeded');
      const json = JSON.stringify(payload);
      if (json === undefined || json.length > 64 * 1024) throw new Error('ctx.display.send: payload must be JSON and ≤ 64 KB');
      post({ type: 'display', data: JSON.parse(json) as unknown });
    },
  }),
  /** The user's Autodarts stats as their stats page shows them (cached by Adapt). Read-only. */
  stats: Object.freeze({
    get(mode = 'x01'): StatsSnapshot | null {
      need('stats');
      return stats.modes[String(mode)] ?? null;
    },
    all(): StatsByMode {
      need('stats');
      return stats.modes;
    },
    /** Advanced Statistics (Autodarts Plus) as the Statistics page loaded them; null without Plus or before. */
    advanced(mode = 'x01'): AdvancedStatsSnapshot | null {
      need('stats');
      return stats.advanced[String(mode)] ?? null;
    },
    onChange(fn: (s: StatsByMode) => unknown) {
      need('stats');
      if (typeof fn !== 'function') throw new Error('ctx.stats.onChange(handler): handler must be a function');
      statsListeners.add(fn);
      return () => statsListeners.delete(fn);
    },
  }),
  log: Object.freeze({ info: logFn('info'), warn: logFn('warn'), error: logFn('error') }),
});

function deepFreeze<T>(o: T): T {
  if (o && typeof o === 'object' && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o as object)) deepFreeze(v);
  }
  return o;
}

port.on('message', (msg: HostToWorker) => {
  switch (msg.type) {
    case 'ping':
      post({ type: 'pong', n: msg.n });
      break;
    case 'event': {
      const env = msg.env as AdaptEventEnvelope;
      const set = handlers.get(env.name);
      if (!set || set.size === 0) break;
      const payload = deepFreeze(env.data);
      const meta = Object.freeze({ apiVersion: env.apiVersion, t: env.t, seq: env.seq, name: env.name });
      for (const h of [...set]) guarded(() => h(payload, meta));
      break;
    }
    case 'stats':
      stats = deepFreeze({ modes: { ...msg.stats.modes }, advanced: { ...msg.stats.advanced } });
      for (const fn of [...statsListeners]) guarded(() => fn(stats.modes));
      break;
    case 'settings':
      settings = Object.freeze({ ...msg.settings });
      for (const fn of [...settingsListeners]) guarded(() => fn(settings));
      break;
    case 'request': {
      // Page request failures are reported to the page only; they don't count towards the error limit.
      const fn = pageHandlers.get(msg.method);
      const reply = (ok: boolean, value?: unknown, error?: string) => {
        let safeValue: unknown;
        try {
          safeValue = value === undefined ? null : (JSON.parse(JSON.stringify(value)) as unknown);
        } catch {
          ok = false;
          error = 'response is not JSON-serializable';
        }
        post({ type: 'response', reqId: msg.reqId, ok, ...(ok ? { value: safeValue } : { error }) });
      };
      if (!fn) {
        reply(false, undefined, `unknown method "${msg.method}"`);
        break;
      }
      try {
        Promise.resolve(fn(msg.params)).then(
          (v) => reply(true, v),
          (e: unknown) => reply(false, undefined, e instanceof Error ? e.message : String(e)),
        );
      } catch (e) {
        reply(false, undefined, e instanceof Error ? e.message : String(e));
      }
      break;
    }
    case 'action':
      for (const fn of [...(actionHandlers.get(msg.action) ?? [])]) guarded(fn);
      break;
    case 'result': {
      const c = calls.get(msg.callId);
      if (!c) break;
      calls.delete(msg.callId);
      if (msg.ok) c.resolve(msg.value);
      else c.reject(new Error(msg.error ?? 'call failed'));
      break;
    }
    case 'destroy': {
      handlers.clear();
      const done = () => {
        if (storageTimer) {
          clearTimeout(storageTimer);
          post({ type: 'storage', data: storage });
        }
        post({ type: 'destroyed' });
      };
      try {
        const r = destroyFn?.();
        if (r && typeof (r as Promise<unknown>).then === 'function') (r as Promise<unknown>).then(done, (e: unknown) => (reportError(e), done()));
        else done();
      } catch (err) {
        reportError(err);
        done();
      }
      break;
    }
  }
});

// ---- load and initialize the mod
void (async () => {
  try {
    const req = createRequire(data.mainPath);
    const loaded = req(data.mainPath) as unknown;
    const mod = (loaded && typeof loaded === 'object' && 'default' in loaded ? (loaded as { default: unknown }).default : loaded) as
      | { init?: (c: typeof ctx) => unknown; destroy?: () => unknown }
      | ((c: typeof ctx) => unknown);
    const init = typeof mod === 'function' ? mod : mod?.init;
    if (typeof init !== 'function') throw new Error('main.js must export init(ctx) (module.exports = { init, destroy })');
    destroyFn = typeof mod === 'object' && typeof mod.destroy === 'function' ? mod.destroy.bind(mod) : undefined;
    await init(ctx);
    post({ type: 'ready' });
  } catch (err) {
    post({ type: 'init-failed', message: fmt(err) });
  }
})();
