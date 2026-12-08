// Installing mods from a .zip (or .adaptmod) file or a folder, and exporting them as .zip.
// Safe extraction: no paths outside the mod folder, size/count limits, no symlinks, junk files skipped.
// Everything is validated (manifest + script syntax) before anything is written to the mods folder.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { unzipSync, zipSync, type Unzipped } from 'fflate';
import type { ModManifest } from '../../shared/mods';
import { readModTexts, scanGuidelines, type GuidelineFinding } from './guidelines';
import { validateManifest } from './manifest';

export const MOD_FILE_EXTENSIONS = ['zip', 'adaptmod'];
const MAX_ARCHIVE_BYTES = 50 * 1024 * 1024;
const MAX_TOTAL_BYTES = 80 * 1024 * 1024;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_FILES = 2000;
const JUNK = [/^__MACOSX\//, /(^|\/)\.DS_Store$/, /(^|\/)Thumbs\.db$/i, /(^|\/)desktop\.ini$/i, /(^|\/)\.git\//, /(^|\/)node_modules\//];

export class InstallError extends Error {}

export interface ModPackage {
  /** Folder with manifest.json at its root (a temp folder for zips). */
  dir: string;
  manifest: ModManifest;
  /** Where the mod looks against docs/GUIDELINES.md, shown in the install prompt. */
  guidelines: GuidelineFinding[];
  /** Remove temporary files (no-op for folders). */
  cleanup: () => void;
}

function isUnsafePath(name: string): boolean {
  if (!name || name.includes('\0') || name.includes('\\') || name.startsWith('/') || /^[a-zA-Z]:/.test(name)) return true;
  return name.split('/').some((seg) => seg === '..');
}

/** Find the folder (relative) that holds manifest.json: the root, or a single top-level folder. */
function findRoot(names: string[]): string | null {
  if (names.includes('manifest.json')) return '';
  const tops = new Set(names.map((n) => n.split('/')[0]));
  if (tops.size === 1) {
    const top = [...tops][0] as string;
    if (names.includes(`${top}/manifest.json`)) return `${top}/`;
  }
  return null;
}

function syntaxCheck(dir: string, rels: string[]): string[] {
  const problems: string[] = [];
  for (const rel of rels) {
    if (!/\.(c?js)$/.test(rel)) continue;
    try {
      new vm.Script(fs.readFileSync(path.join(dir, rel), 'utf8'), { filename: rel });
    } catch (err) {
      problems.push(`${rel}: ${(err as Error).message}`);
    }
  }
  return problems;
}

function listFiles(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) out.push(...listFiles(p, base));
    else if (e.isFile()) out.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return out;
}

function validate(dir: string, files: string[]): Pick<ModPackage, 'manifest' | 'guidelines'> {
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  } catch {
    throw new InstallError('The mod’s manifest.json is not valid JSON.');
  }
  const id = typeof (raw as { id?: unknown })?.id === 'string' ? (raw as { id: string }).id : '';
  const v = validateManifest(raw, id, (rel) => files.includes(rel));
  if (!v.ok) throw new InstallError(`This mod can’t be installed: ${v.problems.slice(0, 3).join('; ')}${v.problems.length > 3 ? ' …' : ''}`);
  const broken = syntaxCheck(dir, files);
  if (broken.length) throw new InstallError(`This mod has a broken script: ${broken[0]}`);
  return { manifest: v.manifest, guidelines: scanGuidelines(v.manifest, readModTexts(files, (rel) => fs.readFileSync(path.join(dir, rel), 'utf8'))) };
}

/** Read a mod from a .zip/.adaptmod file or a folder, validate it, and return where its files are. */
export function readModPackage(source: string): ModPackage {
  let st: fs.Stats;
  try {
    st = fs.statSync(source);
  } catch {
    throw new InstallError('That file or folder doesn’t exist anymore.');
  }

  if (st.isDirectory()) {
    let dir = source;
    if (!fs.existsSync(path.join(dir, 'manifest.json'))) {
      const subs = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith('.'));
      const only = subs.length === 1 ? path.join(dir, (subs[0] as fs.Dirent).name) : null;
      if (!only || !fs.existsSync(path.join(only, 'manifest.json'))) throw new InstallError('That folder isn’t an Adapt mod — there is no manifest.json in it.');
      dir = only;
    }
    const files = listFiles(dir).filter((f) => !JUNK.some((re) => re.test(f)));
    if (files.length > MAX_FILES) throw new InstallError('That folder has too many files to be a mod.');
    const total = files.reduce((s, f) => s + fs.statSync(path.join(dir, f)).size, 0);
    if (total > MAX_TOTAL_BYTES) throw new InstallError('That folder is too large to be a mod.');
    return { dir, ...validate(dir, files), cleanup: () => undefined };
  }

  const ext = path.extname(source).slice(1).toLowerCase();
  if (ext === 'adaptbackup') throw new InstallError('That’s an Adapt backup — restore it under Settings → Backup.');
  if (!MOD_FILE_EXTENSIONS.includes(ext)) throw new InstallError('Adapt mods come as a .adaptmod or .zip file (or a folder).');

  const entries = unzipSafe(source);

  const names = Object.keys(entries);
  const root = findRoot(names);
  if (root === null) throw new InstallError('That zip isn’t an Adapt mod — there is no manifest.json at its top level.');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'adapt-install-'));
  const cleanup = () => fs.rmSync(tmp, { recursive: true, force: true });
  try {
    const files = writeEntries(entries, root, tmp);
    return { dir: tmp, ...validate(tmp, files), cleanup };
  } catch (err) {
    cleanup();
    throw err;
  }
}

