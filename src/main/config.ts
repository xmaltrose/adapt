// Typed JSON config in userData with atomic writes and corrupt-file recovery. No Electron imports.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PILL_CORNERS, START_MODES, type PillCorner, type StartMode } from '../shared/ipc';
import { STATS_REFRESH_CHOICES_MIN, STATS_REFRESH_DEFAULT_MIN } from '../shared/stats';

export type PauseReason = 'update';

export interface ModConfig {
  enabled: boolean;
  approvedHashes: string[];
  /** Permissions the user agreed to; asking again when a mod update requests more. */
  approvedPermissions: string[];
  settings: Record<string, unknown>;
  /** Content hash of a bundled mod as installed, to detect user edits before updating it. */
  bundledHash?: string;
}

export interface AppConfig {
  configVersion: 1;
  frontend: {
    lastKnownHash: string | null;
    lastKnownCssHash: string | null;
    previousHash: string | null;
    lastSeenAt: number | null;
  };
  /** Persisted global pause (only frontend updates persist; "unknown version" pauses are per-session). */
  modsPaused: { paused: boolean; reason: PauseReason | null; oldHash: string | null; newHash: string | null };
  mods: Record<string, ModConfig>;
  /** The logged-in Autodarts user, as detected from match data or chosen manually (never from tokens). */
  self: { userId: string; name: string; source: 'session' | 'auto' | 'manual' } | null;
  permissions: { media: { video: 'granted' | 'denied' | null; audio: 'granted' | 'denied' | null } };
  /** clipboardLinks: offer a lobby link the user copied when Adapt gets focus. */
  ui: { pillCorner: PillCorner; zoomLevel: number; devTools: boolean; clipboardLinks: boolean };
  display: {
    port: number;
    /** Allow other devices on the network (requires the token). */
    lan: boolean;
    token: string;
    windows: Record<string, DisplayWindowConfig>;
  };
  window: { bounds: { x: number; y: number; width: number; height: number } | null; maximized: boolean; fullscreen: boolean };
  /** How the window opens. Starting at login is kept by the operating system, not here (see autostart.ts). */
  startup: { mode: StartMode };
  /**
   * Keeping the cached Autodarts stats fresh for mods (only while a mod that uses them runs): after matches, plus a
   * background check every `intervalMin` minutes (0 = only after matches).
   */
  stats: { refresh: boolean; intervalMin: number };
  /** Linux: keep the Autodarts sign-in without the system keyring (applied at startup, see keyring.ts). */
  signIn: { skipKeyring: boolean };
}

export interface DisplayWindowConfig {
  bounds: { x: number; y: number; width: number; height: number } | null;
  alwaysOnTop: boolean;
  frameless: boolean;
}

export function newDisplayToken(): string {
  return randomBytes(18).toString('base64url');
}

