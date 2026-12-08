import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigStore, defaultConfig, sanitizeConfig } from '../src/main/config';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adapt-cfg-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('sanitizeConfig', () => {
  it('returns defaults for garbage', () => {
    expect(sanitizeConfig('nope').config).toEqual(defaultConfig());
    expect(sanitizeConfig({ ui: { pillCorner: 'middle' }, window: { bounds: { x: 'a' } } }).config).toEqual(defaultConfig());
  });
  it('keeps valid values and unknown keys', () => {
    const { config, extra } = sanitizeConfig({ futureKey: 1, frontend: { lastKnownHash: 'H' }, ui: { pillCorner: 'top-right', zoomLevel: 9 } });
    expect(config.frontend.lastKnownHash).toBe('H');
    expect(config.ui).toEqual({ pillCorner: 'top-right', zoomLevel: 3, devTools: false, clipboardLinks: true });
    expect(extra).toEqual({ futureKey: 1 });
  });
  it('keeps a valid self identity and drops junk', () => {
    expect(sanitizeConfig({ self: { userId: 'u1', name: 'Me', source: 'auto' } }).config.self).toEqual({ userId: 'u1', name: 'Me', source: 'auto' });
    expect(sanitizeConfig({ self: { userId: 'u1', name: 'Me', source: 'token' } }).config.self).toBeNull();
    expect(sanitizeConfig({ self: 'me' }).config.self).toBeNull();
  });
  it('keeps a known start mode and falls back to "as I left it"', () => {
    expect(sanitizeConfig({ startup: { mode: 'kiosk' } }).config.startup).toEqual({ mode: 'kiosk' });
    expect(sanitizeConfig({ startup: { mode: 'locked' } }).config.startup).toEqual({ mode: 'window' });
    expect(sanitizeConfig({}).config.startup).toEqual({ mode: 'window' });
  });
  it('drops mods with invalid ids', () => {
    const { config } = sanitizeConfig({ mods: { 'ok-mod': { enabled: true }, '../evil': { enabled: true } } });
    expect(Object.keys(config.mods)).toEqual(['ok-mod']);
  });
});

describe('ConfigStore', () => {
  it('round-trips through disk atomically', () => {
    const file = path.join(dir, 'config.json');
    const a = new ConfigStore(file);
    a.update((c) => {
      c.frontend.lastKnownHash = 'ABC';
    });
    a.flush();
    expect(fs.existsSync(`${file}.tmp`)).toBe(false);
    expect(new ConfigStore(file).get().frontend.lastKnownHash).toBe('ABC');
  });
  it('recovers from a corrupt file and keeps a backup', () => {
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(file, '{ not json');
    const s = new ConfigStore(file);
    expect(s.get()).toEqual(defaultConfig());
    expect(s.recoveredFrom).not.toBeNull();
    expect(fs.existsSync(s.recoveredFrom as string)).toBe(true);
  });
  it('preserves unknown keys when saving', () => {
    const file = path.join(dir, 'config.json');
    fs.writeFileSync(file, JSON.stringify({ futureKey: { x: 1 } }));
    const s = new ConfigStore(file);
    s.update((c) => {
      c.ui.pillCorner = 'top-left';
    });
    s.flush();
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).futureKey).toEqual({ x: 1 });
  });
});

describe('settings from before displays were renamed', () => {
  it('carries the old "overlay" settings over to "display" and drops the old key', () => {
    const windows = { 'stream-scoreboard/scoreboard': { bounds: null, alwaysOnTop: true, frameless: false } };
    const { config, extra } = sanitizeConfig({ overlay: { port: 42001, lan: true, token: 'abcdefghijklmnopqrstuv', windows } });
    expect(config.display).toEqual({ port: 42001, lan: true, token: 'abcdefghijklmnopqrstuv', windows });
    expect(extra).toEqual({});
    expect(sanitizeConfig({ display: { port: 42002 }, overlay: { port: 42001 } }).config.display.port).toBe(42002);
    expect(sanitizeConfig({ mods: { 'stream-scoreboard': { enabled: true, approvedPermissions: ['events', 'overlay', 'storage'] } } }).config.mods['stream-scoreboard']?.approvedPermissions).toEqual(['events', 'display', 'storage']);
  });
});
