// Electron wiring for navigation, popups and permissions of the Autodarts view (spec §5.0).

import { dialog, shell, type BaseWindow, type Session, type WebContents } from 'electron';
import type { NavLogEntry, PermLogEntry } from '../shared/ipc';
import { APP_HOSTS, hostOf } from './autodarts/constants';
import type { ConfigStore } from './config';
import type { Logger } from './logger';
import { classifyNavigation, classifyWindowOpen, urlForLog } from './navigation-rules';

export const AUTODARTS_PARTITION = 'persist:autodarts';

export interface PolicyDeps {
  log: Logger;
  onNav: (entry: NavLogEntry) => void;
  onPopup?: (wc: WebContents) => void;
}

const EXTERNAL_MIN_INTERVAL_MS = 1500;
let lastExternalOpen = 0;

/** Open http(s)/mailto URLs in the system browser, rate-limited so a misbehaving page can't spam it. */
export function openExternalSafely(url: string, log: Logger): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return;
  }
  if (!['https:', 'http:', 'mailto:'].includes(parsed.protocol)) return;
  const now = Date.now();
  if (now - lastExternalOpen < EXTERNAL_MIN_INTERVAL_MS) {
    log.warn('external open rate-limited', urlForLog(url));
    return;
  }
  lastExternalOpen = now;
  shell.openExternal(url).catch((err: unknown) => log.warn('openExternal failed', err));
}

function popupOptions(): Electron.BrowserWindowConstructorOptions {
  return {
    width: 520,
    height: 720,
    autoHideMenuBar: true,
    backgroundColor: '#16181c',
    webPreferences: {
      partition: AUTODARTS_PARTITION,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  };
}

export function applyNavigationPolicy(wc: WebContents, where: 'main' | 'popup', deps: PolicyDeps): void {
  const record = (kind: NavLogEntry['kind'], url: string, action: NavLogEntry['action'], reason: string) => {
    const entry: NavLogEntry = { t: Date.now(), where, kind, url: urlForLog(url), action, reason };
    deps.onNav(entry);
    deps.log.info(`nav ${where} ${kind} ${action} (${reason}) ${entry.url}`);
  };

  const guard = (kind: 'navigate' | 'redirect') => (details: Electron.Event<{ url: string; isMainFrame: boolean }>) => {
    if (!details.isMainFrame) return; // iframes behave like in a normal browser
    const d = classifyNavigation(details.url, where);
    record(kind, details.url, d.action, d.reason);
    if (d.action === 'allow') return;
    details.preventDefault();
    if (d.action === 'external') openExternalSafely(details.url, deps.log);
  };
  wc.on('will-navigate', guard('navigate'));
  wc.on('will-redirect', guard('redirect'));

  wc.setWindowOpenHandler(({ url }) => {
    const d = classifyWindowOpen(url);
    record('window-open', url, d.action, d.reason);
    if (d.action === 'allow') return { action: 'allow', overrideBrowserWindowOptions: popupOptions() };
    if (d.action === 'external') openExternalSafely(url, deps.log);
    return { action: 'deny' };
  });

  wc.on('did-create-window', (child) => {
    child.setMenuBarVisibility(false);
    applyNavigationPolicy(child.webContents, 'popup', deps);
    deps.onPopup?.(child.webContents);
  });
}

/** Lock the UI view to its bundled page. */
export function lockDownUiView(wc: WebContents, log: Logger): void {
  wc.on('will-navigate', (e) => {
    log.warn('blocked ui navigation', urlForLog(e.url));
    e.preventDefault();
  });
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
}

const APP_ORIGINS = new Set(APP_HOSTS.map((h) => `https://${h}`));
/** Permissions granted without asking, for the Autodarts app origin only. */
const SILENT_GRANTS = new Set(['fullscreen', 'clipboard-sanitized-write', 'screen-wake-lock']);

function originOf(url: string | undefined): string {
  if (!url) return '';
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

export function configureAutodartsPermissions(
  ses: Session,
  deps: { config: ConfigStore; log: Logger; onPerm: (e: PermLogEntry) => void; parent: () => BaseWindow | null },
): void {
  const record = (permission: string, origin: string, granted: boolean, detail: string | null) => {
    deps.onPerm({ t: Date.now(), permission, origin, granted, detail });
    deps.log.info(`permission ${permission} ${granted ? 'granted' : 'denied'} for ${origin || '?'}${detail ? ` (${detail})` : ''}`);
  };

  let promptChain: Promise<unknown> = Promise.resolve();

  const askMedia = (types: ('video' | 'audio')[]): Promise<boolean> => {
    const run = async (): Promise<boolean> => {
      const media = deps.config.get().permissions.media;
      const pending = types.filter((t) => media[t] === null);
      if (types.some((t) => media[t] === 'denied')) return false;
      if (pending.length === 0) return true;
      const what = pending.map((t) => (t === 'video' ? 'camera' : 'microphone')).join(' and ');
      const opts: Electron.MessageBoxOptions = {
        type: 'question',
        buttons: ['Allow', 'Deny'],
        defaultId: 0,
        cancelId: 1,
        title: 'Permission request',
        message: `Autodarts wants to use your ${what}.`,
        detail: 'Your choice is remembered. You can reset it with "Sign out / Clear session".',
      };
      const parent = deps.parent();
      const { response } = parent ? await dialog.showMessageBox(parent, opts) : await dialog.showMessageBox(opts);
      const result = response === 0 ? 'granted' : 'denied';
      deps.config.update((c) => {
        for (const t of pending) c.permissions.media[t] = result;
      });
      return result === 'granted';
    };
    const p = promptChain.then(run, run);
    promptChain = p.catch(() => undefined);
    return p;
  };

  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    const origin = originOf(details.requestingUrl || wc.getURL());
    if (!APP_ORIGINS.has(origin)) {
      record(permission, origin, false, 'not the Autodarts app origin');
      return callback(false);
    }
    if (SILENT_GRANTS.has(permission)) {
      record(permission, origin, true, null);
      return callback(true);
    }
    if (permission === 'media') {
      const types = ('mediaTypes' in details && details.mediaTypes?.length ? details.mediaTypes : ['video', 'audio']) as ('video' | 'audio')[];
      askMedia(types)
        .then((ok) => {
          record(permission, origin, ok, types.join('+'));
          callback(ok);
        })
        .catch(() => callback(false));
      return;
    }
    record(permission, origin, false, null);
    callback(false);
  });

  ses.setPermissionCheckHandler((_wc, permission, requestingOrigin, details) => {
    const origin = originOf(requestingOrigin) || requestingOrigin;
    if (!APP_ORIGINS.has(origin)) return false;
    if (SILENT_GRANTS.has(permission)) return true;
    if (permission === 'media') {
      const media = deps.config.get().permissions.media;
      if (details.mediaType === 'video' || details.mediaType === 'audio') return media[details.mediaType] === 'granted';
      return media.video === 'granted' || media.audio === 'granted';
    }
    return false;
  });

  ses.setDevicePermissionHandler(() => false);
}

/** The UI view needs nothing but writing to the clipboard (copy buttons). */
export function denyAllPermissions(ses: Session): void {
  ses.setPermissionRequestHandler((_wc, p, callback) => callback(p === 'clipboard-sanitized-write'));
  ses.setPermissionCheckHandler((_wc, p) => p === 'clipboard-sanitized-write');
  ses.setDevicePermissionHandler(() => false);
}

export { hostOf };
