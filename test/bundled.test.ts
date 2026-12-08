import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConfigStore } from '../src/main/config';
import { createLogger } from '../src/main/logger';
import { hashDir, installBundledMods } from '../src/main/mods/bundled';

let dir: string;
let src: string;
let mods: string;
let config: ConfigStore;
const log = createLogger({ echo: false });

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'adapt-bundled-'));
  src = path.join(dir, 'src');
  mods = path.join(dir, 'mods');
  fs.mkdirSync(path.join(src, 'demo'), { recursive: true });
  fs.writeFileSync(path.join(src, 'demo', 'main.js'), 'v1');
  config = new ConfigStore(path.join(dir, 'config.json'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('installBundledMods', () => {
  it('installs on first run, disabled', () => {
    installBundledMods(src, mods, config, log);
    expect(fs.readFileSync(path.join(mods, 'demo', 'main.js'), 'utf8')).toBe('v1');
    expect(config.get().mods.demo).toMatchObject({ enabled: false, bundledHash: hashDir(path.join(src, 'demo')) });
  });

  it('updates an unmodified copy when the app ships a new version', () => {
    installBundledMods(src, mods, config, log);
    fs.writeFileSync(path.join(src, 'demo', 'main.js'), 'v2');
    installBundledMods(src, mods, config, log);
    expect(fs.readFileSync(path.join(mods, 'demo', 'main.js'), 'utf8')).toBe('v2');
  });

  it('never overwrites a copy the user edited', () => {
    installBundledMods(src, mods, config, log);
    fs.writeFileSync(path.join(mods, 'demo', 'main.js'), 'my edit');
    fs.writeFileSync(path.join(src, 'demo', 'main.js'), 'v2');
    installBundledMods(src, mods, config, log);
    expect(fs.readFileSync(path.join(mods, 'demo', 'main.js'), 'utf8')).toBe('my edit');
  });

  it('keeps the user\'s enabled state and settings across updates', () => {
    installBundledMods(src, mods, config, log);
    config.update((c) => {
      c.mods.demo!.enabled = true;
      c.mods.demo!.settings = { a: 1 };
    });
    fs.writeFileSync(path.join(src, 'demo', 'main.js'), 'v2');
    installBundledMods(src, mods, config, log);
    expect(config.get().mods.demo).toMatchObject({ enabled: true, settings: { a: 1 } });
  });
});

describe('installAgentGuide', () => {
  it('writes AGENTS.md, keeps it updated, and never overwrites a user-written file', async () => {
    const { installAgentGuide } = await import('../src/main/mods/bundled');
    const guide = path.join(dir, 'MODMAKER.md');
    fs.writeFileSync(guide, '<!-- adapt:managed -->\nv1');
    installAgentGuide(guide, mods, log);
    expect(fs.readFileSync(path.join(mods, 'AGENTS.md'), 'utf8')).toMatch(/v1/);
    fs.writeFileSync(guide, '<!-- adapt:managed -->\nv2');
    installAgentGuide(guide, mods, log);
    expect(fs.readFileSync(path.join(mods, 'AGENTS.md'), 'utf8')).toMatch(/v2/);
    fs.writeFileSync(path.join(mods, 'AGENTS.md'), 'my own notes');
    installAgentGuide(guide, mods, log);
    expect(fs.readFileSync(path.join(mods, 'AGENTS.md'), 'utf8')).toBe('my own notes');
  });
});
