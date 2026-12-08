// Types and channel names shared by the main process, the UI preload and the UI renderer.
// Keep this file free of runtime dependencies (no electron / node imports).

import type { AdaptEventEnvelope, MatchState, ParserHealth } from './events';
import type { ModLogEntry, ModView } from './mods';

export const IPC = {
  // main -> ui (push)
  state: 'adapt:state',
  frames: 'adapt:frames',
  events: 'adapt:events',
  modLogs: 'adapt:mod-logs',
  framesCleared: 'adapt:frames-cleared',
  toast: 'adapt:toast',
  selectTab: 'adapt:select-tab',
  installBusy: 'adapt:install-busy',
  focusLink: 'adapt:focus-link',
  // ui -> main (invoke / send)
  getState: 'adapt:get-state',
  setStatsRefresh: 'adapt:set-stats-refresh',
  clearStats: 'adapt:clear-stats',
  getFrames: 'adapt:get-frames',
  getEvents: 'adapt:get-events',
  copyParserFailures: 'adapt:copy-parser-failures',
  getModLogs: 'adapt:get-mod-logs',
  modSetEnabled: 'adapt:mod-set-enabled',
  modSetSetting: 'adapt:mod-set-setting',
  modRestart: 'adapt:mod-restart',
  modApprove: 'adapt:mod-approve',
  modsRescan: 'adapt:mods-rescan',
  modsDisableAll: 'adapt:mods-disable-all',
  modOpenFolder: 'adapt:mod-open-folder',
  modAction: 'adapt:mod-action',
  wledScan: 'adapt:wled-scan',
  displayOpen: 'adapt:display-open',
  modOpenPage: 'adapt:mod-open-page',
  modInstallPick: 'adapt:mod-install-pick',
  modInstallPath: 'adapt:mod-install-path',
  modUninstall: 'adapt:mod-uninstall',
  modExport: 'adapt:mod-export',
  backupCreate: 'adapt:backup-create',
  backupRestorePick: 'adapt:backup-restore-pick',
  displayClose: 'adapt:display-close',
  displayWindowOption: 'adapt:display-window-option',
  displayCopyUrl: 'adapt:display-copy-url',
  displaySettings: 'adapt:display-settings',
  displayNewToken: 'adapt:display-new-token',
  setSelf: 'adapt:set-self',
  setDevTools: 'adapt:set-dev-tools',
  openUiKit: 'adapt:open-ui-kit',
  setDrawer: 'adapt:set-drawer',
  setPillSize: 'adapt:set-pill-size',
  setPillCorner: 'adapt:set-pill-corner',
  recStart: 'adapt:rec-start',
  recStop: 'adapt:rec-stop',
  openFolder: 'adapt:open-folder',
  copyFrames: 'adapt:copy-frames',
  clearFrames: 'adapt:clear-frames',
  simulateUpdate: 'adapt:simulate-update',
  reenableMods: 'adapt:reenable-mods',
  signOut: 'adapt:sign-out',
  reloadAutodarts: 'adapt:reload-autodarts',
  toggleFullscreen: 'adapt:toggle-fullscreen',
  setKiosk: 'adapt:set-kiosk',
  setStartup: 'adapt:set-startup',
  setSkipKeyring: 'adapt:set-skip-keyring',
  openLink: 'adapt:open-link',
  clipboardLink: 'adapt:clipboard-link',
  linkOffer: 'adapt:link-offer',
  dismissNotice: 'adapt:dismiss-notice',
  closeModPage: 'adapt:close-mod-page',
  setClipboardLinks: 'adapt:set-clipboard-links',
} as const;

/**
 * How the window opens: as it was left (size, maximized, fullscreen), fullscreen, or kiosk (fullscreen and kept in
 * front of other windows, left from the Adapt menu at any time).
 */
export type StartMode = 'window' | 'fullscreen' | 'kiosk';
export const START_MODES: readonly StartMode[] = ['window', 'fullscreen', 'kiosk'];

export type PillCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
export const PILL_CORNERS: readonly PillCorner[] = ['top-left', 'top-right', 'bottom-left', 'bottom-right'];

export type FolderKind = 'recordings' | 'userData' | 'logs' | 'mods';
export const FOLDER_KINDS: readonly FolderKind[] = ['recordings', 'userData', 'logs', 'mods'];

export type FrameDirection = 'in' | 'out';

/** A redacted WebSocket frame as shown in the Live Events tab. */
export interface FrameView {
  id: number;
  t: number;
  dir: FrameDirection;
  url: string;
  socketId: string;
  opcode: number;
  /** Raw payload size in characters (before redaction). */
  size: number;
  /** Redacted payload as compact text (JSON when `format` is json / json-lines). */
  text: string;
  truncated: boolean;
  format: 'json' | 'json-lines' | 'text' | 'binary';
}

