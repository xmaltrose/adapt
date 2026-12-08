import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { compareVersions, exportModZip, installPackage, readModPackage } from '../src/main/mods/install';

let tmp: string;
let mods: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adapt-inst-'));
  mods = path.join(tmp, 'mods');
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const manifest = (id = 'cool-mod', version = '1.0.0', extra: object = {}) => JSON.stringify({ id, name: 'Cool Mod', version, sdkVersion: 1, permissions: ['events'], ...extra });
const MAIN = "module.exports = { init(ctx) { ctx.on('throw', () => {}); } };";
function zip(file: string, entries: Record<string, string>): string {
  const p = path.join(tmp, file);
  fs.writeFileSync(p, zipSync(Object.fromEntries(Object.entries(entries).map(([k, v]) => [k, strToU8(v)]))));
  return p;
}

describe('readModPackage', () => {
  it('reads a zip with the manifest at the top level', () => {
    const pkg = readModPackage(zip('a.zip', { 'manifest.json': manifest(), 'main.js': MAIN }));
    expect(pkg.manifest.id).toBe('cool-mod');
    expect(fs.existsSync(path.join(pkg.dir, 'main.js'))).toBe(true);
    pkg.cleanup();
    expect(fs.existsSync(pkg.dir)).toBe(false);
  });

  it('reads a zip with one wrapping folder (any name) and skips macOS junk', () => {
    const pkg = readModPackage(zip('b.adaptmod', { 'Cool Mod v1/manifest.json': manifest(), 'Cool Mod v1/main.js': MAIN, '__MACOSX/Cool Mod v1/._main.js': 'x', 'Cool Mod v1/.DS_Store': 'x' }));
    expect(fs.readdirSync(pkg.dir).sort()).toEqual(['main.js', 'manifest.json']);
    pkg.cleanup();
  });

  it('rejects unsafe paths (zip slip)', () => {
    expect(() => readModPackage(zip('c.zip', { 'manifest.json': manifest(), 'main.js': MAIN, '../evil.js': 'x' }))).toThrow(/unsafe path/);
    expect(() => readModPackage(zip('d.zip', { 'manifest.json': manifest(), 'main.js': MAIN, '/etc/evil': 'x' }))).toThrow(/unsafe path/);
  });

  it('rejects zip bombs by unpacked size', () => {
    const big = 'a'.repeat(30 * 1024 * 1024);
    expect(() => readModPackage(zip('e.zip', { 'manifest.json': manifest(), 'main.js': MAIN, 'big.bin': big }))).toThrow(/too large/);
  }, 20000);

  it('explains what is wrong in plain words', () => {
    expect(() => readModPackage(zip('f.zip', { 'readme.txt': 'hi' }))).toThrow(/isn’t an Adapt mod/);
    expect(() => readModPackage(zip('g.zip', { 'manifest.json': '{nope', 'main.js': MAIN }))).toThrow(/not valid JSON/);
    expect(() => readModPackage(zip('h.zip', { 'manifest.json': manifest('Bad Id'), 'main.js': MAIN }))).toThrow(/can’t be installed/);
    expect(() => readModPackage(zip('i.zip', { 'manifest.json': manifest(), 'main.js': 'module.exports = {' }))).toThrow(/broken script: main\.js/);
    const txt = path.join(tmp, 'mod.txt');
    fs.writeFileSync(txt, 'x');
    expect(() => readModPackage(txt)).toThrow(/\.zip/);
    fs.writeFileSync(path.join(tmp, 'fake.zip'), 'not a zip');
    expect(() => readModPackage(path.join(tmp, 'fake.zip'))).toThrow(/valid zip/);
  });

  it('reports guideline findings for the install prompt', () => {
    const clean = readModPackage(zip('ok.zip', { 'manifest.json': manifest(), 'main.js': MAIN }));
    expect(clean.guidelines).toEqual([]);
    const caller = readModPackage(
      zip('caller.zip', { 'manifest.json': manifest('cool-mod', '1.0.0', { description: 'Calls your scores in the voice of Russ Bray' }), 'main.js': MAIN }),
    );
    expect(caller.guidelines).toHaveLength(1);
    expect(caller.guidelines[0]?.message).toMatch(/professional caller/);
  });

  it('reads folders, including one wrapping folder', () => {
    const outer = path.join(tmp, 'download', 'cool-mod-main');
    fs.mkdirSync(outer, { recursive: true });
    fs.writeFileSync(path.join(outer, 'manifest.json'), manifest());
    fs.writeFileSync(path.join(outer, 'main.js'), MAIN);
    expect(readModPackage(path.join(tmp, 'download')).manifest.id).toBe('cool-mod');
    expect(readModPackage(outer).manifest.id).toBe('cool-mod');
  });
});

describe('installPackage / export', () => {
  it('installs into <mods>/<id> whatever the source was called, and updates atomically', () => {
    installPackage(readModPackage(zip('v1.zip', { 'whatever/manifest.json': manifest('cool-mod', '1.0.0'), 'whatever/main.js': MAIN, 'whatever/old.txt': 'old' })), mods);
    expect(JSON.parse(fs.readFileSync(path.join(mods, 'cool-mod', 'manifest.json'), 'utf8')).version).toBe('1.0.0');
    installPackage(readModPackage(zip('v2.zip', { 'manifest.json': manifest('cool-mod', '1.1.0'), 'main.js': MAIN })), mods);
    expect(JSON.parse(fs.readFileSync(path.join(mods, 'cool-mod', 'manifest.json'), 'utf8')).version).toBe('1.1.0');
    expect(fs.existsSync(path.join(mods, 'cool-mod', 'old.txt'))).toBe(false);
    expect(fs.readdirSync(mods)).toEqual(['cool-mod']);
  });

  it('exports a mod that installs again', () => {
    installPackage(readModPackage(zip('v1.zip', { 'manifest.json': manifest(), 'main.js': MAIN })), mods);
    const out = path.join(tmp, 'shared.zip');
    exportModZip(path.join(mods, 'cool-mod'), out);
    const again = readModPackage(out);
    expect(again.manifest).toMatchObject({ id: 'cool-mod', version: '1.0.0' });
  });

  it('compares versions', () => {
    expect(compareVersions('1.2.0', '1.10.0')).toBe(-1);
    expect(compareVersions('2.0.0', '2.0.0')).toBe(0);
    expect(compareVersions('2.0.1', '2.0.0-beta')).toBe(1);
  });
});

describe('openedFilesFromArgv (double-click on a .adaptmod file)', () => {
  it('finds mod files in paths, file:// URIs and relative paths; ignores flags and other files', async () => {
    const { openedFilesFromArgv } = await import('../src/main/mods/install');
    const { pathToFileURL } = await import('node:url');
    const a = path.join(tmp, 'Cool Mod.adaptmod');
    const b = path.join(tmp, 'other.ADAPTMOD');
    fs.writeFileSync(a, 'x');
    fs.writeFileSync(b, 'x');
    fs.writeFileSync(path.join(tmp, 'notes.zip'), 'x');
    const argv = ['/usr/bin/adapt', '--dev', a, pathToFileURL(b).href, 'notes.zip', 'missing.adaptmod', '--check-mod=x.adaptmod'];
    expect(openedFilesFromArgv(argv, tmp)).toEqual([a, b]);
    expect(openedFilesFromArgv(['Cool Mod.adaptmod'], tmp)).toEqual([a]);
  });
});
