// Shows a mod's display page in its own window (same URL as the OBS browser source).
// Separate session ('display' partition): no access to the Autodarts login, no preload, no Node, navigation locked.

import { BrowserWindow, session, type BaseWindow } from 'electron';
import type { DisplayDef } from '../../shared/mods';
import type { ConfigStore, DisplayWindowConfig } from '../config';
import type { Logger } from '../logger';
import { APP_ICON } from '../window';

const PARTITION = 'display';
const PAGE_PARTITION = 'mod-pages';

export function displayKey(modId: string, displayId: string): string {
  return `${modId}/${displayId}`;
}

export class DisplayWindows {
  private readonly wins = new Map<string, BrowserWindow>();
  /** While the main window is in kiosk mode: Adapt's own windows are its children, so they stay in front of it. */
  private above: BaseWindow | null = null;

  constructor(
    private readonly d: {
      config: ConfigStore;
      log: Logger;
      dev: boolean;
      url: (modId: string, display: DisplayDef) => string;
      onChange: () => void;
    },
  ) {}

  keepAbove(parent: BaseWindow | null): void {
    this.above = parent;
    for (const w of this.wins.values()) {
      if (w.isDestroyed()) continue;
      (w as BaseWindow).setParentWindow(parent);
      if (parent) w.moveTop();
    }
  }

  private parentOpts(): { parent?: BaseWindow } {
    return this.above && !this.above.isDestroyed() ? { parent: this.above } : {};
  }

  isOpen(modId: string, displayId: string): boolean {
    const w = this.wins.get(displayKey(modId, displayId));
    return !!w && !w.isDestroyed();
  }

  prefs(modId: string, displayId: string): DisplayWindowConfig {
    return this.d.config.get().display.windows[displayKey(modId, displayId)] ?? { bounds: null, alwaysOnTop: false, frameless: false };
  }

  open(modId: string, modName: string, display: DisplayDef): void {
    const key = displayKey(modId, display.id);
    const existing = this.wins.get(key);
    if (existing && !existing.isDestroyed()) {
      existing.show();
      existing.focus();
      return;
    }
    this.prepareSession(PARTITION);
    const prefs = this.prefs(modId, display.id);
    const transparent = prefs.frameless && display.transparent;
    const win = new BrowserWindow({
      width: prefs.bounds?.width ?? display.width,
      height: prefs.bounds?.height ?? display.height,
      ...(prefs.bounds ? { x: prefs.bounds.x, y: prefs.bounds.y } : {}),
      title: `${display.title} — ${modName}`,
      frame: !prefs.frameless,
      transparent,
      backgroundColor: transparent ? '#00000000' : '#16181c',
      alwaysOnTop: prefs.alwaysOnTop,
      ...this.parentOpts(),
      autoHideMenuBar: true,
      icon: APP_ICON,
      minWidth: 100,
      minHeight: 50,
      webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, devTools: this.d.dev },
    });
    this.wins.set(key, win);
    const url = this.d.url(modId, display);
    const origin = new URL(url).origin;
    win.webContents.on('will-navigate', (e) => {
      if (new URL(e.url).origin !== origin) e.preventDefault();
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    if (prefs.frameless) {
      // Frameless windows need a drag area; displays are display-only, so the whole page drags.
      win.webContents.on('did-finish-load', () => void win.webContents.insertCSS('html { -webkit-app-region: drag; }').catch(() => undefined));
    }
    let saveTimer: NodeJS.Timeout | null = null;
    const save = () => {
      if (saveTimer) clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        if (win.isDestroyed()) return;
        const b = win.getBounds();
        this.d.config.update((c) => {
          c.display.windows[key] = { ...this.prefs(modId, display.id), bounds: b };
        });
      }, 400);
    };
    win.on('move', save);
    win.on('resize', save);
    win.on('closed', () => {
      this.wins.delete(key);
      this.d.onChange();
    });
    win.loadURL(url).catch((err: unknown) => this.d.log.warn('display window load failed', err));
    this.d.onChange();
  }

  close(modId: string, displayId: string): void {
    const w = this.wins.get(displayKey(modId, displayId));
    if (w && !w.isDestroyed()) w.close();
  }

  closeForMod(modId: string): void {
    for (const [key, w] of this.wins) if (key.startsWith(`${modId}/`) && !w.isDestroyed()) w.close();
  }

  closeAll(): void {
    for (const w of this.wins.values()) if (!w.isDestroyed()) w.close();
  }

  /** Open a mod page (configuration UI) in a normal app window. */
  openPage(modId: string, modName: string, page: { id: string; title: string; width: number; height: number }, url: string): void {
    const key = `${modId}/page:${page.id}`;
    const existing = this.wins.get(key);
    if (existing && !existing.isDestroyed()) {
      existing.show();
      existing.focus();
      return;
    }
    this.prepareSession(PAGE_PARTITION);
    const win = new BrowserWindow({
      width: page.width,
      height: page.height,
      title: `${page.title} — ${modName}`,
      backgroundColor: '#16181c',
      autoHideMenuBar: true,
      icon: APP_ICON,
      minWidth: 420,
      minHeight: 360,
      ...this.parentOpts(),
      webPreferences: { partition: PAGE_PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, devTools: this.d.dev },
    });
    this.wins.set(key, win);
    const origin = new URL(url).origin;
    win.webContents.on('will-navigate', (e) => {
      if (new URL(e.url).origin !== origin) e.preventDefault();
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.on('closed', () => {
      this.wins.delete(key);
      this.d.onChange();
    });
    win.loadURL(url).catch((err: unknown) => this.d.log.warn('mod page load failed', err));
  }

  /** Change a window preference; frameless needs the window to be recreated. */
  setOption(modId: string, modName: string, display: DisplayDef, option: 'alwaysOnTop' | 'frameless', value: boolean): void {
    const key = displayKey(modId, display.id);
    this.d.config.update((c) => {
      c.display.windows[key] = { ...this.prefs(modId, display.id), [option]: value };
    });
    const w = this.wins.get(key);
    if (!w || w.isDestroyed()) return this.d.onChange();
    if (option === 'alwaysOnTop') {
      w.setAlwaysOnTop(value);
      this.d.onChange();
    } else {
      w.once('closed', () => this.open(modId, modName, display));
      w.close();
    }
  }

  private prepareSession(partition: string): void {
    lockSession(partition);
  }
}

const lockedSessions = new Set<string>();
/** Sessions for mod pages and displays: no permissions at all (camera, notifications, devices, …). */
export function lockSession(partition: string): void {
  if (lockedSessions.has(partition)) return;
  lockedSessions.add(partition);
  const ses = session.fromPartition(partition);
  ses.setPermissionRequestHandler((_wc, _p, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
}

/** Mod pages live in their own session: no access to the Autodarts login or to displays. */
export const MOD_PAGE_PARTITION = PAGE_PARTITION;