export interface SocketView {
  id: string;
  url: string;
  open: boolean;
  captured: boolean;
  frames: number;
  createdAt: number;
  closedAt: number | null;
  target: string;
}

export type NavAction = 'allow' | 'external' | 'deny';

export interface NavLogEntry {
  t: number;
  where: 'main' | 'popup';
  kind: 'navigate' | 'redirect' | 'window-open';
  url: string;
  action: NavAction;
  reason: string;
}

export interface PermLogEntry {
  t: number;
  permission: string;
  origin: string;
  granted: boolean;
  detail: string | null;
}

export type BannerKind = 'update' | 'unknown' | 'parser';

export interface BannerView {
  kind: BannerKind;
  oldHash: string | null;
  newHash: string | null;
  simulated: boolean;
}

export type GuardVerdict = 'none' | 'pending' | 'baseline' | 'unchanged' | 'changed' | 'unknown';

export interface FrontendView {
  currentHash: string | null;
  cssHash: string | null;
  source: 'document' | 'asset' | 'simulated' | null;
  verdict: GuardVerdict;
  lastKnownHash: string | null;
  previousHash: string | null;
  checkedAt: number | null;
}

export interface RecordingView {
  active: boolean;
  file: string | null;
  frames: number;
  bytes: number;
  startedAt: number | null;
  lastFile: string | null;
  error: string | null;
}

export interface UiState {
  /** page: the mod page shown in the main window (its bar says what it is), if any. */
  layout: { drawerOpen: boolean; bannerVisible: boolean; pillCorner: PillCorner; fullscreen: boolean; kiosk: boolean; page: { title: string; modName: string } | null };
  startup: { mode: StartMode; autostart: { supported: boolean; enabled: boolean; detail: string | null } };
  /**
   * Linux: keep the Autodarts sign-in without the system keyring (Settings → Account). commandLine: set with
   * --password-store when Adapt was started, so the setting can't change it. restartNeeded: saved but not applied yet.
   */
  keyring: { supported: boolean; skip: boolean; commandLine: string | null; restartNeeded: boolean };
  /** A lobby link the user copied, offered in the banner strip until opened or dismissed. */
  linkOffer: { display: string; playing: boolean } | null;
  /** A short message in the strip at the top (e.g. why a lobby couldn't be joined), until dismissed. */
  notice: string | null;
  /** Offer copied lobby links when Adapt gets focus (Home → Open an Autodarts link). */
  clipboardLinks: boolean;
  banner: BannerView | null;
  mods: { paused: boolean; installed: number; active: number; safeMode: boolean; hostFailed: boolean; list: ModView[] };
  cdp: { status: 'attached' | 'detached' | 'error'; detail: string | null; extraTargets: number };
  sockets: SocketView[];
  ignoredSocketHosts: string[];
  recording: RecordingView;
  frontend: FrontendView;
  page: { url: string; loading: boolean; crashed: boolean };
  parser: ParserHealth;
  match: MatchState | null;
  wled: { devices: { name: string; host: string }[]; scanning: boolean };
  /** Who the logged-in user is in Autodarts, and the players of the current/last match to choose from. */
  self: { name: string; source: 'session' | 'auto' | 'manual' } | null;
  selfCandidates: { userId: string; name: string }[];
  displays: {
    server: { running: boolean; port: number; lan: boolean; error: string | null };
    lanHost: string | null;
    items: DisplayItemView[];
  };
  /** The user's Autodarts stats that Adapt caches for mods (Settings → Your Autodarts stats). */
  stats: {
    modes: { mode: string; fetchedAt: number; source: 'page' | 'refresh' }[];
    /** Advanced Statistics (Plus) shown to mods: only while the account has them. */
    advanced: { mode: string; fetchedAt: number }[];
    refresh: boolean;
    intervalMin: number;
    status: 'off' | 'idle' | 'no-page' | 'in-match' | 'waiting-signin' | 'ok' | 'error';
    detail: string;
    nextAt: number | null;
    /** Names of turned-on mods with the "stats" permission. */
    usedBy: string[];
  };
  navLog: NavLogEntry[];
  permLog: PermLogEntry[];
  app: {
    version: string;
    electron: string;
    chrome: string;
    platform: string;
    dev: boolean;
    userData: string;
    configRecovered: boolean;
    /** "Show developer tools" (Settings → Advanced). */
    devTools: boolean;
  };
}

export interface DisplayItemView {
  modId: string;
  modName: string;
  displayId: string;
  title: string;
  url: string;
  lanUrl: string | null;
  modStatus: string;
  clients: number;
  windowOpen: boolean;
  alwaysOnTop: boolean;
  frameless: boolean;
}

export interface CopyFramesRequest {
  count: number;
  filter: string;
}

export interface ActionResult {
  ok: boolean;
  message: string;
}

