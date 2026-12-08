// Entry point: flags, single-instance lock, bootstrap, and the --smoke-test runner.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, Menu } from 'electron';
import { AppController } from './app-controller';
import { ConfigStore } from './config';
import { createLogger } from './logger';
import { prepareSmokeMods, runSmokeTest } from './smoke';
import { runApiInspection } from './inspect-api';
import { AUTODARTS_START_URL } from './autodarts/constants';
import { openedFilesFromArgv } from './mods/install';
import { findAutodartsLink } from './autodarts/links';
import { keyringLaunch, PASSWORD_STORE_SWITCH } from './keyring';

/** `adapt https://play.autodarts.com/lobby/…`: a shared link to open (a desktop shortcut, a script, "Open with"). */
const linkFromArgv = (args: readonly string[]): string | null => {
  for (const a of args) {
    if (a.startsWith('-')) continue;
    const link = findAutodartsLink(a);
    if (link) return link;
  }
  return null;
};

const argv = process.argv.slice(1);
const flag = (name: string) => argv.includes(`--${name}`);
/** `--name=value` or `--name value`. */
const option = (name: string): string | undefined => {
  const eq = argv.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const i = argv.indexOf(`--${name}`);
  const next = i >= 0 ? argv[i + 1] : undefined;
  return next && !next.startsWith('--') ? next : undefined;
};

// `--check-mod <folder>`: validate and dry-run a mod, print a report, exit (no windows, no profile changes).
if (option('check-mod') !== undefined || flag('check-mod')) {
  const target = option('check-mod');
  app.disableHardwareAcceleration();
  app.setPath('userData', path.join(os.tmpdir(), `adapt-check-${process.pid}`));
  void app.whenReady().then(async () => {
    if (!target) {
      process.stdout.write('usage: adapt --check-mod <mod folder> [--check-recording <file.jsonl>] [--check-call method1,method2] [--json]\n');
      app.exit(2);
      return;
    }
    const { checkMod, formatReport } = await import('./mods/check-mod');
    const sample = app.isPackaged ? path.join(process.resourcesPath, 'samples', 'session-x01.jsonl') : path.join(app.getAppPath(), 'test', 'fixtures', 'session-x01.jsonl');
    const result = await checkMod(path.resolve(target), {
      workerScript: path.join(__dirname, 'mod-worker.js'),
      recording: option('check-recording') ? path.resolve(option('check-recording') as string) : sample,
      calls: (option('check-call') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
    });
    process.stdout.write(`${flag('json') ? JSON.stringify(result, null, 2) : formatReport(result)}\n`);
    try {
      fs.rmSync(app.getPath('userData'), { recursive: true, force: true });
    } catch {
      /* best effort */
    }
    app.exit(result.ok ? 0 : 1);
  });
}
const dev = flag('dev') || !app.isPackaged;
const smoke = flag('smoke-test');
const inspect = flag('inspect-api');
/** `--inspect-url=/stats` (or a full play.autodarts.com URL): the page `--inspect-api` opens. Nothing else is allowed. */
function inspectUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw, AUTODARTS_START_URL);
    return u.protocol === 'https:' && u.hostname === 'play.autodarts.com' ? u.toString() : null;
  } catch {
    return null;
  }
}

if (smoke) {
  // Isolated profile so smoke runs never touch the user's real session or config.
  app.setPath('userData', path.join(os.tmpdir(), `adapt-smoke-${process.pid}`));
}

const userData = app.getPath('userData');
// Linux: Settings → Account → "Don't ask for the keyring". Chromium reads this only before it is ready.
const keyring = keyringLaunch({ platform: process.platform, argv, configFile: path.join(userData, 'config.json') });
if (keyring.skipped) app.commandLine.appendSwitch(PASSWORD_STORE_SWITCH, 'basic');
const log = createLogger({ file: path.join(userData, 'logs', 'app.log'), level: dev ? 'debug' : 'info', echo: dev || smoke });

process.on('uncaughtException', (err) => log.error('uncaughtException', err));
process.on('unhandledRejection', (err) => log.error('unhandledRejection', err));

