// Backups: Adapt settings, mod setup/data and (optionally) user-installed mod files in one .adaptbackup (zip) file.
//
// Never included: the Autodarts session, the detected identity, the display LAN token/LAN switch, media
// permissions, window positions, permission approvals, recordings and logs. Restoring merges into the current
// setup; mod files go through the normal install validation, and turning mods on needs the user's OK.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strFromU8, strToU8, zipSync } from 'fflate';
import { PILL_CORNERS, START_MODES, type PillCorner, type StartMode } from '../shared/ipc';
import type { AppConfig, DisplayWindowConfig } from './config';
import { compareVersions, InstallError, listModFiles, unzipSafe, writeEntries } from './mods/install';

export const BACKUP_EXTENSION = 'adaptbackup';
const FORMAT = 'adapt-backup';
const FORMAT_VERSION = 1;
const MOD_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MAX_JSON_BYTES = 10 * 1024 * 1024;
const BACKUP_LIMITS = { archiveBytes: 300 * 1024 * 1024, totalBytes: 500 * 1024 * 1024, fileBytes: 25 * 1024 * 1024, files: 20_000 };

export interface BackupParts {
  /** Adapt's own settings (menu button, zoom, developer tools, display port and windows). */
  settings: boolean;
  /** Per-mod settings, on/off state and stored data (WLED devices, scoreboard look, …). */
  modSetup: boolean;
  /** Files of mods the user installed (built-in mods come with Adapt). */
  modFiles: boolean;
}

export interface AppSettingsBackup {
  ui: { pillCorner: PillCorner; zoomLevel: number; devTools: boolean };
  display: { port: number; windows: Record<string, DisplayWindowConfig> };
  /** How the window opens (absent in backups from before it existed). Starting at login isn't backed up. */
  startup?: { mode: StartMode };
}

export interface ModSetupBackup {
  enabled: boolean;
  settings: Record<string, unknown>;
}

export interface BackupModEntry {
  id: string;
  name: string;
  version: string;
  bundled: boolean;
  hasSetup: boolean;
  hasData: boolean;
  hasFiles: boolean;
}

export interface BackupManifest {
  format: typeof FORMAT;
  version: number;
  createdAt: string;
  appVersion: string;
  parts: BackupParts;
  mods: BackupModEntry[];
}

/** What createBackup needs to know about an installed mod. */
export interface InstalledModInfo {
  id: string;
  name: string;
  version: string;
  dir: string;
  bundled: boolean;
  enabled: boolean;
  approvedPermissions: string[];
  permissions: string[];
  /** Raw stored settings from config.json. */
  settings: Record<string, unknown>;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const json = (v: unknown) => strToU8(`${JSON.stringify(v, null, 2)}\n`);

export function appSettingsOf(c: Readonly<AppConfig>): AppSettingsBackup {
  return {
    ui: { pillCorner: c.ui.pillCorner, zoomLevel: c.ui.zoomLevel, devTools: c.ui.devTools },
    display: { port: c.display.port, windows: structuredClone(c.display.windows) },
    startup: { mode: c.startup.mode },
  };
}

/** Write a backup file. Returns counts for the confirmation toast. */
export function createBackup(
  file: string,
  parts: BackupParts,
  src: { config: Readonly<AppConfig>; mods: InstalledModInfo[]; storageDir: string; appVersion: string; now?: Date },
): { mods: number; modFiles: number } {
  const out: Record<string, Uint8Array> = {};
  const entries: BackupModEntry[] = [];
  if (parts.settings) out['app.json'] = json(appSettingsOf(src.config));
  for (const m of src.mods) {
    if (!MOD_ID_RE.test(m.id)) continue;
    const e: BackupModEntry = { id: m.id, name: m.name, version: m.version, bundled: m.bundled, hasSetup: false, hasData: false, hasFiles: false };
    if (parts.modSetup) {
      const setup: ModSetupBackup = { enabled: m.enabled, settings: m.settings };
      out[`mods/${m.id}/setup.json`] = json(setup);
      e.hasSetup = true;
      const storage = path.join(src.storageDir, `${m.id}.json`);
      try {
        const data = JSON.parse(fs.readFileSync(storage, 'utf8')) as unknown;
        if (isObj(data)) {
          out[`mods/${m.id}/data.json`] = json(data);
          e.hasData = true;
        }
      } catch {
        /* no stored data */
      }
    }
    if (parts.modFiles && !m.bundled) {
      for (const rel of listModFiles(m.dir)) out[`mods/${m.id}/files/${rel}`] = new Uint8Array(fs.readFileSync(path.join(m.dir, rel)));
      e.hasFiles = true;
    }
    if (e.hasSetup || e.hasFiles) entries.push(e);
  }
  const manifest: BackupManifest = {
    format: FORMAT,
    version: FORMAT_VERSION,
    createdAt: (src.now ?? new Date()).toISOString(),
    appVersion: src.appVersion,
    parts,
    mods: entries,
  };
  out['backup.json'] = json(manifest);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, zipSync(out, { level: 9 }));
  fs.renameSync(tmp, file);
  return { mods: entries.length, modFiles: entries.filter((e) => e.hasFiles).length };
}

