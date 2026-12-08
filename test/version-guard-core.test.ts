import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decide, extractEntryAssets, hashFromEntryUrl } from '../src/main/version-guard-core';

const fixture = readFileSync(path.join(__dirname, 'fixtures/play-autodarts-com.html'), 'utf8');

describe('extractEntryAssets', () => {
  it('finds the entry hashes in the real play.autodarts.com HTML (2026-12-04)', () => {
    expect(extractEntryAssets(fixture)).toEqual({ jsHash: 'CXz3MadO', cssHash: 'C05_eEw7' });
  });

  it('ignores modulepreload chunks and non-module scripts', () => {
    const html = `<link rel="modulepreload" href="/assets/index-AAAA.js"><script src="/assets/index-BBBB.js"></script><script type="module" src="/assets/index-CCCC.js"></script>`;
    expect(extractEntryAssets(html).jsHash).toBe('CCCC');
  });

  it('handles attribute order, quotes and absolute URLs', () => {
    const html = `<script crossorigin src='https://play.autodarts.com/assets/index-x_Y-1.js' type=module></script>`;
    expect(extractEntryAssets(html).jsHash).toBe('x_Y-1');
  });

  it('returns nulls when nothing matches', () => {
    expect(extractEntryAssets('<html><script type="module" src="/main.js"></script></html>')).toEqual({ jsHash: null, cssHash: null });
  });
});

describe('hashFromEntryUrl', () => {
  it('only matches the app host entry bundle', () => {
    expect(hashFromEntryUrl('https://play.autodarts.com/assets/index-CXz3MadO.js')).toBe('CXz3MadO');
    expect(hashFromEntryUrl('https://play.autodarts.com/assets/react-Dz1uuEqh.js')).toBeNull();
    expect(hashFromEntryUrl('https://evil.example/assets/index-CXz3MadO.js')).toBeNull();
  });
});

describe('decide', () => {
  const mods = { a: { approvedHashes: ['NEW'] }, b: { approvedHashes: [] as string[] } };

  it('first run sets a baseline', () => {
    expect(decide(null, 'H1', mods)).toEqual({ kind: 'baseline', hash: 'H1' });
  });
  it('same hash is unchanged', () => {
    expect(decide('H1', 'H1', mods)).toEqual({ kind: 'unchanged', hash: 'H1' });
  });
  it('unknown when no hash detected (fail safe)', () => {
    expect(decide('H1', null, mods)).toEqual({ kind: 'unknown' });
    expect(decide(null, null, mods)).toEqual({ kind: 'unknown' });
  });
  it('changed hash pauses mods not approved for it', () => {
    expect(decide('OLD', 'NEW', mods)).toEqual({ kind: 'changed', oldHash: 'OLD', newHash: 'NEW', pauseModIds: ['b'], keepModIds: ['a'] });
  });
});
