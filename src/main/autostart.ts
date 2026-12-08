// Start Adapt when the user logs in. The operating system is the only record of it (nothing in config.json), so the
// switch always shows what will really happen.
//   Linux: an XDG autostart entry (~/.config/autostart/adapt.desktop), honoured by KDE, GNOME, Xfce, the Steam Deck
//          desktop and most others.
//   Windows / macOS: Electron's login items.
// The Electron parts are passed in, so the Linux logic is testable without Electron.

import fs from 'node:fs';
import path from 'node:path';

export interface AutostartView {
  supported: boolean;
  enabled: boolean;
  /** Why it isn't supported, or what will be started (shown under the switch). */
  detail: string | null;
}

export interface LaunchTarget {
  exec: string;
  args: string[];
}

/**
 * What to start at login: the AppImage itself (not its temporary mount), the installed binary, or in a dev checkout
 * Electron with the app folder.
 */
export function launchTarget(p: { packaged: boolean; execPath: string; appPath: string; appImage?: string }): LaunchTarget {
  if (p.appImage) return { exec: p.appImage, args: [] };
  if (p.packaged) return { exec: p.execPath, args: [] };
  return { exec: p.execPath, args: [p.appPath] };
}

/** One argument of a desktop entry's Exec key (freedesktop Desktop Entry spec, "The Exec key"). */
export function execArg(s: string): string {
  const escaped = s.replace(/%/g, '%%');
  if (!/[\s"'\\`$<>~|&;*?#()]/.test(escaped) && escaped.length > 0) return escaped;
  return `"${escaped.replace(/(["`$\\])/g, '\\$1')}"`;
}

export const AUTOSTART_MARKER = 'X-Adapt-Autostart=true';

export function desktopEntry(target: LaunchTarget, icon?: string): string {
  const lines = [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Adapt',
    'Comment=Autodarts with mods (started at login by Adapt; turn it off in Adapt → Settings → Window)',
    `Exec=${[target.exec, ...target.args].map(execArg).join(' ')}`,
    ...(icon ? [`Icon=${icon}`] : []),
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    AUTOSTART_MARKER,
    '',
  ];
  return lines.join('\n');
}

export interface LoginItems {
  get(): boolean;
  set(on: boolean): void;
}

export interface AutostartDeps {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  homeDir: string;
  target: LaunchTarget;
  icon?: string;
  /** Electron login items (Windows / macOS). */
  loginItems?: LoginItems;
}

export class Autostart {
  constructor(private readonly d: AutostartDeps) {}

  /** ~/.config/autostart/adapt.desktop (respects XDG_CONFIG_HOME). */
  get desktopFile(): string {
    const base = this.d.env.XDG_CONFIG_HOME && path.isAbsolute(this.d.env.XDG_CONFIG_HOME) ? this.d.env.XDG_CONFIG_HOME : path.join(this.d.homeDir, '.config');
    return path.join(base, 'autostart', 'adapt.desktop');
  }

  private get unsupported(): string | null {
    if (this.d.platform === 'linux') {
      if (this.d.env.FLATPAK_ID) return 'Not available in the Flatpak version: add Adapt to your startup apps in your system settings.';
      if (this.d.env.SNAP) return 'Not available in the Snap version: add Adapt to your startup apps in your system settings.';
      return null;
    }
    if (this.d.platform === 'win32' || this.d.platform === 'darwin') return this.d.loginItems ? null : 'Not available.';
    return 'Not available on this system.';
  }

  get view(): AutostartView {
    const why = this.unsupported;
    if (why) return { supported: false, enabled: false, detail: why };
    const enabled = this.enabled;
    const detail = this.d.platform === 'linux' && enabled ? `Starts ${path.basename(this.d.target.exec)} from ${this.desktopFile}` : null;
    return { supported: true, enabled, detail };
  }

  get enabled(): boolean {
    if (this.unsupported) return false;
    if (this.d.platform !== 'linux') return this.d.loginItems?.get() ?? false;
    try {
      const text = fs.readFileSync(this.desktopFile, 'utf8');
      return !/^\s*Hidden\s*=\s*true\s*$/im.test(text) && !/^\s*X-GNOME-Autostart-enabled\s*=\s*false\s*$/im.test(text);
    } catch {
      return false;
    }
  }

  set(on: boolean): { ok: boolean; message: string } {
    const why = this.unsupported;
    if (why) return { ok: false, message: why };
    try {
      if (this.d.platform !== 'linux') {
        this.d.loginItems?.set(on);
      } else if (on) {
        fs.mkdirSync(path.dirname(this.desktopFile), { recursive: true });
        const tmp = `${this.desktopFile}.tmp`;
        fs.writeFileSync(tmp, desktopEntry(this.d.target, this.d.icon), { mode: 0o644 });
        fs.renameSync(tmp, this.desktopFile);
      } else {
        this.removeOwnEntry();
      }
    } catch (err) {
      return { ok: false, message: `Could not change it: ${err instanceof Error ? err.message : String(err)}` };
    }
    return this.enabled === on
      ? { ok: true, message: on ? 'Adapt will start when you log in' : 'Adapt will no longer start when you log in' }
      : { ok: false, message: 'Your system did not accept the change' };
  }

  /** Remove the entry; one the user made themselves (without our marker) is switched off instead of deleted. */
  private removeOwnEntry(): void {
    let text: string;
    try {
      text = fs.readFileSync(this.desktopFile, 'utf8');
    } catch {
      return;
    }
    if (text.includes(AUTOSTART_MARKER)) fs.rmSync(this.desktopFile, { force: true });
    else fs.writeFileSync(this.desktopFile, `${text.replace(/\n*$/, '\n')}Hidden=true\n`);
  }
}