export interface BackupContents {
  manifest: BackupManifest;
  app: AppSettingsBackup | null;
  mods: Array<BackupModEntry & { setup: ModSetupBackup | null; data: Obj | null; filesDir: string | null }>;
  cleanup: () => void;
}

function parseJson(bytes: Uint8Array | undefined, what: string): unknown {
  if (!bytes) return undefined;
  if (bytes.byteLength > MAX_JSON_BYTES) throw new InstallError(`The backup’s ${what} is too large.`);
  try {
    return JSON.parse(strFromU8(bytes)) as unknown;
  } catch {
    throw new InstallError(`The backup’s ${what} is damaged.`);
  }
}

function sanitizeApp(raw: unknown): AppSettingsBackup | null {
  if (!isObj(raw)) return null;
  const ui = isObj(raw.ui) ? raw.ui : {};
  const shown = raw.display ?? raw.overlay; // backups from before displays were renamed (2026-12-05)
  const ov = isObj(shown) ? shown : {};
  const windows: Record<string, DisplayWindowConfig> = {};
  if (isObj(ov.windows)) {
    for (const [k, v] of Object.entries(ov.windows)) {
      if (!/^[a-z0-9._-]{1,64}\/[a-z0-9._-]{1,64}$/.test(k) || !isObj(v)) continue;
      const b = isObj(v.bounds) ? v.bounds : null;
      const n = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
      const [x, y, w, h] = b ? [n(b.x), n(b.y), n(b.width), n(b.height)] : [null, null, null, null];
      windows[k] = {
        bounds: x !== null && y !== null && w !== null && h !== null && w >= 50 && h >= 50 ? { x, y, width: w, height: h } : null,
        alwaysOnTop: v.alwaysOnTop === true,
        frameless: v.frameless === true,
      };
    }
  }
  const port = typeof ov.port === 'number' && Number.isInteger(ov.port) && ov.port >= 1024 && ov.port <= 65535 ? ov.port : 41780;
  return {
    ui: {
      pillCorner: PILL_CORNERS.includes(ui.pillCorner as PillCorner) ? (ui.pillCorner as PillCorner) : 'bottom-left',
      zoomLevel: typeof ui.zoomLevel === 'number' && Number.isFinite(ui.zoomLevel) ? Math.max(-3, Math.min(3, ui.zoomLevel)) : 0,
      devTools: ui.devTools === true,
    },
    display: { port, windows },
    ...(isObj(raw.startup) && START_MODES.includes(raw.startup.mode as StartMode) ? { startup: { mode: raw.startup.mode as StartMode } } : {}),
  };
}

