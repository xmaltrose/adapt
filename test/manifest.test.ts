import { describe, expect, it } from 'vitest';
import { coerceSetting, isSafeRelative, resolveSettings, validateManifest } from '../src/main/mods/manifest';

const files = new Set(['main.js', 'displays/board.html', 'pages/config.html']);
const exists = (rel: string) => files.has(rel);
const base = { id: 'my-mod', name: 'My Mod', version: '1.0.0', sdkVersion: 1, permissions: ['events'] };

describe('validateManifest', () => {
  it('accepts a minimal valid manifest and picks up main.js', () => {
    const r = validateManifest(base, 'my-mod', exists);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.manifest).toMatchObject({ id: 'my-mod', main: 'main.js', permissions: ['events'], settingsSchema: [], displays: [] });
  });

  it('collects every problem instead of stopping at the first', () => {
    const r = validateManifest({ id: 'Bad Id', version: 'x', sdkVersion: 2, permissions: ['root'] }, 'bad', () => false);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.problems.join('\n')).toMatch(/"id"/);
      expect(r.problems.join('\n')).toMatch(/"name"/);
      expect(r.problems.join('\n')).toMatch(/"version"/);
      expect(r.problems.join('\n')).toMatch(/sdkVersion/);
      expect(r.problems.join('\n')).toMatch(/unknown permission "root"/);
      expect(r.problems.join('\n')).toMatch(/main.js and\/or displays/);
    }
  });

  it('requires the id to match the folder', () => {
    const r = validateManifest(base, 'other-folder', exists);
    expect(r.ok).toBe(false);
  });

  it('rejects path traversal in main and display entries', () => {
    expect(validateManifest({ ...base, main: '../evil.js' }, 'my-mod', () => true).ok).toBe(false);
    const r = validateManifest({ ...base, permissions: ['display'], displays: [{ id: 'x', entry: 'displays/../../x.html' }] }, 'my-mod', () => true);
    expect(r.ok).toBe(false);
  });

  it('validates displays and requires the display permission', () => {
    const ov = { displays: [{ id: 'board', entry: 'displays/board.html', title: 'Board', width: 640, height: 200, transparent: true }] };
    expect(validateManifest({ ...base, ...ov }, 'my-mod', exists).ok).toBe(false);
    const r = validateManifest({ ...base, permissions: ['events', 'display'], ...ov }, 'my-mod', exists);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.manifest.displays[0]).toEqual({ id: 'board', entry: 'displays/board.html', title: 'Board', width: 640, height: 200, transparent: true });
  });

  it('validates the settings schema', () => {
    const settingsSchema = [
      { key: 'host', label: 'Host', type: 'wled-device', default: '' },
      { key: 'preset', label: 'Preset', type: 'number', default: 3, min: 0, max: 250 },
      { key: 'mode', label: 'Mode', type: 'select', options: ['a', { value: 'b', label: 'B' }], default: 'b' },
    ];
    const r = validateManifest({ ...base, settingsSchema }, 'my-mod', exists);
    expect(r.ok).toBe(true);
    const bad = validateManifest({ ...base, settingsSchema: [{ key: 'n', label: 'N', type: 'number', default: 'x' }, { key: 'n', label: 'dup', type: 'string' }] }, 'my-mod', exists);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.problems.join(' ')).toMatch(/default does not match.*duplicated/);
  });
});

describe('pages', () => {
  it('validates pages and requires a main.js', () => {
    const pages = [{ id: 'config', entry: 'pages/config.html', title: 'Configure' }];
    const r = validateManifest({ ...base, pages }, 'my-mod', exists);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.manifest.pages[0]).toEqual({ id: 'config', entry: 'pages/config.html', title: 'Configure', width: 900, height: 700 });
    expect(validateManifest({ ...base, pages }, 'my-mod', (f) => f !== 'main.js' && files.has(f)).ok).toBe(false);
    expect(validateManifest({ ...base, pages: [{ id: 'x', entry: 'displays/board.html' }] }, 'my-mod', exists).ok).toBe(false);
  });
});

describe('settings', () => {
  const num = { key: 'p', label: 'P', type: 'number' as const, min: 0, max: 10, default: 5 };
  it('coerces and range-checks values', () => {
    expect(coerceSetting(num, '7')).toBe(7);
    expect(coerceSetting(num, 11)).toBeUndefined();
    expect(coerceSetting({ key: 'b', label: 'B', type: 'boolean' }, 'true')).toBeUndefined();
  });
  it('falls back to defaults for missing or invalid stored values', () => {
    expect(resolveSettings([num, { key: 's', label: 'S', type: 'string' }], { p: 99 })).toEqual({ p: 5, s: '' });
  });
  it('detects unsafe relative paths', () => {
    expect(isSafeRelative('main.js')).toBe(true);
    expect(isSafeRelative('a/../../b.js')).toBe(false);
    expect(isSafeRelative('/etc/passwd')).toBe(false);
    expect(isSafeRelative('a\\..\\b.js')).toBe(false);
  });
});