export interface UnzipLimits {
  archiveBytes: number;
  totalBytes: number;
  fileBytes: number;
  files: number;
}
const MOD_LIMITS: UnzipLimits = { archiveBytes: MAX_ARCHIVE_BYTES, totalBytes: MAX_TOTAL_BYTES, fileBytes: MAX_FILE_BYTES, files: MAX_FILES };

/** Unzip a file in memory with size/count limits. Rejects unsafe paths; drops folders and junk files. */
export function unzipSafe(source: string, limits: UnzipLimits = MOD_LIMITS): Unzipped {
  if (fs.statSync(source).size > limits.archiveBytes) throw new InstallError('That file is too large.');
  let total = 0;
  let count = 0;
  try {
    return unzipSync(new Uint8Array(fs.readFileSync(source)), {
      filter: (f) => {
        if (f.name.endsWith('/') || JUNK.some((re) => re.test(f.name))) return false;
        if (isUnsafePath(f.name)) throw new InstallError(`The file contains an unsafe path (“${f.name}”) and was not used.`);
        if (++count > limits.files) throw new InstallError('The file contains too many files.');
        if (f.originalSize > limits.fileBytes) throw new InstallError(`“${f.name}” is too large.`);
        total += f.originalSize;
        if (total > limits.totalBytes) throw new InstallError(`The file unpacks to more than ${Math.round(limits.totalBytes / 1024 / 1024)} MB.`);
        return true;
      },
    });
  } catch (err) {
    if (err instanceof InstallError) throw err;
    throw new InstallError('That file isn’t a valid zip archive.');
  }
}

/** Write the entries below `prefix` into `dir` (prefix stripped). Returns the relative paths written. */
export function writeEntries(entries: Unzipped, prefix: string, dir: string): string[] {
  const files: string[] = [];
  for (const [name, data] of Object.entries(entries)) {
    if (!name.startsWith(prefix)) continue;
    const rel = name.slice(prefix.length);
    if (!rel || isUnsafePath(rel)) continue;
    const dest = path.join(dir, ...rel.split('/'));
    if (!dest.startsWith(dir + path.sep)) throw new InstallError('The file contains an unsafe path and was not used.');
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
    files.push(rel);
  }
  return files;
}

/** All regular files below `dir` (relative, '/'-separated), without junk or symlinks. */
export function listModFiles(dir: string): string[] {
  return listFiles(dir).filter((rel) => !JUNK.some((re) => re.test(rel)));
}

/** Copy a validated package into <modsDir>/<id>, replacing an existing version atomically. */
export function installPackage(pkg: ModPackage, modsDir: string): string {
  const dest = path.join(modsDir, pkg.manifest.id);
  if (path.resolve(pkg.dir) === path.resolve(dest)) return dest; // already in place
  fs.mkdirSync(modsDir, { recursive: true });
  const staging = `${dest}.installing`;
  const old = `${dest}.old`;
  fs.rmSync(staging, { recursive: true, force: true });
  fs.rmSync(old, { recursive: true, force: true });
  fs.cpSync(pkg.dir, staging, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(pkg.dir, src).split(path.sep).join('/');
      if (rel && JUNK.some((re) => re.test(rel) || re.test(`${rel}/`))) return false;
      return !fs.lstatSync(src).isSymbolicLink();
    },
  });
  if (fs.existsSync(dest)) fs.renameSync(dest, old);
  fs.renameSync(staging, dest);
  fs.rmSync(old, { recursive: true, force: true });
  return dest;
}

/** Zip a mod folder for sharing (manifest at the zip's top level). */
export function exportModZip(modDir: string, file: string): void {
  const out: Record<string, Uint8Array> = {};
  for (const rel of listFiles(modDir)) {
    if (JUNK.some((re) => re.test(rel))) continue;
    out[rel] = new Uint8Array(fs.readFileSync(path.join(modDir, rel)));
  }
  fs.writeFileSync(file, zipSync(out, { level: 9 }));
}

/** Compare dotted versions: -1 / 0 / 1. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.+-]/).map((x) => Number.parseInt(x, 10) || 0);
  const pb = b.split(/[.+-]/).map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/**
 * Adapt files passed on the command line — what the OS does when a user double-clicks a .adaptmod or .adaptbackup file.
 * Accepts plain paths and file:// URIs (Linux desktop files use %U). Flags and other files are ignored.
 */
export function openedFilesFromArgv(argv: readonly string[], cwd = process.cwd()): string[] {
  const out: string[] = [];
  for (const raw of argv) {
    if (!raw || raw.startsWith('-')) continue;
    let p = raw;
    if (p.startsWith('file://')) {
      try {
        p = fileURLToPath(p);
      } catch {
        continue;
      }
    }
    if (!/\.(adaptmod|adaptbackup)$/i.test(p)) continue;
    const abs = path.resolve(cwd, p);
    try {
      if (fs.statSync(abs).isFile() && !out.includes(abs)) out.push(abs);
    } catch {
      /* not there */
    }
  }
  return out;
}
