// manifest.json validation. Pure (fs only for existence checks via an injected function) and fully tested.

import path from 'node:path';
import { MOD_PERMISSIONS, SDK_VERSION, type ActionDef, type ModManifest, type PageDef, type ModPermission, type DisplayDef, type SettingDef, type SettingType } from '../../shared/mods';

export const MOD_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SETTING_TYPES: readonly SettingType[] = ['string', 'number', 'boolean', 'select', 'wled-device'];
const KEY_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const shortStr = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() && v.length <= max ? v.trim() : undefined);

export type ManifestResult = { ok: true; manifest: ModManifest; warnings: string[] } | { ok: false; problems: string[] };

/** Is `rel` a safe relative path that stays inside the mod folder? */
export function isSafeRelative(rel: string): boolean {
  if (!rel || path.isAbsolute(rel) || rel.includes('\0') || rel.includes('\\')) return false;
  const norm = path.posix.normalize(rel);
  return !norm.startsWith('../') && norm !== '..' && !norm.startsWith('/');
}

export function validateManifest(raw: unknown, folderName: string, exists: (rel: string) => boolean): ManifestResult {
  const problems: string[] = [];
  const warnings: string[] = [];
  if (!isObj(raw)) return { ok: false, problems: ['manifest.json is not a JSON object'] };

  const id = shortStr(raw.id, 64);
  if (!id || !MOD_ID_RE.test(id)) problems.push('"id" must be lowercase letters, digits, ".", "_" or "-" (max 64)');
  else if (id !== folderName) problems.push(`"id" (${id}) must match the folder name (${folderName})`);

  const name = shortStr(raw.name, 80);
  if (!name) problems.push('"name" is required (max 80 characters)');
  const version = shortStr(raw.version, 32);
  if (!version || !/^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/.test(version)) problems.push('"version" must look like 1.2.3');
  if (raw.sdkVersion !== SDK_VERSION) problems.push(`"sdkVersion" must be ${SDK_VERSION} (this app supports SDK ${SDK_VERSION})`);

  const permissions: ModPermission[] = [];
  if (raw.permissions !== undefined && !Array.isArray(raw.permissions)) problems.push('"permissions" must be an array');
  for (const p of Array.isArray(raw.permissions) ? raw.permissions : []) {
    if (MOD_PERMISSIONS.includes(p as ModPermission)) {
      if (!permissions.includes(p as ModPermission)) permissions.push(p as ModPermission);
    } else problems.push(`unknown permission "${String(p)}"`);
  }

  const settingsSchema: SettingDef[] = [];
  const keys = new Set<string>();
  if (raw.settingsSchema !== undefined && !Array.isArray(raw.settingsSchema)) problems.push('"settingsSchema" must be an array');
  (Array.isArray(raw.settingsSchema) ? raw.settingsSchema : []).forEach((s, i) => {
    const where = `settingsSchema[${i}]`;
    if (!isObj(s)) return problems.push(`${where} must be an object`);
    const key = shortStr(s.key, 64);
    const label = shortStr(s.label, 120);
    const type = s.type as SettingType;
    if (!key || !KEY_RE.test(key)) return problems.push(`${where}.key is invalid`);
    if (keys.has(key)) return problems.push(`${where}.key "${key}" is duplicated`);
    keys.add(key);
    if (!label) return problems.push(`${where}.label is required`);
    if (!SETTING_TYPES.includes(type)) return problems.push(`${where}.type must be one of ${SETTING_TYPES.join(', ')}`);
    const def: SettingDef = { key, label, type };
    if (shortStr(s.description, 300)) def.description = shortStr(s.description, 300);
    if (shortStr(s.group, 60)) def.group = shortStr(s.group, 60);
    if (type === 'number') {
      for (const k of ['min', 'max', 'step'] as const) if (typeof s[k] === 'number' && Number.isFinite(s[k])) def[k] = s[k] as number;
    }
    if (type === 'select') {
      const opts = Array.isArray(s.options) ? s.options : [];
      def.options = opts
        .map((o) => (typeof o === 'string' ? { value: o, label: o } : isObj(o) && typeof o.value === 'string' ? { value: o.value, label: shortStr(o.label, 80) ?? o.value } : null))
        .filter((o): o is { value: string; label: string } => o !== null);
      if (def.options.length === 0) return problems.push(`${where}.options is required for type "select"`);
    }
    if (s.default !== undefined) {
      const coerced = coerceSetting(def, s.default);
      if (coerced === undefined) problems.push(`${where}.default does not match type "${type}"`);
      else def.default = coerced;
    }
    settingsSchema.push(def);
  });

  let main: string | undefined;
  if (raw.main !== undefined) {
    const m = shortStr(raw.main, 200);
    if (!m || !isSafeRelative(m) || !/\.(c?js)$/.test(m)) problems.push('"main" must be a relative .js path inside the mod folder');
    else if (!exists(m)) problems.push(`"main" file not found: ${m}`);
    else main = m;
  } else if (exists('main.js')) {
    main = 'main.js';
  }

  const displays: DisplayDef[] = [];
  const displayIds = new Set<string>();
  if (raw.displays !== undefined && !Array.isArray(raw.displays)) problems.push('"displays" must be an array');
  (Array.isArray(raw.displays) ? raw.displays : []).forEach((o, i) => {
    const where = `displays[${i}]`;
    if (!isObj(o)) return problems.push(`${where} must be an object`);
    const oid = shortStr(o.id, 64);
    const entry = shortStr(o.entry, 200);
    if (!oid || !MOD_ID_RE.test(oid) || displayIds.has(oid)) return problems.push(`${where}.id is invalid or duplicated`);
    displayIds.add(oid);
    if (!entry || !isSafeRelative(entry) || !entry.startsWith('displays/') || !/\.html?$/.test(entry)) return problems.push(`${where}.entry must be an .html file inside displays/`);
    if (!exists(entry)) return problems.push(`${where}.entry not found: ${entry}`);
    const dim = (v: unknown, d: number) => (typeof v === 'number' && v >= 50 && v <= 4000 ? Math.round(v) : d);
    displays.push({ id: oid, entry, title: shortStr(o.title, 80) ?? oid, width: dim(o.width, 800), height: dim(o.height, 300), transparent: o.transparent === true });
  });
  const actions: ActionDef[] = [];
  const actionIds = new Set<string>();
  if (raw.actions !== undefined && !Array.isArray(raw.actions)) problems.push('"actions" must be an array');
  (Array.isArray(raw.actions) ? raw.actions : []).forEach((a, i) => {
    const where = `actions[${i}]`;
    if (!isObj(a)) return problems.push(`${where} must be an object`);
    const aid = shortStr(a.id, 64);
    const label = shortStr(a.label, 60);
    if (!aid || !KEY_RE.test(aid) || actionIds.has(aid)) return problems.push(`${where}.id is invalid or duplicated`);
    if (!label) return problems.push(`${where}.label is required`);
    actionIds.add(aid);
    const def: ActionDef = { id: aid, label };
    if (shortStr(a.group, 60)) def.group = shortStr(a.group, 60);
    actions.push(def);
  });
  if (actions.length > 0 && !main) problems.push('"actions" need a main.js to handle them');

  const pages: PageDef[] = [];
  const pageIds = new Set<string>();
  if (raw.pages !== undefined && !Array.isArray(raw.pages)) problems.push('"pages" must be an array');
  (Array.isArray(raw.pages) ? raw.pages : []).forEach((pg, i) => {
    const where = `pages[${i}]`;
    if (!isObj(pg)) return problems.push(`${where} must be an object`);
    const pid = shortStr(pg.id, 64);
    const entry = shortStr(pg.entry, 200);
    if (!pid || !MOD_ID_RE.test(pid) || pageIds.has(pid)) return problems.push(`${where}.id is invalid or duplicated`);
    pageIds.add(pid);
    if (!entry || !isSafeRelative(entry) || !entry.startsWith('pages/') || !/\.html?$/.test(entry)) return problems.push(`${where}.entry must be an .html file inside pages/`);
    if (!exists(entry)) return problems.push(`${where}.entry not found: ${entry}`);
    const dim = (v: unknown, d: number) => (typeof v === 'number' && v >= 200 && v <= 4000 ? Math.round(v) : d);
    pages.push({ id: pid, entry, title: shortStr(pg.title, 80) ?? pid, width: dim(pg.width, 900), height: dim(pg.height, 700) });
  });
  if (pages.length > 0 && !main) problems.push('"pages" need a main.js to answer their requests');

  if (displays.length > 0 && !permissions.includes('display')) problems.push('mods with "displays" need the "display" permission');
  if (!main && (Array.isArray(raw.displays) ? raw.displays.length : 0) === 0) problems.push('a mod needs a main.js and/or displays');

  if (problems.length > 0 || !id || !name || !version) return { ok: false, problems };
  const manifest: ModManifest = { id, name, version, sdkVersion: SDK_VERSION, permissions, settingsSchema, displays, actions, pages };
  const author = shortStr(raw.author, 80);
  const description = shortStr(raw.description, 500);
  if (author) manifest.author = author;
  if (description) manifest.description = description;
  if (main) manifest.main = main;
  return { ok: true, manifest, warnings };
}

/** Coerce a user/default value to the setting's type; undefined = invalid. */
export function coerceSetting(def: SettingDef, value: unknown): string | number | boolean | undefined {
  switch (def.type) {
    case 'string':
    case 'wled-device':
      return typeof value === 'string' && value.length <= 500 ? value : undefined;
    case 'number': {
      const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
      if (!Number.isFinite(n)) return undefined;
      if (def.min !== undefined && n < def.min) return undefined;
      if (def.max !== undefined && n > def.max) return undefined;
      return n;
    }
    case 'boolean':
      return typeof value === 'boolean' ? value : undefined;
    case 'select':
      return typeof value === 'string' && def.options?.some((o) => o.value === value) ? value : undefined;
  }
}

/** Effective settings: stored values that still validate, else schema defaults. */
export function resolveSettings(schema: SettingDef[], stored: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const def of schema) {
    const v = stored[def.key] !== undefined ? coerceSetting(def, stored[def.key]) : undefined;
    out[def.key] = v ?? def.default ?? (def.type === 'boolean' ? false : def.type === 'number' ? 0 : '');
  }
  return out;
}