/** Read and check a backup file. Mod files are unpacked to a temp folder (validated later, like any install). */
export function readBackup(file: string): BackupContents {
  if (path.extname(file).slice(1).toLowerCase() !== BACKUP_EXTENSION) throw new InstallError('That isn’t an Adapt backup (.adaptbackup) file.');
  let entries;
  try {
    entries = unzipSafe(file, BACKUP_LIMITS);
  } catch (err) {
    if (err instanceof InstallError) throw err;
    throw new InstallError('That backup file can’t be read.');
  }
  const raw = parseJson(entries['backup.json'], 'description');
  if (!isObj(raw) || raw.format !== FORMAT) throw new InstallError('That isn’t an Adapt backup.');
  if (typeof raw.version !== 'number' || raw.version > FORMAT_VERSION) throw new InstallError('This backup was made by a newer version of Adapt — update Adapt first.');
  const p = isObj(raw.parts) ? raw.parts : {};
  const manifest: BackupManifest = {
    format: FORMAT,
    version: raw.version,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt.slice(0, 40) : '',
    appVersion: typeof raw.appVersion === 'string' ? raw.appVersion.slice(0, 40) : '',
    parts: { settings: p.settings === true, modSetup: p.modSetup === true, modFiles: p.modFiles === true },
    mods: [],
  };

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adapt-restore-'));
  const cleanup = () => fs.rmSync(tmp, { recursive: true, force: true });
  try {
    const mods: BackupContents['mods'] = [];
    const seen = new Set<string>();
    for (const m of Array.isArray(raw.mods) ? raw.mods.slice(0, 500) : []) {
      if (!isObj(m) || typeof m.id !== 'string' || !MOD_ID_RE.test(m.id) || seen.has(m.id)) continue;
      seen.add(m.id);
      const setupRaw = parseJson(entries[`mods/${m.id}/setup.json`], `setup for ${m.id}`);
      const dataRaw = parseJson(entries[`mods/${m.id}/data.json`], `data for ${m.id}`);
      const setup: ModSetupBackup | null = isObj(setupRaw)
        ? { enabled: setupRaw.enabled === true, settings: isObj(setupRaw.settings) && JSON.stringify(setupRaw.settings).length < 64_000 ? setupRaw.settings : {} }
        : null;
      let filesDir: string | null = null;
      if (Object.keys(entries).some((n) => n.startsWith(`mods/${m.id}/files/`))) {
        filesDir = path.join(tmp, m.id);
        fs.mkdirSync(filesDir);
        writeEntries(entries, `mods/${m.id}/files/`, filesDir);
      }
      const entry: BackupModEntry = {
        id: m.id,
        name: typeof m.name === 'string' && m.name ? m.name.slice(0, 80) : m.id,
        version: typeof m.version === 'string' ? m.version.slice(0, 40) : '',
        bundled: m.bundled === true,
        hasSetup: setup !== null,
        hasData: isObj(dataRaw),
        hasFiles: filesDir !== null,
      };
      manifest.mods.push(entry);
      mods.push({ ...entry, setup, data: isObj(dataRaw) ? dataRaw : null, filesDir });
    }
    const app = sanitizeApp(parseJson(entries['app.json'], 'settings'));
    if (!app && mods.length === 0) throw new InstallError('This backup is empty.');
    return { manifest, app, mods, cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

/** The manifest of a mod package found in the backup (after validation). */
export interface PackageInfo {
  name: string;
  version: string;
  permissions: string[];
}

export interface RestoreModPlan {
  id: string;
  name: string;
  /** Install the mod files from the backup. */
  install: 'new' | 'update' | null;
  /** Why the backup's files are not installed (shown to the user), if they are not. */
  keep: string | null;
  setup: ModSetupBackup | null;
  data: Obj | null;
  /** The mod will exist after the restore (installed, kept or built in). */
  available: boolean;
  /** Was on in the backup and is not already on with these permissions: turning it on needs approval. */
  askToTurnOn: boolean;
  /** Was on in the backup and already approved here. */
  stayOn: boolean;
  /** Permissions of the version that will be installed. */
  permissions: string[];
}

/** Decide what a restore does for each mod. Pure: used by the restore prompt and the tests. */
export function planRestore(
  mods: BackupContents['mods'],
  installed: ReadonlyMap<string, Pick<InstalledModInfo, 'name' | 'version' | 'bundled' | 'enabled' | 'approvedPermissions' | 'permissions'>>,
  packages: ReadonlyMap<string, PackageInfo>,
): RestoreModPlan[] {
  return mods.map((m) => {
    const have = installed.get(m.id);
    const pkg = packages.get(m.id);
    let install: RestoreModPlan['install'] = null;
    let keep: string | null = null;
    if (pkg) {
      if (have?.bundled) keep = 'built into Adapt';
      else if (have && compareVersions(have.version, pkg.version) > 0) keep = `you have a newer version (${have.version})`;
      else if (have && compareVersions(have.version, pkg.version) === 0) install = null;
      else install = have ? 'update' : 'new';
    }
    const final = install ? pkg : have ? { name: have.name, version: have.version, permissions: have.permissions } : null;
    const wantsOn = m.setup?.enabled === true && final !== null;
    const alreadyOn = !!have && have.enabled && install === null && have.permissions.every((p) => have.approvedPermissions.includes(p));
    return {
      id: m.id,
      name: final?.name ?? m.name,
      install,
      keep,
      setup: m.setup,
      data: m.data,
      available: final !== null,
      askToTurnOn: wantsOn && !alreadyOn,
      stayOn: wantsOn && alreadyOn,
      permissions: final?.permissions ?? [],
    };
  });
}
