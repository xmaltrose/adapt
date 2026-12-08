// Static checks against docs/GUIDELINES.md: mods must not reach Autodarts' servers directly, build their own statistics,
// offer Autodarts Plus features or use licensed caller voices. Heuristics only. They catch the obvious cases and put
// them in front of mod authors (--check-mod) and users (install prompt). They are not a guarantee either way.

import type { ModManifest, ModPermission } from '../../shared/mods';

export interface GuidelineFinding {
  /** violation: clearly against the guidelines (check-mod fails). flag: looks like it, a human should judge. */
  level: 'violation' | 'flag';
  /** Plain-language, user-facing text. */
  message: string;
  /** Files (or "manifest") where it was found. */
  where: string[];
}

export interface ModText {
  rel: string;
  text: string;
}

/** Autodarts addresses in a URL or string literal, e.g. "https://api.autodarts.io/…" or 'play.autodarts.com'. */
const AUTODARTS_HOST_RE = /(?:\b(?:https?|wss?):\/\/|["'`])(?:[a-z0-9-]+\.)*autodarts\.(?:io|com|de)\b/i;

interface FlagRule {
  /** Not raised for mods with this permission (they show Autodarts' own figures by design). */
  unlessPermission?: ModPermission;
  /** Matched against the manifest's name/description and the visible text of page/display HTML. */
  text: RegExp;
  /** Matched against scripts. Keep these specific: scripts are full of short words (e.g. "stats" as a CSS key). */
  code: RegExp;
  message: string;
}

/** A string literal in a script containing one of `words` (UI text built in JS), or one of the `identifiers`. */
function inScript(words: string, identifiers?: string): RegExp {
  const literal = `["'\`][^"'\`\\n]*\\b(?:${words})\\b`;
  return new RegExp(identifiers ? `\\b(?:${identifiers})\\b|${literal}` : literal, 'i');
}

const FLAG_RULES: FlagRule[] = [
  {
    unlessPermission: 'stats',
    text: /\b(statistics?|stats|heat ?maps?|match history|career|personal bests?|leaderboards?|checkout (?:rate|percentage|%))(?=\W|$)/i,
    code: inScript('statistics?|heat ?maps?|match history|personal bests?|leaderboards?', 'matchHistory|checkoutRate|heatmap'),
    message: 'Mentions statistics. Use ctx.stats (the “stats” permission) to show what Autodarts’ stats page shows; working out statistics of its own from games is not allowed.',
  },
  {
    text: /\b(referee|auto-?correct(?:ion|s)?|score correction)\b/i,
    code: inScript('referee|score correction'),
    message: 'Mentions a referee or score correction. The AI Referee is part of Autodarts Plus; mods must not check or correct scores.',
  },
  {
    // Callers are fine; licensed voices are not. Names of well-known professional callers (Huw Ware is the Premium caller).
    text: /\b(russ ?bray|huw ?ware)\b/i,
    code: inScript('russ ?bray|huw ?ware'),
    message: 'Names a professional caller. Use only caller voices that are free to use or that you hold a licence for.',
  },
  {
    // Not "league": stream overlays name real league nights in their event bar.
    text: /\b(tournaments?|brackets?)\b/i,
    code: inScript('tournaments?|tournament brackets?'),
    message: 'Mentions tournaments. Private tournaments are part of Autodarts Plus; mods must not organise them.',
  },
  {
    text: /\bcustom(?:i[sz]e[ds]?)? darts?\b/i,
    code: inScript('custom(?:i[sz]e[ds]?)? darts?'),
    message: 'Mentions custom darts, which are part of Autodarts Plus.',
  },
  {
    text: /\b(killer|121[ -]?checkout)\b/i,
    code: inScript('killer|121[ -]?checkout'),
    message: 'Mentions Killer or 121 Checkout. These game modes are part of Autodarts Plus; mods must not implement them.',
  },
];

const isScript = (rel: string) => /\.(c?js|mjs)$/i.test(rel);
const isMarkup = (rel: string) => /\.html?$/i.test(rel);

/** What a reader sees in HTML: tags, scripts and styles removed. */
function visibleText(html: string): string {
  return html
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ');
}

/**
 * Check a mod's manifest and files against the guidelines. `files` are the mod's text files (scripts and markup);
 * anything else is ignored.
 */
export function scanGuidelines(manifest: Pick<ModManifest, 'name' | 'description'> & { permissions?: readonly ModPermission[] }, files: ModText[]): GuidelineFinding[] {
  const findings: GuidelineFinding[] = [];

  const hosts = files.filter((f) => isScript(f.rel) && AUTODARTS_HOST_RE.test(f.text)).map((f) => f.rel);
  if (hosts.length) {
    findings.push({
      level: 'violation',
      message: 'Contains Autodarts server addresses. Mods don’t reach Autodarts directly: Adapt gives them no credentials and keeps the load on Autodarts’ servers low.',
      where: hosts,
    });
  }

  const manifestText = `${manifest.name}\n${manifest.description ?? ''}`;
  for (const rule of FLAG_RULES) {
    if (rule.unlessPermission && manifest.permissions?.includes(rule.unlessPermission)) continue;
    const where: string[] = [];
    if (rule.text.test(manifestText)) where.push('manifest');
    for (const f of files) {
      if (isMarkup(f.rel) ? rule.text.test(visibleText(f.text)) : isScript(f.rel) && rule.code.test(f.text)) where.push(f.rel);
    }
    if (where.length) findings.push({ level: 'flag', message: rule.message, where });
  }
  return findings;
}

/** Read a mod folder's scripts and markup for scanGuidelines. `rels` are paths relative to `dir`. */
export function readModTexts(rels: readonly string[], read: (rel: string) => string): ModText[] {
  return rels.filter((rel) => isScript(rel) || isMarkup(rel)).map((rel) => ({ rel, text: read(rel) }));
}

/** What --check-mod reports when a mod wrote to storage while a match was replayed. */
export const STORAGE_DURING_MATCH =
  'Saved data to ctx.storage while a match was played. Keeping throws, scores or results to work out statistics later is not allowed. Save settings only.';

/** One line for prompts and docs. */
export const GUIDELINES_SUMMARY = 'Adapt mods must not build their own statistics, offer Autodarts Plus features or use licensed caller voices.';

export function formatFinding(f: GuidelineFinding): string {
  return `${f.message} (${f.where.join(', ')})`;
}
