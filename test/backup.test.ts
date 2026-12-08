import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strFromU8, unzipSync, zipSync, strToU8 } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBackup, planRestore, readBackup, type InstalledModInfo } from '../src/main/backup';
import { defaultConfig } from '../src/main/config';

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adapt-backup-test-'));
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const SECRET_TOKEN = 'SECRETTOKEN_abcdefghijkl';
const USER_ID = '11111111-2222-4333-8444-555555555555';

function setup() {
  const config = defaultConfig();
  config.ui = { pillCorner: 'top-right', zoomLevel: 1, devTools: true, clipboardLinks: true };
  config.display = { port: 42000, lan: true, token: SECRET_TOKEN, windows: { 'stream-scoreboard/board': { bounds: { x: 1, y: 2, width: 900, height: 300 }, alwaysOnTop: true, frameless: true } } };
  config.self = { userId: USER_ID, name: 'test_player', source: 'session' };
  config.window = { bounds: { x: 0, y: 0, width: 1200, height: 800 }, maximized: true, fullscreen: false };
  config.permissions = { media: { video: 'granted', audio: null } };
  config.startup = { mode: 'kiosk' };

  const modsDir = path.join(tmp, 'mods');
  const storageDir = path.join(tmp, 'mod-storage');
  fs.mkdirSync(path.join(modsDir, 'my-mod', 'pages'), { recursive: true });
  fs.writeFileSync(path.join(modsDir, 'my-mod', 'manifest.json'), JSON.stringify({ id: 'my-mod', name: 'My Mod', version: '0.2.0', main: 'main.js', permissions: ['events'] }));
  fs.writeFileSync(path.join(modsDir, 'my-mod', 'main.js'), 'module.exports = () => {};');
  fs.writeFileSync(path.join(modsDir, 'my-mod', 'pages', 'x.html'), '<p>hi</p>');
  fs.writeFileSync(path.join(modsDir, 'my-mod', '.DS_Store'), 'junk');
  fs.mkdirSync(storageDir);
  fs.writeFileSync(path.join(storageDir, 'wled-controller.json'), JSON.stringify({ devices: [{ host: '10.0.0.5' }] }));

  const mods: InstalledModInfo[] = [
    { id: 'wled-controller', name: 'WLED Live Effects', version: '2.0.0', dir: path.join(modsDir, 'wled-controller'), bundled: true, enabled: true, approvedPermissions: ['events', 'wled', 'storage'], permissions: ['events', 'wled', 'storage'], settings: { revert: 3 } },
    { id: 'my-mod', name: 'My Mod', version: '0.2.0', dir: path.join(modsDir, 'my-mod'), bundled: false, enabled: false, approvedPermissions: [], permissions: ['events'], settings: {} },
  ];
  return { config, mods, storageDir };
}

