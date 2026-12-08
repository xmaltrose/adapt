// Read-only CDP observer for the Autodarts view.
// Only Network.enable / Network.getResponseBody / Target.setAutoAttach are used — never Runtime.evaluate,
// Fetch interception or anything that modifies the page. If anything here fails, the page keeps working.

import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import type { FrameDirection } from '../../shared/ipc';
import type { Logger } from '../logger';
import { isCapturedSocketUrl, hostOf } from './constants';
import { parseFramePayload, type ParsedPayload } from './frame-parse';

export interface RawFrame {
  seq: number;
  /** Wall-clock ms. */
  t: number;
  /** CDP monotonic timestamp (seconds). */
  cdpTs: number;
  dir: FrameDirection;
  socketId: string;
  url: string;
  opcode: number;
  size: number;
  payload: ParsedPayload;
}

export interface SocketInfo {
  id: string;
  url: string;
  open: boolean;
  captured: boolean;
  frames: number;
  createdAt: number;
  closedAt: number | null;
  /** 'page' or the CDP target type (worker, iframe, …) that owns the socket. */
  target: string;
}

export type SnifferStatus = { status: 'attached' | 'detached' | 'error'; detail: string | null };

interface SnifferEvents {
  frame: [RawFrame];
  socket: [SocketInfo];
  status: [SnifferStatus];
  /** Every CDP event, for other read-only consumers (the version guard). sessionId is '' for the page itself. */
  cdp: [method: string, params: Record<string, unknown>, sessionId: string];
}

const MAX_SOCKETS = 50;
const COMMAND_TIMEOUT_MS = 5000;

