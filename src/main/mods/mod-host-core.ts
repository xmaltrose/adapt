// Mod host logic: one worker_thread per mod, heartbeat watchdog, error limits, storage persistence.
// Transport-agnostic so it runs inside Electron's utilityProcess and in plain Node for tests.

import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { MAX_CONSECUTIVE_ERRORS, type HostToMain, type HostToWorker, type MainToHost, type ModStartSpec, type WorkerData, type WorkerToHost } from './protocol';

export interface HostOptions {
  heartbeatMs?: number;
  /** A worker that hasn't answered a ping for this long is terminated. */
  unresponsiveMs?: number;
  destroyTimeoutMs?: number;
  memoryLimitMb?: number;
}

/** Services the host answers itself (e.g. WLED in Step 6). Return value is sent back to the mod. */
export type HostService = (modId: string, args: unknown[]) => Promise<unknown>;

interface Slot {
  spec: ModStartSpec;
  worker: Worker;
  state: 'starting' | 'running' | 'stopping';
  lastPong: number;
  pingSeq: number;
  subscriptions: Set<string>;
  stopReason: string | null;
  failed: boolean;
}

function readJson(file: string): Record<string, unknown> {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8')) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function writeJsonAtomic(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
}

export class ModHostCore {
  private readonly slots = new Map<string, Slot>();
  private readonly heartbeat: NodeJS.Timeout;
  private readonly opts: Required<HostOptions>;
  private serviceSeq = 0;
  private readonly pendingService = new Map<number, { slotId: string; callId: number }>();

  constructor(
    private readonly send: (msg: HostToMain) => void,
    private readonly workerScript: string,
    private readonly services: Record<string, HostService> = {},
    opts: HostOptions = {},
  ) {
    this.opts = { heartbeatMs: 2000, unresponsiveMs: 5000, destroyTimeoutMs: 1000, memoryLimitMb: 96, ...opts };
    this.heartbeat = setInterval(() => this.tick(), this.opts.heartbeatMs);
    this.heartbeat.unref?.();
  }

  handle(msg: MainToHost): void {
    switch (msg.type) {
      case 'start':
        this.start(msg.mod);
        break;
      case 'stop':
        void this.stop(msg.id, msg.reason, 'stopped');
        break;
      case 'event':
        for (const id of msg.targets) {
          const s = this.slots.get(id);
          if (s?.state === 'running' && s.subscriptions.has(msg.env.name)) this.post(s, { type: 'event', env: msg.env });
        }
        break;
      case 'settings': {
        const s = this.slots.get(msg.id);
        if (s) {
          s.spec.settings = msg.settings;
          this.post(s, { type: 'settings', settings: msg.settings });
        }
        break;
      }
      case 'stats':
        for (const s of this.slots.values()) {
          if (!s.spec.permissions.includes('stats')) continue;
          s.spec.stats = msg.stats;
          this.post(s, { type: 'stats', stats: msg.stats });
        }
        break;
      case 'request': {
        const s = this.slots.get(msg.id);
        if (s?.state === 'running') this.post(s, { type: 'request', reqId: msg.reqId, method: msg.method, params: msg.params });
        else this.send({ type: 'response', id: msg.id, reqId: msg.reqId, ok: false, error: 'mod is not running' });
        break;
      }
      case 'action': {
        const s = this.slots.get(msg.id);
        if (s?.state === 'running') this.post(s, { type: 'action', action: msg.action });
        break;
      }
      case 'service-result': {
        const p = this.pendingService.get(msg.callId);
        if (!p) break;
        this.pendingService.delete(msg.callId);
        const s = this.slots.get(p.slotId);
        if (s) this.post(s, { type: 'result', callId: p.callId, ok: msg.ok, value: msg.value, error: msg.error });
        break;
      }
      case 'shutdown':
        void this.shutdown();
        break;
    }
  }

  async shutdown(): Promise<void> {
    clearInterval(this.heartbeat);
    await Promise.all([...this.slots.keys()].map((id) => this.stop(id, 'shutdown', 'stopped')));
  }

