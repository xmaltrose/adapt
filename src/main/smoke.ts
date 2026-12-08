// `npm run smoke`: launches hidden with a throwaway profile, loads Autodarts, checks the Phase 1 plumbing,
// prints a JSON report and exits 0 (pass) / 1 (fail). Needs network access; no login required.

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { BrowserWindow } from 'electron';
import type { AppController } from './app-controller';

/** Installs two test mods (one healthy, one that hangs) into the throwaway smoke profile, pre-approved. */
export function prepareSmokeMods(userData: string): void {
  const mods: Record<string, { manifest: object; main: string }> = {
    // Logs from the first dart: the smoke test's simulated Autodarts update pauses mods during the replay, so only a
    // few darts arrive after they are turned back on.
    'smoke-counter': {
      manifest: { id: 'smoke-counter', name: 'Smoke counter', version: '1.0.0', sdkVersion: 1, permissions: ['events', 'storage'] },
      main: `let n = 0; module.exports = { init(ctx) { ctx.on('throw', (t) => { n++; ctx.storage.set('n', n); if (n === 1 || n % 10 === 0) ctx.log.info('throws: ' + n); }); } };`,
    },
    // Approved for fewer permissions than it asks for (like a mod update that adds some): must stay off.
    'smoke-newperm': {
      manifest: { id: 'smoke-newperm', name: 'Smoke new permission', version: '1.0.0', sdkVersion: 1, permissions: ['events', 'storage'] },
      main: `module.exports = { init() {} };`,
    },
    'smoke-hang': {
      manifest: { id: 'smoke-hang', name: 'Smoke hang', version: '1.0.0', sdkVersion: 1, permissions: ['events'] },
      main: `module.exports = { init(ctx) { ctx.on('turn_complete', () => { for (;;) {} }); } };`,
    },
  };
  const mods_cfg: Record<string, object> = {
    'stream-scoreboard': { enabled: true, approvedHashes: [], approvedPermissions: ['events', 'display', 'storage'], settings: {} },
  };
  for (const [id, m] of Object.entries(mods)) {
    const dir = path.join(userData, 'mods', id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m.manifest));
    fs.writeFileSync(path.join(dir, 'main.js'), m.main);
    const perms = (m.manifest as { permissions: string[] }).permissions;
    mods_cfg[id] = { enabled: true, approvedHashes: [], approvedPermissions: id === 'smoke-newperm' ? ['events'] : perms, settings: {} };
  }
  // Optional: point the WLED mod at a real device for read-only page screenshots (no effects configured → nothing is sent).
  const wled = process.env.ADAPT_SMOKE_WLED;
  if (wled) {
    mods_cfg['wled-controller'] = { enabled: true, approvedHashes: [], approvedPermissions: ['events', 'wled', 'storage'], settings: {} };
    fs.mkdirSync(path.join(userData, 'mod-storage'), { recursive: true });
    fs.writeFileSync(path.join(userData, 'mod-storage', 'wled-controller.json'), JSON.stringify({ config: { devices: [wled], effects: {} } }));
  }
  // Own display port, so the smoke test can run while a normal Adapt instance holds the default one.
  const port = 42000 + Math.floor(Math.random() * 2000);
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({ mods: mods_cfg, display: { port, lan: false, token: '', windows: {} } }));
}
import type { Logger } from './logger';

const TIMEOUT_MS = 30_000;

function waitFor(pred: () => boolean, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const start = Date.now();
    const tick = () => {
      if (pred()) return resolve(true);
      if (Date.now() - start > timeoutMs) return resolve(false);
      setTimeout(tick, 250);
    };
    tick();
  });
}

