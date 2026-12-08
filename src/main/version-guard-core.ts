// Pure logic for the frontend version guard: hash extraction and the pause decision. No Electron imports.

import { ENTRY_CSS_PATH_RE, ENTRY_JS_PATH_RE, ENTRY_JS_URL_RE } from './autodarts/constants';

export interface EntryAssets {
  jsHash: string | null;
  cssHash: string | null;
}

const TAG_RE = /<(script|link)\b([^>]*)>/gi;
const ATTR_RE = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;

function attrs(raw: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of raw.matchAll(ATTR_RE)) {
    const name = m[1]?.toLowerCase();
    if (name) out.set(name, m[2] ?? m[3] ?? m[4] ?? '');
  }
  return out;
}

/** Find the entry module script and entry stylesheet hashes in the app's index.html. */
export function extractEntryAssets(html: string): EntryAssets {
  let jsHash: string | null = null;
  let cssHash: string | null = null;
  for (const m of html.matchAll(TAG_RE)) {
    const tag = m[1]?.toLowerCase();
    const a = attrs(m[2] ?? '');
    if (tag === 'script' && jsHash === null && a.get('type')?.toLowerCase() === 'module') {
      const hit = ENTRY_JS_PATH_RE.exec(a.get('src') ?? '');
      if (hit?.[1]) jsHash = hit[1];
    } else if (tag === 'link' && cssHash === null && a.get('rel')?.toLowerCase() === 'stylesheet') {
      const hit = ENTRY_CSS_PATH_RE.exec(a.get('href') ?? '');
      if (hit?.[1]) cssHash = hit[1];
    }
    if (jsHash !== null && cssHash !== null) break;
  }
  return { jsHash, cssHash };
}

export function hashFromEntryUrl(url: string): string | null {
  return ENTRY_JS_URL_RE.exec(url)?.[1] ?? null;
}

export type GuardDecision =
  | { kind: 'baseline'; hash: string }
  | { kind: 'unchanged'; hash: string }
  | { kind: 'changed'; oldHash: string; newHash: string; pauseModIds: string[]; keepModIds: string[] }
  | { kind: 'unknown' };

/**
 * Decide what a detected frontend hash means.
 * @param lastKnownHash stored baseline (null on first run)
 * @param detectedHash hash found on this load (null = could not be determined)
 * @param mods installed mods and the hashes the user approved them for
 */
export function decide(
  lastKnownHash: string | null,
  detectedHash: string | null,
  mods: Record<string, { approvedHashes: readonly string[] }>,
): GuardDecision {
  if (detectedHash === null) return { kind: 'unknown' };
  if (lastKnownHash === null) return { kind: 'baseline', hash: detectedHash };
  if (detectedHash === lastKnownHash) return { kind: 'unchanged', hash: detectedHash };
  const pauseModIds: string[] = [];
  const keepModIds: string[] = [];
  for (const [id, m] of Object.entries(mods)) {
    (m.approvedHashes.includes(detectedHash) ? keepModIds : pauseModIds).push(id);
  }
  return { kind: 'changed', oldHash: lastKnownHash, newHash: detectedHash, pauseModIds, keepModIds };
}