  private start(spec: ModStartSpec): void {
    if (this.slots.has(spec.id)) return;
    const workerData: WorkerData = {
      id: spec.id,
      mainPath: spec.mainPath,
      permissions: spec.permissions,
      settings: spec.settings,
      storage: spec.permissions.includes('storage') ? readJson(spec.storageFile) : {},
      stats: spec.permissions.includes('stats') ? (spec.stats ?? { modes: {}, advanced: {} }) : { modes: {}, advanced: {} },
    };
    let worker: Worker;
    try {
      worker = new Worker(this.workerScript, {
        workerData,
        stdout: true,
        stderr: true,
        resourceLimits: { maxOldGenerationSizeMb: this.opts.memoryLimitMb, maxYoungGenerationSizeMb: 16, stackSizeMb: 4 },
      });
    } catch (err) {
      this.send({ type: 'status', id: spec.id, status: 'error', detail: `could not start: ${String(err)}` });
      return;
    }
    const slot: Slot = { spec, worker, state: 'starting', lastPong: Date.now(), pingSeq: 0, subscriptions: new Set(), stopReason: null, failed: false };
    this.slots.set(spec.id, slot);

    const pipeLines = (stream: NodeJS.ReadableStream, level: 'info' | 'error') => {
      let buf = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk: string) => {
        buf += chunk;
        let i: number;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 1);
          if (line.trim()) this.send({ type: 'log', id: spec.id, level, message: line.slice(0, 2000) });
        }
        if (buf.length > 8000) buf = buf.slice(-8000);
      });
    };
    pipeLines(worker.stdout, 'info');
    pipeLines(worker.stderr, 'error');

    worker.on('message', (m: WorkerToHost) => this.onWorkerMessage(slot, m));
    worker.on('error', (err) => {
      const oom = /ERR_WORKER_OUT_OF_MEMORY|out of memory/i.test(String((err as NodeJS.ErrnoException).code ?? err.message));
      this.fail(slot, oom ? `ran out of memory (limit ${this.opts.memoryLimitMb} MB)` : `crashed: ${err.message}`);
    });
    worker.on('exit', (code) => {
      if (this.slots.get(spec.id) === slot) this.slots.delete(spec.id);
      if (slot.failed) return;
      if (slot.state === 'stopping') {
        this.send({ type: 'status', id: spec.id, status: 'stopped', detail: slot.stopReason ?? undefined });
      } else {
        this.send({ type: 'status', id: spec.id, status: 'error', detail: `exited unexpectedly (code ${code})` });
      }
    });
  }

  private onWorkerMessage(slot: Slot, m: WorkerToHost): void {
    const id = slot.spec.id;
    switch (m.type) {
      case 'ready':
        slot.state = 'running';
        slot.lastPong = Date.now();
        this.send({ type: 'status', id, status: 'running' });
        break;
      case 'init-failed':
        this.fail(slot, `init failed: ${m.message}`);
        break;
      case 'pong':
        slot.lastPong = Date.now();
        break;
      case 'log':
        this.send({ type: 'log', id, level: m.level, message: m.message });
        break;
      case 'error':
        this.send({ type: 'log', id, level: 'error', message: m.message });
        if (m.consecutive >= MAX_CONSECUTIVE_ERRORS) this.fail(slot, `${MAX_CONSECUTIVE_ERRORS} errors in a row — last: ${m.message.split('\n')[0]}`);
        break;
      case 'subscriptions':
        slot.subscriptions = new Set(m.events);
        this.send({ type: 'subscriptions', id, events: m.events });
        break;
      case 'storage':
        if (!slot.spec.permissions.includes('storage')) break;
        try {
          writeJsonAtomic(slot.spec.storageFile, m.data);
        } catch (err) {
          this.send({ type: 'log', id, level: 'error', message: `storage write failed: ${String(err)}` });
        }
        break;
      case 'display':
        this.send({ type: 'display', id, data: m.data });
        break;
      case 'status-text':
        this.send({ type: 'status-text', id, text: m.text });
        break;
      case 'response':
        this.send({ type: 'response', id, reqId: m.reqId, ok: m.ok, value: m.value, error: m.error });
        break;
      case 'call': {
        const svc = this.services[m.api];
        if (svc) {
          svc(id, m.args).then(
            (value) => this.post(slot, { type: 'result', callId: m.callId, ok: true, value }),
            (err: unknown) => this.post(slot, { type: 'result', callId: m.callId, ok: false, error: err instanceof Error ? err.message : String(err) }),
          );
        } else {
          // Not a host service: ask main (it may own the capability).
          const callId = ++this.serviceSeq;
          this.pendingService.set(callId, { slotId: id, callId: m.callId });
          this.send({ type: 'service-call', callId, id, api: m.api, args: m.args });
        }
        break;
      }
      case 'destroyed':
        void slot.worker.terminate();
        break;
    }
  }

  private post(slot: Slot, m: HostToWorker): void {
    try {
      slot.worker.postMessage(m);
    } catch {
      /* worker gone */
    }
  }

  private fail(slot: Slot, detail: string): void {
    if (slot.failed) return;
    slot.failed = true;
    this.send({ type: 'status', id: slot.spec.id, status: 'error', detail });
    if (this.slots.get(slot.spec.id) === slot) this.slots.delete(slot.spec.id);
    void slot.worker.terminate();
  }

  /** Graceful stop: destroy() with a deadline, then terminate. */
  private stop(id: string, reason: string, _status: 'stopped'): Promise<void> {
    const slot = this.slots.get(id);
    if (!slot) {
      this.send({ type: 'status', id, status: 'stopped', detail: reason });
      return Promise.resolve();
    }
    if (slot.state === 'stopping') return Promise.resolve();
    slot.state = 'stopping';
    slot.stopReason = reason;
    return new Promise((resolve) => {
      const timer = setTimeout(() => void slot.worker.terminate(), this.opts.destroyTimeoutMs);
      slot.worker.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      this.post(slot, { type: 'destroy' });
    });
  }

  private tick(): void {
    const now = Date.now();
    for (const slot of this.slots.values()) {
      if (slot.failed || slot.state === 'stopping') continue;
      if (now - slot.lastPong > this.opts.unresponsiveMs) {
        this.fail(slot, slot.state === 'starting' ? 'did not finish starting (stuck in init?)' : 'stopped responding (stuck in a loop?)');
        continue;
      }
      this.post(slot, { type: 'ping', n: ++slot.pingSeq });
    }
  }
}
