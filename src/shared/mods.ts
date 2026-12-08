// Mod contract shared by main process, mod host and UI. No runtime dependencies.

export const SDK_VERSION = 1 as const;

export type ModPermission = 'events' | 'raw_frames' | 'storage' | 'wled' | 'network' | 'display' | 'stats' | 'camera';

export const MOD_PERMISSIONS: readonly ModPermission[] = ['events', 'raw_frames', 'storage', 'wled', 'network', 'display', 'stats', 'camera'];

/** Plain-language descriptions shown to users before they enable a mod. */
export const PERMISSION_INFO: Record<ModPermission, string> = {
  events: 'Sees your throws, turns and match events',
  raw_frames: 'Sees raw Autodarts traffic, including usernames',
  storage: 'Saves its own data on this computer',
  wled: 'Controls WLED lights on your network',
  network: 'Can talk to other devices on your network',
  display: 'Shows pages outside Adapt, e.g. a stream overlay or a scoreboard on a TV',
  stats: 'Sees your Autodarts statistics, as your stats page shows them',
  camera: "Sees the board camera images Autodarts shows during a match, including your opponents' boards",
};

export type SettingType = 'string' | 'number' | 'boolean' | 'select' | 'wled-device';

export interface SettingDef {
  key: string;
  label: string;
  type: SettingType;
  default?: string | number | boolean;
  description?: string;
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
  step?: number;
  /** Optional grouping label in the settings form. */
  group?: string;
}

export interface DisplayDef {
  id: string;
  /** Path inside the mod folder, must start with "displays/". */
  entry: string;
  title: string;
  width: number;
  height: number;
  transparent: boolean;
}

/** An interactive page (e.g. a configuration UI) served locally and opened in an app window. */
export interface PageDef {
  id: string;
  /** Path inside the mod folder, must start with "pages/". */
  entry: string;
  title: string;
  width: number;
  height: number;
}

/** A button shown on the mod's card; clicking calls the mod's ctx.onAction(id) handler. */
export interface ActionDef {
  id: string;
  label: string;
  group?: string;
}

export interface ModManifest {
  id: string;
  name: string;
  version: string;
  sdkVersion: number;
  author?: string;
  description?: string;
  permissions: ModPermission[];
  settingsSchema: SettingDef[];
  /** Entry script, default "main.js" when present. */
  main?: string;
  displays: DisplayDef[];
  actions: ActionDef[];
  pages: PageDef[];
}

export type ModStatus = 'active' | 'starting' | 'paused-update' | 'paused-parser' | 'disabled' | 'error' | 'invalid';

export interface ModView {
  id: string;
  name: string;
  version: string;
  author: string | null;
  description: string | null;
  permissions: ModPermission[];
  settingsSchema: SettingDef[];
  settings: Record<string, unknown>;
  displays: DisplayDef[];
  actions: ActionDef[];
  pages: PageDef[];
  /** Short status line set by the mod via ctx.status.set(). */
  statusText: string | null;
  enabled: boolean;
  bundled: boolean;
  status: ModStatus;
  statusDetail: string | null;
  /** Manifest problems (status "invalid"). */
  problems: string[];
}

export type ModLogLevel = 'info' | 'warn' | 'error';

export interface ModLogEntry {
  t: number;
  modId: string;
  level: ModLogLevel;
  message: string;
}
