import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readModTexts, scanGuidelines } from '../src/main/mods/guidelines';

const scan = (description: string, files: Record<string, string> = {}) =>
  scanGuidelines({ name: 'Test', description }, Object.entries(files).map(([rel, text]) => ({ rel, text })));
const messages = (description: string, files?: Record<string, string>) => scan(description, files).map((f) => `${f.level}: ${f.message}`).join('\n');

describe('guidelines scan', () => {
  it('treats Autodarts server addresses in scripts as a violation', () => {
    for (const code of ["fetch('https://api.autodarts.io/as/v0/matches')", 'new WebSocket("wss://play.ws.autodarts.com/ms/v0")', "const host = 'play.autodarts.com';"]) {
      const f = scan('', { 'main.js': code });
      expect(f).toHaveLength(1);
      expect(f[0]).toMatchObject({ level: 'violation', where: ['main.js'] });
    }
    // Prose about Autodarts in a page is fine; so is a comment without a URL.
    expect(scan('', { 'pages/a.html': '<p>Play on autodarts.com</p>', 'main.js': '// reacts to Autodarts throws' })).toEqual([]);
  });

  it('flags Plus features in the description, page text and UI strings', () => {
    expect(messages('Tracks your statistics and match history')).toMatch(/flag: Mentions statistics/);
    expect(messages('Shows a heatmap of your darts')).toMatch(/statistics/);
    expect(messages('Caller with the voice of Russ Bray')).toMatch(/flag: Names a professional caller/);
    expect(messages('', { 'pages/config.js': "select('Voice', ['Huw Ware', 'Robot'])" })).toMatch(/professional caller/);
    expect(messages('', { 'pages/config.html': '<h1>Referee settings</h1>' })).toMatch(/referee/);
    expect(messages('', { 'pages/config.js': "ui.card('Tournament bracket')" })).toMatch(/tournaments/);
    expect(messages('Play Killer with your friends')).toMatch(/Killer or 121 Checkout/);
    expect(messages('Adds a 121 checkout trainer')).toMatch(/Killer or 121 Checkout/);
    expect(messages('Pick your custom darts')).toMatch(/custom darts/);
  });

  it('lets mods with the "stats" permission talk about stats', () => {
    const m = (permissions: ('stats' | 'events')[]) => scanGuidelines({ name: 'My stats', description: 'Your Autodarts statistics in OBS', permissions }, []);
    expect(m(['events'])).toHaveLength(1);
    expect(m(['events', 'stats'])).toEqual([]);
  });

  it('does not flag ordinary code and live match display', () => {
    const scoreboard = {
      'displays/render.js': "v.setProperty('--sb-fs-stats', `${z.stats}px`); const avg = p.legAverage; c = 'rgba(12,121,40,1)'; color = '#121212';",
      'pages/config.js': "range('Legs / sets / stats', 'sizes.stats', 8, 40, 'px'); check('Averages', 'show.averages');",
      'displays/scoreboard.html': '<div class="stats"></div>',
    };
    expect(scan('Broadcast-style scoreboard display: names, remaining scores, legs/sets, averages and the current turn.', scoreboard)).toEqual([]);
    expect(scan('Flashes your lights on every 180', { 'main.js': "ctx.on('turn_complete', (t) => {});" })).toEqual([]);
    // Score callers with free voices are fine.
    expect(scan('A score caller that announces every score', { 'main.js': 'speechSynthesis.speak(new SpeechSynthesisUtterance(String(score)))' })).toEqual([]);
  });

  it('passes the bundled mods and the starter template', () => {
    for (const dir of ['resources/mods/wled-controller', 'resources/mods/stream-scoreboard', 'templates/my-mod']) {
      const root = path.join(__dirname, '..', dir);
      const rels = (fs.readdirSync(root, { recursive: true }) as string[]).map((r) => r.split(path.sep).join('/'));
      const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8')) as { name: string; description?: string };
      expect(scanGuidelines(manifest, readModTexts(rels, (rel) => fs.readFileSync(path.join(root, rel), 'utf8'))), dir).toEqual([]);
    }
  });
});
