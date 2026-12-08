import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Autostart, AUTOSTART_MARKER, desktopEntry, execArg, launchTarget, type AutostartDeps } from '../src/main/autostart';

let home: string;
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'adapt-autostart-'));
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

const linux = (over: Partial<AutostartDeps> = {}) =>
  new Autostart({ platform: 'linux', env: {}, homeDir: home, target: { exec: '/opt/Adapt/adapt', args: [] }, ...over });

describe('launchTarget', () => {
  it('starts the AppImage file, the installed binary, or Electron with the app folder', () => {
    const base = { execPath: '/tmp/.mount_Adapt/adapt', appPath: '/src/adapt' };
    expect(launchTarget({ ...base, packaged: true, appImage: '/home/u/Apps/Adapt.AppImage' })).toEqual({ exec: '/home/u/Apps/Adapt.AppImage', args: [] });
    expect(launchTarget({ ...base, packaged: true })).toEqual({ exec: '/tmp/.mount_Adapt/adapt', args: [] });
    expect(launchTarget({ ...base, packaged: false })).toEqual({ exec: '/tmp/.mount_Adapt/adapt', args: ['/src/adapt'] });
  });
});

describe('desktop entry', () => {
  it('quotes Exec arguments as the Desktop Entry spec requires', () => {
    expect(execArg('/opt/Adapt/adapt')).toBe('/opt/Adapt/adapt');
    expect(execArg('/home/me/My Apps/Adapt.AppImage')).toBe('"/home/me/My Apps/Adapt.AppImage"');
    expect(execArg('/a/$HOME/"x"`y`\\z')).toBe('"/a/\\$HOME/\\"x\\"\\`y\\`\\\\z"');
    expect(execArg('/a/100%')).toBe('/a/100%%');
  });
  it('is a valid autostart entry, marked as Adapt’s own', () => {
    const text = desktopEntry({ exec: '/home/me/My Apps/Adapt.AppImage', args: [] });
    expect(text).toMatch(/^\[Desktop Entry\]\nType=Application\nName=Adapt\n/);
    expect(text).toContain('\nExec="/home/me/My Apps/Adapt.AppImage"\n');
    expect(text).toContain(AUTOSTART_MARKER);
  });
});

describe('Autostart on Linux', () => {
  it('writes and removes ~/.config/autostart/adapt.desktop', () => {
    const a = linux();
    const file = path.join(home, '.config', 'autostart', 'adapt.desktop');
    expect(a.view).toEqual({ supported: true, enabled: false, detail: null });
    expect(a.set(true).ok).toBe(true);
    expect(fs.readFileSync(file, 'utf8')).toContain('Exec=/opt/Adapt/adapt\n');
    expect(a.view.enabled).toBe(true);
    expect(a.view.detail).toContain(file);
    expect(a.set(false).ok).toBe(true);
    expect(fs.existsSync(file)).toBe(false);
    expect(a.set(false).ok).toBe(true); // already off
  });

  it('uses XDG_CONFIG_HOME', () => {
    const cfg = path.join(home, 'cfg');
    const a = linux({ env: { XDG_CONFIG_HOME: cfg } });
    a.set(true);
    expect(fs.existsSync(path.join(cfg, 'autostart', 'adapt.desktop'))).toBe(true);
  });

  it('switches off an entry the user made instead of deleting it, and reads disabled entries as off', () => {
    const a = linux();
    fs.mkdirSync(path.dirname(a.desktopFile), { recursive: true });
    fs.writeFileSync(a.desktopFile, '[Desktop Entry]\nType=Application\nExec=adapt --kiosk\n');
    expect(a.enabled).toBe(true);
    a.set(false);
    expect(fs.readFileSync(a.desktopFile, 'utf8')).toBe('[Desktop Entry]\nType=Application\nExec=adapt --kiosk\nHidden=true\n');
    expect(a.enabled).toBe(false);
    fs.writeFileSync(a.desktopFile, '[Desktop Entry]\nExec=adapt\nX-GNOME-Autostart-enabled=false\n');
    expect(a.enabled).toBe(false);
  });

  it('says so in Flatpak and Snap, where it cannot write the entry', () => {
    for (const env of [{ FLATPAK_ID: 'app.adapt.desktop' }, { SNAP: '/snap/adapt/1' }]) {
      const a = linux({ env });
      expect(a.view.supported).toBe(false);
      expect(a.set(true).ok).toBe(false);
      expect(fs.existsSync(a.desktopFile)).toBe(false);
    }
  });
});

describe('Autostart on Windows and macOS', () => {
  it('uses the login items', () => {
    let on = false;
    const a = new Autostart({ platform: 'win32', env: {}, homeDir: home, target: { exec: 'C:\\Adapt\\Adapt.exe', args: [] }, loginItems: { get: () => on, set: (v) => (on = v) } });
    expect(a.set(true)).toEqual({ ok: true, message: 'Adapt will start when you log in' });
    expect(a.view).toEqual({ supported: true, enabled: true, detail: null });
  });
  it('reports a change the system refused', () => {
    const a = new Autostart({ platform: 'darwin', env: {}, homeDir: home, target: { exec: '/Applications/Adapt.app', args: [] }, loginItems: { get: () => false, set: () => undefined } });
    expect(a.set(true).ok).toBe(false);
  });
});