describe('createBackup / readBackup', () => {
  it('round-trips settings, mod setup, data and user mod files', () => {
    const { config, mods, storageDir } = setup();
    const file = path.join(tmp, 'b.adaptbackup');
    const r = createBackup(file, { settings: true, modSetup: true, modFiles: true }, { config, mods, storageDir, appVersion: '0.1.0', now: new Date('2026-12-05T10:00:00Z') });
    expect(r).toEqual({ mods: 2, modFiles: 1 });

    const names = Object.keys(unzipSync(new Uint8Array(fs.readFileSync(file)))).sort();
    expect(names).toEqual([
      'app.json',
      'backup.json',
      'mods/my-mod/files/main.js',
      'mods/my-mod/files/manifest.json',
      'mods/my-mod/files/pages/x.html',
      'mods/my-mod/setup.json',
      'mods/wled-controller/data.json',
      'mods/wled-controller/setup.json',
    ]);

    const b = readBackup(file);
    try {
      expect(b.manifest.createdAt).toBe('2026-12-05T10:00:00.000Z');
      expect(b.app).toEqual({
        ui: { pillCorner: 'top-right', zoomLevel: 1, devTools: true },
        display: { port: 42000, windows: { 'stream-scoreboard/board': { bounds: { x: 1, y: 2, width: 900, height: 300 }, alwaysOnTop: true, frameless: true } } },
        startup: { mode: 'kiosk' },
      });
      const wled = b.mods.find((m) => m.id === 'wled-controller');
      expect(wled?.setup).toEqual({ enabled: true, settings: { revert: 3 } });
      expect(wled?.data).toEqual({ devices: [{ host: '10.0.0.5' }] });
      expect(wled?.filesDir).toBeNull(); // built-in mods come with Adapt
      const mine = b.mods.find((m) => m.id === 'my-mod');
      expect(mine?.filesDir && fs.readFileSync(path.join(mine.filesDir, 'pages', 'x.html'), 'utf8')).toBe('<p>hi</p>');
    } finally {
      b.cleanup();
    }
  });

  it('never contains the sign-in identity, LAN token, approvals, media permissions or window position', () => {
    const { config, mods, storageDir } = setup();
    const file = path.join(tmp, 'b.adaptbackup');
    createBackup(file, { settings: true, modSetup: true, modFiles: true }, { config, mods, storageDir, appVersion: '0.1.0' });
    const all = Object.values(unzipSync(new Uint8Array(fs.readFileSync(file)))).map((d) => strFromU8(d)).join('\n');
    for (const s of [SECRET_TOKEN, USER_ID, 'test_player', 'approvedPermissions', 'approvedHashes', '"lan"', 'granted', 'maximized']) expect(all).not.toContain(s);
  });

  it('only includes the chosen parts', () => {
    const { config, mods, storageDir } = setup();
    const file = path.join(tmp, 'b.adaptbackup');
    createBackup(file, { settings: false, modSetup: true, modFiles: false }, { config, mods, storageDir, appVersion: '0.1.0' });
    const names = Object.keys(unzipSync(new Uint8Array(fs.readFileSync(file))));
    expect(names.some((n) => n === 'app.json' || n.includes('/files/'))).toBe(false);
    const b = readBackup(file);
    expect(b.app).toBeNull();
    b.cleanup();
  });

  it('rejects files that are not usable backups', () => {
    const write = (name: string, entries: Record<string, string>) => {
      const f = path.join(tmp, name);
      fs.writeFileSync(f, zipSync(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, strToU8(v)]))));
      return f;
    };
    expect(() => readBackup(write('x.zip', { 'backup.json': '{}' }))).toThrow(/isn’t an Adapt backup/);
    expect(() => readBackup(write('a.adaptbackup', { 'manifest.json': '{}' }))).toThrow(/isn’t an Adapt backup/);
    expect(() => readBackup(write('b.adaptbackup', { 'backup.json': JSON.stringify({ format: 'adapt-backup', version: 99 }) }))).toThrow(/newer version/);
    expect(() => readBackup(write('c.adaptbackup', { 'backup.json': JSON.stringify({ format: 'adapt-backup', version: 1, mods: [] }) }))).toThrow(/empty/);
    expect(() => readBackup(write('d.adaptbackup', { 'backup.json': '{', '../evil': 'x' }))).toThrow(/unsafe path/);
    fs.writeFileSync(path.join(tmp, 'e.adaptbackup'), 'not a zip');
    expect(() => readBackup(path.join(tmp, 'e.adaptbackup'))).toThrow(/can’t be read|valid zip/);
  });
});

describe('planRestore', () => {
  const entry = (id: string, enabled = true) => ({ id, name: id, version: '', bundled: false, hasSetup: true, hasData: false, hasFiles: true, setup: { enabled, settings: {} }, data: null, filesDir: null });
  const have = (version: string, extra: Partial<InstalledModInfo> = {}) => ({ name: 'x', version, bundled: false, enabled: false, approvedPermissions: [], permissions: ['events'], ...extra });
  const pkg = (version: string, permissions = ['events']) => ({ name: 'x', version, permissions });

  it('installs new and older mods, keeps newer and built-in ones, and asks before turning mods on', () => {
    const installed = new Map([
      ['older', have('1.0.0')],
      ['newer', have('3.0.0')],
      ['same-on', have('1.0.0', { enabled: true, approvedPermissions: ['events'] })],
      ['builtin', have('2.0.0', { bundled: true })],
    ]);
    const packages = new Map([
      ['fresh', pkg('1.0.0')],
      ['older', pkg('2.0.0', ['events', 'network'])],
      ['newer', pkg('2.0.0')],
      ['same-on', pkg('1.0.0')],
      ['builtin', pkg('9.0.0')],
    ]);
    const plan = planRestore(['fresh', 'older', 'newer', 'same-on', 'builtin', 'missing'].map((id) => entry(id)), installed, packages);
    const by = Object.fromEntries(plan.map((p) => [p.id, p]));
    expect(by.fresh).toMatchObject({ install: 'new', keep: null, available: true, askToTurnOn: true });
    expect(by.older).toMatchObject({ install: 'update', askToTurnOn: true, permissions: ['events', 'network'] });
    expect(by.newer).toMatchObject({ install: null, keep: 'you have a newer version (3.0.0)', askToTurnOn: true });
    expect(by['same-on']).toMatchObject({ install: null, keep: null, askToTurnOn: false, stayOn: true });
    expect(by.builtin).toMatchObject({ install: null, keep: 'built into Adapt' });
    expect(by.missing).toMatchObject({ install: null, available: false, askToTurnOn: false });
  });

  it('does not ask for mods that were off in the backup', () => {
    const plan = planRestore([entry('fresh', false)], new Map(), new Map([['fresh', pkg('1.0.0')]]));
    expect(plan[0]).toMatchObject({ install: 'new', askToTurnOn: false, stayOn: false });
  });
});
