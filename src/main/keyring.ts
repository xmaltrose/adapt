// Linux only: where Chromium keeps the key that encrypts the Autodarts sign-in (cookies) on disk.
//
// By default it is the system keyring (GNOME Keyring, KWallet). If you log in without a password, nothing unlocks the
// keyring at login, so the keyring asks for its password when Adapt starts. Settings → Account → "Don't ask for the
// keyring" starts Chromium with --password-store=basic instead: no prompt, but the sign-in is then encrypted with a
// key built into Chromium, so anyone who can read Adapt's data folder can use it. Off by default.
//
// Chromium reads the switch only at startup, so it is decided here before Electron is ready, and changing the
// setting needs a restart. Windows (DPAPI) and macOS (Keychain) unlock with the user's login; Chromium ignores the
// switch there. No Electron imports: testable.

import fs from 'node:fs';
import { sanitizeConfig } from './config';

export const PASSWORD_STORE_SWITCH = 'password-store';

export interface KeyringLaunch {
  /** Whether the setting exists on this system (Linux). */
  supported: boolean;
  /** --password-store=basic was added for this launch, because of the setting. */
  skipped: boolean;
  /** --password-store=<value> given on the command line: it wins, and the setting cannot change it. */
  commandLine: string | null;
}

/** The value of `--password-store=x` or `--password-store x`, if given. */
export function passwordStoreFromArgv(argv: readonly string[]): string | null {
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a.startsWith(`--${PASSWORD_STORE_SWITCH}=`)) return a.slice(PASSWORD_STORE_SWITCH.length + 3);
    if (a === `--${PASSWORD_STORE_SWITCH}`) {
      const next = argv[i + 1];
      return next && !next.startsWith('-') ? next : '';
    }
  }
  return null;
}

/** The saved setting, read straight from config.json (before the config store exists). Unreadable means off. */
export function readSkipKeyring(configFile: string): boolean {
  try {
    return sanitizeConfig(JSON.parse(fs.readFileSync(configFile, 'utf8')) as unknown).config.signIn.skipKeyring;
  } catch {
    return false;
  }
}

/** What this launch does; the caller appends `--password-store=basic` when `skipped`. */
export function keyringLaunch(p: { platform: NodeJS.Platform; argv: readonly string[]; configFile: string }): KeyringLaunch {
  if (p.platform !== 'linux') return { supported: false, skipped: false, commandLine: null };
  const commandLine = passwordStoreFromArgv(p.argv);
  if (commandLine !== null) return { supported: true, skipped: false, commandLine };
  return { supported: true, skipped: readSkipKeyring(p.configFile), commandLine: null };
}

export interface KeyringView {
  supported: boolean;
  /** The saved setting. */
  skip: boolean;
  /** Set on the command line, so the switch is disabled. */
  commandLine: string | null;
  /** The setting differs from how Adapt is running: it applies after a restart. */
  restartNeeded: boolean;
}

export function keyringView(launch: KeyringLaunch, skip: boolean): KeyringView {
  return {
    supported: launch.supported,
    skip,
    commandLine: launch.commandLine,
    restartNeeded: launch.supported && launch.commandLine === null && skip !== launch.skipped,
  };
}