export async function runSmokeTest(c: AppController, log: Logger): Promise<number> {
  const checks: Record<string, boolean | string> = {};

  checks.cdpAttached = await waitFor(() => c.sniffer.status.status === 'attached', 10_000);
  const decided = await waitFor(() => !['none', 'pending'].includes(c.guard.view.verdict), TIMEOUT_MS);
  const fv = c.guard.view;
  checks.versionVerdict = decided ? fv.verdict : 'timeout';
  checks.frontendHash = fv.currentHash ?? 'none';
  checks.hashSource = fv.source ?? 'none';
  checks.hashDetected = fv.currentHash !== null;

  const uiApi = (await c.window.uiView.webContents.executeJavaScript('typeof window.adapt === "object" && typeof window.adapt.getState === "function"')) as boolean;
  checks.uiPreloadApi = uiApi;
  const uiRendered = (await c.window.uiView.webContents.executeJavaScript('document.body.dataset.ready === "1"')) as boolean;
  checks.uiRendered = uiRendered;

  // Give the page a moment to open its WebSockets (anonymous visitors may not open any).
  await waitFor(() => c.sniffer.listSockets().length > 0, 8_000);
  checks.socketsSeen = String(c.sniffer.listSockets().length);

  c.guard.simulateUpdate();
  await new Promise((r) => setTimeout(r, 300));
  const state = c.buildState();
  checks.simulateShowsBanner = state.banner?.simulated === true && state.layout.bannerVisible;
  c.guard.reenableAll();
  await new Promise((r) => setTimeout(r, 300));
  checks.reenableHidesBanner = c.buildState().banner === null;

  // Optional: with --replay, check the parser produced game events end-to-end.
  if (process.argv.some((a) => a.startsWith('--replay='))) {
    await waitFor(() => c.hub.recentEvents().some((e) => e.name === 'match_event' && (e.data as { type: string }).type === 'match_won'), 60_000);
    const names = c.hub.recentEvents().map((e) => e.name);
    checks.replayThrows = String(names.filter((n) => n === 'throw').length);
    checks.replayParsed = names.includes('throw') && names.includes('turn_complete') && c.hub.matchState !== null;
    checks.replayParserHealthy = !c.parser.getHealth().degraded;
    await waitFor(() => c.mods.views().find((m) => m.id === 'smoke-hang')?.status === 'error', 15_000);
    const views = c.mods.views();
    const counter = views.find((m) => m.id === 'smoke-counter');
    const hang = views.find((m) => m.id === 'smoke-hang');
    checks.modCounterActive = counter?.status === 'active';
    checks.modCounterGotEvents = c.mods.recentLogs().some((l) => l.modId === 'smoke-counter' && l.message.startsWith('throws:'));
    checks.modHangStopped = hang?.status === 'error' && /responding/.test(hang.statusDetail ?? '');
    const np = views.find((m) => m.id === 'smoke-newperm');
    checks.newPermissionNeedsApproval = np?.status === 'disabled' && np.enabled === false && /asks to/.test(np.statusDetail ?? '') && !c.mods.isRunning('smoke-newperm');
    // Launched with a .adaptmod file (what a double-click does): it must get installed.
    if (process.argv.some((a) => /\.adaptmod$/i.test(a))) {
      await waitFor(() => c.mods.isRunning('my-mod'), 10_000);
      checks.installFromLaunchFile = c.mods.isRunning('my-mod');
    }
    // Install a mod from a .zip through the same IPC path drag & drop uses, update it, export it, remove it.
    {
      const os = await import('node:os');
      const { exportModZip } = await import('./mods/install');
      const work = fs.mkdtempSync(path.join(os.tmpdir(), 'adapt-smoke-install-'));
      const tpl = path.join(process.cwd(), 'templates', 'my-mod');
      if (fs.existsSync(tpl)) {
        const zipFile = path.join(work, 'my-mod-0.1.0.zip');
        exportModZip(tpl, zipFile);
        const r1 = (await c.window.uiView.webContents.executeJavaScript(`window.adapt.installModPath(${JSON.stringify(zipFile)})`)) as { ok: boolean };
        await waitFor(() => c.mods.isRunning('my-mod'), 8000);
        checks.installFromZip = r1.ok && c.mods.isRunning('my-mod');
        // update: bump the version in a copy and install again
        const v2 = path.join(work, 'v2');
        fs.cpSync(tpl, v2, { recursive: true });
        const man = JSON.parse(fs.readFileSync(path.join(v2, 'manifest.json'), 'utf8')) as { version: string };
        man.version = '0.2.0';
        fs.writeFileSync(path.join(v2, 'manifest.json'), JSON.stringify(man));
        const v2zip = path.join(work, 'my-mod-0.2.0.zip');
        exportModZip(v2, v2zip);
        const r2 = (await c.window.uiView.webContents.executeJavaScript(`window.adapt.installModPath(${JSON.stringify(v2zip)})`)) as { ok: boolean; message: string };
        await waitFor(() => c.mods.isRunning('my-mod') && c.mods.views().find((m) => m.id === 'my-mod')?.version === '0.2.0', 8000);
        checks.updateFromZip = r2.ok && /Updated to 0\.2\.0/.test(r2.message) && c.mods.isRunning('my-mod');
        const out = path.join(work, 'exported.zip');
        checks.exportMod = c.mods.exportTo('my-mod', out).ok && fs.statSync(out).size > 0;
        // Backup with settings, mod data and mod files; later restored by dropping the file (same path as drag & drop).
        const { app } = await import('electron');
        const storage = path.join(app.getPath('userData'), 'mod-storage', 'my-mod.json');
        fs.mkdirSync(path.dirname(storage), { recursive: true });
        fs.writeFileSync(storage, JSON.stringify({ smoke: 42 }));
        const corner = c.buildState().layout.pillCorner;
        const backupFile = path.join(work, 'smoke.adaptbackup');
        checks.backupSave = c.saveBackup(backupFile, { settings: true, modSetup: true, modFiles: true }).ok && fs.statSync(backupFile).size > 0;
        const rm = await c.mods.uninstall('my-mod', (d) => fs.promises.rm(d, { recursive: true, force: true }));
        const removedAt = Date.now();
        await new Promise((r) => setTimeout(r, 500));
        checks.uninstallMod = rm.ok && !c.mods.views().some((m) => m.id === 'my-mod') && !c.mods.recentLogs().some((l) => l.modId === 'my-mod' && l.message === 'started' && l.t >= removedAt - 50);
        if (checks.backupSave) {
          fs.rmSync(storage, { force: true });
          const other = corner === 'top-left' ? 'bottom-right' : 'top-left';
          await c.window.uiView.webContents.executeJavaScript(`window.adapt.setPillCorner(${JSON.stringify(other)})`);
          const r4 = (await c.window.uiView.webContents.executeJavaScript(`window.adapt.installModPath(${JSON.stringify(backupFile)})`)) as { ok: boolean; message: string };
          await waitFor(() => c.mods.isRunning('my-mod'), 8000);
          let data: unknown = null;
          try {
            data = JSON.parse(fs.readFileSync(storage, 'utf8'));
          } catch {
            /* missing */
          }
          checks.backupRestore =
            r4.ok &&
            c.mods.isRunning('my-mod') &&
            c.mods.views().find((m) => m.id === 'my-mod')?.version === '0.2.0' &&
            (data as { smoke?: number } | null)?.smoke === 42 &&
            c.buildState().layout.pillCorner === corner;
          if (!checks.backupRestore) log.warn('backup restore check failed', { r4, data, corner: c.buildState().layout.pillCorner, running: c.mods.isRunning('my-mod') });
          await c.mods.uninstall('my-mod', (d) => fs.promises.rm(d, { recursive: true, force: true }));
        }
        const bad = path.join(work, 'not-a-mod.zip');
        fs.writeFileSync(bad, 'nope');
        const r3 = (await c.window.uiView.webContents.executeJavaScript(`window.adapt.installModPath(${JSON.stringify(bad)})`)) as { ok: boolean; message: string };
        checks.rejectsBadZip = !r3.ok && /valid zip/.test(r3.message);
      }
      fs.rmSync(work, { recursive: true, force: true });
    }
    checks.uiStillResponsive = (await c.window.uiView.webContents.executeJavaScript('1 + 1')) === 2;
    // The "Mods · N active" pill must count display-only mods (stream-scoreboard) too.
    checks.activeCountIncludesDisplayOnly =
      c.mods.views().find((m) => m.id === 'stream-scoreboard')?.status === 'active' && c.buildState().mods.active === c.mods.views().filter((m) => m.status === 'active').length && c.buildState().mods.active >= 2;

    // Displays: server up, page served, feed delivers the replayed match state.
    await waitFor(() => c.displayServer.status.running, 5000);
    checks.displayServer = c.displayServer.status.running;
    const port = c.displayServer.status.port;
    const page = await new Promise<number>((resolve) =>
      http.get({ host: '127.0.0.1', port, path: '/display/stream-scoreboard/scoreboard.html' }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      }).on('error', () => resolve(0)),
    );
    checks.displayPage = page === 200;
    checks.displayFeed = await new Promise<boolean>((resolve) => {
      const req = http.get({ host: '127.0.0.1', port, path: '/display/stream-scoreboard/feed' }, (res) => {
        let buf = '';
        res.on('data', (b: Buffer) => {
          buf += b.toString();
          if (buf.includes('"name":"match_state"')) {
            req.destroy();
            resolve(true);
          }
        });
      });
      req.on('error', () => resolve(false));
      setTimeout(() => {
        req.destroy();
        resolve(false);
      }, 4000);
    });
  }

  // Optional visual check: ADAPT_SMOKE_SCREENSHOTS=<dir> saves the pill, banner and drawer states.
  const shotDir = process.env.ADAPT_SMOKE_SCREENSHOTS;
  if (shotDir) {
    const fs = await import('node:fs');
    const path = await import('node:path');
    fs.mkdirSync(shotDir, { recursive: true });
    const snap = async (name: string) => {
      await new Promise((r) => setTimeout(r, 600));
      const img = await c.window.uiView.webContents.capturePage();
      fs.writeFileSync(path.join(shotDir, `${name}.png`), img.toPNG());
    };
    await snap('pill');
    c.guard.simulateUpdate();
    await snap('banner');
    c.window.setLayout({ drawerOpen: true });
    c.buildState();
    const ui = (code: string) => c.window.uiView.webContents.executeJavaScript(code);
    const tab = (name: string) => ui(`document.querySelector('[data-tab="${name}"]').click()`);
    await ui('window.adapt.setDrawer(true)');
    await tab('home');
    await snap('drawer-home-paused');
    c.guard.reenableAll();
    await new Promise((r) => setTimeout(r, 400));
    await snap('drawer-home');
    await tab('mods');
    await snap('drawer-mods');
    await ui(`document.body.classList.add('dragging')`);
    await snap('drawer-mods-dragging');
    await ui(`document.body.classList.remove('dragging'); document.getElementById('dropzone').classList.add('busy')`);
    await snap('drawer-mods-installing');
    await ui(`document.getElementById('dropzone').classList.remove('busy')`);
    await ui(`(() => { const d = document.querySelector('.mod-card details[data-mod="wled-controller"]'); if (d) { d.open = true; d.closest('.mod-card').scrollIntoView(); } })()`);
    await snap('drawer-mods-wled');
    await tab('displays');
    await snap('drawer-displays');
    await tab('settings');
    await snap('drawer-settings');
    await ui('window.adapt.setDevTools(true)');
    await new Promise((r) => setTimeout(r, 300));
    await tab('dev');
    await snap('drawer-live');
    await ui(`document.querySelector('.seg [data-view="raw"]').click()`);
    await snap('drawer-raw');
    await ui(`document.querySelector('.seg [data-view="events"]').click(); document.querySelector('[data-devtab="console"]').click()`);
    await snap('drawer-console');
    await ui(`document.querySelector('[data-devtab="diag"]').click()`);
    await snap('drawer-diag');
    await ui('window.adapt.openUiKit()');
    await new Promise((r) => setTimeout(r, 1800));
    const kitWin = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('/adapt/ui-kit.html'));
    if (kitWin) {
      fs.writeFileSync(path.join(shotDir, 'ui-kit.png'), (await kitWin.webContents.capturePage()).toPNG());
      // The dartboard (/adapt/board.js) loads through the local server, under its Content Security Policy.
      checks.dartboard = (await kitWin.webContents.executeJavaScript(`!!window.AdaptBoard && document.querySelectorAll('.adapt-board .ab-dart').length === 3`)) as boolean;
      await kitWin.webContents.executeJavaScript(`document.querySelector('.adapt-board')?.scrollIntoView({ block: 'center' })`);
      await new Promise((r) => setTimeout(r, 300));
      fs.writeFileSync(path.join(shotDir, 'ui-kit-board.png'), (await kitWin.webContents.capturePage()).toPNG());
      kitWin.close();
    }
    await ui(`document.querySelector('[data-devtab="live"]').click(); window.adapt.setDevTools(false)`);
    await tab('home');
    await ui('window.adapt.setDrawer(false)');
    c.guard.reenableAll();
    const ov = c.mods.info('stream-scoreboard')?.displays[0];
    if (ov) {
      await new Promise((r) => setTimeout(r, 500));
      c.displayWindows.open('stream-scoreboard', 'Stream Scoreboard', ov);
      await new Promise((r) => setTimeout(r, 2000));
      const w = BrowserWindow.getAllWindows().find((x) => x.getTitle().includes('Scoreboard'));
      if (w) fs.writeFileSync(path.join(shotDir, 'display-window.png'), (await w.webContents.capturePage()).toPNG());
      c.displayWindows.closeAll();
    }
    // Scoreboard configuration page: switch theme + add an event bar like a user would, then check the display.
    const sbPage = c.mods.info('stream-scoreboard')?.pages[0];
    const sbDisplay = c.mods.info('stream-scoreboard')?.displays[0];
    if (sbPage && sbDisplay) {
      await waitFor(() => c.mods.isRunning('stream-scoreboard'), 8000);
      // Mod pages open inside the main window, above Autodarts.
      checks.modPageInWindow =
        (await c.openModPage('stream-scoreboard', sbPage.id)).ok &&
        c.window.pageWebContents !== null &&
        !BrowserWindow.getAllWindows().some((x) => !x.isDestroyed() && x.webContents.getURL().includes('/mod/'));
      await new Promise((r) => setTimeout(r, 2500));
      const pw = c.window.pageWebContents;
      if (pw?.getURL().includes('/mod/stream-scoreboard/')) {
        const js = (code: string) => pw.executeJavaScript(code);
        fs.writeFileSync(path.join(shotDir, 'scoreboard-page.png'), (await pw.capturePage()).toPNG());
        await js(`[...document.querySelectorAll('.theme')].find(b => b.textContent.includes('Broadcast')).click()`);
        await js(`(() => {
          const byText = (t) => [...document.querySelectorAll('.a-check')].find(l => l.textContent.includes(t)).querySelector('input');
          const ev = byText('Show an event bar'); ev.click();
          const inputs = [...document.querySelectorAll('.group')].find(g => g.textContent.startsWith('Event bar')).querySelectorAll('input[type=text]');
          inputs[0].value = 'Friday Night Darts · Leg practice'; inputs[0].dispatchEvent(new Event('input'));
          inputs[1].value = 'Live from the garage'; inputs[1].dispatchEvent(new Event('input'));
          [...document.querySelectorAll('.a-seg button')].find(b => b.textContent === 'Side bar').click();
          byText('Darts thrown').click();
          [...document.querySelectorAll('.a-seg button')].find(b => b.textContent === 'Custom').click();
          [...document.querySelectorAll('.a-seg button')].find(b => b.textContent === 'Centre').click();
          const evGroup = [...document.querySelectorAll('.group')].find(g => g.textContent.startsWith('Event bar'));
          const bg = evGroup.querySelector('.when input[type=color]'); bg.value = '#1c2533'; bg.dispatchEvent(new Event('input'));
          const sizes = [...document.querySelectorAll('.group')].find(g => g.textContent.startsWith('Text sizes')).querySelector('input[type=range]');
          sizes.value = '28'; sizes.dispatchEvent(new Event('input'));
        })()`);
        await new Promise((r) => setTimeout(r, 1200));
        fs.writeFileSync(path.join(shotDir, 'scoreboard-page-broadcast.png'), (await pw.capturePage()).toPNG());
        await js(`[...document.querySelectorAll('.group')].find(g => g.textContent.startsWith('Event bar')).scrollIntoView()`);
        await new Promise((r) => setTimeout(r, 300));
        fs.writeFileSync(path.join(shotDir, 'scoreboard-page-eventbar.png'), (await pw.capturePage()).toPNG());
        await js(`[...document.querySelectorAll('.group')].find(g => g.textContent.startsWith('Names')).scrollIntoView()`);
        await new Promise((r) => setTimeout(r, 300));
        fs.writeFileSync(path.join(shotDir, 'scoreboard-page-names.png'), (await pw.capturePage()).toPNG());
        c.closeModPage();
      }
      c.displayWindows.open('stream-scoreboard', 'Stream Scoreboard', sbDisplay);
      await new Promise((r) => setTimeout(r, 2000));
      const ow = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('/display/stream-scoreboard/'));
      if (ow) fs.writeFileSync(path.join(shotDir, 'display-window-styled.png'), (await ow.webContents.capturePage()).toPNG());
      c.displayWindows.closeAll();
    }
    const page = c.mods.info('wled-controller')?.pages[0];
    if (page && process.env.ADAPT_SMOKE_WLED) {
      await waitFor(() => c.mods.isRunning('wled-controller'), 8000);
      await c.openModPage('wled-controller', page.id);
      await new Promise((r) => setTimeout(r, 2500));
      const w = c.window.pageWebContents;
      if (w) {
        const shot = async (name: string) => fs.writeFileSync(path.join(shotDir, `${name}.png`), (await w.capturePage()).toPNG());
        await shot('wled-page');
        // Open the editor straight away, while the device lists may still be loading.
        await w.executeJavaScript(`[...document.querySelectorAll('.effect-row')].find(r => r.textContent.includes('Any dart'))?.querySelector('button')?.click()`);
        await new Promise((r) => setTimeout(r, 250));
        await shot('wled-editor-early');
        await w.executeJavaScript(`document.querySelector('.tabs [data-tab="effect"]')?.click()`);
        await new Promise((r) => setTimeout(r, 150));
        await shot('wled-editor-early-fx');
        await w.executeJavaScript(`document.getElementById('ed-cancel')?.click()`);
        const js = (code: string) =>
          w.executeJavaScript(`(() => { try { ${code}; return null; } catch (e) { return String((e && e.stack) || e); } })()`).then((err: unknown) => {
            if (err) log.warn('smoke page step failed:', code.slice(0, 80), String(err));
          });
        await js(`document.getElementById('h-idle').scrollIntoView(); document.getElementById('add-player').click();`);
        await new Promise((r) => setTimeout(r, 600));
        await shot('wled-idle');
        await js(`[...document.querySelectorAll('.effect-row')].find(r => r.textContent.includes('180')).querySelector('button').click()`);
        await new Promise((r) => setTimeout(r, 1500));
        await shot('wled-editor-preset');
        // If the device didn't answer, the list shows an error with "Try again" — show the loading state after a retry.
        await js(`document.querySelector('#preset-list .list-error button')?.click()`);
        await new Promise((r) => setTimeout(r, 300));
        await shot('wled-editor-retry');
        await js(`document.querySelector('.tabs [data-tab="effect"]').click(); const s = document.getElementById('fx-search'); s.value = 'rain'; s.dispatchEvent(new Event('input'));`);
        // The effect list is fetched from the device — wait for it instead of a fixed delay.
        for (let i = 0; i < 50; i++) {
          if ((await w.executeJavaScript(`[...document.querySelectorAll('#fx-list button')].some(b => b.textContent.includes('Rainbow'))`)) === true) break;
          await new Promise((r) => setTimeout(r, 100));
        }
        await js(`[...document.querySelectorAll('#fx-list button')].find(b => b.textContent.includes('Rainbow')).click()`);
        await new Promise((r) => setTimeout(r, 400));
        await shot('wled-editor-effect');
        await js(`document.querySelector('.tabs [data-tab="color"]').click()`);
        await new Promise((r) => setTimeout(r, 300));
        await shot('wled-editor-color');
        c.closeModPage();
      }
    }
  }

  const required = ['cdpAttached', 'hashDetected', 'uiPreloadApi', 'uiRendered', 'simulateShowsBanner', 'reenableHidesBanner'];
  if ('replayParsed' in checks) required.push('replayParsed', 'replayParserHealthy', 'modCounterActive', 'modCounterGotEvents', 'modHangStopped', 'uiStillResponsive', 'activeCountIncludesDisplayOnly', ...('installFromLaunchFile' in checks ? ['installFromLaunchFile'] : []), ...('modPageInWindow' in checks ? ['modPageInWindow'] : []), ...('dartboard' in checks ? ['dartboard'] : []), 'installFromZip', 'updateFromZip', 'exportMod', 'backupSave', 'backupRestore', 'uninstallMod', 'rejectsBadZip', 'newPermissionNeedsApproval', 'displayServer', 'displayPage', 'displayFeed');
  const pass = required.every((k) => checks[k] === true);
  const report = { pass, checks, navLog: state.navLog.map((n) => `${n.action} ${n.kind} ${n.url} (${n.reason})`) };
  process.stdout.write(`\nSMOKE ${JSON.stringify(report, null, 2)}\n`);
  log.info('smoke test', pass ? 'PASSED' : 'FAILED');
  return pass ? 0 : 1;
}