const checking = option('check-mod') !== undefined || flag('check-mod');
if (checking) {
  // handled above
} else if (!smoke && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let controller: AppController | null = null;
  let ready = false;

  // Mod files opened from the OS (double-click on .adaptmod). Queued until the app is up.
  const pendingModFiles: string[] = openedFilesFromArgv(process.argv.slice(1));
  let pendingLink: string | null = smoke || inspect ? null : linkFromArgv(process.argv.slice(1));
  const flushLink = () => {
    if (!controller || !ready || !pendingLink) return;
    const link = pendingLink;
    pendingLink = null;
    void controller.openLink(link, 'command line');
  };
  const flushModFiles = () => {
    if (!controller || !ready) return;
    // One at a time: each may show a dialog.
    const files = pendingModFiles.splice(0);
    void (async () => {
      for (const file of files) await controller?.openFile(file);
    })();
  };
  // macOS delivers files via open-file (possibly before ready).
  app.on('open-file', (event, file) => {
    event.preventDefault();
    if (/\.(adaptmod|adaptbackup)$/i.test(file)) pendingModFiles.push(file);
    flushModFiles();
  });

  app.on('second-instance', (_event, argv, workingDirectory) => {
    const win = controller?.window.win;
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    pendingModFiles.push(...openedFilesFromArgv(argv.slice(1), workingDirectory));
    flushModFiles();
    pendingLink = linkFromArgv(argv.slice(1)) ?? pendingLink;
    flushLink();
  });

  // The self-test closes its window itself and then exits with its own code.
  let smokeExiting = false;
  app.on('window-all-closed', () => {
    // --inspect-api: closing the window ends the inspection, which prints its results and exits itself.
    if (!smokeExiting && !inspect) app.quit();
  });
  app.on('before-quit', () => controller?.shutdown());

  app
    .whenReady()
    .then(async () => {
      if (process.platform === 'darwin') {
        // macOS needs an Edit menu for copy/paste shortcuts to work.
        Menu.setApplicationMenu(Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]));
      } else {
        Menu.setApplicationMenu(null);
      }
      if (smoke && option('replay')) prepareSmokeMods(userData);
      const config = new ConfigStore(path.join(userData, 'config.json'));
      if (config.recoveredFrom) log.warn('config.json was unreadable; started with defaults. Backup:', config.recoveredFrom);
      log.info(`starting Adapt ${app.getVersion()} (electron ${process.versions.electron}, ${process.platform}-${process.arch})${smoke ? ' [smoke-test]' : ''}`);
      if (keyring.commandLine !== null) log.info(`sign-in storage: --password-store=${keyring.commandLine} from the command line`);
      else if (keyring.skipped) log.info('sign-in storage: without the system keyring (--password-store=basic, set in Settings)');

      controller = new AppController(config, log, {
        dev,
        show: (!smoke && !inspect) || (inspect && flag('show')) || Boolean(process.env.ADAPT_SMOKE_SCREENSHOTS),
        simulateFrontendUpdate: flag('simulate-frontend-update'),
        safeMode: flag('safe-mode'),
        keyring,
        // This launch only: --windowed is the way back if a start setting ever gets in the way.
        ...(flag('windowed') ? { startMode: 'window' as const } : flag('kiosk') ? { startMode: 'kiosk' as const } : flag('fullscreen') ? { startMode: 'fullscreen' as const } : {}),
        ...(smoke ? { autoInstallChoice: 'enable' as const } : {}),
        ...(inspect && inspectUrl(option('inspect-url')) ? { startUrl: inspectUrl(option('inspect-url')) as string } : {}),
        ...(option('replay') ? { replay: { file: path.resolve(option('replay') as string), speed: Number(option('replay-speed') ?? 1) || 1 } } : {}),
      });
      await controller.start();
      ready = true;
      // --record: record from the start, once the page has opened its sockets (developer testing).
      if (flag('record') && !smoke && !inspect) setTimeout(() => controller?.recordFromStart(), 5000);
      // Give the menu a moment to load before showing the install prompt for an opened file.
      setTimeout(flushModFiles, 1500);
      setTimeout(flushLink, 1500);
      if (inspect) {
        await runApiInspection(controller, log, Math.min(600, Math.max(5, Number(option('inspect-seconds')) || 25)), flag('inspect-types'), option('inspect-depth') ? Math.min(5, Math.max(1, Number(option('inspect-depth')) || 2)) : undefined);
        controller.shutdown();
        app.exit(0);
        return;
      }
      if (smoke) {
        const code = await runSmokeTest(controller, log);
        smokeExiting = true;
        controller.shutdown();
        controller.window.win.destroy();
        setTimeout(() => {
          try {
            fs.rmSync(userData, { recursive: true, force: true });
          } catch {
            /* best effort */
          }
          app.exit(code);
        }, 500);
      }
    })
    .catch((err: unknown) => {
      log.error('startup failed', err);
      app.exit(1);
    });
}
