// `adapt --check-mod=<folder>`: validates a mod and runs it against a recorded match, without the app UI.
// Built for mod authors and AI agents: deterministic, no real devices (WLED calls go to a stand-in), clear report.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { eventPermission, type AdaptEventEnvelope } from '../../shared/events';
import { EventParser } from '../autodarts/event-parser';
import { sampleAdvancedStats, sampleStats } from '../autodarts/profile-stats';
import { formatFinding, readModTexts, scanGuidelines, STORAGE_DURING_MATCH } from './guidelines';
import { resolveSettings, validateManifest } from './manifest';
import { ModHostCore, type HostService } from './mod-host-core';
import type { HostToMain } from './protocol';

export interface CheckResult {
  ok: boolean;
  modId: string;
  errors: string[];
  warnings: string[];
  info: string[];
  runtime: {
    ran: boolean;
    status: string;
    eventsDelivered: number;
    subscriptions: string[];
    logs: { level: string; message: string }[];
    wledCalls: number;
    displaySends: number;
    statusText: string | null;
    calls: { method: string; ok: boolean; value?: unknown; error?: string }[];
  } | null;
}

const ALLOWED_ADAPT_SCRIPTS = ['/adapt/client.js', '/adapt/page.js', '/adapt/ui.js', '/adapt/board.js'];

function listFiles(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(p, base));
    else out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out;
}