export function defaultConfig(): AppConfig {
  return {
    configVersion: 1,
    frontend: { lastKnownHash: null, lastKnownCssHash: null, previousHash: null, lastSeenAt: null },
    modsPaused: { paused: false, reason: null, oldHash: null, newHash: null },
    mods: {},
    self: null,
    permissions: { media: { video: null, audio: null } },
    ui: { pillCorner: 'bottom-left', zoomLevel: 0, devTools: false, clipboardLinks: true },
    display: { port: 41780, lan: false, token: '', windows: {} },
    window: { bounds: null, maximized: false, fullscreen: false },
    startup: { mode: 'window' },
    stats: { refresh: true, intervalMin: STATS_REFRESH_DEFAULT_MIN },
    signIn: { skipKeyring: false },
  };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 && v.length < 512 ? v : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const bool = (v: unknown, d: boolean): boolean => (typeof v === 'boolean' ? v : d);
const grant = (v: unknown): 'granted' | 'denied' | null => (v === 'granted' || v === 'denied' ? v : null);

/** Build a valid AppConfig from untrusted JSON, keeping unknown top-level keys for forward compatibility. */
export function sanitizeConfig(raw: unknown): { config: AppConfig; extra: Obj } {
  const d = defaultConfig();
  if (!isObj(raw)) return { config: d, extra: {} };
  // `overlay` is what displays were called until 2026-12-05: settings saved under it carry over.
  const { frontend, modsPaused, mods, permissions, ui, display: displayRaw, overlay: legacyOverlay, self, window: win, startup, stats, signIn, configVersion: _v, ...extra } = raw;
  const display = displayRaw ?? legacyOverlay;
  const su = isObj(startup) ? startup : {};
  const st = isObj(stats) ? stats : {};
  const si = isObj(signIn) ? signIn : {};
  const sf = isObj(self) ? self : null;
  const selfOut =
    sf && str(sf.userId) && typeof sf.name === 'string' && sf.name.length <= 80 && (sf.source === 'session' || sf.source === 'auto' || sf.source === 'manual')
      ? { userId: str(sf.userId) as string, name: sf.name, source: sf.source as 'session' | 'auto' | 'manual' }
      : null;
  const ov = isObj(display) ? display : {};
  const ovWindows: Record<string, DisplayWindowConfig> = {};
  if (isObj(ov.windows)) {
    for (const [k, v] of Object.entries(ov.windows)) {
      if (!isObj(v) || !/^[a-z0-9._-]{1,64}\/[a-z0-9._-]{1,64}$/.test(k)) continue;
      const wb = isObj(v.bounds) ? v.bounds : null;
      const [x, y, w, h] = wb ? [num(wb.x), num(wb.y), num(wb.width), num(wb.height)] : [null, null, null, null];
      ovWindows[k] = {
        bounds: x !== null && y !== null && w !== null && h !== null && w >= 50 && h >= 50 ? { x, y, width: w, height: h } : null,
        alwaysOnTop: bool(v.alwaysOnTop, false),
        frameless: bool(v.frameless, false),
      };
    }
  }
  const port = num(ov.port);

  const f = isObj(frontend) ? frontend : {};
  const p = isObj(modsPaused) ? modsPaused : {};
  const perms = isObj(permissions) && isObj(permissions.media) ? permissions.media : {};
  const u = isObj(ui) ? ui : {};
  const w = isObj(win) ? win : {};
  const b = isObj(w.bounds) ? w.bounds : null;

  const outMods: Record<string, ModConfig> = {};
  if (isObj(mods)) {
    for (const [id, m] of Object.entries(mods)) {
      if (!isObj(m) || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(id)) continue;
      outMods[id] = {
        enabled: bool(m.enabled, false),
        approvedHashes: Array.isArray(m.approvedHashes) ? m.approvedHashes.filter((h): h is string => str(h) !== null).slice(-50) : [],
        // "overlay" became "display" on 2026-12-05: an approval of the old name still counts.
        approvedPermissions: Array.isArray(m.approvedPermissions)
          ? [...new Set(m.approvedPermissions.filter((h): h is string => str(h) !== null).map((h) => (h === 'overlay' ? 'display' : h)))].slice(0, 20)
          : [],
        settings: isObj(m.settings) ? m.settings : {},
        ...(str(m.bundledHash) ? { bundledHash: str(m.bundledHash) as string } : {}),
      };
    }
  }

  const bx = b ? num(b.x) : null;
  const by = b ? num(b.y) : null;
  const bw = b ? num(b.width) : null;
  const bh = b ? num(b.height) : null;

  const config: AppConfig = {
    configVersion: 1,
    frontend: {
      lastKnownHash: str(f.lastKnownHash),
      lastKnownCssHash: str(f.lastKnownCssHash),
      previousHash: str(f.previousHash),
      lastSeenAt: num(f.lastSeenAt),
    },
    modsPaused: {
      paused: bool(p.paused, false),
      reason: p.reason === 'update' ? 'update' : null,
      oldHash: str(p.oldHash),
      newHash: str(p.newHash),
    },
    mods: outMods,
    self: selfOut,
    permissions: { media: { video: grant(perms.video), audio: grant(perms.audio) } },
    ui: {
      pillCorner: PILL_CORNERS.includes(u.pillCorner as PillCorner) ? (u.pillCorner as PillCorner) : d.ui.pillCorner,
      zoomLevel: Math.max(-3, Math.min(3, num(u.zoomLevel) ?? 0)),
      devTools: bool(u.devTools, false),
      clipboardLinks: bool(u.clipboardLinks, true),
    },
    display: {
      port: port !== null && Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : d.display.port,
      lan: bool(ov.lan, false),
      token: typeof ov.token === 'string' && /^[A-Za-z0-9_-]{16,64}$/.test(ov.token) ? ov.token : '',
      windows: ovWindows,
    },
    window: {
      bounds: bx !== null && by !== null && bw !== null && bh !== null && bw >= 400 && bh >= 300 ? { x: bx, y: by, width: bw, height: bh } : null,
      maximized: bool(w.maximized, false),
      fullscreen: bool(w.fullscreen, false),
    },
    startup: { mode: START_MODES.includes(su.mode as StartMode) ? (su.mode as StartMode) : d.startup.mode },
    stats: {
      refresh: bool(st.refresh, d.stats.refresh),
      intervalMin: STATS_REFRESH_CHOICES_MIN.includes(num(st.intervalMin) ?? -1) ? (st.intervalMin as number) : d.stats.intervalMin,
    },
    signIn: { skipKeyring: bool(si.skipKeyring, false) },
  };
  if (!config.modsPaused.paused) config.modsPaused = d.modsPaused;
  return { config, extra };
}

export class ConfigStore {
  private data: AppConfig;
  private extra: Obj;
  private timer: NodeJS.Timeout | null = null;
  /** Set when config.json was unreadable and replaced with defaults (a backup is kept). */
  readonly recoveredFrom: string | null;

  constructor(private readonly file: string) {
    const { config, extra, recoveredFrom } = ConfigStore.load(file);
    this.data = config;
    this.extra = extra;
    this.recoveredFrom = recoveredFrom;
  }

  private static load(file: string): { config: AppConfig; extra: Obj; recoveredFrom: string | null } {
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      return { ...sanitizeConfig(null), recoveredFrom: null };
    }
    try {
      return { ...sanitizeConfig(JSON.parse(text) as unknown), recoveredFrom: null };
    } catch {
      const backup = `${file}.corrupt-${Date.now()}`;
      try {
        fs.renameSync(file, backup);
      } catch {
        /* ignore */
      }
      return { ...sanitizeConfig(null), recoveredFrom: backup };
    }
  }

  get(): Readonly<AppConfig> {
    return this.data;
  }

  /** Mutate a draft copy; the result is sanitized and saved (debounced). */
  update(mutate: (draft: AppConfig) => void): void {
    const draft = structuredClone(this.data);
    mutate(draft);
    this.data = sanitizeConfig({ ...this.extra, ...draft }).config;
    this.scheduleSave();
  }

  private scheduleSave(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 250);
  }

  /** Write immediately (call on quit). Atomic: write temp file, fsync, rename. */
  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    const fd = fs.openSync(tmp, 'w');
    try {
      fs.writeSync(fd, `${JSON.stringify({ ...this.extra, ...this.data }, null, 2)}\n`);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, this.file);
  }
}
