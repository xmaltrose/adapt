// Message types between main ⇄ mod host (utilityProcess) ⇄ mod workers (worker_threads).

import type { AdaptEventEnvelope } from '../../shared/events';
import type { ModLogLevel, ModPermission } from '../../shared/mods';
import type { StatsData } from '../../shared/stats';

export interface ModStartSpec {
  id: string;
  dir: string;
  /** Absolute path of the mod's main.js. */
  mainPath: string;
  permissions: ModPermission[];
  settings: Record<string, unknown>;
  /** JSON file for ctx.storage (owned by the host). */
  storageFile: string;
  /** The user's cached Autodarts stats (only for mods with the "stats" permission). */
  stats?: StatsData;
}

export type HostStatus = 'running' | 'stopped' | 'error';

export type MainToHost =
  | { type: 'start'; mod: ModStartSpec }
  | { type: 'stop'; id: string; reason: string }
  | { type: 'event'; env: AdaptEventEnvelope; targets: string[] }
  | { type: 'settings'; id: string; settings: Record<string, unknown> }
  | { type: 'service-result'; callId: number; ok: boolean; value?: unknown; error?: string }
  | { type: 'action'; id: string; action: string }
  | { type: 'request'; id: string; reqId: number; method: string; params: unknown }
  /** The cached Autodarts stats changed; the host passes them to mods with the "stats" permission. */
  | { type: 'stats'; stats: StatsData }
  | { type: 'shutdown' };

export type HostToMain =
  | { type: 'ready' }
  | { type: 'status'; id: string; status: HostStatus; detail?: string }
  | { type: 'log'; id: string; level: ModLogLevel; message: string }
  | { type: 'subscriptions'; id: string; events: string[] }
  | { type: 'display'; id: string; data: unknown }
  | { type: 'status-text'; id: string; text: string | null }
  | { type: 'response'; id: string; reqId: number; ok: boolean; value?: unknown; error?: string }
  /** Service calls the host cannot answer itself are forwarded to main. */
  | { type: 'service-call'; callId: number; id: string; api: string; args: unknown[] };

export interface WorkerData {
  id: string;
  mainPath: string;
  permissions: ModPermission[];
  settings: Record<string, unknown>;
  storage: Record<string, unknown>;
  stats: StatsData;
}

export type HostToWorker =
  | { type: 'event'; env: AdaptEventEnvelope }
  | { type: 'settings'; settings: Record<string, unknown> }
  | { type: 'stats'; stats: StatsData }
  | { type: 'ping'; n: number }
  | { type: 'destroy' }
  | { type: 'action'; action: string }
  | { type: 'request'; reqId: number; method: string; params: unknown }
  | { type: 'result'; callId: number; ok: boolean; value?: unknown; error?: string };

export type WorkerToHost =
  | { type: 'ready' }
  | { type: 'init-failed'; message: string }
  | { type: 'pong'; n: number }
  | { type: 'log'; level: ModLogLevel; message: string }
  | { type: 'error'; message: string; consecutive: number }
  | { type: 'subscriptions'; events: string[] }
  | { type: 'storage'; data: Record<string, unknown> }
  | { type: 'call'; callId: number; api: string; args: unknown[] }
  | { type: 'display'; data: unknown }
  | { type: 'status-text'; text: string | null }
  | { type: 'response'; reqId: number; ok: boolean; value?: unknown; error?: string }
  | { type: 'destroyed' };

/** Consecutive callback errors after which a mod is stopped. */
export const MAX_CONSECUTIVE_ERRORS = 5;
