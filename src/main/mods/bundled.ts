// Bundled mods ship inside the app (resources/mods) and are copied to {userData}/mods:
// - installed on first launch when absent (disabled until the user enables them)
// - updated with the app only if the user hasn't modified the installed copy (content hash check)

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ConfigStore } from '../config';
import type { Logger } from '../logger';

function listFiles(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...listFiles(full, base));
    else if (e.isFile()) out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out.sort();
}

/** Stable hash over relative paths + contents. */
export function hashDir(dir: string): string {
  const h = crypto.createHash('sha256');
  for (const rel of listFiles(dir)) {
    h.update(rel);
    h.update('\0');
    h.update(fs.readFileSync(path.join(dir, rel)));
    h.update('\0');
  }
  return h.digest('hex').slice(0, 32);
}

export function bundledIds(sourceDir: string): Set<string> {
  try {
    return new Set(
      fs
        .readdirSync(sourceDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
        .map((e) => e.name),
    );
  } catch {
    return new Set();
  }
}

/**
 * Places MODMAKER.md into the mods folder as AGENTS.md — where coding agents look first. Only (re)writes files
 * that Adapt itself created (marker comment), never one the user wrote.
 */
export function installAgentGuide(sourceFile: string, modsDir: string, log: Logger): void {
  try {
    const src = fs.readFileSync(sourceFile, 'utf8');
    const dest = path.join(modsDir, 'AGENTS.md');
    if (fs.existsSync(dest)) {
      const cur = fs.readFileSync(dest, 'utf8');
      if (!cur.includes('adapt:managed') || cur === src) return;
    }
    fs.mkdirSync(modsDir, { recursive: true });
    fs.writeFileSync(dest, src);
    log.info('updated AGENTS.md in the mods folder');
  } catch (err) {
    log.debug('agent guide not installed', err);
  }
}

export function installBundledMods(sourceDir: string, modsDir: string, config: ConfigStore, log: Logger): void {
  for (const id of bundledIds(sourceDir)) {
    const src = path.join(sourceDir, id);
    const dest = path.join(modsDir, id);
    try {
      const srcHash = hashDir(src);
      const stored = config.get().mods[id]?.bundledHash;
      if (!fs.existsSync(dest)) {
        fs.cpSync(src, dest, { recursive: true });
        log.info(`installed bundled mod ${id}`);
      } else {
        const destHash = hashDir(dest);
        if (destHash === srcHash) {
          // already current
        } else if (stored && destHash === stored) {
          const tmp = `${dest}.updating`;
          fs.rmSync(tmp, { recursive: true, force: true });
          fs.cpSync(src, tmp, { recursive: true });
          fs.rmSync(dest, { recursive: true, force: true });
          fs.renameSync(tmp, dest);
          log.info(`updated bundled mod ${id}`);
        } else {
          log.info(`bundled mod ${id} was modified by the user; not updating it`);
          continue;
        }
      }
      config.update((c) => {
        const m = (c.mods[id] ??= { enabled: false, approvedHashes: [], approvedPermissions: [], settings: {} });
        m.bundledHash = srcHash;
      });
    } catch (err) {
      log.warn(`could not install bundled mod ${id}`, err);
    }
  }
}
