// Wires the pieces together and owns the UI state + IPC surface for the shell UI.

import fs from 'node:fs';
import path from 'node:path';
import { app, clipboard, dialog, ipcMain, session, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import { PERMISSION_INFO, type ModLogEntry, type ModManifest } from '../shared/mods';
import type { ExistingMod, InstallChoice } from './mods/mod-manager';
import { compareVersions, MOD_FILE_EXTENSIONS, readModPackage, type ModPackage } from './mods/install';
import { GUIDELINES_SUMMARY, type GuidelineFinding } from './mods/guidelines';
import { STATS_REFRESH_CHOICES_MIN } from '../shared/stats';
import { BACKUP_EXTENSION, createBackup, planRestore, readBackup, type BackupParts, type PackageInfo } from './backup';
import { ModManager } from './mods/mod-manager';
import { bundledIds, installAgentGuide, installBundledMods } from './mods/bundled';
import { WledDiscovery } from './wled/wled-discovery';
import os from 'node:os';
import { randomBytes } from 'node:crypto';
import { newDisplayToken } from './config';
import { DisplayServer } from './display/display-server';
import { BoardImages, ImageOwners } from './autodarts/board-images';
import { DisplayWindows, lockSession, MOD_PAGE_PARTITION } from './display/display-windows';
import {
  FOLDER_KINDS,
  IPC,
  PILL_CORNERS,
  START_MODES,
  type ActionResult,
  type FolderKind,
  type FrameView,
  type NavLogEntry,
  type PermLogEntry,
  type PillCorner,
  type StartMode,
  type UiState,
} from '../shared/ipc';
import { AUTODARTS_START_URL, hostOf } from './autodarts/constants';
import { CdpSniffer, type RawFrame } from './autodarts/cdp-sniffer';
import { EventParser } from './autodarts/event-parser';
import { watchSessionAccount } from './autodarts/session-identity';
import { watchHttpMatchStates } from './autodarts/http-match-state';
import { StatsCache, watchAdvancedStatsPermission, watchProfileStats } from './autodarts/profile-stats';
import { StatsRefresher, statsModeForVariant } from './autodarts/stats-refresher';
import { MatchActivity } from './autodarts/match-activity';
import { Recorder } from './autodarts/recorder';
import { redactUrl, redactValue } from './autodarts/redact';
import { displayLink, findAutodartsLink, isLobbyLink, samePage } from './autodarts/links';
import { joinPageLobby, watchLobbyJoins, type JoinFailure } from './autodarts/lobby-join';
import type { AdaptEventEnvelope } from '../shared/events';
import { EventHub } from './event-hub';
import type { ConfigStore } from './config';
import { FrameStore } from './frame-store';
import type { Logger } from './logger';
import {
  AUTODARTS_PARTITION,
  applyNavigationPolicy,
  configureAutodartsPermissions,
  denyAllPermissions,
  lockDownUiView,
} from './navigation-policy';
import { VersionGuard } from './version-guard';
import { startReplay } from './replay';
import { MainWindow } from './window';
import { Autostart, launchTarget } from './autostart';
import { keyringView, type KeyringLaunch } from './keyring';

export interface ControllerOptions {
  dev: boolean;
  show: boolean;
  simulateFrontendUpdate: boolean;
  startUrl?: string;
  replay?: { file: string; speed: number };
  safeMode: boolean;
  /** --kiosk / --fullscreen / --windowed: this launch only, instead of the start setting. */
  startMode?: StartMode;
  /** Smoke test only: answer the install prompt automatically. */
  autoInstallChoice?: InstallChoice;
  /** How this launch keeps the Autodarts sign-in on Linux (decided before Electron was ready, see keyring.ts). */
  keyring?: KeyringLaunch;
}

const NAV_LOG_SIZE = 200;
const PERM_LOG_SIZE = 100;
const CRASH_WINDOW_MS = 60_000;
const MAX_CRASH_RELOADS = 3;

const isBackupFile = (file: string) => file.toLowerCase().endsWith(`.${BACKUP_EXTENSION}`);

export class AppController {
  private readonly storageDir: string;
  readonly window: MainWindow;
  readonly sniffer: CdpSniffer;
  /** The user's Autodarts stats for mods: cached from the stats page, refreshed at most every 15 minutes. */
  private readonly statsCache: StatsCache;
  private readonly statsRefresher: StatsRefresher;
  private readonly autostart: Autostart;
  /** A copied lobby link offered in the banner strip; the last one offered is never offered twice. */
  private linkOffer: { url: string; timer: NodeJS.Timeout } | null = null;
  private lastOfferedLink: string | null = null;
  /** A message in the strip at the top until dismissed (or a minute later). */
  private notice: { text: string; timer: NodeJS.Timeout } | null = null;
  /** The page sends its join twice; both refusals arrive before the redirect shows in the page URL. */
  private lastRefusedJoin: { lobbyId: string; at: number } | null = null;
  /** The mod page shown in the main window, if any. */
  private shownPage: { modId: string; title: string; modName: string } | null = null;
  /** Whether the user is playing a match in Adapt (no stats refresh then; the played mode is refreshed after). */
  private readonly matchActivity = new MatchActivity();
  readonly guard: VersionGuard;
  readonly recorder: Recorder;
  readonly parser = new EventParser();
  readonly hub = new EventHub();
  readonly mods: ModManager;
  readonly wled: WledDiscovery;
  readonly displayServer: DisplayServer;
  readonly boardImages: BoardImages;
  private readonly imageOwners = new ImageOwners();
  readonly displayWindows: DisplayWindows;
  private modLogBatch: ModLogEntry[] = [];
  private modLogTimer: NodeJS.Timeout | null = null;
  private readonly frames = new FrameStore();
  private eventBatch: AdaptEventEnvelope[] = [];
  private eventTimer: NodeJS.Timeout | null = null;
  private readonly navLog: NavLogEntry[] = [];
  private readonly permLog: PermLogEntry[] = [];
  private readonly ignoredSocketHosts = new Set<string>();
  private page = { url: '', loading: true, crashed: false };
  private crashTimes: number[] = [];
  private stateTimer: NodeJS.Timeout | null = null;
  private frameBatch: FrameView[] = [];
  private frameTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly config: ConfigStore,
    private readonly log: Logger,
    private readonly opts: ControllerOptions,
  ) {
    const adSession = session.fromPartition(AUTODARTS_PARTITION);
    denyAllPermissions(session.defaultSession);
    configureAutodartsPermissions(adSession, {
      config,
      log: log.child('perm'),
      onPerm: (e) => this.pushLog(this.permLog, e, PERM_LOG_SIZE),
      parent: () => (this.window?.win.isDestroyed() ? null : (this.window?.win ?? null)),
    });

    this.window = new MainWindow(config, { show: opts.show, dev: opts.dev, startMode: opts.startMode ?? config.get().startup.mode });
    const target = launchTarget({ packaged: app.isPackaged, execPath: process.execPath, appPath: app.getAppPath(), appImage: process.env.APPIMAGE });
    const loginOpts = process.platform === 'win32' ? { path: target.exec, args: target.args } : {};
    this.autostart = new Autostart({
      platform: process.platform,
      env: process.env,
      homeDir: os.homedir(),
      target,
      loginItems: {
        get: () => app.getLoginItemSettings(loginOpts).openAtLogin,
        set: (on) => app.setLoginItemSettings({ openAtLogin: on, ...loginOpts }),
      },
    });
    const ad = this.window.autodartsView.webContents;
    const ui = this.window.uiView.webContents;

    applyNavigationPolicy(ad, 'main', {
      log: log.child('nav'),
      onNav: (e) => {
        this.pushLog(this.navLog, e, NAV_LOG_SIZE);
        this.recorder.writeEvent('nav', { ...e });
      },
    });
    lockDownUiView(ui, log.child('ui'));

    this.sniffer = new CdpSniffer(ad, log.child('cdp'));
    this.recorder = new Recorder(path.join(app.getPath('userData'), 'recordings'), log.child('rec'), () => this.scheduleState());
    this.guard = new VersionGuard(ad, adSession, this.sniffer, config, log.child('guard'), {
      simulateOnFirstLoad: opts.simulateFrontendUpdate,
    });

    this.sniffer.on('frame', (f) => this.onFrame(f));
    this.parser.on('event', (env) => this.onEvent(env));
    this.parser.on('health', () => this.syncBanner());
    this.parser.setSelf(config.get().self);
    this.statsCache = new StatsCache(path.join(app.getPath('userData'), 'stats-cache.json'));
    watchSessionAccount(this.sniffer, (a) => {
      this.parser.setSessionAccount(a.id, a.username);
      this.statsCache.setAccount(a.id);
    });
    watchProfileStats(this.sniffer, (url, body) => {
      const snap = this.statsCache.put(url, body, Date.now(), 'page');
      if (!snap) return;
      if (!('limit' in snap)) return void this.log.info(`picked up your ${snap.mode} Advanced Statistics from the Statistics page`);
      this.log.info(`picked up your ${snap.mode} stats from the Statistics page`);
      this.statsRefresher.pageLoaded(snap.mode, snap.fetchedAt); // no need to ask again: timers start over
      void this.statsRefresher.tick();
    });
    // Advanced Statistics (Plus) reach mods only while the account has them.
    let advancedLogged: boolean | null = null;
    watchAdvancedStatsPermission(this.sniffer, (allowed) => {
      if (allowed !== advancedLogged) this.log.info(`Advanced Statistics (Plus): ${allowed ? 'available to mods' : 'not on this account'}`);
      advancedLogged = allowed;
      this.statsCache.setAdvancedAllowed(allowed);
    });
    this.statsRefresher = new StatsRefresher({
      cache: this.statsCache,
      // The page's sign-in goes to the Autodarts API only, with the stats URL the page itself used (see stats-refresher.ts).
      fetch: async (url, headers) => {
        const r = await adSession.fetch(url, { headers, credentials: 'omit', signal: AbortSignal.timeout(15_000) });
        return { status: r.status, body: r.status === 200 ? await r.text() : '' };
      },
      now: () => Date.now(),
      enabled: () => this.config.get().stats.refresh,
      wanted: () => this.mods?.usesStats() ?? false,
      inMatch: () => this.updateMatchActivity(),
      intervalMs: () => (this.config.get().stats.intervalMin > 0 ? this.config.get().stats.intervalMin * 60_000 : null),
      log: log.child('stats'),
      onStatus: () => this.scheduleState(),
    });
    this.statsRefresher.watch(this.sniffer);
    watchHttpMatchStates(this.sniffer, this.parser, (url) => this.log.info('picked up the current match state from', redactUrl(url).replace(/[0-9a-f-]{36}/gi, ':id')));
    this.parser.on('self', (s) => {
      this.log.info(`logged-in Autodarts player: ${s.name || '(name not known yet)'} [${s.source}]`);
      this.config.update((c) => {
        c.self = { ...s };
      });
      this.scheduleState();
    });
    this.sniffer.on('socket', (s) => {
      if (!s.captured) {
        const h = hostOf(s.url);
        if (h) this.ignoredSocketHosts.add(h);
      }
      if (s.frames <= 1) this.recorder.writeEvent(s.open ? 'socket_open' : 'socket_close', { socket: s.id, url: s.url, target: s.target, captured: s.captured });
      this.scheduleState();
    });
    this.sniffer.on('status', () => this.scheduleState());
    this.guard.on('change', () => this.syncBanner());
    this.guard.on('decision', (d) => this.recorder.writeEvent('frontend', { ...d }));

    const userData = app.getPath('userData');
    const bundledDir = app.isPackaged ? path.join(process.resourcesPath, 'mods') : path.join(app.getAppPath(), 'resources', 'mods');
    this.wled = new WledDiscovery(log.child('wled'), () => this.scheduleState());
    installBundledMods(bundledDir, path.join(userData, 'mods'), config, log.child('mods'));
    installAgentGuide(
      app.isPackaged ? path.join(process.resourcesPath, 'docs', 'MODMAKER.md') : path.join(app.getAppPath(), 'docs', 'MODMAKER.md'),
      path.join(userData, 'mods'),
      log.child('mods'),
    );
    this.storageDir = path.join(userData, 'mod-storage');
    this.mods = new ModManager({
      config,
      log: log.child('mods'),
      hub: this.hub,
      guard: this.guard,
      parser: this.parser,
      modsDir: path.join(userData, 'mods'),
      storageDir: this.storageDir,
      hostScript: path.join(__dirname, 'mod-host.js'),
      safeMode: opts.safeMode,
      bundledIds: () => bundledIds(bundledDir),
      confirmPermissions: (m) => this.confirmPermissions(m),
      serviceCall: (_mod, api) => (api === 'wled.discover' ? this.wled.scan() : Promise.reject(new Error(`"${api}" is not available`))),
      stats: () => this.statsCache.forMods,
    });
    this.statsCache.on('change', () => {
      this.mods.pushStats();
      this.scheduleState();
    });
    this.statsRefresher.start();
    this.displayServer = new DisplayServer({
      log: log.child('display'),
      getMod: (id) => this.mods.info(id),
      clientScript: path.join(__dirname, '../web/adapt-client.js'),
      pageClientScript: path.join(__dirname, '../web/adapt-page.js'),
      kitDir: path.join(__dirname, '../web'),
      matchState: () => this.hub.matchStateEnvelope,
      callMod: (id, method, params) => this.mods.request(id, method, params),
      pageSecret: randomBytes(32).toString('hex'),
      getImage: (id) => this.boardImages.get(id),
    });
    // Board camera images: read from the page's own traffic, only while a mod with "camera" is active; memory only.
    this.boardImages = new BoardImages(this.sniffer, {
      wanted: () => this.mods.anyActiveWith('camera'), // display-only mods too: displays show the images
      onImage: (img) => {
        const st = this.hub.matchState;
        const live = st && !st.finished ? st.players[st.currentPlayerIndex ?? -1] : undefined;
        const who = this.imageOwners.owner(img.boardId, st?.matchId ?? null, live ? { player: live.name, ...(typeof live.isSelf === 'boolean' ? { isSelf: live.isSelf } : {}) } : null);
        this.parser.publish('board_image', {
          imageId: img.id,
          boardId: img.boardId,
          cam: img.cam,
          warped: img.warped,
          mime: img.mime,
          bytes: img.data.length,
          ...(st ? { matchId: st.matchId } : {}),
          ...(who ? who : {}),
        });
      },
    });
    this.displayWindows = new DisplayWindows({
      config,
      log: log.child('display'),
      dev: opts.dev,
      url: (modId, display) => this.displayServer.url(modId, display),
      onChange: () => this.scheduleState(),
    });
    this.displayServer.on('change', () => this.scheduleState());
    this.window.onKioskChange = (on) => {
      this.displayWindows.keepAbove(on ? this.window.win : null);
      this.log.info(on ? 'kiosk mode on' : 'kiosk mode off');
      this.scheduleState();
    };
    if (this.window.isKiosk) this.displayWindows.keepAbove(this.window.win);
    this.hub.on('event', (env) => this.displayServer.publish(env));
    this.hub.on('event', (env) => {
      if (env.name === 'match_state' || env.name === 'match_event') this.onMatchActivity();
    });
    this.mods.on('display', (id, data) => this.displayServer.sendData(id, data));
    this.mods.on('change', () => {
      // A page of a mod that was turned off or removed has nothing left to talk to.
      if (this.shownPage && !this.mods.views().some((m) => m.id === this.shownPage?.modId && m.enabled)) this.closeModPage();
      this.scheduleState();
      void this.statsRefresher.tick(); // a mod that uses stats may have started (the interval is enforced there)
      this.displayServer.refreshStatuses();
      void this.syncDisplays();
    });
    this.mods.on('log', (entry) => {
      this.modLogBatch.push(entry);
      if (this.modLogTimer) return;
      this.modLogTimer = setTimeout(() => {
        this.modLogTimer = null;
        const batch = this.modLogBatch;
        this.modLogBatch = [];
        this.send(IPC.modLogs, batch);
      }, 150);
    });

    this.watchPage(ad);
    this.wireShortcuts(ad);
    this.wireShortcuts(ui);
    this.registerIpc();
    this.window.win.on('focus', () => void this.offerClipboardLink());
    watchLobbyJoins(this.sniffer, (f) => this.onJoinRefused(f));

    ui.on('did-finish-load', () => this.pushStateNow());
    ui.on('render-process-gone', (_e, d) => {
      log.error('ui renderer gone', d.reason);
      setTimeout(() => !ui.isDestroyed() && ui.reload(), 1000);
    });
  }

  async start(): Promise<void> {
    this.log.debug('start: loading ui');
    await this.window.uiView.webContents.loadFile(path.join(__dirname, '../ui/index.html'));
    this.syncBanner();
    this.mods.start();
    const ad = this.window.autodartsView.webContents;
    // CDP commands only complete once the view has a renderer, so give it a blank page first, then
    // attach before the real navigation so the very first Autodarts document response is observed.
    await ad.loadURL('about:blank').catch(() => undefined);
    await this.sniffer.start();
    this.log.debug('start: cdp', this.sniffer.status.status);
    ad.setZoomLevel(this.config.get().ui.zoomLevel);
    ad.loadURL(this.opts.startUrl ?? AUTODARTS_START_URL).catch((err: unknown) => this.log.warn('initial load failed', err));
    if (this.opts.replay) {
      const { file, speed } = this.opts.replay;
      setTimeout(() => startReplay(file, speed, (f) => this.onFrame(f, false), this.log.child('replay'), () => this.toast('Replay finished')), 1500);
    }
  }

  /** A file the OS handed us (double-click on .adaptmod / .adaptbackup): bring Adapt forward and handle it. */
  async openFile(file: string): Promise<void> {
    const win = this.window.win;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    this.setDrawer(true);
    if (isBackupFile(file)) {
      this.send(IPC.selectTab, 'settings');
      const r = await this.restoreBackup(file);
      if (r.message) this.toast(r.message);
      return;
    }
    this.send(IPC.selectTab, 'mods');
    this.send(IPC.installBusy, true);
    try {
      const r = await this.mods.install(file, (m, ex, g) => this.askInstall(m, ex, g));
      if (r.message) this.toast(r.message);
    } finally {
      this.send(IPC.installBusy, false);
    }
  }

  // ---------- backup / restore ----------

  /** Write a backup to `file`. */
  saveBackup(file: string, parts: BackupParts): { ok: boolean; message: string } {
    try {
      const r = createBackup(file, parts, {
        config: this.config.get(),
        mods: this.mods.installedInfo(),
        storageDir: this.storageDir,
        appVersion: app.getVersion(),
      });
      this.log.info(`backup saved (${r.mods} mods, ${r.modFiles} with files)`);
      const what = [parts.settings ? 'settings' : '', r.mods ? `${r.mods} mod${r.mods === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
      return { ok: true, message: `Backup saved${what ? ` with ${what}` : ''}: ${path.basename(file)}` };
    } catch (err) {
      return { ok: false, message: `Couldn’t save the backup: ${err instanceof Error ? err.message : String(err)}` };
    }
  }

  /** Restore a backup: show what it will do, then apply it (mods involved are stopped meanwhile). */
  async restoreBackup(file: string): Promise<{ ok: boolean; message: string }> {
    let b;
    try {
      b = readBackup(file);
    } catch (err) {
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
    const pkgs = new Map<string, ModPackage>();
    try {
      const problems: string[] = [];
      for (const m of b.mods) {
        if (!m.filesDir) continue;
        try {
          const pkg = readModPackage(m.filesDir);
          if (pkg.manifest.id !== m.id) throw new Error('its files belong to a different mod');
          pkgs.set(m.id, pkg);
        } catch (err) {
          problems.push(`${m.name}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      const installed = new Map(this.mods.installedInfo().map((i) => [i.id, i]));
      const infos = new Map<string, PackageInfo>([...pkgs].map(([id, p]) => [id, { name: p.manifest.name, version: p.manifest.version, permissions: [...p.manifest.permissions] }]));
      const plan = planRestore(b.mods, installed, infos);

      const when = b.manifest.createdAt ? new Date(b.manifest.createdAt) : null;
      const whenText = when && !Number.isNaN(when.getTime()) ? when.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'an unknown date';
      const lines: string[] = [];
      if (b.app) lines.push('•  Adapt settings (menu button, zoom, display port and windows)');
      const setups = plan.filter((p) => p.setup || p.data);
      if (setups.length) lines.push(`•  Setup and data of: ${setups.map((p) => p.name).join(', ')}`);
      const installs = plan.filter((p) => p.install);
      if (installs.length) lines.push(`•  Install: ${installs.map((p) => `${p.name} ${infos.get(p.id)?.version ?? ''}${p.install === 'update' ? ` (update from ${installed.get(p.id)?.version})` : ''}`).join(', ')}`);
      const notes: string[] = [];
      for (const p of plan) if (p.keep) notes.push(`${p.name}: kept as is — ${p.keep}`);
      for (const p of plan) if (!p.available && (p.setup || p.data)) notes.push(`${p.name} isn’t installed — its setup is kept for when you install it`);
      for (const p of installs) {
        const found = pkgs.get(p.id)?.guidelines ?? [];
        if (found.length) notes.push(`⚠ ${p.name} may go against the Adapt guidelines: ${found.map((g) => g.message).join(' ')}`);
      }
      notes.push(...problems.map((x) => `Skipped ${x}`));
      const ask = plan.filter((p) => p.askToTurnOn);
      const permLines = ask.map((p) => `•  ${p.name}: ${p.permissions.length ? p.permissions.map((x) => PERMISSION_INFO[x as keyof typeof PERMISSION_INFO]?.toLowerCase() ?? x).join('; ') : 'nothing special'}`);
      const detail = [
        `It contains:\n${lines.join('\n') || '•  nothing that applies here'}`,
        notes.length ? notes.join('\n') : '',
        ask.length ? `Were on in the backup — they may:\n${permLines.join('\n')}` : '',
        'The setup of these mods is replaced. Mods that aren’t in the backup stay as they are. Your Autodarts sign-in is never part of a backup.',
        installs.length ? 'Mods run code on your computer. Only restore backups from people you trust.' : '',
      ].filter(Boolean);

      let turnOn = true;
      if (this.opts.autoInstallChoice) {
        if (this.opts.autoInstallChoice === 'cancel') return { ok: false, message: '' };
      } else {
        const { response, checkboxChecked } = await dialog.showMessageBox(this.window.win, {
          type: 'question',
          buttons: ['Restore', 'Cancel'],
          defaultId: 0,
          cancelId: 1,
          title: 'Restore backup',
          message: `Restore the backup from ${whenText}?`,
          detail: detail.join('\n\n'),
          ...(ask.length ? { checkboxLabel: `Turn on ${ask.length === 1 ? ask[0]?.name : `these ${ask.length} mods`} again`, checkboxChecked: true } : {}),
          noLink: true,
        });
        if (response !== 0) return { ok: false, message: '' };
        turnOn = checkboxChecked;
      }

      const ids = plan.map((p) => p.id);
      await this.mods.hold(ids);
      try {
        for (const p of plan) {
          const pkg = pkgs.get(p.id);
          if (p.install && pkg) this.mods.installValidated(pkg);
        }
        this.mods.scan();
        for (const p of plan) {
          const enabled = p.setup ? (p.setup.enabled ? (p.askToTurnOn ? (turnOn ? true : undefined) : true) : false) : undefined;
          this.mods.restoreMod(p.id, {
            ...(p.setup ? { settings: p.setup.settings } : {}),
            data: p.data,
            ...(enabled !== undefined ? { enabled } : {}),
            approve: p.askToTurnOn && turnOn,
          });
        }
        if (b.app) {
          const a = b.app;
          this.config.update((c) => {
            c.ui.pillCorner = a.ui.pillCorner;
            c.ui.zoomLevel = a.ui.zoomLevel;
            c.ui.devTools = a.ui.devTools;
            c.display.port = a.display.port;
            c.display.windows = { ...c.display.windows, ...a.display.windows };
            if (a.startup) c.startup.mode = a.startup.mode;
          });
          this.window.setLayout({ pillCorner: a.ui.pillCorner });
          this.window.autodartsView.webContents.setZoomLevel(a.ui.zoomLevel);
        }
      } finally {
        this.mods.release(ids);
      }
      await this.syncDisplays();
      this.scheduleState();
      this.log.info(`backup restored: settings=${!!b.app} mods=${ids.join(',') || '-'} installed=${installs.map((p) => p.id).join(',') || '-'}`);
      const parts = [b.app ? 'settings' : '', setups.length ? `${setups.length} mod setup${setups.length === 1 ? '' : 's'}` : '', installs.length ? `${installs.length} mod${installs.length === 1 ? '' : 's'} installed` : '']
        .filter(Boolean)
        .join(', ');
      return { ok: true, message: `Backup restored${parts ? `: ${parts}` : ''}` };
    } catch (err) {
      return { ok: false, message: `Couldn’t restore the backup: ${err instanceof Error ? err.message : String(err)}` };
    } finally {
      for (const p of pkgs.values()) p.cleanup();
      b.cleanup();
    }
  }

  shutdown(): void {
    if (this.stateTimer) clearTimeout(this.stateTimer);
    this.stateTimer = null;
    this.statsRefresher.stop();
    this.displayWindows.closeAll();
    void this.displayServer.stop();
    void this.mods.shutdown();
    this.parser.flush();
    if (this.recorder.view.active) this.recorder.stop();
    this.sniffer.stop();
    try {
      this.config.flush();
    } catch (err) {
      this.log.error('config flush failed', err);
    }
  }

  // ---------- state ----------

  buildState(): UiState {
    const layout = this.window.layoutView;
    const cdp = this.sniffer.status;
    return {
      layout: { ...layout, fullscreen: this.window.isFullScreen, kiosk: this.window.isKiosk, page: this.shownPage ? { title: this.shownPage.title, modName: this.shownPage.modName } : null },
      startup: { mode: this.config.get().startup.mode, autostart: this.autostart.view },
      keyring: keyringView(this.opts.keyring ?? { supported: false, skipped: false, commandLine: null }, this.config.get().signIn.skipKeyring),
      linkOffer: this.linkOffer ? { display: displayLink(this.linkOffer.url), playing: this.matchActivity.playing } : null,
      clipboardLinks: this.config.get().ui.clipboardLinks,
      notice: this.notice?.text ?? null,
      banner: this.banner(),
      mods: {
        paused: this.guard.modsPaused,
        installed: this.mods.views().length,
        active: this.mods.activeCount,
        safeMode: this.mods.safeMode,
        hostFailed: this.mods.hostFailed,
        list: this.mods.views(),
      },
      wled: { devices: this.wled.list().map((d) => ({ name: d.name, host: d.host })), scanning: this.wled.isScanning },
      displays: this.displaysView(),
      stats: this.statsView(),
      self: this.parser.selfIdentity ? { name: this.parser.selfIdentity.name || 'your account', source: this.parser.selfIdentity.source } : null,
      selfCandidates: (this.hub.matchState?.players ?? []).filter((p) => p.userId).map((p) => ({ userId: p.userId as string, name: p.name })),
      parser: this.parser.getHealth(),
      match: this.hub.matchState,
      cdp: { status: cdp.status, detail: cdp.detail, extraTargets: this.sniffer.extraTargets },
      sockets: this.sniffer
        .listSockets()
        .slice(-20)
        .map((s) => ({ ...s, url: redactUrl(s.url) })),
      ignoredSocketHosts: [...this.ignoredSocketHosts],
      recording: this.recorder.view,
      frontend: this.guard.view,
      page: { ...this.page, url: redactUrl(this.page.url) },
      navLog: this.navLog.slice(-50),
      permLog: this.permLog.slice(-50),
      app: {
        version: app.getVersion(),
        electron: process.versions.electron ?? '',
        chrome: process.versions.chrome ?? '',
        platform: `${process.platform}-${process.arch}`,
        dev: this.opts.dev,
        userData: app.getPath('userData'),
        configRecovered: this.config.recoveredFrom !== null,
        devTools: this.config.get().ui.devTools,
      },
    };
  }

  /** Re-check whether a match is being played; a match that just ended queues its mode's stats refresh. */
  private updateMatchActivity(): boolean {
    const ended = this.matchActivity.update(this.hub.matchState, this.page.url, Date.now());
    if (ended) {
      const mode = statsModeForVariant(ended, this.statsCache.modes());
      this.log.info(mode ? `match ended (${ended}): your ${mode} stats will be refreshed once allowed` : `match ended (${ended}): no stats mode known for it yet`);
      this.statsRefresher.matchEnded(ended);
    }
    return this.matchActivity.playing;
  }

  private onMatchActivity(): void {
    const was = this.matchActivity.playing;
    const playing = this.updateMatchActivity();
    if (playing && !was) this.log.info(`playing a ${this.hub.matchState?.variant ?? 'unknown'} match: stats refreshes paused`);
    if (playing !== was) void this.statsRefresher.tick();
  }

  private statsView(): UiState['stats'] {
    const c = this.config.get().stats;
    const st = this.statsRefresher.status;
    return {
      modes: Object.values(this.statsCache.stats).map((s) => ({ mode: s.mode, fetchedAt: s.fetchedAt, source: s.source })),
      advanced: Object.values(this.statsCache.advanced).map((s) => ({ mode: s.mode, fetchedAt: s.fetchedAt })),
      refresh: c.refresh,
      intervalMin: c.intervalMin,
      status: st.state,
      detail: st.detail,
      nextAt: st.nextAt,
      usedBy: this.mods.views().filter((m) => m.enabled && m.permissions.includes('stats')).map((m) => m.name),
    };
  }

  private scheduleState(): void {
    if (this.stateTimer) return;
    this.stateTimer = setTimeout(() => {
      this.stateTimer = null;
      this.pushStateNow();
    }, 50);
  }

  private pushStateNow(): void {
    // After shutdown (or with the window closed) there is no menu to update, and building the state reads the window.
    const ui = this.window?.uiView?.webContents;
    if (this.window.win.isDestroyed() || !ui || ui.isDestroyed()) return;
    this.send(IPC.state, this.buildState());
  }

  private send(channel: string, payload?: unknown): void {
    // During shutdown the view (or its webContents) may already be gone.
    const ui = this.window?.uiView?.webContents;
    if (ui && !ui.isDestroyed()) ui.send(channel, payload);
  }

  private toast(message: string): void {
    this.send(IPC.toast, message);
  }

  private pushLog<T>(list: T[], entry: T, max: number): void {
    list.push(entry);
    if (list.length > max) list.splice(0, list.length - max);
    this.scheduleState();
  }

  /** Version-guard banners win; otherwise warn when the parser no longer understands Autodarts' messages. */
  private banner(): UiState['banner'] {
    const g = this.guard.banner;
    if (g) return g;
    return this.parser.getHealth().degraded ? { kind: 'parser', oldHash: null, newHash: null, simulated: false } : null;
  }

  private syncBanner(): void {
    const visible = this.banner() !== null || this.linkOffer !== null || this.notice !== null;
    if (this.window.layoutView.bannerVisible !== visible) this.window.setLayout({ bannerVisible: visible });
    this.scheduleState();
  }

  private onFrame(f: RawFrame, record = true): void {
    if (record) this.recorder.writeFrame(f);
    const values = f.payload.format === 'json-lines' ? f.payload.value : [f.payload.value];
    for (const payload of values) this.parser.handle({ t: f.t, dir: f.dir, url: f.url, payload });
    this.frameBatch.push(this.frames.add(f));
    if (this.frameTimer) return;
    this.frameTimer = setTimeout(() => {
      this.frameTimer = null;
      const batch = this.frameBatch;
      this.frameBatch = [];
      this.send(IPC.frames, batch);
      if (this.recorder.view.active) this.scheduleState();
    }, 150);
  }

  private onEvent(env: AdaptEventEnvelope): void {
    this.hub.publish(env);
    if (env.name === 'raw_ws_frame') return;
    if (env.name === 'match_state') {
      this.scheduleState();
      return;
    }
    this.eventBatch.push(env);
    if (this.eventTimer) return;
    this.eventTimer = setTimeout(() => {
      this.eventTimer = null;
      const batch = this.eventBatch;
      this.eventBatch = [];
      this.send(IPC.events, batch);
    }, 100);
  }

  // ---------- page lifecycle ----------

  private watchPage(ad: Electron.WebContents): void {
    ad.on('did-start-loading', () => {
      this.page.loading = true;
      this.scheduleState();
    });
    ad.on('did-stop-loading', () => {
      this.page.loading = false;
      this.page.url = ad.getURL();
      this.scheduleState();
    });
    ad.on('did-navigate', (_e, url) => {
      this.page.url = url;
      this.page.crashed = false;
      this.onMatchActivity();
      this.scheduleState();
    });
    ad.on('did-navigate-in-page', (_e, url, isMainFrame) => {
      if (!isMainFrame) return;
      this.page.url = url;
      this.recorder.writeEvent('route', { url: redactUrl(url) });
      this.onMatchActivity();
      this.scheduleState();
    });
    ad.on('render-process-gone', (_e, details) => {
      this.log.error('autodarts renderer gone:', details.reason, details.exitCode);
      this.page.crashed = true;
      this.sniffer.resetSockets();
      this.scheduleState();
      const now = Date.now();
      this.crashTimes = this.crashTimes.filter((t) => now - t < CRASH_WINDOW_MS);
      this.crashTimes.push(now);
      if (details.reason === 'clean-exit' || this.crashTimes.length > MAX_CRASH_RELOADS) {
        this.toast('Autodarts stopped responding. Use "Reload Autodarts" in the App tab.');
        return;
      }
      setTimeout(() => !ad.isDestroyed() && ad.reload(), 1000);
    });
    ad.on('unresponsive', () => this.log.warn('autodarts view unresponsive'));
    ad.on('responsive', () => this.log.info('autodarts view responsive again'));
  }

  // ---------- keyboard ----------

  private wireShortcuts(wc: Electron.WebContents): void {
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown') return;
      const mod = process.platform === 'darwin' ? input.meta : input.control;
      const key = input.key.toLowerCase();
      const ad = this.window.autodartsView.webContents;
      if (mod && input.shift && key === 'm') {
        event.preventDefault();
        this.setDrawer(!this.window.layoutView.drawerOpen);
      } else if (mod && !input.shift && !input.alt && key === 'l') {
        // Like a browser's address bar: the field for opening a shared link.
        event.preventDefault();
        if (!this.window.layoutView.drawerOpen) this.setDrawer(true);
        this.send(IPC.focusLink, undefined);
      } else if (key === 'f11' || (process.platform === 'darwin' && input.meta && input.control && key === 'f')) {
        event.preventDefault();
        if (!this.window.toggleFullScreen()) this.toast('Kiosk mode is on: leave it in the Adapt menu (Settings → Window)');
        this.scheduleState();
      } else if (key === 'f5' || (mod && !input.shift && key === 'r')) {
        event.preventDefault();
        ad.reload();
      } else if (mod && (key === '=' || key === '+' || key === '-' || key === '0')) {
        event.preventDefault();
        const current = ad.getZoomLevel();
        const next = key === '0' ? 0 : Math.max(-3, Math.min(3, current + (key === '-' ? -0.5 : 0.5)));
        ad.setZoomLevel(next);
        this.config.update((c) => {
          c.ui.zoomLevel = next;
        });
      } else if (this.opts.dev && (key === 'f12' || (mod && input.shift && key === 'i'))) {
        event.preventDefault();
        wc.toggleDevTools();
      }
    });
  }

  // ---------- actions ----------

  /**
   * Open an Autodarts link someone shared (Adapt has no address bar). Only links to the Autodarts app are opened;
   * during a match the user is asked first, because the link leaves the match page.
   */
  async openLink(text: string, source: string): Promise<ActionResult> {
    const url = findAutodartsLink(text);
    if (!url) return { ok: false, message: 'That isn’t an Autodarts link. They look like play.autodarts.com/lobby/…' };
    if (this.matchActivity.playing && !this.window.win.isDestroyed()) {
      const { response } = await dialog.showMessageBox(this.window.win, {
        type: 'question',
        buttons: ['Open the link', 'Stay here'],
        defaultId: 1,
        cancelId: 1,
        message: 'You’re in a match',
        detail: `Opening ${displayLink(url)} leaves the match page.`,
      });
      if (response !== 0) return { ok: false, message: 'Stayed on the match page' };
    }
    this.clearLinkOffer();
    this.closeModPage();
    if (this.window.layoutView.drawerOpen) this.setDrawer(false);
    this.log.info(`opening a shared link (${source}): ${redactUrl(url).replace(/[0-9a-f-]{36}/gi, ':id')}`);
    this.window.autodartsView.webContents.loadURL(url).catch(() => undefined);
    return { ok: true, message: `Opening ${displayLink(url)}` };
  }

  /** When Adapt gets focus with a new lobby link in the clipboard, offer it (never opened without a click). */
  private async offerClipboardLink(): Promise<void> {
    if (!this.config.get().ui.clipboardLinks || !this.opts.show) return;
    let text = '';
    try {
      text = await clipboard.readText();
    } catch {
      return;
    }
    const url = findAutodartsLink(text);
    if (!url || !isLobbyLink(url) || url === this.lastOfferedLink) return;
    this.lastOfferedLink = url;
    if (samePage(url, this.page.url)) return; // already there (e.g. copied your own lobby's invite link)
    this.clearLinkOffer(false);
    this.linkOffer = { url, timer: setTimeout(() => this.clearLinkOffer(), 120_000) };
    this.syncBanner();
  }

  /**
   * An invite link (/join/<id>) that Autodarts refused leaves an empty page: say why, and show the lobby instead.
   * Only while that invite page is open (anywhere else the page shows its own messages).
   */
  private onJoinRefused(f: JoinFailure): void {
    if (joinPageLobby(this.page.url) !== f.lobbyId) return;
    const now = Date.now();
    if (this.lastRefusedJoin?.lobbyId === f.lobbyId && now - this.lastRefusedJoin.at < 10_000) return;
    this.lastRefusedJoin = { lobbyId: f.lobbyId, at: now };
    const why = f.reason ?? (f.status === null ? 'Autodarts could not be reached' : `Autodarts answered ${f.status}`);
    this.log.info(`joining a lobby was refused (${f.status ?? 'no answer'}: ${why}); showing the lobby instead`);
    this.showNotice(`Couldn’t join the lobby: ${why.replace(/\.$/, '')}. Showing the lobby instead.`);
    this.window.autodartsView.webContents.loadURL(`https://play.autodarts.com/lobby/${f.lobbyId}`).catch(() => undefined);
  }

  private showNotice(text: string): void {
    if (this.notice) clearTimeout(this.notice.timer);
    this.notice = { text, timer: setTimeout(() => this.clearNotice(), 60_000) };
    this.syncBanner();
  }

  private clearNotice(): void {
    if (!this.notice) return;
    clearTimeout(this.notice.timer);
    this.notice = null;
    this.syncBanner();
  }

  private clearLinkOffer(sync = true): void {
    if (!this.linkOffer) return;
    clearTimeout(this.linkOffer.timer);
    this.linkOffer = null;
    if (sync) this.syncBanner();
  }

  /**
   * Show a mod's page (its settings) in the main window, above Autodarts, which keeps running underneath. Same
   * isolation as before in a window of its own: its own session, sandboxed, no Node, locked to the local server.
   */
  async openModPage(modId: unknown, pageId: unknown): Promise<ActionResult> {
    const info = typeof modId === 'string' ? this.mods.info(modId) : null;
    const page = info?.pages.find((p) => p.id === pageId);
    if (!info || !page) return { ok: false, message: 'Unknown page' };
    if (!this.displayServer.status.running) await this.syncDisplays();
    if (!this.displayServer.status.running) return { ok: false, message: this.displayServer.status.error ?? 'Local server is not running' };
    const url = this.displayServer.pageUrl(info.id, page);
    lockSession(MOD_PAGE_PARTITION);
    const view = this.window.openPageView({ partition: MOD_PAGE_PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, spellcheck: false, devTools: this.opts.dev });
    const wc = view.webContents;
    const origin = new URL(url).origin;
    wc.on('will-navigate', (e) => {
      if (new URL(e.url).origin !== origin) e.preventDefault();
    });
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('render-process-gone', () => {
      this.closeModPage();
      this.toast(`${page.title} stopped working and was closed`);
    });
    this.wireShortcuts(wc);
    this.shownPage = { modId: info.id, title: page.title, modName: info.name };
    if (this.window.layoutView.drawerOpen) this.window.setLayout({ drawerOpen: false });
    wc.loadURL(url).catch((err: unknown) => this.log.warn('mod page load failed', err));
    wc.focus();
    this.pushStateNow();
    return { ok: true, message: '' };
  }

  closeModPage(): void {
    if (!this.shownPage && !this.window.pageWebContents) return;
    this.shownPage = null;
    this.window.closePageView();
    if (!this.window.layoutView.drawerOpen) this.window.autodartsView.webContents.focus();
    this.pushStateNow();
  }

  private setDrawer(open: boolean): void {
    this.window.setLayout({ drawerOpen: open });
    if (open) this.window.uiView.webContents.focus();
    else this.window.autodartsView.webContents.focus();
    this.pushStateNow();
  }

  /** --record: start a recording as if from the developer tools. */
  recordFromStart(): void {
    const r = this.startRecording();
    this.log.info(`--record: ${r.message ?? (r.ok ? 'recording' : 'could not start')}`);
  }

  private startRecording(): ActionResult {
    if (this.recorder.view.active) return { ok: true, message: 'Already recording' };
    const file = this.recorder.start({
      app: app.getVersion(),
      electron: process.versions.electron,
      platform: `${process.platform}-${process.arch}`,
      frontendHash: this.guard.view.currentHash,
      pageUrl: redactUrl(this.page.url),
      openSockets: this.sniffer
        .listSockets()
        .filter((s) => s.open && s.captured)
        .map((s) => ({ socket: s.id, url: redactUrl(s.url), target: s.target })),
    });
    return { ok: true, message: `Recording to ${path.basename(file)}` };
  }

  private stopRecording(): ActionResult {
    const v = this.recorder.stop();
    return { ok: true, message: v.lastFile ? `Saved ${v.frames} frames to ${path.basename(v.lastFile)}` : 'Stopped' };
  }

  private async openFolder(kind: FolderKind): Promise<void> {
    const base = app.getPath('userData');
    const dir = kind === 'recordings' ? this.recorder.dir : kind === 'logs' ? path.join(base, 'logs') : kind === 'mods' ? path.join(base, 'mods') : base;
    fs.mkdirSync(dir, { recursive: true });
    const err = await shell.openPath(dir);
    if (err) this.toast(`Could not open folder: ${err}`);
  }

  private copyFrames(count: number, filter: string): ActionResult {
    const { text, n } = this.frames.copyText(count, filter);
    if (n === 0) return { ok: false, message: filter ? 'No frames match the filter' : 'No frames captured yet' };
    clipboard.writeText(text);
    return { ok: true, message: `Copied ${n} redacted frame${n === 1 ? '' : 's'}` };
  }

  private async signOut(): Promise<ActionResult> {
    const ses = session.fromPartition(AUTODARTS_PARTITION);
    await ses.clearStorageData();
    await ses.clearCache();
    await ses.clearAuthCache();
    this.config.update((c) => {
      c.permissions.media = { video: null, audio: null };
      if (c.self?.source !== 'manual') c.self = null;
    });
    if (this.parser.selfIdentity?.source !== 'manual') this.parser.setSelf(null);
    this.statsRefresher.forget();
    this.statsCache.clear();
    this.log.info('session cleared by user');
    await this.window.autodartsView.webContents.loadURL(this.opts.startUrl ?? AUTODARTS_START_URL).catch(() => undefined);
    return { ok: true, message: 'Signed out — session data cleared' };
  }

  /**
   * Settings → Account → "Don't ask for the keyring" (Linux). Chromium reads it only at startup, so it is saved only
   * together with a restart. Going back to the keyring signs out: the sign-in saved without it is removed.
   */
  private async setSkipKeyring(on: boolean): Promise<ActionResult | void> {
    const launch = this.opts.keyring;
    if (!launch?.supported) return { ok: false, message: 'Only needed on Linux' };
    if (launch.commandLine !== null) return { ok: false, message: `Set with --password-store=${launch.commandLine} when Adapt was started` };
    if (on === this.config.get().signIn.skipKeyring) return;
    const buttons = on ? ['Restart without the keyring', 'Cancel'] : ['Sign out and restart', 'Cancel'];
    const { response } = await dialog.showMessageBox(this.window.win, {
      type: on ? 'warning' : 'question',
      buttons,
      // Less protection for the sign-in: Cancel is the default.
      defaultId: on ? 1 : 0,
      cancelId: 1,
      title: 'Autodarts sign-in',
      message: on ? 'Stop asking for the keyring?' : 'Use the keyring again?',
      detail: on
        ? [
            'Adapt saves your Autodarts sign-in encrypted with a key from your system keyring. If you log in to your computer without a password, nothing unlocks the keyring, so it asks for its password when Adapt starts.',
            `Without the keyring, the sign-in is encrypted with a key that is built into Adapt and the same on every computer. Anyone, or any program, that can read your Adapt data folder (${app.getPath('userData')}) could then use your Autodarts account. Only do this on a computer that you alone use.`,
            'Adapt restarts, and you sign in to Autodarts once more. Other apps keep using the keyring.',
          ].join('\n\n')
        : 'Adapt signs you out of Autodarts, which removes the sign-in saved without the keyring, and restarts. When you sign in again, it is saved with the keyring, which may ask for its password when Adapt starts.',
      noLink: true,
    });
    if (response !== 0) {
      this.scheduleState();
      return;
    }
    if (!on) {
      const ses = session.fromPartition(AUTODARTS_PARTITION);
      await ses.clearStorageData({ storages: ['cookies'] });
      await ses.cookies.flushStore();
    }
    this.config.update((c) => {
      c.signIn.skipKeyring = on;
    });
    this.log.info(on ? 'sign-in storage: user chose to skip the keyring; restarting' : 'sign-in storage: user chose the keyring again; signed out, restarting');
    this.restart();
  }

  /** Quit and start again with the same options (the AppImage file itself, not its temporary mount). */
  private restart(): void {
    const flags = process.argv.slice(1).filter((a) => a.startsWith('-'));
    const args = app.isPackaged ? flags : [app.getAppPath(), ...flags];
    app.relaunch(process.env.APPIMAGE ? { execPath: process.env.APPIMAGE, args } : { args });
    app.quit();
  }

  // ---------- displays ----------

  private lanHost(): string | null {
    return (
      Object.values(os.networkInterfaces())
        .flat()
        .find((i) => i && i.family === 'IPv4' && !i.internal)?.address ?? null
    );
  }

  private displaysView(): UiState['displays'] {
    const st = this.displayServer.status;
    const lanHost = st.lan ? this.lanHost() : null;
    const items = this.mods
      .views()
      .filter((m) => m.enabled && m.displays.length > 0)
      .flatMap((m) =>
        m.displays.map((o) => {
          const prefs = this.displayWindows.prefs(m.id, o.id);
          return {
            modId: m.id,
            modName: m.name,
            displayId: o.id,
            title: o.title,
            url: this.displayServer.url(m.id, o),
            lanUrl: lanHost ? this.displayServer.url(m.id, o, { host: lanHost, withToken: true }) : null,
            modStatus: m.status,
            clients: st.clients[m.id] ?? 0,
            windowOpen: this.displayWindows.isOpen(m.id, o.id),
            alwaysOnTop: prefs.alwaysOnTop,
            frameless: prefs.frameless,
          };
        }),
      );
    return { server: { running: st.running, port: st.port, lan: st.lan, error: st.error }, lanHost, items };
  }

  /** Run the display server only while an enabled mod has displays; close windows of disabled mods. */
  private async syncDisplays(): Promise<void> {
    const views = this.mods.views();
    for (const m of views) if (!m.enabled || m.status === 'invalid') this.displayWindows.closeForMod(m.id);
    // Also while developer tools are on, so the UI kit gallery is reachable for mod authors.
    const shouldRun = this.config.get().ui.devTools || views.some((m) => m.enabled && (m.displays.length > 0 || m.pages.length > 0) && m.status !== 'invalid');
    if (shouldRun && !this.config.get().display.token) {
      this.config.update((c) => {
        c.display.token = newDisplayToken();
      });
    }
    const o = this.config.get().display;
    await this.displayServer.configure({ port: o.port, lan: o.lan, token: o.token }, shouldRun);
  }

  private findDisplay(modId: unknown, displayId: unknown) {
    if (typeof modId !== 'string' || typeof displayId !== 'string') return null;
    const info = this.mods.info(modId);
    const display = info?.displays.find((o) => o.id === displayId);
    return info && display ? { info, display } : null;
  }

  /** The install prompt — also the permission approval when the user picks "Install and turn on". */
  private async askInstall(m: ModManifest, existing: ExistingMod | null, guidelines: GuidelineFinding[] = []): Promise<InstallChoice> {
    if (this.opts.autoInstallChoice) return this.opts.autoInstallChoice;
    const isNew = (p: string) => existing !== null && !existing.permissions.includes(p as never);
    const perms = m.permissions.length
      ? m.permissions.map((p) => `•  ${PERMISSION_INFO[p]}${isNew(p) ? '  (new)' : ''}`).join('\n')
      : '•  Nothing special — it can only react inside Adapt';
    const who = m.author ? ` by ${m.author}` : '';
    let message = `Install “${m.name}” ${m.version}${who}?`;
    if (existing) {
      const cmp = compareVersions(m.version, existing.version);
      message = cmp > 0 ? `Update “${m.name}” from ${existing.version} to ${m.version}?` : cmp === 0 ? `Reinstall “${m.name}” ${m.version}?` : `Replace “${m.name}” ${existing.version} with the older ${m.version}?`;
    }
    const notes = [
      m.description ?? '',
      `This mod:\n${perms}`,
      guidelines.length ? `⚠ This mod may go against the Adapt guidelines:\n${guidelines.map((g) => `•  ${g.message}`).join('\n')}` : '',
      existing?.bundled ? 'This replaces the built-in version — it won’t be updated together with Adapt anymore.' : '',
      `${GUIDELINES_SUMMARY} Mods run code on your computer. Only install mods from people you trust.`,
    ].filter(Boolean);
    const buttons = existing?.enabled ? ['Update', 'Cancel'] : ['Install and turn on', 'Install only', 'Cancel'];
    const { response } = await dialog.showMessageBox(this.window.win, {
      type: guidelines.length ? 'warning' : 'question',
      buttons,
      // Something looks off: make Cancel the safe default.
      defaultId: guidelines.length ? buttons.length - 1 : 0,
      cancelId: buttons.length - 1,
      title: existing ? 'Update mod' : 'Install mod',
      message,
      detail: notes.join('\n\n'),
      noLink: true,
    });
    if (response === buttons.length - 1) return 'cancel';
    // Updating an enabled mod keeps it on — re-approve (the prompt listed any new permissions).
    if (existing?.enabled) return 'enable';
    return response === 0 ? 'enable' : 'install';
  }

  private async confirmPermissions(m: ModManifest): Promise<boolean> {
    const perms = m.permissions.length ? m.permissions.map((p) => `•  ${PERMISSION_INFO[p]}`).join('\n') : '•  (no special permissions)';
    const opts: Electron.MessageBoxOptions = {
      type: 'warning',
      buttons: ['Enable', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      title: 'Enable mod',
      message: `Enable "${m.name}" ${m.version}${m.author ? ` by ${m.author}` : ''}?`,
      detail: `This mod:\n${perms}\n\nMods run code on your computer. Only enable mods from people you trust.`,
    };
    const { response } = await dialog.showMessageBox(this.window.win, opts);
    return response === 0;
  }

  // ---------- IPC ----------

  private registerIpc(): void {
    const uiId = () => this.window.uiView.webContents.id;
    const handle = <A extends unknown[], R>(channel: string, fn: (...args: A) => R | Promise<R>) => {
      ipcMain.handle(channel, async (event: IpcMainInvokeEvent, ...args: unknown[]) => {
        if (event.sender.id !== uiId()) throw new Error('unauthorized sender');
        return fn(...(args as A));
      });
    };

    handle(IPC.getState, () => this.buildState());
    handle(IPC.setStatsRefresh, (raw: unknown) => {
      const o = (typeof raw === 'object' && raw !== null ? raw : {}) as { refresh?: unknown; intervalMin?: unknown };
      this.config.update((c) => {
        if (typeof o.refresh === 'boolean') c.stats.refresh = o.refresh;
        if (typeof o.intervalMin === 'number' && STATS_REFRESH_CHOICES_MIN.includes(o.intervalMin)) c.stats.intervalMin = o.intervalMin;
      });
      void this.statsRefresher.tick();
      this.scheduleState();
    });
    handle(IPC.clearStats, () => {
      this.statsCache.clear();
      return { ok: true, message: 'Forgot your cached stats' };
    });
    handle(IPC.getFrames, () => this.frames.views());
    handle(IPC.getEvents, () => this.hub.recentEvents());
    handle(IPC.copyParserFailures, () => {
      const failures = this.parser.recentFailures;
      if (failures.length === 0) return { ok: false, message: 'No failing frames' };
      clipboard.writeText(JSON.stringify(redactValue(failures), null, 2));
      return { ok: true, message: `Copied ${failures.length} unrecognized frame${failures.length === 1 ? '' : 's'} (redacted)` };
    });
    handle(IPC.setDrawer, (open: unknown) => this.setDrawer(open === true));
    handle(IPC.setPillCorner, (corner: unknown) => {
      if (!PILL_CORNERS.includes(corner as PillCorner)) return;
      this.config.update((c) => {
        c.ui.pillCorner = corner as PillCorner;
      });
      this.window.setLayout({ pillCorner: corner as PillCorner });
      this.scheduleState();
    });
    handle(IPC.recStart, () => this.startRecording());
    handle(IPC.recStop, () => this.stopRecording());
    handle(IPC.openFolder, (kind: unknown) => (FOLDER_KINDS.includes(kind as FolderKind) ? this.openFolder(kind as FolderKind) : undefined));
    handle(IPC.copyFrames, (req: unknown) => {
      const r = (typeof req === 'object' && req !== null ? req : {}) as { count?: unknown; filter?: unknown };
      const count = typeof r.count === 'number' && Number.isFinite(r.count) ? Math.max(1, Math.min(500, Math.floor(r.count))) : 1;
      const filter = typeof r.filter === 'string' ? r.filter.slice(0, 200) : '';
      return this.copyFrames(count, filter);
    });
    handle(IPC.clearFrames, () => {
      this.frames.clear();
      this.send(IPC.framesCleared);
    });
    handle(IPC.simulateUpdate, () => this.guard.simulateUpdate());
    const modId = (v: unknown) => (typeof v === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(v) ? v : null);
    handle(IPC.getModLogs, () => this.mods.recentLogs());
    handle(IPC.modSetEnabled, async (id: unknown, enabled: unknown) => {
      const m = modId(id);
      return m ? this.mods.setEnabled(m, enabled === true) : { ok: false, message: 'Unknown mod' };
    });
    handle(IPC.modSetSetting, (id: unknown, key: unknown, value: unknown) => {
      const m = modId(id);
      return m && typeof key === 'string' ? this.mods.setSetting(m, key, value) : { ok: false, message: 'Unknown setting' };
    });
    handle(IPC.modRestart, (id: unknown) => {
      const m = modId(id);
      if (m) this.mods.restart(m);
    });
    handle(IPC.modApprove, (id: unknown) => {
      const m = modId(id);
      if (m) this.mods.approveForCurrentVersion(m);
    });
    handle(IPC.modsRescan, () => this.mods.scan());
    handle(IPC.modAction, (id: unknown, action: unknown) => {
      const m = modId(id);
      return m && typeof action === 'string' ? this.mods.runAction(m, action) : { ok: false, message: 'Unknown action' };
    });
    handle(IPC.displayOpen, (modId: unknown, displayId: unknown) => {
      const f = this.findDisplay(modId, displayId);
      if (f) this.displayWindows.open(f.info.id, f.info.name, f.display);
    });
    handle(IPC.modInstallPick, async (kind: unknown) => {
      const folder = kind === 'folder';
      const r = await dialog.showOpenDialog(this.window.win, {
        title: folder ? 'Choose a mod folder' : 'Choose a mod file',
        buttonLabel: 'Install',
        properties: [folder ? 'openDirectory' : 'openFile'],
        ...(folder ? {} : { filters: [{ name: 'Adapt mods (.zip)', extensions: MOD_FILE_EXTENSIONS }] }),
      });
      const file = r.filePaths[0];
      if (r.canceled || !file) return { ok: false, message: '' };
      return this.mods.install(file, (m, ex, g) => this.askInstall(m, ex, g));
    });
    handle(IPC.modInstallPath, async (p: unknown) => {
      if (typeof p !== 'string' || !p || !path.isAbsolute(p)) return { ok: false, message: 'Couldn’t read the dropped item — try “Choose file…” instead.' };
      if (isBackupFile(p)) return this.restoreBackup(p);
      return this.mods.install(p, (m, ex, g) => this.askInstall(m, ex, g));
    });
    handle(IPC.backupCreate, async (raw: unknown) => {
      const o = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
      const parts: BackupParts = { settings: o.settings === true, modSetup: o.modSetup === true, modFiles: o.modFiles === true };
      if (!parts.settings && !parts.modSetup && !parts.modFiles) return { ok: false, message: 'Choose at least one thing to back up.' };
      const day = new Date().toISOString().slice(0, 10);
      const r = await dialog.showSaveDialog(this.window.win, {
        title: 'Save backup',
        defaultPath: path.join(app.getPath('documents'), `adapt-backup-${day}.${BACKUP_EXTENSION}`),
        filters: [{ name: 'Adapt backup', extensions: [BACKUP_EXTENSION] }],
      });
      if (r.canceled || !r.filePath) return { ok: false, message: '' };
      const file = path.extname(r.filePath) ? r.filePath : `${r.filePath}.${BACKUP_EXTENSION}`;
      return this.saveBackup(file, parts);
    });
    handle(IPC.backupRestorePick, async () => {
      const r = await dialog.showOpenDialog(this.window.win, {
        title: 'Choose a backup',
        buttonLabel: 'Restore…',
        properties: ['openFile'],
        filters: [{ name: 'Adapt backup', extensions: [BACKUP_EXTENSION] }],
      });
      const file = r.filePaths[0];
      if (r.canceled || !file) return { ok: false, message: '' };
      return this.restoreBackup(file);
    });
    handle(IPC.modUninstall, async (id: unknown) => {
      const m = modId(id);
      const view = m ? this.mods.views().find((v) => v.id === m) : undefined;
      if (!m || !view) return { ok: false, message: 'Unknown mod' };
      const { response } = await dialog.showMessageBox(this.window.win, {
        type: 'warning',
        buttons: ['Remove', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        title: 'Remove mod',
        message: `Remove “${view.name}”?`,
        detail: 'The mod is moved to the trash and its settings are deleted.',
        noLink: true,
      });
      if (response !== 0) return { ok: false, message: '' };
      return this.mods.uninstall(m, (dir) => shell.trashItem(dir).catch(() => fs.promises.rm(dir, { recursive: true, force: true })));
    });
    handle(IPC.modExport, async (id: unknown) => {
      const m = modId(id);
      const view = m ? this.mods.views().find((v) => v.id === m) : undefined;
      if (!m || !view) return { ok: false, message: 'Unknown mod' };
      const r = await dialog.showSaveDialog(this.window.win, {
        title: 'Save mod as file',
        defaultPath: path.join(app.getPath('downloads'), `${m}-${view.version}.adaptmod`),
        filters: [
          { name: 'Adapt mod — installs with a double-click', extensions: ['adaptmod'] },
          { name: 'Zip archive', extensions: ['zip'] },
        ],
      });
      if (r.canceled || !r.filePath) return { ok: false, message: '' };
      return this.mods.exportTo(m, r.filePath);
    });
    handle(IPC.modOpenPage, (modId: unknown, pageId: unknown) => this.openModPage(modId, pageId));
    handle(IPC.closeModPage, () => this.closeModPage());
    handle(IPC.displayClose, (modId: unknown, displayId: unknown) => {
      const f = this.findDisplay(modId, displayId);
      if (f) this.displayWindows.close(f.info.id, f.display.id);
    });
    handle(IPC.displayWindowOption, (modId: unknown, displayId: unknown, option: unknown, value: unknown) => {
      const f = this.findDisplay(modId, displayId);
      if (f && (option === 'alwaysOnTop' || option === 'frameless')) this.displayWindows.setOption(f.info.id, f.info.name, f.display, option, value === true);
    });
    handle(IPC.displayCopyUrl, (modId: unknown, displayId: unknown, lan: unknown) => {
      const f = this.findDisplay(modId, displayId);
      if (!f) return { ok: false, message: 'Unknown display' };
      const host = lan === true ? this.lanHost() : null;
      if (lan === true && (!host || !this.config.get().display.lan)) return { ok: false, message: 'Enable "Allow other devices" first' };
      clipboard.writeText(this.displayServer.url(f.info.id, f.display, host ? { host, withToken: true } : {}));
      return { ok: true, message: lan === true ? 'Network URL copied (contains the access token)' : 'URL copied' };
    });
    handle(IPC.displaySettings, async (settings: unknown) => {
      const s = (typeof settings === 'object' && settings !== null ? settings : {}) as { port?: unknown; lan?: unknown };
      if (s.port !== undefined && (typeof s.port !== 'number' || !Number.isInteger(s.port) || s.port < 1024 || s.port > 65535)) {
        return { ok: false, message: 'Port must be a number between 1024 and 65535' };
      }
      this.config.update((c) => {
        if (typeof s.port === 'number') c.display.port = s.port;
        if (typeof s.lan === 'boolean') c.display.lan = s.lan;
      });
      await this.syncDisplays();
      const err = this.displayServer.status.error;
      return err ? { ok: false, message: err } : { ok: true, message: 'Display settings saved' };
    });
    handle(IPC.setDevTools, async (on: unknown) => {
      this.config.update((c) => {
        c.ui.devTools = on === true;
      });
      await this.syncDisplays();
      this.scheduleState();
    });
    handle(IPC.openUiKit, async () => {
      if (!this.displayServer.status.running) await this.syncDisplays();
      const port = this.displayServer.boundPort;
      if (!port) return { ok: false, message: this.displayServer.status.error ?? 'Local server is not running' };
      this.displayWindows.openPage('adapt', 'Adapt', { id: 'ui-kit', title: 'UI kit', width: 1100, height: 820 }, `http://127.0.0.1:${port}/adapt/ui-kit.html`);
      return { ok: true, message: 'Opened the UI kit gallery' };
    });
    handle(IPC.setSelf, (userId: unknown) => {
      if (userId === null) {
        this.parser.setSelf(null);
        this.config.update((c) => {
          c.self = null;
        });
        this.scheduleState();
        return { ok: true, message: 'Will detect you automatically from the next match update' };
      }
      const p = (this.hub.matchState?.players ?? []).find((x) => x.userId === userId);
      if (!p?.userId) return { ok: false, message: 'Unknown player' };
      const self = { userId: p.userId, name: p.name, source: 'manual' as const };
      this.parser.setSelf(self);
      this.config.update((c) => {
        c.self = self;
      });
      this.scheduleState();
      return { ok: true, message: `You are ${p.name} — applies from the next match update` };
    });
    handle(IPC.displayNewToken, async () => {
      this.config.update((c) => {
        c.display.token = newDisplayToken();
      });
      await this.syncDisplays();
      return { ok: true, message: 'New access token — update network URLs in OBS' };
    });
    handle(IPC.wledScan, async () => {
      const found = await this.wled.scan();
      return { ok: true, message: found.length ? `Found ${found.length} WLED device${found.length === 1 ? '' : 's'}` : 'No WLED devices found — enter the IP address manually' };
    });
    handle(IPC.modsDisableAll, () => this.mods.disableAll());
    handle(IPC.modOpenFolder, async (id: unknown) => {
      const m = modId(id);
      const dir = m ? this.mods.dirOf(m) : null;
      if (dir) {
        const err = await shell.openPath(dir);
        if (err) this.toast(`Could not open folder: ${err}`);
      }
    });
    handle(IPC.reenableMods, () => this.guard.reenableAll());
    handle(IPC.signOut, () => this.signOut());
    handle(IPC.reloadAutodarts, () => {
      const ad = this.window.autodartsView.webContents;
      if (this.page.crashed || !ad.getURL()) void ad.loadURL(this.opts.startUrl ?? AUTODARTS_START_URL).catch(() => undefined);
      else ad.reload();
    });
    handle(IPC.toggleFullscreen, () => {
      this.window.toggleFullScreen();
      this.scheduleState();
    });
    handle(IPC.openLink, (text: unknown) => (typeof text === 'string' ? this.openLink(text, 'menu') : { ok: false, message: 'Nothing to open' }));
    handle(IPC.clipboardLink, async () => {
      try {
        return findAutodartsLink(await clipboard.readText());
      } catch {
        return null;
      }
    });
    handle(IPC.linkOffer, (action: unknown) => {
      const offer = this.linkOffer;
      if (!offer) return;
      if (action === 'open') return this.openLink(offer.url, 'copied link');
      this.clearLinkOffer();
    });
    handle(IPC.dismissNotice, () => this.clearNotice());
    handle(IPC.setClipboardLinks, (on: unknown) => {
      this.config.update((c) => {
        c.ui.clipboardLinks = on === true;
      });
      if (on !== true) this.clearLinkOffer();
      this.scheduleState();
    });
    handle(IPC.setKiosk, (on: unknown) => {
      this.window.setKiosk(on === true);
      this.scheduleState();
    });
    handle(IPC.setSkipKeyring, (on: unknown) => this.setSkipKeyring(on === true));
    handle(IPC.setStartup, (raw: unknown) => {
      const o = (typeof raw === 'object' && raw !== null ? raw : {}) as { mode?: unknown; autostart?: unknown };
      let result: ActionResult = { ok: true, message: '' };
      if (START_MODES.includes(o.mode as StartMode)) {
        const mode = o.mode as StartMode;
        this.config.update((c) => {
          c.startup.mode = mode;
        });
        result = { ok: true, message: mode === 'kiosk' ? 'Adapt will start in kiosk mode' : mode === 'fullscreen' ? 'Adapt will start fullscreen' : 'Adapt will start as you left it' };
      }
      if (typeof o.autostart === 'boolean') result = this.autostart.set(o.autostart);
      this.scheduleState();
      return result;
    });

    ipcMain.on(IPC.setPillSize, (event: IpcMainEvent, w: unknown, h: unknown) => {
      if (event.sender.id !== uiId()) return;
      if (typeof w === 'number' && typeof h === 'number' && Number.isFinite(w) && Number.isFinite(h)) this.window.setPillSize(w, h);
    });
  }
}