/** CDP commands can stall (e.g. while no renderer exists); never let that block the app. */
function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} timed out`)), ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}
const RETRY_DELAYS_MS = [500, 1000, 2000, 5000, 10000, 30000];

export class CdpSniffer extends EventEmitter<SnifferEvents> {
  private readonly sockets = new Map<string, SocketInfo>();
  private readonly sessions = new Map<string, string>(); // sessionId -> target type
  private seq = 0;
  private retry = 0;
  private retryTimer: NodeJS.Timeout | null = null;
  private stopped = false;
  private _status: SnifferStatus = { status: 'detached', detail: null };

  constructor(
    private readonly wc: WebContents,
    private readonly log: Logger,
  ) {
    super();
    this.wc.debugger.on('message', (_e, method, params, sessionId) => {
      try {
        this.onMessage(method, (params ?? {}) as Record<string, unknown>, sessionId || '');
      } catch (err) {
        this.log.warn('cdp message handler failed', method, err);
      }
    });
    this.wc.debugger.on('detach', (_e, reason) => {
      this.sessions.clear();
      this.setStatus({ status: 'detached', detail: reason });
      this.log.warn('debugger detached:', reason);
      this.scheduleReattach();
    });
  }

  get status(): SnifferStatus {
    return this._status;
  }

  get extraTargets(): number {
    return this.sessions.size;
  }

  listSockets(): SocketInfo[] {
    return [...this.sockets.values()];
  }

  async start(): Promise<void> {
    this.stopped = false;
    await this.attach();
  }

  stop(): void {
    this.stopped = true;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    try {
      if (this.wc.debugger.isAttached()) this.wc.debugger.detach();
    } catch {
      /* ignore */
    }
  }

  /** Fetch a response body (used by the version guard for the main document). */
  async getResponseBody(requestId: string, sessionId = ''): Promise<string | null> {
    try {
      const res = (await withTimeout(
        this.wc.debugger.sendCommand('Network.getResponseBody', { requestId }, sessionId || undefined),
        COMMAND_TIMEOUT_MS,
        'Network.getResponseBody',
      )) as {
        body: string;
        base64Encoded: boolean;
      };
      return res.base64Encoded ? Buffer.from(res.body, 'base64').toString('utf8') : res.body;
    } catch (err) {
      this.log.debug('getResponseBody failed', err);
      return null;
    }
  }

  /** A response body as bytes (images and other binary data), read like getResponseBody. */
  async getResponseBodyBytes(requestId: string, sessionId = ''): Promise<Buffer | null> {
    try {
      const res = (await withTimeout(
        this.wc.debugger.sendCommand('Network.getResponseBody', { requestId }, sessionId || undefined),
        COMMAND_TIMEOUT_MS,
        'Network.getResponseBody',
      )) as { body: string; base64Encoded: boolean };
      return Buffer.from(res.body, res.base64Encoded ? 'base64' : 'utf8');
    } catch (err) {
      this.log.debug('getResponseBody failed', err);
      return null;
    }
  }

  /** Called when the renderer was replaced (crash / reload after crash): socket state is stale. */
  resetSockets(): void {
    for (const s of this.sockets.values()) {
      if (s.open) {
        s.open = false;
        s.closedAt = Date.now();
        this.emit('socket', { ...s });
      }
    }
  }

  private async attach(): Promise<void> {
    if (this.stopped || this.wc.isDestroyed()) return;
    try {
      if (!this.wc.debugger.isAttached()) this.wc.debugger.attach('1.3');
      await withTimeout(this.wc.debugger.sendCommand('Network.enable', {}), COMMAND_TIMEOUT_MS, 'Network.enable');
      await withTimeout(
        this.wc.debugger.sendCommand('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: true }),
        COMMAND_TIMEOUT_MS,
        'Target.setAutoAttach',
      );
      this.retry = 0;
      this.setStatus({ status: 'attached', detail: null });
      this.log.info('debugger attached');
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      this.setStatus({ status: 'error', detail });
      this.log.warn('debugger attach failed:', detail);
      this.scheduleReattach();
    }
  }

  private scheduleReattach(): void {
    if (this.stopped || this.wc.isDestroyed() || this.retryTimer) return;
    const delay = RETRY_DELAYS_MS[Math.min(this.retry, RETRY_DELAYS_MS.length - 1)] ?? 30000;
    this.retry++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.attach();
    }, delay);
  }

  private setStatus(s: SnifferStatus): void {
    this._status = s;
    this.emit('status', s);
  }

  private key(sessionId: string, requestId: unknown): string {
    return `${sessionId || 'page'}:${String(requestId)}`;
  }

  private onMessage(method: string, params: Record<string, unknown>, sessionId: string): void {
    switch (method) {
      case 'Target.attachedToTarget': {
        const sid = params.sessionId as string | undefined;
        const type = (params.targetInfo as { type?: string } | undefined)?.type ?? 'unknown';
        if (sid) {
          this.sessions.set(sid, type);
          this.log.debug('auto-attached target', type);
          // Workers / OOP iframes may open WebSockets too; enable Network there as well.
          this.wc.debugger.sendCommand('Network.enable', {}, sid).catch(() => undefined);
          if (params.waitingForDebugger) this.wc.debugger.sendCommand('Runtime.runIfWaitingForDebugger', {}, sid).catch(() => undefined);
        }
        break;
      }
      case 'Target.detachedFromTarget': {
        const sid = params.sessionId as string | undefined;
        if (sid) this.sessions.delete(sid);
        break;
      }
      case 'Network.webSocketCreated': {
        const url = String(params.url ?? '');
        const id = this.key(sessionId, params.requestId);
        const info: SocketInfo = {
          id,
          url,
          open: true,
          captured: isCapturedSocketUrl(url),
          frames: 0,
          createdAt: Date.now(),
          closedAt: null,
          target: sessionId ? (this.sessions.get(sessionId) ?? 'unknown') : 'page',
        };
        this.sockets.set(id, info);
        this.pruneSockets();
        this.log.info(`websocket opened (${info.captured ? 'captured' : 'ignored'}) host=${hostOf(url) ?? '?'} target=${info.target}`);
        this.emit('socket', { ...info });
        break;
      }
      case 'Network.webSocketClosed': {
        const s = this.sockets.get(this.key(sessionId, params.requestId));
        if (s) {
          s.open = false;
          s.closedAt = Date.now();
          this.emit('socket', { ...s });
        }
        break;
      }
      case 'Network.webSocketFrameReceived':
      case 'Network.webSocketFrameSent': {
        const s = this.sockets.get(this.key(sessionId, params.requestId));
        if (!s?.captured) break;
        const response = (params.response ?? {}) as { opcode?: number; payloadData?: string };
        const data = typeof response.payloadData === 'string' ? response.payloadData : '';
        const opcode = typeof response.opcode === 'number' ? response.opcode : 1;
        s.frames++;
        this.emit('frame', {
          seq: ++this.seq,
          t: Date.now(),
          cdpTs: typeof params.timestamp === 'number' ? params.timestamp : 0,
          dir: method === 'Network.webSocketFrameReceived' ? 'in' : 'out',
          socketId: s.id,
          url: s.url,
          opcode,
          size: data.length,
          payload: parseFramePayload(opcode, data),
        });
        if (s.frames === 1 || s.frames % 50 === 0) this.emit('socket', { ...s });
        break;
      }
      case 'Network.webSocketFrameError':
        this.log.debug('websocket frame error', params.errorMessage);
        break;
      default:
        break;
    }
    this.emit('cdp', method, params, sessionId);
  }

  private pruneSockets(): void {
    if (this.sockets.size <= MAX_SOCKETS) return;
    for (const [id, s] of this.sockets) {
      if (!s.open) this.sockets.delete(id);
      if (this.sockets.size <= MAX_SOCKETS) break;
    }
  }
}