/** API exposed to the UI renderer as `window.adapt`. */
export interface AdaptUiApi {
  getState(): Promise<UiState>;
  getFrames(): Promise<FrameView[]>;
  getEvents(): Promise<AdaptEventEnvelope[]>;
  onEvents(cb: (events: AdaptEventEnvelope[]) => void): () => void;
  copyParserFailures(): Promise<ActionResult>;
  getModLogs(): Promise<ModLogEntry[]>;
  onModLogs(cb: (entries: ModLogEntry[]) => void): () => void;
  setModEnabled(id: string, enabled: boolean): Promise<ActionResult>;
  setModSetting(id: string, key: string, value: unknown): Promise<ActionResult>;
  restartMod(id: string): Promise<void>;
  approveMod(id: string): Promise<void>;
  rescanMods(): Promise<void>;
  disableAllMods(): Promise<void>;
  openModFolder(id: string): Promise<void>;
  runModAction(id: string, action: string): Promise<ActionResult>;
  scanWled(): Promise<ActionResult>;
  openDisplayWindow(modId: string, displayId: string): Promise<void>;
  openModPage(modId: string, pageId: string): Promise<ActionResult>;
  /** Open a file (or folder) picker and install the chosen mod. */
  installModPick(kind: 'file' | 'folder'): Promise<ActionResult>;
  /** Install from a path (drag & drop). */
  installModPath(path: string): Promise<ActionResult>;
  /** Real filesystem path of a dropped File (Electron webUtils). */
  pathForFile(file: unknown): string;
  uninstallMod(id: string): Promise<ActionResult>;
  exportMod(id: string): Promise<ActionResult>;
  /** Save a backup (asks where). */
  createBackup(parts: { settings: boolean; modSetup: boolean; modFiles: boolean }): Promise<ActionResult>;
  /** Pick a backup file and restore it (shows what it will do first). */
  restoreBackupPick(): Promise<ActionResult>;
  closeDisplayWindow(modId: string, displayId: string): Promise<void>;
  setDisplayWindowOption(modId: string, displayId: string, option: 'alwaysOnTop' | 'frameless', value: boolean): Promise<void>;
  copyDisplayUrl(modId: string, displayId: string, lan: boolean): Promise<ActionResult>;
  setDisplaySettings(settings: { port?: number; lan?: boolean }): Promise<ActionResult>;
  newDisplayToken(): Promise<ActionResult>;
  setSelf(userId: string | null): Promise<ActionResult>;
  setDevTools(on: boolean): Promise<void>;
  setStatsRefresh(settings: { refresh?: boolean; intervalMin?: number }): Promise<void>;
  clearStats(): Promise<ActionResult>;
  openUiKit(): Promise<ActionResult>;
  onState(cb: (state: UiState) => void): () => void;
  onFrames(cb: (frames: FrameView[]) => void): () => void;
  onFramesCleared(cb: () => void): () => void;
  onToast(cb: (message: string) => void): () => void;
  /** Main asks the menu to show a tab (e.g. "mods" when a mod file was opened). */
  onSelectTab(cb: (tab: string) => void): () => void;
  /** Main reports an install that it started itself (opened .adaptmod file). */
  onInstallBusy(cb: (busy: boolean) => void): () => void;
  setDrawer(open: boolean): Promise<void>;
  setPillSize(width: number, height: number): void;
  setPillCorner(corner: PillCorner): Promise<void>;
  startRecording(): Promise<ActionResult>;
  stopRecording(): Promise<ActionResult>;
  openFolder(kind: FolderKind): Promise<void>;
  copyFrames(req: CopyFramesRequest): Promise<ActionResult>;
  clearFrames(): Promise<void>;
  simulateFrontendUpdate(): Promise<void>;
  reenableMods(): Promise<void>;
  signOut(): Promise<ActionResult>;
  reloadAutodarts(): Promise<void>;
  toggleFullscreen(): Promise<void>;
  /** Enter or leave kiosk mode now (the start setting stays as it is). */
  setKiosk(on: boolean): Promise<void>;
  setStartup(settings: { mode?: StartMode; autostart?: boolean }): Promise<ActionResult>;
  /** Linux: asks to confirm, then saves the setting and restarts Adapt. Nothing is returned when cancelled. */
  setSkipKeyring(on: boolean): Promise<ActionResult | void>;
  /** Open an Autodarts link (or text containing one) in the Autodarts view. */
  openLink(text: string): Promise<ActionResult>;
  /** The Autodarts link in the clipboard, if there is one (nothing else from the clipboard ever reaches the menu). */
  clipboardLink(): Promise<string | null>;
  linkOffer(action: 'open' | 'dismiss'): Promise<ActionResult | void>;
  setClipboardLinks(on: boolean): Promise<void>;
  dismissNotice(): Promise<void>;
  /** Back from a mod page to Autodarts. */
  closeModPage(): Promise<void>;
  /** Ctrl+L: show the link field. */
  onFocusLink(cb: () => void): () => void;
}
