// Main-process side of the mod system: discovery, consent, enable/pause state, settings, event routing,
// and supervision of the mod host utilityProcess (restarted if it dies).

import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { utilityProcess, type UtilityProcess } from 'electron';
import { eventPermission, type AdaptEventEnvelope, type AdaptEventName } from '../../shared/events';
import { PERMISSION_INFO, type ModLogEntry, type ModLogLevel, type ModManifest, type ModPermission, type ModStatus, type ModView } from '../../shared/mods';
import type { ConfigStore } from '../config';
import type { EventHub } from '../event-hub';
import type { Logger } from '../logger';
import type { EventParser } from '../autodarts/event-parser';
import type { VersionGuard } from '../version-guard';
import { coerceSetting, MOD_ID_RE, resolveSettings, validateManifest } from './manifest';
import { exportModZip, installPackage, readModPackage, type ModPackage } from './install';
import type { GuidelineFinding } from './guidelines';
import type { StatsData } from '../../shared/stats';
import type { InstalledModInfo } from '../backup';

export type InstallChoice = 'enable' | 'install' | 'cancel';
export interface ExistingMod {
  version: string;
  permissions: ModManifest['permissions'];
  bundled: boolean;
  enabled: boolean;
}
import type { HostToMain, MainToHost } from './protocol';

/** Which normalized events depend on which parser channel (for auto-pausing on parser degradation). */
const CHANNEL_EVENTS: Record<string, AdaptEventName[]> = {
  'board.state': ['takeout', 'board_status'],
  'match.state': ['match_state', 'match_event'],
  'match.game-events': ['throw', 'turn_start', 'turn_complete', 'match_event'],
};

const HOST_RESTART_WINDOW_MS = 5 * 60_000;
const HOST_MAX_RESTARTS = 3;
const LOG_CAPACITY = 1000;

interface ModRecord {
  id: string;
  dir: string;
  manifest: ModManifest | null;
  problems: string[];
  bundled: boolean;
}

interface Runtime {
  state: 'stopped' | 'starting' | 'running' | 'stopping';
  error: string | null;
  subscriptions: Set<string>;
  statusText: string | null;
}

export interface ModManagerDeps {
  config: ConfigStore;
  log: Logger;
  hub: EventHub;
  guard: VersionGuard;
  parser: EventParser;
  modsDir: string;
  storageDir: string;
  hostScript: string;
  safeMode: boolean;
  bundledIds: () => Set<string>;
  /** Ask the user to approve a mod's permissions. */
  confirmPermissions: (manifest: ModManifest) => Promise<boolean>;
  /** Answers service calls the host forwards (none yet). */
  serviceCall?: (modId: string, api: string, args: unknown[]) => Promise<unknown>;
  /** The user's cached Autodarts stats, for mods with the "stats" permission. */
  stats?: () => StatsData;
}

interface ManagerEvents {
  change: [];
  log: [ModLogEntry];
  display: [modId: string, data: unknown];
}

export class ModManager extends EventEmitter<ManagerEvents> {
  private records = new Map<string, ModRecord>();
  private runtime = new Map<string, Runtime>();
  private logs: ModLogEntry[] = [];
  private host: UtilityProcess | null = null;
  private hostReady = false;
  private hostRestarts: number[] = [];
  private hostGaveUp = false;
  private shuttingDown = false;
  private reqSeq = 0;
  /** Mods kept stopped while a backup is restored into them. */
  private readonly held = new Set<string>();
  private readonly pendingRequests = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

  constructor(private readonly d: ModManagerDeps) {
    super();
    d.hub.on('event', (env) => this.route(env));
    d.guard.on('change', () => this.reconcile());
    d.parser.on('health', () => this.reconcile());
  }

  start(): void {
    fs.mkdirSync(this.d.modsDir, { recursive: true });
    this.scan();
    this.startHost();
  }

  async shutdown(): Promise<void> {
    this.shuttingDown = true;
    if (!this.host) return;
    this.send({ type: 'shutdown' });
    const host = this.host;
    await new Promise<void>((resolve) => {
      const t = setTimeout(() => {
        host.kill();
        resolve();
      }, 2000);
      host.once('exit', () => {
        clearTimeout(t);
        resolve();
      });
    });
  }

