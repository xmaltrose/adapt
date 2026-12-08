import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { keyringLaunch, keyringView, passwordStoreFromArgv, readSkipKeyring } from '../src/main/keyring';

let dir: string;
let configFile: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adapt-keyring-'));
  configFile = path.join(dir, 'config.json');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const save = (signIn: unknown) => fs.writeFileSync(configFile, JSON.stringify({ configVersion: 1, signIn }));

describe('passwordStoreFromArgv', () => {
  it('reads both forms of the switch', () => {
    expect(passwordStoreFromArgv(['--dev'])).toBeNull();
    expect(passwordStoreFromArgv(['--password-store=basic'])).toBe('basic');
    expect(passwordStoreFromArgv(['--password-store', 'gnome-libsecret', 'x'])).toBe('gnome-libsecret');
    expect(passwordStoreFromArgv(['--password-store', '--dev'])).toBe('');
  });
});

describe('readSkipKeyring', () => {
  it('is off unless saved as on', () => {
    expect(readSkipKeyring(configFile)).toBe(false); // no file
    fs.writeFileSync(configFile, '{ not json');
    expect(readSkipKeyring(configFile)).toBe(false);
    save({ skipKeyring: 'yes' });
    expect(readSkipKeyring(configFile)).toBe(false);
    save({ skipKeyring: true });
    expect(readSkipKeyring(configFile)).toBe(true);
  });
});

describe('keyringLaunch', () => {
  it('skips the keyring on Linux only when the setting is on', () => {
    expect(keyringLaunch({ platform: 'linux', argv: [], configFile })).toEqual({ supported: true, skipped: false, commandLine: null });
    save({ skipKeyring: true });
    expect(keyringLaunch({ platform: 'linux', argv: [], configFile })).toEqual({ supported: true, skipped: true, commandLine: null });
  });

  it('does nothing on Windows and macOS', () => {
    save({ skipKeyring: true });
    for (const platform of ['win32', 'darwin'] as const) expect(keyringLaunch({ platform, argv: [], configFile })).toEqual({ supported: false, skipped: false, commandLine: null });
  });

  it('leaves a --password-store from the command line alone', () => {
    save({ skipKeyring: true });
    expect(keyringLaunch({ platform: 'linux', argv: ['--password-store=kwallet6'], configFile })).toEqual({ supported: true, skipped: false, commandLine: 'kwallet6' });
  });
});

describe('keyringView', () => {
  it('says when the saved setting waits for a restart', () => {
    const running = { supported: true, skipped: false, commandLine: null };
    expect(keyringView(running, false).restartNeeded).toBe(false);
    expect(keyringView(running, true).restartNeeded).toBe(true);
    expect(keyringView({ ...running, skipped: true }, true).restartNeeded).toBe(false);
    expect(keyringView({ ...running, commandLine: 'basic' }, true).restartNeeded).toBe(false);
    expect(keyringView({ supported: false, skipped: false, commandLine: null }, true).restartNeeded).toBe(false);
  });
});