/** Static checks for page/display HTML: things the Content Security Policy will block at runtime. */
function checkHtml(rel: string, html: string, files: Set<string>, errors: string[], warnings: string[], modId: string): void {
  const dir = path.posix.dirname(rel);
  /** A mod may load its own display files from a page: /display/<id>/<file> → displays/<file>. */
  const ownDisplay = (url: string) => {
    const prefix = `/display/${modId}/`;
    return url.startsWith(prefix) && files.has(`displays/${url.slice(prefix.length).split('?')[0]}`);
  };
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1] ?? '';
    const src = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1];
    if (!src) {
      if ((m[2] ?? '').trim()) errors.push(`${rel}: inline <script> is blocked by the Content Security Policy — move it into a .js file`);
      continue;
    }
    if (/^(https?:)?\/\//i.test(src)) errors.push(`${rel}: remote script "${src}" is blocked — ship the file in your mod`);
    else if (src.startsWith('/')) {
      if (!ALLOWED_ADAPT_SCRIPTS.includes(src) && !ownDisplay(src)) errors.push(`${rel}: "${src}" is not served — use a relative path or one of ${ALLOWED_ADAPT_SCRIPTS.join(', ')}`);
    } else if (!files.has(path.posix.normalize(path.posix.join(dir, src)))) errors.push(`${rel}: script "${src}" not found in the mod`);
  }
  for (const m of html.matchAll(/<link\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>/gi)) {
    const href = m[1] ?? '';
    if (/^(https?:)?\/\//i.test(href)) errors.push(`${rel}: remote stylesheet/font "${href}" is blocked — ship the file in your mod`);
    else if (href.startsWith('/') && href !== '/adapt/ui.css' && !ownDisplay(href)) warnings.push(`${rel}: "${href}" may not be served (only /adapt/ui.css and your own files are)`);
    else if (!href.startsWith('/') && !files.has(path.posix.normalize(path.posix.join(dir, href)))) errors.push(`${rel}: "${href}" not found in the mod`);
  }
  if (/\son[a-z]+\s*=\s*["']/i.test(html)) errors.push(`${rel}: inline event handlers (onclick=…) are blocked — use addEventListener in your .js`);
}

export async function checkMod(
  modDir: string,
  opts: { workerScript: string; recording?: string | null; calls?: string[]; log?: (line: string) => void },
): Promise<CheckResult> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const info: string[] = [];
  const dir = path.resolve(modDir);
  const folder = path.basename(dir);
  const result: CheckResult = { ok: false, modId: folder, errors, warnings, info, runtime: null };
  if (!fs.existsSync(path.join(dir, 'manifest.json'))) {
    errors.push(`no manifest.json in ${dir}`);
    return result;
  }
  const files = new Set(listFiles(dir));

  // 1) manifest
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  } catch (err) {
    errors.push(`manifest.json is not valid JSON: ${(err as Error).message}`);
    return result;
  }
  const v = validateManifest(raw, folder, (rel) => files.has(rel));
  if (!v.ok) {
    errors.push(...v.problems.map((p) => `manifest: ${p}`));
    return result;
  }
  const m = v.manifest;
  info.push(`manifest ok: ${m.name} ${m.version} — permissions: ${m.permissions.join(', ') || 'none'}`);

  // 2) every script parses
  for (const rel of files) {
    if (!rel.endsWith('.js') && !rel.endsWith('.cjs')) continue;
    try {
      new vm.Script(fs.readFileSync(path.join(dir, rel), 'utf8'), { filename: rel });
    } catch (err) {
      errors.push(`${rel}: ${(err as Error).message}`);
    }
  }

  // 3) pages / displays markup
  for (const entry of [...m.pages.map((p) => p.entry), ...m.displays.map((o) => o.entry)]) {
    checkHtml(entry, fs.readFileSync(path.join(dir, entry), 'utf8'), files, errors, warnings, m.id);
  }
  for (const rel of files) {
    if (!/^(pages|displays)\/.*\.js$/.test(rel)) continue;
    const code = fs.readFileSync(path.join(dir, rel), 'utf8');
    if (/\.innerHTML\s*=|insertAdjacentHTML|document\.write/.test(code)) warnings.push(`${rel}: uses innerHTML/insertAdjacentHTML/document.write — set Autodarts text (names!) with textContent`);
    if (/\b(fetch|XMLHttpRequest|WebSocket|EventSource)\s*\(/.test(code) && !/adaptPage|\/adapt\//.test(code)) warnings.push(`${rel}: network calls from pages/displays are blocked except to Adapt — go through adaptPage.call() / ctx`);
  }
  if (m.pages.length) {
    const usesApi = [...files].some((f) => f.startsWith('pages/') && f.endsWith('.js') && /adaptPage/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
    if (!usesApi) warnings.push('pages: no adaptPage.call(...) found — pages talk to main.js through it');
  }
  // Guidelines (docs/GUIDELINES.md): Autodarts servers fail the check, words that hint at statistics or Plus features
  // warn. Saving game data during the replay fails it too (below).
  for (const f of scanGuidelines(m, readModTexts([...files], (rel) => fs.readFileSync(path.join(dir, rel), 'utf8')))) {
    (f.level === 'violation' ? errors : warnings).push(`guidelines: ${formatFinding(f)}`);
  }
  warnings.push(...unusedPermissions(m, [...files].map((rel) => ({ rel, code: rel.endsWith('.js') || rel.endsWith('.cjs') ? fs.readFileSync(path.join(dir, rel), 'utf8') : '' }))));
  if (m.main) {
    const code = fs.readFileSync(path.join(dir, m.main), 'utf8');
    if (/require\(\s*['"](http|https|net|dgram|ws)['"]\s*\)|createServer\s*\(/.test(code)) warnings.push(`${m.main}: opens its own network connections/servers — use ctx.wled / displays instead (mods must not run servers)`);
    if (/\bprocess\.exit\s*\(/.test(code)) errors.push(`${m.main}: process.exit() is not allowed`);
  }
  // Run main.js unless it can't even load (page/display problems don't stop the dry run).
  const mainPath = m.main;
  if (!mainPath || errors.some((e) => e.startsWith(`${mainPath}:`))) {
    if (!mainPath) info.push('display-only mod: no main.js to run');
    result.ok = errors.length === 0;
    return result;
  }

  // 4) run main.js against a recorded match (devices are stand-ins)
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adapt-check-'));
  const msgs: HostToMain[] = [];
  let wledCalls = 0;
  const stub: HostService = () => {
    wledCalls++;
    return Promise.resolve({ via: 'check-stub' });
  };
  const services: Record<string, HostService> = {
    'wled.triggerPreset': stub,
    'wled.sendJson': stub,
    'wled.status': () => Promise.resolve([]),
    'wled.discover': () => Promise.resolve([{ name: 'check-stub', host: '127.0.0.1', port: 80 }]),
    'wled.getJson': (_mod, [, p]) =>
      Promise.resolve(
        ({
          '/json/info': { name: 'check-stub', ver: '0.15.4', leds: { count: 30 } },
          '/presets.json': { '0': {}, '1': { n: 'Stub preset' } },
          '/json/eff': ['Solid', 'Rainbow'],
          '/json/pal': ['Default'],
          '/json/fxdata': ['', '!,Size;;!'],
          '/json/state': { on: true, bri: 128 },
        } as Record<string, unknown>)[String(p)] ?? {},
      ),
  };
  const host = new ModHostCore((msg) => msgs.push(msg), opts.workerScript, services, { heartbeatMs: 500, unresponsiveMs: 3000 });
  const status = () => msgs.filter((x): x is Extract<HostToMain, { type: 'status' }> => x.type === 'status').at(-1);
  const until = async (pred: () => boolean, ms: number) => {
    const t0 = Date.now();
    while (!pred() && Date.now() - t0 < ms) await new Promise((r) => setTimeout(r, 20));
    return pred();
  };
  let delivered = 0;
  const calls: NonNullable<CheckResult['runtime']>['calls'] = [];
  try {
    host.handle({
      type: 'start',
      mod: {
        id: m.id,
        dir,
        mainPath: path.join(dir, mainPath),
        permissions: m.permissions,
        settings: resolveSettings(m.settingsSchema, {}),
        storageFile: path.join(tmp, 'storage.json'),
        // Example stats with the real shape, so mods using ctx.stats can be exercised.
        ...(m.permissions.includes('stats') ? { stats: { modes: sampleStats(), advanced: sampleAdvancedStats() } } : {}),
      },
    });
    await until(() => status() !== undefined, 8000);
    const st = status();
    if (st?.status !== 'running') {
      errors.push(`main.js did not start: ${st?.detail ?? 'no answer within 8 s'}`);
    } else {
      info.push('main.js started');
      // Storage writes are debounced (200 ms): settle, then remember what init() left behind.
      const storageFile = path.join(tmp, 'storage.json');
      const readStorage = () => (fs.existsSync(storageFile) ? fs.readFileSync(storageFile, 'utf8') : '');
      await new Promise((r) => setTimeout(r, 400));
      const storageBefore = readStorage();
      // Replay the recorded match through the real parser, as the app would.
      const recording = opts.recording;
      if (recording && fs.existsSync(recording)) {
        const lines = fs.readFileSync(recording, 'utf8').split('\n').filter(Boolean);
        let now = 0;
        const parser = new EventParser({ setTimer: () => () => undefined, now: () => now });
        const events: AdaptEventEnvelope[] = [];
        parser.on('event', (e) => events.push(e));
        for (const l of lines) {
          try {
            const f = JSON.parse(l) as { kind: string; t: number; dir: 'in' | 'out'; url: string; payload: unknown };
            if (f.kind !== 'frame') continue;
            now = f.t;
            parser.handle(f);
          } catch {
            /* skip */
          }
        }
        parser.flush();
        const subs = () => msgs.filter((x): x is Extract<HostToMain, { type: 'subscriptions' }> => x.type === 'subscriptions').at(-1)?.events ?? [];
        for (const env of events) {
          const need = eventPermission(env.name);
          if (!m.permissions.includes(need) || !subs().includes(env.name)) continue;
          host.handle({ type: 'event', env, targets: [m.id] });
          delivered++;
          if (delivered % 50 === 0) await new Promise((r) => setTimeout(r, 5)); // let the worker breathe
        }
        info.push(`replayed a recorded match: ${events.length} events, ${delivered} delivered to the mod`);
      } else {
        warnings.push('no recording found — main.js was started but not exercised with game events');
      }
      await new Promise((r) => setTimeout(r, 1500));
      if (delivered > 0 && readStorage() !== storageBefore) errors.push(`guidelines: ${STORAGE_DURING_MATCH}`);
      // Press every button of the mod card once, like a user trying the mod.
      for (const a of m.actions) {
        const before = msgs.length;
        host.handle({ type: 'action', id: m.id, action: a.id });
        await new Promise((r) => setTimeout(r, 300));
        const failed = msgs.slice(before).some((x) => x.type === 'log' && x.level === 'error');
        info.push(`action "${a.label}" ${failed ? 'reported an error' : 'ran'}`);
      }
      for (const method of opts.calls ?? []) {
        const reqId = calls.length + 1;
        host.handle({ type: 'request', id: m.id, reqId, method, params: null });
        await until(() => msgs.some((x) => x.type === 'response' && x.reqId === reqId), 5000);
        const r = msgs.find((x): x is Extract<HostToMain, { type: 'response' }> => x.type === 'response' && x.reqId === reqId);
        calls.push(r ? { method, ok: r.ok, value: r.value, error: r.error } : { method, ok: false, error: 'no answer within 5 s' });
        if (!r?.ok) errors.push(`page method "${method}" failed: ${r?.error ?? 'no answer'}`);
      }
      const after = status();
      if (after?.status === 'error') errors.push(`main.js was stopped: ${after.detail}`);
      host.handle({ type: 'stop', id: m.id, reason: 'check finished' });
      const stopped = await until(() => status()?.status === 'stopped' || status()?.status === 'error', 3000);
      if (!stopped) warnings.push('destroy() did not finish within 3 s (the app would force-stop the mod)');
    }
  } finally {
    await host.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const logs = msgs.filter((x): x is Extract<HostToMain, { type: 'log' }> => x.type === 'log').map((x) => ({ level: x.level, message: x.message }));
  const errLogs = logs.filter((l) => l.level === 'error');
  if (errLogs.length) errors.push(`main.js reported ${errLogs.length} error(s) — first: ${errLogs[0]?.message.split('\n')[0]}`);
  result.runtime = {
    ran: true,
    status: status()?.status ?? 'unknown',
    eventsDelivered: delivered,
    subscriptions: msgs.filter((x): x is Extract<HostToMain, { type: 'subscriptions' }> => x.type === 'subscriptions').at(-1)?.events ?? [],
    logs: logs.slice(-50),
    wledCalls,
    displaySends: msgs.filter((x) => x.type === 'display').length,
    statusText: msgs.filter((x): x is Extract<HostToMain, { type: 'status-text' }> => x.type === 'status-text').at(-1)?.text ?? null,
    calls,
  };
  result.ok = errors.length === 0;
  return result;
}

/**
 * Permissions the code never uses (e.g. left over from the starter template). Users approve every permission, so
 * each one should be needed. Pages can't use ctx, so only main.js and the files it may load count, plus displays for
 * game events.
 */
export function unusedPermissions(m: { permissions: string[]; displays: unknown[] }, files: { rel: string; code: string }[]): string[] {
  const modCode = files.filter((f) => !f.rel.startsWith('pages/')).map((f) => f.code).join('\n');
  const uses: Record<string, () => boolean> = {
    events: () => /\.on\(\s*['"`](?!raw_ws_frame['"`]|board_image['"`])[a-z_*]+['"`]/.test(modCode),
    raw_frames: () => /['"`](raw_ws_frame|\*)['"`]/.test(modCode),
    storage: () => /\.storage\.(get|set|keys)\s*\(/.test(modCode),
    wled: () => /\.wled\.\w+\s*\(/.test(modCode),
    stats: () => /\.stats\.(get|all|advanced|onChange)\s*\(/.test(modCode),
    display: () => m.displays.length > 0,
    camera: () => /['"`]board_image['"`]/.test(modCode),
    network: () => false,
  };
  const out: string[] = [];
  for (const p of m.permissions) {
    const check = uses[p];
    if (!check || check()) continue;
    out.push(
      p === 'network'
        ? 'permission "network" has no API yet: remove it, users would approve it for nothing'
        : p === 'display'
          ? 'permission "display" but no "displays" in the manifest: remove one or add the other'
          : `permission "${p}" looks unused (no ${p === 'events' ? 'ctx.on(...)' : p === 'raw_frames' ? "'raw_ws_frame'" : p === 'camera' ? "'board_image'" : `ctx.${p}`} found): remove it from manifest.json if you don't need it`,
    );
  }
  return out;
}

export function formatReport(r: CheckResult): string {
  const lines = [`Adapt mod check: ${r.modId} — ${r.ok ? 'PASS' : 'FAIL'}`];
  for (const e of r.errors) lines.push(`  ✖ ${e}`);
  for (const w of r.warnings) lines.push(`  ! ${w}`);
  for (const i of r.info) lines.push(`  ✓ ${i}`);
  if (r.runtime) {
    const rt = r.runtime;
    lines.push(`  · subscribed to: ${rt.subscriptions.join(', ') || 'nothing'} · WLED calls: ${rt.wledCalls} · display sends: ${rt.displaySends}${rt.statusText ? ` · status: "${rt.statusText}"` : ''}`);
    for (const c of rt.calls) lines.push(`  · ${c.method}() → ${c.ok ? JSON.stringify(c.value).slice(0, 200) : `error: ${c.error}`}`);
    const shown = rt.logs.slice(-10);
    if (shown.length) lines.push('  · last log lines:', ...shown.map((l) => `      [${l.level}] ${l.message.split('\n')[0]}`));
  }
  return lines.join('\n');
}