  // ------------------------------------------------------------------ discovery

  /** (Re)read every mod folder. Running mods whose manifest became invalid are stopped. */
  scan(): void {
    const bundled = this.d.bundledIds();
    const next = new Map<string, ModRecord>();
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(this.d.modsDir, { withFileTypes: true });
    } catch (err) {
      this.d.log.warn('cannot read mods folder', err);
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.')) continue;
      const dir = path.join(this.d.modsDir, e.name);
      const rec: ModRecord = { id: e.name, dir, manifest: null, problems: [], bundled: bundled.has(e.name) };
      if (!MOD_ID_RE.test(e.name)) {
        rec.problems.push('folder name must be a valid mod id (lowercase letters, digits, ".", "_", "-")');
      } else {
        try {
          const raw = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')) as unknown;
          const res = validateManifest(raw, e.name, (rel) => fs.existsSync(path.join(dir, rel)));
          if (res.ok) rec.manifest = res.manifest;
          else rec.problems.push(...res.problems);
        } catch (err) {
          rec.problems.push(err instanceof SyntaxError ? `manifest.json is not valid JSON: ${err.message}` : 'manifest.json is missing or unreadable');
        }
      }
      next.set(rec.id, rec);
    }
    this.records = next;
    for (const id of this.runtime.keys()) if (!next.has(id)) this.stopMod(id, 'removed');
    this.d.log.info(`mods: ${[...next.values()].map((r) => `${r.id}${r.manifest ? '' : ' (invalid)'}`).join(', ') || 'none'}`);
    this.reconcile();
  }

  // ------------------------------------------------------------------ user actions

  async setEnabled(id: string, enabled: boolean): Promise<{ ok: boolean; message: string }> {
    const rec = this.records.get(id);
    if (!rec?.manifest) return { ok: false, message: 'This mod is invalid and cannot be enabled' };
    if (enabled) {
      const approved = this.d.config.get().mods[id]?.approvedPermissions ?? [];
      const missing = rec.manifest.permissions.filter((p) => !approved.includes(p));
      if (missing.length > 0 || !this.d.config.get().mods[id]) {
        const ok = await this.d.confirmPermissions(rec.manifest);
        if (!ok) return { ok: false, message: 'Not enabled' };
      }
    }
    const runtime = this.rt(id);
    runtime.error = null;
    const hash = this.d.guard.view.currentHash;
    this.d.config.update((c) => {
      const m = (c.mods[id] ??= { enabled: false, approvedHashes: [], approvedPermissions: [], settings: {} });
      m.enabled = enabled;
      if (enabled) {
        m.approvedPermissions = [...rec.manifest!.permissions];
        // Enabling a mod while Autodarts is on a known version approves it for that version.
        if (hash && !this.d.guard.modsPaused && !m.approvedHashes.includes(hash)) m.approvedHashes.push(hash);
      }
    });
    this.reconcile();
    return { ok: true, message: `${rec.manifest.name} ${enabled ? 'enabled' : 'disabled'}` };
  }

  /** Approve a mod for the current Autodarts version after an update paused it. */
  approveForCurrentVersion(id: string): void {
    const hash = this.d.guard.view.currentHash;
    if (!hash) return;
    this.d.config.update((c) => {
      const m = c.mods[id];
      if (m && !m.approvedHashes.includes(hash)) m.approvedHashes.push(hash);
    });
    this.reconcile();
  }

  setSetting(id: string, key: string, value: unknown): { ok: boolean; message: string } {
    const rec = this.records.get(id);
    const def = rec?.manifest?.settingsSchema.find((s) => s.key === key);
    if (!rec?.manifest || !def) return { ok: false, message: 'Unknown setting' };
    const v = coerceSetting(def, value);
    if (v === undefined) return { ok: false, message: `Invalid value for "${def.label}"` };
    this.d.config.update((c) => {
      const m = (c.mods[id] ??= { enabled: false, approvedHashes: [], approvedPermissions: [], settings: {} });
      m.settings = { ...m.settings, [key]: v };
    });
    if (this.rt(id).state === 'running') this.send({ type: 'settings', id, settings: this.settingsOf(rec.manifest) });
    this.emit('change');
    return { ok: true, message: 'Saved' };
  }

  /** Forward a request from one of the mod's pages to its main.js (ctx.pages.handle). */
  request(id: string, method: string, params: unknown, timeoutMs = 15_000): Promise<unknown> {
    if (this.rt(id).state !== 'running') {
      const s = this.records.get(id) ? this.statusOf(this.records.get(id)!).status : 'invalid';
      return Promise.reject(new Error(s === 'disabled' ? 'Enable the mod first' : `The mod is not running (${s})`));
    }
    const reqId = ++this.reqSeq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pendingRequests.delete(reqId);
        reject(new Error('The mod did not answer in time'));
      }, timeoutMs);
      this.pendingRequests.set(reqId, { resolve, reject, timer });
      this.send({ type: 'request', id, reqId, method, params });
    });
  }

  /**
   * Install or update a mod from a .zip/.adaptmod file or a folder. `ask` shows the install prompt
   * (and doubles as the permission approval when the user picks "Install and turn on").
   */
  async install(
    source: string,
    ask: (m: ModManifest, existing: ExistingMod | null, guidelines: GuidelineFinding[]) => Promise<InstallChoice>,
  ): Promise<{ ok: boolean; message: string; id?: string }> {
    let pkg;
    try {
      pkg = readModPackage(source);
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
    try {
      const m = pkg.manifest;
      const rec = this.records.get(m.id);
      const cfg = this.d.config.get().mods[m.id];
      const existing: ExistingMod | null = rec?.manifest
        ? { version: rec.manifest.version, permissions: rec.manifest.permissions, bundled: rec.bundled, enabled: cfg?.enabled ?? false }
        : null;
      const choice = await ask(m, existing, pkg.guidelines);
      if (choice === 'cancel') return { ok: false, message: 'Not installed' };
      const wasRunning = this.rt(m.id).state === 'running' || this.rt(m.id).state === 'starting';
      installPackage(pkg, this.d.modsDir);
      this.d.log.info(`installed mod ${m.id} ${m.version} from ${source}`);
      const hash = this.d.guard.view.currentHash;
      this.d.config.update((c) => {
        const mc = (c.mods[m.id] ??= { enabled: false, approvedHashes: [], approvedPermissions: [], settings: {} });
        if (choice === 'enable') {
          mc.enabled = true;
          mc.approvedPermissions = [...m.permissions];
          if (hash && !this.d.guard.modsPaused && !mc.approvedHashes.includes(hash)) mc.approvedHashes.push(hash);
        }
      });
      this.rt(m.id).error = null;
      this.scan();
      if (wasRunning) this.restart(m.id); // load the new code
      const verb = existing ? (existing.version === m.version ? 'Reinstalled' : `Updated to ${m.version}:`) : 'Installed';
      return { ok: true, message: `${verb} ${m.name}${choice === 'enable' ? ' — it’s on' : ''}`, id: m.id };
    } catch (err) {
      return { ok: false, message: `Couldn’t install the mod: ${err instanceof Error ? err.message : String(err)}` };
    } finally {
      pkg.cleanup();
    }
  }

  /** Remove a user-installed mod (bundled mods can only be turned off). `trash` moves the folder away. */
  async uninstall(id: string, trash: (dir: string) => Promise<void>): Promise<{ ok: boolean; message: string }> {
    const rec = this.records.get(id);
    if (!rec) return { ok: false, message: 'Unknown mod' };
    if (rec.bundled) return { ok: false, message: 'Built-in mods can only be turned off' };
    const name = rec.manifest?.name ?? id;
    // Held, not just stopped: the stop acknowledgement re-runs reconcile, which would start it again
    // while its folder still exists.
    await this.hold([id]);
    try {
      await trash(rec.dir);
    } catch (err) {
      this.release([id]);
      return { ok: false, message: `Couldn’t remove ${name}: ${err instanceof Error ? err.message : String(err)}` };
    }
    this.d.config.update((c) => {
      delete c.mods[id];
    });
    this.scan();
    this.held.delete(id);
    this.runtime.delete(id);
    return { ok: true, message: `Removed ${name}` };
  }

  /** Save a mod as a shareable .zip. */
  exportTo(id: string, file: string): { ok: boolean; message: string } {
    const rec = this.records.get(id);
    if (!rec) return { ok: false, message: 'Unknown mod' };
    try {
      exportModZip(rec.dir, file);
      return { ok: true, message: `Saved ${rec.manifest?.name ?? id} as ${file.split(/[\\/]/).pop()}` };
    } catch (err) {
      return { ok: false, message: `Couldn’t save the mod: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  // ------------------------------------------------------------------ backup / restore

  /** Installed mods with valid manifests, for backups. */
  installedInfo(): InstalledModInfo[] {
    const cfg = this.d.config.get().mods;
    return [...this.records.values()]
      .filter((r) => r.manifest)
      .map((r) => {
        const m = r.manifest as ModManifest;
        const c = cfg[r.id];
        return {
          id: r.id,
          name: m.name,
          version: m.version,
          dir: r.dir,
          bundled: r.bundled,
          enabled: c?.enabled ?? false,
          approvedPermissions: c?.approvedPermissions ?? [],
          permissions: [...m.permissions],
          settings: c?.settings ?? {},
        };
      });
  }

  /** Stop these mods and keep them stopped (their files/data are about to be replaced). */
  async hold(ids: string[]): Promise<void> {
    for (const id of ids) this.held.add(id);
    this.reconcile();
    const t0 = Date.now();
    while (ids.some((id) => this.rt(id).state !== 'stopped') && Date.now() - t0 < 4000) await new Promise((r) => setTimeout(r, 50));
  }

  /** Let held mods run again (they start with their restored settings and data). */
  release(ids: string[]): void {
    for (const id of ids) {
      this.held.delete(id);
      this.rt(id).error = null;
    }
    this.reconcile();
  }

  /** Install an already validated package without asking (used by restore, which asked once for everything). */
  installValidated(pkg: ModPackage): void {
    installPackage(pkg, this.d.modsDir);
    this.d.log.info(`restored mod ${pkg.manifest.id} ${pkg.manifest.version} from a backup`);
  }

  /**
   * Restore a mod's settings, stored data and on/off state from a backup. `approve` records the user's OK
   * for the permissions of the installed version (they were listed in the restore prompt).
   */
  restoreMod(id: string, r: { settings?: Record<string, unknown>; data?: Record<string, unknown> | null; enabled?: boolean; approve?: boolean }): void {
    const manifest = this.records.get(id)?.manifest ?? null;
    if (r.data) {
      const file = path.join(this.d.storageDir, `${id}.json`);
      fs.mkdirSync(this.d.storageDir, { recursive: true });
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(r.data));
      fs.renameSync(`${file}.tmp`, file);
    }
    const hash = this.d.guard.view.currentHash;
    this.d.config.update((c) => {
      const mc = (c.mods[id] ??= { enabled: false, approvedHashes: [], approvedPermissions: [], settings: {} });
      if (r.settings) {
        // Keep only values that fit the installed version's settings (all of them if the mod isn't installed yet).
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(r.settings)) {
          const def = manifest?.settingsSchema.find((s) => s.key === k);
          if (!manifest) out[k] = v;
          else if (def) {
            const cv = coerceSetting(def, v);
            if (cv !== undefined) out[k] = cv;
          }
        }
        mc.settings = out;
      }
      if (r.approve && manifest) {
        mc.approvedPermissions = [...manifest.permissions];
        if (hash && !this.d.guard.modsPaused && !mc.approvedHashes.includes(hash)) mc.approvedHashes.push(hash);
      }
      if (r.enabled !== undefined) mc.enabled = r.enabled && !!manifest;
    });
  }

  runAction(id: string, action: string): { ok: boolean; message: string } {
    const m = this.records.get(id)?.manifest;
    if (!m?.actions.some((a) => a.id === action)) return { ok: false, message: 'Unknown action' };
    if (this.rt(id).state !== 'running') return { ok: false, message: 'Enable the mod first' };
    this.send({ type: 'action', id, action });
    return { ok: true, message: `${m.actions.find((a) => a.id === action)?.label ?? action}` };
  }

  restart(id: string): void {
    this.rt(id).error = null;
    if (this.rt(id).state !== 'stopped') this.stopMod(id, 'restart');
    else this.reconcile();
  }

  disableAll(): void {
    this.d.config.update((c) => {
      for (const m of Object.values(c.mods)) m.enabled = false;
    });
    this.reconcile();
  }

  // ------------------------------------------------------------------ views

  views(): ModView[] {
    return [...this.records.values()]
      .sort((a, b) => (a.manifest?.name ?? a.id).localeCompare(b.manifest?.name ?? b.id))
      .map((r) => {
        const cfg = this.d.config.get().mods[r.id];
        const { status, detail } = this.statusOf(r);
        return {
          id: r.id,
          name: r.manifest?.name ?? r.id,
          version: r.manifest?.version ?? '?',
          author: r.manifest?.author ?? null,
          description: r.manifest?.description ?? null,
          permissions: r.manifest?.permissions ?? [],
          settingsSchema: r.manifest?.settingsSchema ?? [],
          settings: r.manifest ? this.settingsOf(r.manifest) : {},
          displays: r.manifest?.displays ?? [],
          actions: r.manifest?.actions ?? [],
          pages: r.manifest?.pages ?? [],
          statusText: this.rt(r.id).state === 'running' ? this.rt(r.id).statusText : null,
          enabled: (cfg?.enabled ?? false) && this.missingPermissions(r).length === 0,
          bundled: r.bundled,
          status,
          statusDetail: detail,
          problems: r.problems,
        };
      });
  }

  /** Lightweight lookup used by the display server on every event. */
  info(id: string): { id: string; name: string; dir: string; status: ModStatus; permissions: ModManifest['permissions']; displays: ModManifest['displays']; pages: ModManifest['pages'] } | null {
    const r = this.records.get(id);
    if (!r?.manifest) return null;
    return { id, name: r.manifest.name, dir: r.dir, status: this.statusOf(r).status, permissions: r.manifest.permissions, displays: r.manifest.displays, pages: r.manifest.pages };
  }

  /** Mods shown as "Active" — includes display-only mods, which have no worker. */
  get activeCount(): number {
    return [...this.records.values()].filter((r) => this.statusOf(r).status === 'active').length;
  }

  recentLogs(): ModLogEntry[] {
    return [...this.logs];
  }

  manifestOf(id: string): ModManifest | null {
    return this.records.get(id)?.manifest ?? null;
  }

  dirOf(id: string): string | null {
    return this.records.get(id)?.dir ?? null;
  }

  isRunning(id: string): boolean {
    return this.rt(id).state === 'running';
  }

  get safeMode(): boolean {
    return this.d.safeMode;
  }

  get hostFailed(): boolean {
    return this.hostGaveUp;
  }

  // ------------------------------------------------------------------ state machine

  private rt(id: string): Runtime {
    let r = this.runtime.get(id);
    if (!r) this.runtime.set(id, (r = { state: 'stopped', error: null, subscriptions: new Set(), statusText: null }));
    return r;
  }

  /** Permissions the manifest requests that the user hasn't approved (e.g. after a mod update). */
  private missingPermissions(r: ModRecord): ModManifest['permissions'] {
    const approved = this.d.config.get().mods[r.id]?.approvedPermissions ?? [];
    return (r.manifest?.permissions ?? []).filter((p) => !approved.includes(p));
  }

  private settingsOf(m: ModManifest): Record<string, unknown> {
    return resolveSettings(m.settingsSchema, this.d.config.get().mods[m.id]?.settings ?? {});
  }

  private pausedForUpdate(id: string): boolean {
    if (!this.d.guard.modsPaused) return false;
    const hash = this.d.guard.view.currentHash;
    const banner = this.d.guard.banner;
    // A session pause (unknown/simulated version) can only be lifted globally.
    if (!hash || banner?.simulated || banner?.kind === 'unknown') return true;
    return !(this.d.config.get().mods[id]?.approvedHashes.includes(hash) ?? false);
  }

  private pausedForParser(id: string): string | null {
    const degraded = this.d.parser.getHealth().channels.filter((c) => c.degraded);
    if (degraded.length === 0) return null;
    // Display-only mods consume every event through their display feed.
    const subs = this.records.get(id)?.manifest?.main ? this.rt(id).subscriptions : new Set<string>(Object.values(CHANNEL_EVENTS).flat());
    const hit = degraded.find((c) => (CHANNEL_EVENTS[c.channel] ?? []).some((e) => subs.has(e)));
    return hit ? hit.channel : null;
  }

  private statusOf(r: ModRecord): { status: ModStatus; detail: string | null; run: boolean } {
    if (!r.manifest) return { status: 'invalid', detail: r.problems.join('; '), run: false };
    const cfg = this.d.config.get().mods[r.id];
    const rt = this.rt(r.id);
    if (this.held.has(r.id)) return { status: 'disabled', detail: 'Restoring a backup…', run: false };
    if (!cfg?.enabled) return { status: 'disabled', detail: null, run: false };
    const missing = this.missingPermissions(r);
    if (missing.length) return { status: 'disabled', detail: `Updated — it now also asks to: ${missing.map((p) => PERMISSION_INFO[p].toLowerCase()).join('; ')}. Turn it on to review.`, run: false };
    if (this.d.safeMode) return { status: 'disabled', detail: 'Safe mode — all mods are off', run: false };
    if (this.hostGaveUp) return { status: 'error', detail: 'The mod host keeps crashing; restart Adapt', run: false };
    if (rt.error) return { status: 'error', detail: rt.error, run: false };
    if (this.pausedForUpdate(r.id)) return { status: 'paused-update', detail: 'Autodarts was updated — review and re-enable', run: false };
    const ch = this.pausedForParser(r.id);
    if (ch) return { status: 'paused-parser', detail: `Autodarts messages changed (${ch})`, run: false };
    if (!r.manifest.main) return { status: 'active', detail: null, run: false };
    return { status: rt.state === 'running' ? 'active' : 'starting', detail: null, run: true };
  }

  private reconcile(): void {
    if (this.hostReady) {
      for (const r of this.records.values()) {
        const { run, status, detail } = this.statusOf(r);
        const rt = this.rt(r.id);
        if (run && rt.state === 'stopped' && r.manifest?.main) {
          rt.state = 'starting';
          this.send({
            type: 'start',
            mod: {
              id: r.id,
              dir: r.dir,
              mainPath: path.join(r.dir, r.manifest.main),
              permissions: r.manifest.permissions,
              settings: this.settingsOf(r.manifest),
              storageFile: path.join(this.d.storageDir, `${r.id}.json`),
              ...(r.manifest.permissions.includes('stats') ? { stats: this.d.stats?.() ?? { modes: {}, advanced: {} } } : {}),
            },
          });
        } else if (!run && (rt.state === 'running' || rt.state === 'starting')) {
          this.stopMod(r.id, detail ?? status);
        }
      }
    }
    this.emit('change');
  }

  /** The cached stats changed: pass them to running mods that may see them. */
  pushStats(): void {
    if (this.hostReady && this.usesStats()) this.send({ type: 'stats', stats: this.d.stats?.() ?? { modes: {}, advanced: {} } });
  }

  /** Is a mod with the "stats" permission running or starting? Adapt refreshes stats only then. */
  usesStats(): boolean {
    return this.anyRunningWith('stats');
  }

  /** Is a mod with this permission running or starting? */
  anyRunningWith(permission: ModPermission): boolean {
    for (const [id, rt] of this.runtime) {
      if ((rt.state === 'running' || rt.state === 'starting') && this.records.get(id)?.manifest?.permissions.includes(permission)) return true;
    }
    return false;
  }

  /** Is a mod with this permission active, including display-only mods (which have no worker)? */
  anyActiveWith(permission: ModPermission): boolean {
    for (const r of this.records.values()) {
      if (r.manifest?.permissions.includes(permission) && ['active', 'starting'].includes(this.statusOf(r).status)) return true;
    }
    return false;
  }

  private stopMod(id: string, reason: string): void {
    const rt = this.rt(id);
    if (rt.state === 'stopped' || rt.state === 'stopping') return;
    rt.state = 'stopping';
    this.send({ type: 'stop', id, reason });
  }

  private route(env: AdaptEventEnvelope): void {
    if (!this.hostReady) return;
    const need = eventPermission(env.name);
    const targets: string[] = [];
    for (const [id, rt] of this.runtime) {
      if (rt.state !== 'running' || !rt.subscriptions.has(env.name)) continue;
      if (this.records.get(id)?.manifest?.permissions.includes(need)) targets.push(id);
    }
    if (targets.length) this.send({ type: 'event', env, targets });
  }

  // ------------------------------------------------------------------ host process

  private send(msg: MainToHost): void {
    try {
      this.host?.postMessage(msg);
    } catch (err) {
      this.d.log.warn('mod host send failed', err);
    }
  }

  private startHost(): void {
    if (this.shuttingDown || this.hostGaveUp) return;
    const host = utilityProcess.fork(this.d.hostScript, [], { serviceName: 'Adapt Mod Host', stdio: 'pipe' });
    this.host = host;
    this.hostReady = false;
    host.stdout?.on('data', (b: Buffer) => this.d.log.debug('[mod-host]', b.toString().trim()));
    host.stderr?.on('data', (b: Buffer) => this.d.log.warn('[mod-host]', b.toString().trim()));
    host.on('message', (m: HostToMain) => this.onHostMessage(m));
    host.on('exit', (code) => {
      if (this.host !== host) return;
      this.host = null;
      this.hostReady = false;
      for (const rt of this.runtime.values()) rt.state = 'stopped';
      if (this.shuttingDown) return;
      const now = Date.now();
      this.hostRestarts = this.hostRestarts.filter((t) => now - t < HOST_RESTART_WINDOW_MS);
      this.hostRestarts.push(now);
      if (this.hostRestarts.length > HOST_MAX_RESTARTS) {
        this.hostGaveUp = true;
        this.d.log.error(`mod host exited (code ${code}) too often; mods disabled until restart`);
        this.emit('change');
        return;
      }
      this.d.log.warn(`mod host exited (code ${code}); restarting`);
      setTimeout(() => this.startHost(), 1000);
    });
  }

  private onHostMessage(m: HostToMain): void {
    switch (m.type) {
      case 'ready':
        this.hostReady = true;
        this.d.log.info('mod host ready');
        this.reconcile();
        break;
      case 'status': {
        const rt = this.rt(m.id);
        if (m.status === 'running') {
          rt.state = 'running';
          this.pushLog(m.id, 'info', 'started');
        } else {
          const wasStopping = rt.state === 'stopping';
          rt.state = 'stopped';
          if (m.status === 'error') {
            rt.error = m.detail ?? 'error';
            this.pushLog(m.id, 'error', `stopped: ${rt.error}`);
          } else {
            this.pushLog(m.id, 'info', `stopped${m.detail ? ` (${m.detail})` : ''}`);
          }
          if (wasStopping || m.status === 'error') {
            this.reconcile();
            return;
          }
        }
        this.emit('change');
        break;
      }
      case 'log':
        this.pushLog(m.id, m.level, m.message);
        break;
      case 'subscriptions':
        this.rt(m.id).subscriptions = new Set(m.events);
        this.reconcile();
        break;
      case 'display':
        this.emit('display', m.id, m.data);
        break;
      case 'status-text':
        this.rt(m.id).statusText = m.text;
        this.emit('change');
        break;
      case 'response': {
        const p = this.pendingRequests.get(m.reqId);
        if (!p) break;
        this.pendingRequests.delete(m.reqId);
        clearTimeout(p.timer);
        if (m.ok) p.resolve(m.value);
        else p.reject(new Error(m.error ?? 'request failed'));
        break;
      }
      case 'service-call': {
        const call = this.d.serviceCall ?? (() => Promise.reject(new Error(`"${m.api}" is not available`)));
        call(m.id, m.api, m.args).then(
          (value) => this.send({ type: 'service-result', callId: m.callId, ok: true, value }),
          (err: unknown) => this.send({ type: 'service-result', callId: m.callId, ok: false, error: err instanceof Error ? err.message : String(err) }),
        );
        break;
      }
    }
  }

  private pushLog(modId: string, level: ModLogLevel, message: string): void {
    const entry: ModLogEntry = { t: Date.now(), modId, level, message };
    this.logs.push(entry);
    if (this.logs.length > LOG_CAPACITY) this.logs.splice(0, this.logs.length - LOG_CAPACITY);
    this.emit('log', entry);
    if (level === 'error') this.d.log.warn(`[mod ${modId}] ${message.split('\n')[0]}`);
  }
}
