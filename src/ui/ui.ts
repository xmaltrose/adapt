// Shell UI renderer: pill, update banner, and the drawer (Live Events / Mods / App).
// All untrusted text (frames, URLs) is rendered with textContent — never innerHTML.

import type { AdaptEventEnvelope, MatchEvent, ThrowEvent, TurnCompleteEvent, TurnStartEvent, TakeoutEvent, BoardStatusEvent, BoardImageEvent } from '../shared/events';
import type { AdaptUiApi, FrameView, NavLogEntry, PermLogEntry, PillCorner, StartMode, UiState } from '../shared/ipc';
import { PERMISSION_INFO, type ModLogEntry, type ModView, type SettingDef } from '../shared/mods';
import { STATS_MODE_NAMES } from '../shared/stats';

declare global {
  interface Window {
    adapt: AdaptUiApi;
  }
}

const api = window.adapt;
const MAX_ROWS = 300;
const TAB_KEY = 'adapt.tab';
const VIEW_KEY = 'adapt.liveView';
const MAX_EVENTS = 300;

const $ = <T extends HTMLElement = HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`missing #${id}`);
  return el as T;
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const fmtTime = (t: number) => {
  const d = new Date(t);
  return `${d.toLocaleTimeString([], { hour12: false })}.${String(d.getMilliseconds()).padStart(3, '0')}`;
};
const fmtShortTime = (t: number) => new Date(t).toLocaleTimeString([], { hour12: false });
const fmtBytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);
const shortHash = (h: string | null) => h ?? '—';

let state: UiState | null = null;
let frames: FrameView[] = [];
let viewPaused = false;
let gameEvents: AdaptEventEnvelope[] = [];
let liveView: 'events' | 'raw' = 'events';
let modLogs: ModLogEntry[] = [];
let modsSignature = '';
const expanded = new Set<number>();

// ---------------------------------------------------------------- toast

let toastTimer: number | undefined;
function toast(message: string): void {
  const t = $('toast');
  t.textContent = message;
  t.hidden = false;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (t.hidden = true), 3200);
}

// ---------------------------------------------------------------- tabs

const TABS = ['home', 'mods', 'displays', 'settings', 'dev'];
function selectTab(name: string): void {
  if (name === 'dev' && state && !state.app.devTools) name = 'home';
  for (const b of document.querySelectorAll<HTMLButtonElement>('.tab')) b.setAttribute('aria-selected', String(b.dataset.tab === name));
  for (const p of document.querySelectorAll<HTMLElement>('.panel')) p.classList.toggle('active', p.dataset.panel === name);
  try {
    localStorage.setItem(TAB_KEY, name);
  } catch {
    /* storage may be unavailable */
  }
}

function initialTab(): string {
  try {
    const t = localStorage.getItem(TAB_KEY);
    if (t && TABS.includes(t)) return t;
  } catch {
    /* ignore */
  }
  return 'home';
}

// ---------------------------------------------------------------- render: chrome

function renderChrome(s: UiState): void {
  const mode = s.layout.drawerOpen ? 'drawer' : s.layout.page ? 'page' : s.layout.bannerVisible ? 'banner' : 'pill';
  // Toggle our own classes only — others (e.g. "dragging") must survive re-renders.
  const cl = document.body.classList;
  cl.remove('mode-pill', 'mode-banner', 'mode-drawer', 'mode-page');
  const page = s.layout.page;
  $('pagebar').hidden = !page;
  if (page) {
    $('pagebar-title').textContent = page.title;
    $('pagebar-mod').textContent = page.modName;
  }
  cl.add(`mode-${mode}`);
  cl.toggle('banner-visible', s.layout.bannerVisible);
  $('drawer').hidden = !s.layout.drawerOpen;
  $('backdrop').hidden = !s.layout.drawerOpen;

  // pill
  const pill = $('pill');
  const dot = $('pill-dot');
  pill.classList.toggle('paused', s.mods.paused);
  dot.className = `dot ${s.cdp.status === 'attached' ? (s.mods.paused ? 'warn' : 'ok') : 'bad'}`;
  $('pill-text').textContent = s.mods.safeMode ? 'Safe mode' : s.mods.paused ? '⚠ Mods paused' : `Mods · ${s.mods.active} active`;
  $('pill-rec').hidden = !s.recording.active;
  pill.title = `Mods (Ctrl+Shift+M) — capture ${s.cdp.status}`;

  // banner
  const banner = $('banner');
  // A copied lobby link takes the strip while it's offered (warnings stay on Home and the Mods tab meanwhile).
  // Order: a notice (e.g. a lobby that couldn't be joined), then a copied link, then warnings.
  const notice = s.notice;
  const offer = notice ? null : s.linkOffer;
  banner.hidden = !s.layout.bannerVisible || (!s.banner && !offer && !notice);
  banner.classList.toggle('link', !!offer || !!notice);
  for (const id of ['banner-reenable', 'banner-open']) $(id).hidden = !!offer || !!notice;
  for (const id of ['banner-link-open', 'banner-link-dismiss']) $(id).hidden = !offer;
  $('banner-notice-ok').hidden = !notice;
  $('banner').querySelector('.banner-icon')!.textContent = notice ? 'ℹ️' : offer ? '🔗' : '⚠️';
  if (notice) {
    $('banner-text').textContent = notice;
    $('banner-hash').textContent = '';
  } else if (offer) {
    $('banner-text').textContent = offer.playing ? 'You copied a lobby link (you’re in a match, it would leave the match page):' : 'You copied a lobby link:';
    $('banner-hash').textContent = offer.display;
  } else if (s.banner) {
    $('banner-text').textContent =
      s.banner.kind === 'unknown'
        ? "Couldn't verify the Autodarts version. Mods are paused as a precaution."
        : s.banner.kind === 'parser'
          ? 'Adapt no longer understands some Autodarts messages — Autodarts may have changed something. Affected mods are paused.'
          : `Autodarts was updated${s.banner.simulated ? ' (simulated)' : ''}. Mods have been paused as a precaution.`;
    // Version hashes only mean something to developers.
    $('banner-hash').textContent = s.banner.kind === 'update' && s.app.devTools ? `${shortHash(s.banner.oldHash)} → ${shortHash(s.banner.newHash)}` : '';
    $('banner-reenable').hidden = s.banner.kind === 'parser';
  }
}

// ---------------------------------------------------------------- render: live

function renderLiveStatus(s: UiState): void {
  const chip = $('cdp-chip');
  chip.className = `chip ${s.cdp.status === 'attached' ? 'ok' : 'bad'}`;
  chip.textContent = s.cdp.status === 'attached' ? '● Capturing' : `● Capture ${s.cdp.status}${s.cdp.detail ? `: ${s.cdp.detail}` : ''}`;

  const pc = $('parser-chip');
  const parsed = s.parser.channels.reduce((n, c) => n + c.parsed, 0);
  pc.className = `chip ${s.parser.degraded ? 'bad' : parsed > 0 ? 'ok' : ''}`;
  pc.textContent = s.parser.degraded
    ? `● Parser degraded (${s.parser.channels.filter((c) => c.degraded).map((c) => c.channel).join(', ')})`
    : parsed > 0
      ? `● Parser OK · ${parsed} msgs`
      : '○ Parser idle';
  $('copy-failures').hidden = !s.parser.channels.some((c) => c.unrecognized > 0);
  renderMatchCard(s);

  const open = s.sockets.filter((x) => x.open && x.captured).length;
  $('socket-summary').textContent = `${open} Autodarts socket${open === 1 ? '' : 's'} open${s.page.crashed ? ' · page crashed' : s.page.loading ? ' · loading…' : ''}`;

  const list = $('socket-list');
  list.replaceChildren(
    ...s.sockets
      .slice()
      .reverse()
      .map((x) => el('li', '', `${x.open ? '●' : '○'} ${x.captured ? 'captured' : 'ignored'} · ${x.frames} frames · ${x.target} · ${x.url}`)),
  );
  if (s.sockets.length === 0) list.replaceChildren(el('li', 'muted', 'No sockets yet'));
  $('ignored-hosts').textContent = s.ignoredSocketHosts.length ? `Ignored (non-Autodarts) socket hosts: ${s.ignoredSocketHosts.join(', ')}` : '';

  const rec = s.recording;
  const btn = $('rec-toggle');
  btn.textContent = rec.active ? '■ Stop recording' : '● Start recording';
  btn.classList.toggle('recording', rec.active);
  const name = (p: string | null) => (p ? (p.split(/[\\/]/).pop() ?? p) : '');
  $('rec-info').textContent = rec.error
    ? `Recording error: ${rec.error}`
    : rec.active
      ? `${rec.frames} frames · ${fmtBytes(rec.bytes)} · ${name(rec.file)}`
      : rec.lastFile
        ? `Last: ${name(rec.lastFile)}`
        : '';
}

function filterText(): string {
  return $<HTMLInputElement>('frame-filter').value.trim().toLowerCase();
}

function frameMatches(f: FrameView, q: string): boolean {
  return !q || f.url.toLowerCase().includes(q) || f.text.toLowerCase().includes(q);
}

function frameRow(f: FrameView): HTMLLIElement {
  const li = el('li', 'frame');
  const head = el('button', 'frame-head');
  head.type = 'button';
  head.append(
    el('span', 'frame-time', fmtTime(f.t)),
    el('span', `frame-dir ${f.dir}`, f.dir === 'in' ? '↓' : '↑'),
    el('span', 'frame-size', fmtBytes(f.size)),
    el('span', 'frame-preview', f.format === 'binary' ? `[binary ${f.size} b64 chars]` : f.text.slice(0, 300)),
  );
  head.addEventListener('click', () => {
    if (expanded.has(f.id)) expanded.delete(f.id);
    else expanded.add(f.id);
    li.replaceWith(frameRow(f));
  });
  li.append(head);
  if (expanded.has(f.id)) {
    const body = el('pre', 'frame-body');
    body.append(el('span', 'frame-url', `${f.dir === 'in' ? 'received from' : 'sent to'} ${f.url} · ${f.format}${f.truncated ? ' · truncated (copy for full payload)' : ''}`));
    let pretty = f.text;
    if ((f.format === 'json' || f.format === 'json-lines') && !f.truncated) {
      try {
        pretty = JSON.stringify(JSON.parse(f.text), null, 2);
      } catch {
        /* keep raw */
      }
    }
    body.append(document.createTextNode(pretty));
    li.append(body);
  }
  return li;
}

function renderFrames(): void {
  const q = filterText();
  const shown = frames.filter((f) => frameMatches(f, q)).slice(-MAX_ROWS).reverse();
  $('frame-list').replaceChildren(...shown.map(frameRow));
  $('frames-empty').hidden = frames.length > 0;
  $('frame-count').textContent = frames.length ? `${shown.length} shown · ${frames.length} buffered` : '';
}

let framesDirty = false;
function scheduleFrames(): void {
  if (framesDirty || viewPaused) return;
  framesDirty = true;
  requestAnimationFrame(() => {
    framesDirty = false;
    if (state?.layout.drawerOpen && liveView === 'raw') renderFrames();
  });
}

function renderMatchCard(s: UiState): void {
  const card = $('match-card');
  const m = s.match;
  card.hidden = !m;
  if (!m) return;
  const head = el('div', 'match-head');
  head.append(
    el('span', '', `${m.variant}${m.baseScore ? ` ${m.baseScore}` : ''}${m.outMode ? ` · ${m.outMode} out` : ''}`),
    el('span', '', m.finished ? 'Finished' : `Leg ${m.leg ?? '?'} · Round ${m.round ?? '?'}`),
  );
  const grid = el('div', 'match-players');
  m.players.forEach((p, i) => {
    const active = !m.finished && i === m.currentPlayerIndex;
    const won = m.finished && i === m.winnerIndex;
    grid.append(
      el('span', `name${active ? ' active' : ''}`, `${p.name}${won ? ' 🏆' : ''}`),
      el('span', 'legs', `L${p.legs}${p.sets ? ` S${p.sets}` : ''}${p.legAverage !== undefined ? ` · Ø ${p.legAverage.toFixed(1)}` : ''}`),
      el('span', 'rem', p.remaining !== undefined ? String(p.remaining) : '—'),
    );
  });
  const darts = m.currentTurn.darts.map((d) => d.segment).join('  ');
  const turn = el('div', 'match-turn', m.finished ? '' : `This turn: ${darts || '—'} · ${m.currentTurn.points}${m.currentTurn.busted ? ' · BUST' : ''}`);
  card.replaceChildren(head, grid, turn);
}

function describeEvent(e: AdaptEventEnvelope): { icon: string; text: string; cls: string } {
  switch (e.name) {
    case 'throw': {
      const d = e.data as ThrowEvent;
      return { icon: '🎯', text: `${d.segment} (${d.score}) · dart ${d.dartNumber} · turn ${d.turnTotal}${d.player ? ` · ${d.player}` : ''}`, cls: d.isBull ? 'highlight' : '' };
    }
    case 'turn_start': {
      const d = e.data as TurnStartEvent;
      return { icon: '▶', text: `${d.player ?? 'Next player'}${d.remaining !== undefined ? ` · ${d.remaining} left` : ''}${d.isCheckout ? ' · on a checkout' : ''}`, cls: '' };
    }
    case 'turn_complete': {
      const d = e.data as TurnCompleteEvent;
      const text = d.busted ? `${d.player ?? 'Player'} BUST` : `${d.player ?? 'Player'} scored ${d.total}${d.remaining !== undefined ? ` → ${d.remaining} left` : ''}`;
      return { icon: d.total === 180 ? '🔥' : '■', text: d.total === 180 ? `ONE HUNDRED AND EIGHTY · ${text}` : text, cls: d.busted ? 'bust' : d.total >= 100 ? 'highlight' : '' };
    }
    case 'takeout': {
      const d = e.data as TakeoutEvent;
      return { icon: '✋', text: `Takeout ${d.phase}`, cls: 'board' };
    }
    case 'match_event': {
      const d = e.data as MatchEvent;
      const label: Record<MatchEvent['type'], string> = { game_on: 'Game on', bust: 'Bust', checkout: 'Checkout', leg_won: 'Leg won', set_won: 'Set won', match_won: 'Match won', became_killer: 'Became killer', killed: 'Killed' };
      const victims = d.victims?.length ? ` → ${d.victims.join(', ')}` : '';
      const icon = d.type === 'bust' ? '💥' : d.type === 'game_on' ? '🚩' : d.type === 'became_killer' || d.type === 'killed' ? '🗡' : '🏆';
      return { icon, text: `${label[d.type]}${d.player ? ` · ${d.player}` : ''}${victims}${d.score !== undefined ? ` · ${d.score}` : ''}`, cls: d.type === 'bust' ? 'bust' : 'highlight' };
    }
    case 'board_status': {
      const d = e.data as BoardStatusEvent;
      return { icon: '·', text: `Board: ${d.status}${d.event ? ` — ${d.event}` : ''}`, cls: 'board' };
    }
    case 'board_image': {
      const d = e.data as BoardImageEvent;
      const whose = d.isSelf === true ? 'your board' : d.isSelf === false ? `${d.player ?? 'opponent'}'s board` : 'a board';
      return { icon: '📷', text: `Camera image · ${whose} · ${Math.round(d.bytes / 1024)} KB`, cls: 'board' };
    }
    default:
      return { icon: '·', text: e.name, cls: '' };
  }
}

function renderEvents(): void {
  const rows = gameEvents
    .slice(-MAX_ROWS)
    .reverse()
    .map((e) => {
      const { icon, text, cls } = describeEvent(e);
      const li = el('li', `event ${cls}`);
      li.append(el('span', 'ev-time', fmtTime(e.t)), el('span', 'ev-icon', icon), el('span', '', text));
      return li;
    });
  $('event-list').replaceChildren(...rows);
  $('events-empty').hidden = gameEvents.length > 0;
}

let eventsDirty = false;
function scheduleEvents(): void {
  if (eventsDirty) return;
  eventsDirty = true;
  requestAnimationFrame(() => {
    eventsDirty = false;
    if (state?.layout.drawerOpen && liveView === 'events') renderEvents();
  });
}

function selectLiveView(v: 'events' | 'raw'): void {
  liveView = v;
  for (const b of document.querySelectorAll<HTMLButtonElement>('.seg button')) b.setAttribute('aria-selected', String(b.dataset.view === v));
  $('events-view').hidden = v !== 'events';
  $('raw-view').hidden = v !== 'raw';
  if (v === 'events') renderEvents();
  else renderFrames();
  try {
    localStorage.setItem(VIEW_KEY, v);
  } catch {
    /* ignore */
  }
}

// ---------------------------------------------------------------- render: mods / app

/** Plain-language status for players (the technical detail stays in the expandable section). */
function friendlyStatus(m: ModView): { text: string; tone: 'ok' | 'warn' | 'bad' | '' } {
  switch (m.status) {
    case 'active':
      return { text: 'Running', tone: 'ok' };
    case 'starting':
      return { text: 'Starting…', tone: '' };
    case 'paused-update':
      return { text: 'Paused — Autodarts was updated', tone: 'warn' };
    case 'paused-parser':
      return { text: 'Paused — Autodarts changed something', tone: 'warn' };
    case 'error':
      return { text: 'Stopped after a problem', tone: 'bad' };
    case 'invalid':
      return { text: 'Can’t be loaded', tone: 'bad' };
    case 'disabled':
      return m.statusDetail && m.enabled === false && /asks to/.test(m.statusDetail) ? { text: 'Needs your OK', tone: 'warn' } : { text: 'Off', tone: '' };
  }
}

function badge(text: string, tone: string): HTMLSpanElement {
  const b = el('span', `a-badge${tone ? ` a-badge-${tone}` : ''}`);
  if (tone === 'ok') b.append(el('span', 'a-dot a-dot-ok'));
  b.append(document.createTextNode(text));
  return b;
}

function abtn(label: string, onClick: () => void, cls = ''): HTMLButtonElement {
  const b = el('button', `a-btn a-btn-sm ${cls}`.trim(), label);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

function openPage(modId: string, pageId: string): void {
  void api.openModPage(modId, pageId).then((r) => {
    if (!r.ok) toast(r.message);
  });
}

function renderHome(s: UiState): void {
  const open = s.sockets.filter((x) => x.open && x.captured).length;
  const onLanding = /\/landing/.test(s.page.url);
  let status: [string, string];
  if (s.page.crashed) status = ['bad', 'Autodarts stopped responding — try “Reload Autodarts” in Settings'];
  else if (s.cdp.status !== 'attached') status = ['bad', 'Adapt can’t see Autodarts right now — try “Reload Autodarts” in Settings'];
  else if (s.page.loading && open === 0) status = ['', 'Loading Autodarts…'];
  else if (open === 0 && (onLanding || !s.self)) status = ['warn', 'Sign in to Autodarts to get started'];
  else if (open === 0) status = ['warn', 'Connecting to Autodarts…'];
  else status = ['ok', 'Connected to Autodarts'];
  $('home-dot').className = `a-dot${status[0] ? ` a-dot-${status[0]}` : ''}`;
  $('home-status').textContent = status[1];
  $('home-sub').textContent = s.self && !onLanding ? `Signed in as ${s.self.name}` : '';

  $('home-paused').hidden = !s.mods.paused;
  $('home-paused-text').textContent =
    s.banner?.kind === 'parser' ? 'Mods are paused: Autodarts changed something Adapt relies on.' : 'Mods are paused because Autodarts was updated. Check they still work, then turn them back on.';

  $('match-empty').hidden = !!s.match;
  renderMatchCard(s);

  const enabled = s.mods.list.filter((m) => m.enabled || m.status === 'disabled' && /asks to/.test(m.statusDetail ?? ''));
  const rows = enabled.map((m) => {
    const li = el('li', 'a-list-row');
    const text = el('div', 'a-list-text');
    text.append(el('div', 'a-list-label', m.name));
    if (m.statusText) text.append(el('div', 'a-hint', m.statusText));
    const st = friendlyStatus(m);
    const actions = el('div', 'a-row');
    actions.append(badge(st.text, st.tone));
    for (const p of m.pages) if (m.status === 'active') actions.append(abtn(p.title, () => openPage(m.id, p.id), 'a-btn-primary'));
    li.append(text, actions);
    return li;
  });
  if (rows.length === 0) {
    const li = el('li', 'a-empty');
    li.append(el('div', 'a-title', 'No mods turned on yet'), el('div', '', 'Light effects, scoreboards for your stream or TV, and more — pick what you like.'), abtn('Browse mods', () => selectTab('mods'), 'a-btn-primary'));
    rows.push(li);
  }
  $('home-mods').replaceChildren(...rows);
}

const STATUS_LABEL: Record<ModView['status'], string> = {
  active: 'Active',
  starting: 'Starting',
  'paused-update': 'Paused – Update',
  'paused-parser': 'Paused – Data',
  disabled: 'Disabled',
  error: 'Error',
  invalid: 'Invalid',
};

function settingInput(mod: ModView, def: SettingDef): HTMLElement {
  const id = `set-${mod.id}-${def.key}`;
  const value = mod.settings[def.key];
  const save = (v: unknown) =>
    void api.setModSetting(mod.id, def.key, v).then((r) => {
      if (!r.ok) toast(r.message);
    });
  if (def.type === 'boolean') {
    const input = el('input');
    input.type = 'checkbox';
    input.id = id;
    input.checked = value === true;
    input.addEventListener('change', () => save(input.checked));
    return input;
  }
  if (def.type === 'select') {
    const sel = el('select');
    sel.id = id;
    for (const o of def.options ?? []) {
      const opt = el('option', '', o.label);
      opt.value = o.value;
      sel.append(opt);
    }
    sel.value = String(value ?? '');
    sel.addEventListener('change', () => save(sel.value));
    return sel;
  }
  const input = el('input');
  input.id = id;
  input.type = def.type === 'number' ? 'number' : 'text';
  if (def.type === 'number') {
    if (def.min !== undefined) input.min = String(def.min);
    if (def.max !== undefined) input.max = String(def.max);
    if (def.step !== undefined) input.step = String(def.step);
  }
  if (def.type === 'wled-device') {
    input.placeholder = 'IP or hostname';
    input.title = 'IP address or hostname, e.g. 192.168.1.50';
    input.setAttribute('list', 'wled-devices');
    const wrap = el('div', 'with-button');
    const scan = el('button', 'btn btn-sm', state?.wled.scanning ? 'Scanning…' : 'Find devices');
    scan.type = 'button';
    scan.disabled = state?.wled.scanning ?? false;
    scan.addEventListener('click', () => void run(() => api.scanWled()));
    input.value = value === undefined || value === null ? '' : String(value);
    input.addEventListener('change', () => save(input.value.trim()));
    wrap.append(input, scan);
    return wrap;
  }
  input.value = value === undefined || value === null ? '' : String(value);
  input.spellcheck = false;
  input.addEventListener('change', () => save(def.type === 'number' ? Number(input.value) : input.value.trim()));
  return input;
}

function avatar(m: ModView): HTMLElement {
  const a = el('span', 'mod-avatar', (m.name.trim()[0] ?? '?').toUpperCase());
  let hash = 0;
  for (const ch of m.id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  a.style.background = `hsl(${hash % 360} 45% 32%)`;
  return a;
}

function foldout(key: string, title: string, ...content: Node[]): HTMLDetailsElement {
  const det = el('details', 'mod-fold');
  det.open = openFolds.has(key);
  det.addEventListener('toggle', () => (det.open ? openFolds.add(key) : openFolds.delete(key)));
  det.append(el('summary', '', title), ...content);
  return det;
}
const openFolds = new Set<string>();

function modCard(m: ModView, s: UiState): HTMLLIElement {
  const li = el('li', 'mod-card');
  const head = el('div', 'mod-head');
  const title = el('div', 'mod-title-block');
  title.append(el('div', 'mod-title', m.name));
  title.append(el('div', 'a-hint', [m.author ? `by ${m.author}` : '', `v${m.version}`, m.bundled ? 'built in' : ''].filter(Boolean).join(' · ')));
  const sw = el('label', 'a-switch');
  sw.title = m.enabled ? 'Turn off' : 'Turn on';
  const cb = el('input');
  cb.type = 'checkbox';
  cb.setAttribute('role', 'switch');
  cb.checked = m.enabled;
  cb.disabled = m.status === 'invalid';
  cb.setAttribute('aria-label', `${m.name} on/off`);
  cb.addEventListener('change', () =>
    void api.setModEnabled(m.id, cb.checked).then((r) => {
      if (!r.ok) {
        cb.checked = !cb.checked;
        toast(r.message);
      }
    }),
  );
  sw.append(cb);
  head.append(avatar(m), title, sw);
  li.append(head);
  if (m.description) li.append(el('p', 'mod-desc', m.description));

  // status in plain words, with the one action that helps
  const st = friendlyStatus(m);
  const statusRow = el('div', 'a-row mod-status');
  statusRow.append(badge(st.text, st.tone));
  if (m.statusText && m.status === 'active') statusRow.append(el('span', 'a-hint', m.statusText));
  if (m.status === 'error') statusRow.append(abtn('Try again', () => void api.restartMod(m.id)));
  if (m.status === 'paused-update' && s.banner?.kind === 'update' && !s.banner.simulated) statusRow.append(abtn('Turn back on', () => void api.approveMod(m.id)));
  if (st.text === 'Needs your OK') statusRow.append(abtn('Review', () => void api.setModEnabled(m.id, true).then((r) => !r.ok && toast(r.message))));
  li.append(statusRow);

  if (m.pages.length && m.enabled && m.status !== 'invalid') {
    const bar = el('div', 'a-row');
    for (const p of m.pages) {
      const b = abtn(p.title, () => openPage(m.id, p.id), 'a-btn-primary');
      b.classList.remove('a-btn-sm');
      b.disabled = m.status !== 'active';
      b.title = m.status === 'active' ? '' : 'Available while the mod is running';
      bar.append(b);
    }
    li.append(bar);
  }

  const folds: HTMLElement[] = [];
  if (m.settingsSchema.length) {
    const form = el('div', 'settings-form');
    let group: string | undefined;
    for (const def of m.settingsSchema) {
      if (def.group && def.group !== group) {
        group = def.group;
        form.append(el('div', 'group', def.group));
      }
      const label = el('label', '', def.label);
      label.htmlFor = `set-${m.id}-${def.key}`;
      form.append(label, settingInput(m, def));
      if (def.description) form.append(el('div', 'hint', def.description));
    }
    const f = foldout(`${m.id}:settings`, 'Settings', form);
    f.dataset.mod = m.id;
    folds.push(f);
  }
  if (m.actions.length && m.status === 'active') {
    const bar = el('div', 'a-row');
    for (const a of m.actions) bar.append(abtn(a.label, () => void api.runModAction(m.id, a.id).then((r) => !r.ok && toast(r.message))));
    folds.push(foldout(`${m.id}:actions`, m.actions[0]?.group ?? 'Actions', bar));
  }
  if (m.permissions.length) {
    const ul = el('ul', 'perm-list');
    for (const p of m.permissions) ul.append(el('li', '', PERMISSION_INFO[p]));
    folds.push(foldout(`${m.id}:perms`, 'What it can do', ul));
  }
  const technical = [m.statusDetail && m.status !== 'active' ? m.statusDetail : null, ...m.problems].filter((x): x is string => !!x);
  if (technical.length) {
    const ul = el('ul', 'problems');
    for (const p of technical) ul.append(el('li', '', p));
    const f = foldout(`${m.id}:details`, 'Details', ul);
    if (m.status === 'invalid' || m.status === 'error') f.open = true;
    folds.push(f);
  }
  const foot = el('div', 'a-row mod-foot');
  foot.append(...folds, el('span', 'a-spacer'));
  const link = (label: string, fn: () => void, cls = '') => {
    const b = el('button', `link-btn ${cls}`.trim(), label);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  };
  const links = el('div', 'mod-links');
  if (m.status !== 'invalid') links.append(link('Save as file', () => void run(() => api.exportMod(m.id))));
  links.append(link('Open folder', () => void api.openModFolder(m.id)));
  if (!m.bundled) links.append(link('Remove', () => void run(() => api.uninstallMod(m.id)), 'link-danger'));
  foot.append(links);
  li.append(foot);
  return li;
}

const openSettings = new Set<string>();
const openActions = new Set<string>();

function renderWledDatalist(s: UiState): void {
  let dl = document.getElementById('wled-devices') as HTMLDataListElement | null;
  if (!dl) {
    dl = el('datalist');
    dl.id = 'wled-devices';
    document.body.append(dl);
  }
  dl.replaceChildren(
    ...s.wled.devices.map((d) => {
      const o = el('option');
      o.value = d.host;
      o.label = d.name;
      return o;
    }),
  );
}

function renderModList(s: UiState): void {
  renderWledDatalist(s);
  const sig = JSON.stringify([s.mods.list, s.banner?.kind, s.banner?.simulated, s.wled.scanning]);
  if (sig === modsSignature) return;
  // Don't rebuild while the user is typing in a settings field.
  const active = document.activeElement;
  if (active && $('mod-list').contains(active) && (active.tagName === 'INPUT' || active.tagName === 'SELECT')) {
    active.addEventListener('blur', () => state && renderModList(state), { once: true });
    return;
  }
  modsSignature = sig;
  $('mod-list').replaceChildren(...s.mods.list.map((m) => modCard(m, s)));
  $('mods-empty').hidden = s.mods.list.length > 0;
  const filter = $<HTMLSelectElement>('console-filter');
  const current = filter.value;
  const opts = [el('option', '', 'All mods')];
  opts[0]!.value = '';
  for (const m of s.mods.list) {
    const o = el('option', '', m.name);
    o.value = m.id;
    opts.push(o);
  }
  filter.replaceChildren(...opts);
  filter.value = current;
}

let displaysSignature = '';
function renderDisplays(s: UiState): void {
  const o = s.displays;
  const chip = $('display-server-chip');
  chip.className = `a-badge ${o.server.error ? 'a-badge-bad' : o.server.running ? 'a-badge-ok' : ''}`;
  chip.textContent = o.server.error ? 'Problem' : o.server.running ? 'Ready' : 'Off';
  $('display-server-text').textContent =
    o.server.error ?? (o.server.running ? (o.server.lan ? 'Displays work on this computer and your network' : 'Displays work on this computer') : 'Starts when you turn on a mod with an display');
  const portInput = $<HTMLInputElement>('display-port');
  if (document.activeElement !== portInput) portInput.value = String(o.server.port);
  $<HTMLInputElement>('display-lan').checked = o.server.lan;
  $('display-lan-row').hidden = !o.server.lan;

  const sig = JSON.stringify(o.items);
  if (sig === displaysSignature) return;
  displaysSignature = sig;
  const cards = o.items.map((it) => {
    const li = el('li', 'mod');
    const head = el('div', 'mod-head');
    const title = el('div');
    title.append(el('div', 'mod-title', it.title), el('div', 'mod-meta', `${it.modName} · ${it.clients} viewer${it.clients === 1 ? '' : 's'}`));
    head.append(title, el('span', `status-badge ${it.modStatus}`, STATUS_LABEL[it.modStatus as ModView['status']] ?? it.modStatus));
    const def = s.mods.list.find((m) => m.id === it.modId)?.displays.find((x) => x.id === it.displayId);
    li.append(head, el('div', 'display-url', it.url));
    if (def) li.append(el('div', 'muted small', `Suggested size ${def.width} × ${def.height}${def.transparent ? ' · transparent background' : ''}`));
    const bar = el('div', 'toolbar small');
    const btn = (label: string, fn: () => void, cls = 'btn btn-sm') => {
      const b = el('button', cls, label);
      b.type = 'button';
      b.addEventListener('click', fn);
      bar.append(b);
    };
    btn('Copy URL', () => void run(() => api.copyDisplayUrl(it.modId, it.displayId, false)));
    if (it.lanUrl) btn('Copy network URL', () => void run(() => api.copyDisplayUrl(it.modId, it.displayId, true)), 'btn btn-ghost btn-sm');
    if (it.windowOpen) btn('Close window', () => void api.closeDisplayWindow(it.modId, it.displayId), 'btn btn-ghost btn-sm');
    else btn('Open in window', () => void api.openDisplayWindow(it.modId, it.displayId));
    const opt = (label: string, key: 'alwaysOnTop' | 'frameless', checked: boolean) => {
      const l = el('label', 'check');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.checked = checked;
      cb.addEventListener('change', () => void api.setDisplayWindowOption(it.modId, it.displayId, key, cb.checked));
      l.append(cb, document.createTextNode(` ${label}`));
      bar.append(l);
    };
    opt('Always on top', 'alwaysOnTop', it.alwaysOnTop);
    opt('Frameless', 'frameless', it.frameless);
    li.append(bar);
    return li;
  });
  $('display-list').replaceChildren(...cards);
  $('displays-empty').hidden = o.items.length > 0;
}

function renderConsole(): void {
  const mod = $<HTMLSelectElement>('console-filter').value;
  const errorsOnly = $<HTMLInputElement>('console-errors').checked;
  const names = new Map((state?.mods.list ?? []).map((m) => [m.id, m.name]));
  const rows = modLogs
    .filter((e) => (!mod || e.modId === mod) && (!errorsOnly || e.level === 'error'))
    .slice(-MAX_ROWS)
    .reverse()
    .map((e) => {
      const li = el('li', e.level);
      li.append(el('span', 'muted', fmtShortTime(e.t)), el('span', 'c-mod', names.get(e.modId) ?? e.modId), el('span', 'c-msg', e.message));
      return li;
    });
  $('console-list').replaceChildren(...rows);
  $('console-empty').hidden = rows.length > 0;
}

function renderMods(s: UiState): void {
  $('mods-safe').hidden = !s.mods.safeMode;
  $('mods-hostfail').hidden = !s.mods.hostFailed;
  renderModList(s);
  $('mods-paused').hidden = !s.mods.paused;
  $('mods-paused-text').textContent =
    s.banner?.kind === 'unknown'
      ? 'Adapt couldn’t check which Autodarts version is running.'
      : s.banner?.kind === 'parser'
        ? 'Autodarts changed something Adapt relies on.'
        : 'Autodarts was updated — check your mods still work, then turn them back on.';
}

function kv(dl: HTMLElement, rows: [string, string][]): void {
  dl.replaceChildren(...rows.flatMap(([k, v]) => [el('dt', '', k), el('dd', '', v)]));
}

function logRow(time: number, badge: string, badgeCls: string, text: string): HTMLLIElement {
  const li = el('li');
  li.append(el('span', 'muted', fmtShortTime(time)), el('span', `badge ${badgeCls}`, badge), el('span', 'url', text));
  return li;
}

function renderApp(s: UiState): void {
  const f = s.frontend;
  kv($('frontend-kv'), [
    ['Current', `${shortHash(f.currentHash)}${f.source ? ` (via ${f.source})` : ''}`],
    ['Verdict', f.verdict],
    ['Last known', shortHash(f.lastKnownHash)],
    ['Previous', shortHash(f.previousHash)],
    ['Checked', f.checkedAt ? new Date(f.checkedAt).toLocaleString() : '—'],
    ['Page', s.page.url || '—'],
  ]);
  $('app-reenable').hidden = !s.mods.paused;
  $('self-text').textContent = s.self
    ? `${s.self.name} (${s.self.source === 'manual' ? 'chosen by you' : s.self.source === 'session' ? 'from your Autodarts session' : 'guessed from match data'})`
    : 'Not known yet — log in to Autodarts';
  const sel = $<HTMLSelectElement>('self-select');
  if (document.activeElement !== sel) {
    const opts = [el('option', '', s.selfCandidates.length ? 'Choose yourself…' : 'No players to choose from yet')];
    opts[0]!.value = '';
    for (const c of s.selfCandidates) {
      const o = el('option', '', c.name);
      o.value = c.userId;
      opts.push(o);
    }
    sel.replaceChildren(...opts);
    sel.disabled = s.selfCandidates.length === 0;
  }
  $('self-auto').hidden = s.self?.source !== 'manual';
  $('fullscreen').textContent = s.layout.fullscreen ? 'Exit fullscreen' : 'Fullscreen';
  $('fullscreen').hidden = s.layout.kiosk;
  $('kiosk-toggle').textContent = s.layout.kiosk ? 'Exit kiosk mode' : 'Kiosk mode';
  $('kiosk-bar').hidden = !s.layout.kiosk;
  $<HTMLSelectElement>('start-mode').value = s.startup.mode;
  $<HTMLInputElement>('clipboard-links').checked = s.clipboardLinks;
  const auto = $<HTMLInputElement>('autostart');
  auto.checked = s.startup.autostart.enabled;
  auto.disabled = !s.startup.autostart.supported;
  $('autostart-detail').textContent = s.startup.autostart.detail ?? '';
  $('autostart-detail').hidden = !s.startup.autostart.detail;
  $('keyring-block').hidden = !s.keyring.supported;
  const keyring = $<HTMLInputElement>('keyring-skip');
  keyring.checked = s.keyring.commandLine !== null ? s.keyring.commandLine === 'basic' : s.keyring.skip;
  keyring.disabled = s.keyring.commandLine !== null;
  const keyringDetail =
    s.keyring.commandLine !== null
      ? `Set when Adapt was started (--password-store=${s.keyring.commandLine}).`
      : s.keyring.restartNeeded
        ? 'Applies when Adapt starts next time.'
        : '';
  $('keyring-detail').textContent = keyringDetail;
  $('keyring-detail').hidden = !keyringDetail;
  $<HTMLSelectElement>('pill-corner').value = s.layout.pillCorner;

  const nav = $('nav-log');
  const navRows = s.navLog
    .slice()
    .reverse()
    .map((n: NavLogEntry) => logRow(n.t, n.action, n.action, `${n.where}/${n.kind} · ${n.url} — ${n.reason}`));
  nav.replaceChildren(...(navRows.length ? navRows : [el('li', 'muted', 'Nothing yet')]));

  const perm = $('perm-log');
  const permRows = s.permLog
    .slice()
    .reverse()
    .map((p: PermLogEntry) => logRow(p.t, p.granted ? 'granted' : 'denied', p.granted ? 'granted' : 'denied', `${p.permission} · ${p.origin}${p.detail ? ` — ${p.detail}` : ''}`));
  perm.replaceChildren(...(permRows.length ? permRows : [el('li', 'muted', 'No permission requests yet')]));

  kv($('about-kv'), [
    ['Adapt', s.app.version + (s.app.dev ? ' (dev)' : '')],
    ['Electron', s.app.electron],
    ['Chromium', s.app.chrome],
    ['Platform', s.app.platform],
    ['Data', s.app.userData],
  ]);
  $('config-recovered').hidden = !s.app.configRecovered;
}

const statsModeName = (mode: string) => STATS_MODE_NAMES[mode] ?? mode.replace(/[-_]+/g, ' ').replace(/^./, (c) => c.toUpperCase());

function renderStats(s: UiState): void {
  const st = s.stats;
  const time = (t: number) => new Date(t).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
  const status = st.modes.length
    ? st.modes.map((m) => `${statsModeName(m.mode)}: ${time(m.fetchedAt)}${m.source === 'page' ? ' (Statistics page)' : ''}`).join(' · ')
    : 'Nothing cached yet. Open your Statistics page in Autodarts once, and pick each game mode you play there.';
  const advanced = st.advanced.length
    ? ` · Advanced Statistics (Plus): ${st.advanced.map((a) => `${statsModeName(a.mode)} ${time(a.fetchedAt)}`).join(', ')}`
    : '';
  $('stats-status').textContent = status + advanced;
  const tone = !st.modes.length ? '' : st.status === 'error' || st.status === 'waiting-signin' ? 'a-dot-warn' : 'a-dot-ok';
  $('stats-dot').className = `a-dot ${tone}`.trim();
  const refresh = $<HTMLInputElement>('stats-refresh');
  if (document.activeElement !== refresh) refresh.checked = st.refresh;
  const interval = $<HTMLSelectElement>('stats-interval');
  if (document.activeElement !== interval) interval.value = String(st.intervalMin);
  interval.disabled = !st.refresh;
  const used = st.usedBy.length ? `Used by ${st.usedBy.join(', ')}.` : 'No mod that uses your stats is turned on, so Adapt asks Autodarts for nothing.';
  const detail = st.refresh && st.usedBy.length && st.status !== 'idle' && st.detail ? ` ${st.detail.replace(/\.?$/, '.')}` : '';
  $('stats-detail').textContent = `${used}${detail}`;
  $<HTMLButtonElement>('stats-clear').disabled = st.modes.length === 0;
}

function wireStats(): void {
  $<HTMLInputElement>('stats-refresh').addEventListener('change', (e) => void api.setStatsRefresh({ refresh: (e.target as HTMLInputElement).checked }));
  $<HTMLSelectElement>('stats-interval').addEventListener('change', (e) => void api.setStatsRefresh({ intervalMin: Number((e.target as HTMLSelectElement).value) }));
  $('stats-clear').addEventListener('click', () => void run(() => api.clearStats()));
}

function render(s: UiState): void {
  const wasOpen = state?.layout.drawerOpen ?? false;
  state = s;
  renderChrome(s);
  $('tab-dev').hidden = !s.app.devTools;
  renderBackup(s);
  renderStats(s);
  $<HTMLInputElement>('devtools-toggle').checked = s.app.devTools;
  if (!s.app.devTools && document.querySelector('.panel.active')?.getAttribute('data-panel') === 'dev') selectTab('home');
  if (s.layout.drawerOpen) {
    renderHome(s);
    renderLiveStatus(s);
    renderMods(s);
    renderDisplays(s);
    renderApp(s);
    if (!wasOpen) renderConsole();
    if (!wasOpen) {
      if (liveView === 'events') renderEvents();
      else renderFrames();
    }
  }
  reportPillSize();
}

// ---------------------------------------------------------------- pill size → main

let lastPill = '';
function reportPillSize(): void {
  const pill = $('pill');
  if (!document.body.classList.contains('mode-pill')) return;
  const r = pill.getBoundingClientRect();
  const key = `${Math.ceil(r.width)}x${Math.ceil(r.height)}`;
  if (key === lastPill || r.width === 0) return;
  lastPill = key;
  api.setPillSize(Math.ceil(r.width), Math.ceil(r.height));
}

// ---------------------------------------------------------------- actions

async function run(fn: () => Promise<{ ok: boolean; message: string } | void>): Promise<void> {
  try {
    const res = await fn();
    if (res) toast(res.message);
  } catch (err) {
    toast(`Failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function wire(): void {
  $('pill').addEventListener('click', () => void api.setDrawer(true));
  $('banner-open').addEventListener('click', () => {
    selectTab('mods');
    void api.setDrawer(true);
  });
  $('banner-reenable').addEventListener('click', () => void api.reenableMods());
  $('banner-link-open').addEventListener('click', () => void run(async () => (await api.linkOffer('open')) ?? undefined));
  $('banner-link-dismiss').addEventListener('click', () => void api.linkOffer('dismiss'));
  $('banner-notice-ok').addEventListener('click', () => void api.dismissNotice());
  $('pagebar-back').addEventListener('click', () => void api.closeModPage());
  $('pagebar-menu').addEventListener('click', () => void api.setDrawer(true));
  $('link-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $<HTMLInputElement>('link-input');
    void run(async () => {
      const r = await api.openLink(input.value);
      if (r.ok) input.value = '';
      return r;
    });
  });
  $('link-paste').addEventListener('click', () => {
    void api.clipboardLink().then((link) => {
      if (link) $<HTMLInputElement>('link-input').value = link;
      else toast('No Autodarts link in the clipboard');
    });
  });
  $<HTMLInputElement>('clipboard-links').addEventListener('change', (e) => void api.setClipboardLinks((e.target as HTMLInputElement).checked));
  api.onFocusLink(() => {
    selectTab('home');
    const input = $<HTMLInputElement>('link-input');
    input.focus();
    input.select();
  });
  $('mods-reenable').addEventListener('click', () => void api.reenableMods());
  $('app-reenable').addEventListener('click', () => void api.reenableMods());
  $('drawer-close').addEventListener('click', () => void api.setDrawer(false));
  $('backdrop').addEventListener('click', () => void api.setDrawer(false));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && state?.layout.drawerOpen) void api.setDrawer(false);
  });
  for (const b of document.querySelectorAll<HTMLButtonElement>('.tab')) b.addEventListener('click', () => selectTab(b.dataset.tab ?? 'live'));

  $('rec-toggle').addEventListener('click', () => void run(() => (state?.recording.active ? api.stopRecording() : api.startRecording())));
  $('rec-folder').addEventListener('click', () => void api.openFolder('recordings'));
  $('copy-frames').addEventListener('click', () =>
    void run(() => api.copyFrames({ count: Number($<HTMLSelectElement>('copy-count').value) || 1, filter: $<HTMLInputElement>('frame-filter').value })),
  );
  $('frame-filter').addEventListener('input', () => renderFrames());
  $<HTMLInputElement>('pause-view').addEventListener('change', (e) => {
    viewPaused = (e.target as HTMLInputElement).checked;
    if (!viewPaused) renderFrames();
  });
  $('clear-frames').addEventListener('click', () => void api.clearFrames());
  for (const b of document.querySelectorAll<HTMLButtonElement>('.seg button')) b.addEventListener('click', () => selectLiveView(b.dataset.view === 'raw' ? 'raw' : 'events'));
  $('copy-failures').addEventListener('click', () => void run(() => api.copyParserFailures()));
  $('mods-folder').addEventListener('click', () => void api.openFolder('mods'));
  wireInstall();
  $('home-manage').addEventListener('click', () => selectTab('mods'));
  $('home-reenable').addEventListener('click', () => void api.reenableMods());
  $<HTMLInputElement>('devtools-toggle').addEventListener('change', (e) => {
    const on = (e.target as HTMLInputElement).checked;
    void api.setDevTools(on).then(() => on && selectTab('dev'));
  });
  $('open-uikit').addEventListener('click', () => void run(() => api.openUiKit()));
  wireBackup();
  wireStats();
  let devtab = 'live';
  const showDevtab = (name: string) => {
    devtab = name;
    for (const b of document.querySelectorAll<HTMLButtonElement>('.dev-tabs button')) b.setAttribute('aria-selected', String(b.dataset.devtab === name));
    for (const p of document.querySelectorAll<HTMLElement>('.devpane')) p.hidden = p.dataset.devpane !== name;
    if (name === 'console') renderConsole();
  };
  for (const b of document.querySelectorAll<HTMLButtonElement>('.dev-tabs button')) b.addEventListener('click', () => showDevtab(b.dataset.devtab ?? 'live'));
  showDevtab(devtab);
  $('mods-rescan').addEventListener('click', () => void api.rescanMods().then(() => toast('Mods reloaded')));
  $('mods-disable-all').addEventListener('click', () => void api.disableAllMods());
  $('display-port-save').addEventListener('click', () => void run(() => api.setDisplaySettings({ port: Number($<HTMLInputElement>('display-port').value) })));
  $<HTMLInputElement>('display-lan').addEventListener('change', (e) => void run(() => api.setDisplaySettings({ lan: (e.target as HTMLInputElement).checked })));
  $('display-token').addEventListener('click', () => void run(() => api.newDisplayToken()));
  $('console-filter').addEventListener('change', () => renderConsole());
  $('console-errors').addEventListener('change', () => renderConsole());
  $('console-clear').addEventListener('click', () => {
    modLogs = [];
    renderConsole();
  });
  $('console-copy').addEventListener('click', () => {
    const text = modLogs.map((e) => `${new Date(e.t).toISOString()} [${e.modId}] ${e.level.toUpperCase()} ${e.message}`).join('\n');
    void navigator.clipboard.writeText(text).then(
      () => toast('Console copied'),
      () => toast('Copy failed'),
    );
  });

  $('simulate').addEventListener('click', () => void api.simulateFrontendUpdate());
  $('reload').addEventListener('click', () => void api.reloadAutodarts());
  $('fullscreen').addEventListener('click', () => void api.toggleFullscreen());
  $('kiosk-toggle').addEventListener('click', () => void api.setKiosk(!state?.layout.kiosk));
  $('kiosk-exit').addEventListener('click', () => void api.setKiosk(false));
  $<HTMLSelectElement>('start-mode').addEventListener('change', (e) => void run(() => api.setStartup({ mode: (e.target as HTMLSelectElement).value as StartMode })));
  $<HTMLInputElement>('autostart').addEventListener('change', (e) => void run(() => api.setStartup({ autostart: (e.target as HTMLInputElement).checked })));
  $<HTMLInputElement>('keyring-skip').addEventListener('change', (e) => void run(() => api.setSkipKeyring((e.target as HTMLInputElement).checked)));
  $<HTMLSelectElement>('pill-corner').addEventListener('change', (e) => void api.setPillCorner((e.target as HTMLSelectElement).value as PillCorner));
  $('open-data').addEventListener('click', () => void api.openFolder('userData'));
  $<HTMLSelectElement>('self-select').addEventListener('change', (e) => {
    const v = (e.target as HTMLSelectElement).value;
    if (v) void run(() => api.setSelf(v));
  });
  $('self-auto').addEventListener('click', () => void run(() => api.setSelf(null)));
  $('open-logs').addEventListener('click', () => void api.openFolder('logs'));

  // Two-step confirm for the destructive action (no blocking dialogs).
  const signOut = $('sign-out');
  let confirmTimer: number | undefined;
  signOut.addEventListener('click', () => {
    if (!signOut.classList.contains('confirm')) {
      signOut.classList.add('confirm');
      signOut.textContent = 'Click again to sign out';
      confirmTimer = window.setTimeout(() => {
        signOut.classList.remove('confirm');
        signOut.textContent = 'Sign out / Clear session';
      }, 4000);
      return;
    }
    window.clearTimeout(confirmTimer);
    signOut.classList.remove('confirm');
    signOut.textContent = 'Sign out / Clear session';
    void run(() => api.signOut());
  });

  new ResizeObserver(() => reportPillSize()).observe($('pill'));
}

// ---------------------------------------------------------------- install (picker + drag & drop)

let installing = false;
async function install(task: () => Promise<{ ok: boolean; message: string }>): Promise<void> {
  if (installing) return;
  installing = true;
  $('dropzone').classList.add('busy');
  try {
    const r = await task();
    if (r.message) toast(r.message);
  } catch (err) {
    toast(`Couldn’t install: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    installing = false;
    $('dropzone').classList.remove('busy');
  }
}

function wireInstall(): void {
  $('install-file').addEventListener('click', () => void install(() => api.installModPick('file')));
  $('install-folder').addEventListener('click', () => void install(() => api.installModPick('folder')));
  const hasFiles = (e: DragEvent) => [...(e.dataTransfer?.types ?? [])].includes('Files');
  let depth = 0;
  // Dragging files anywhere over the menu: jump to Mods and light up the drop area.
  document.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    depth++;
    if (state?.layout.drawerOpen) selectTab('mods');
    document.body.classList.add('dragging');
  });
  document.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0) document.body.classList.remove('dragging');
  });
  document.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); // allow dropping
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  document.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0;
    document.body.classList.remove('dragging');
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length === 0) return;
    if (files.length > 1) toast('Drop one mod at a time.');
    const p = api.pathForFile(files[0]);
    void install(() => api.installModPath(p));
  });
}

// ---------------------------------------------------------------- backup & restore

function renderBackup(s: UiState): void {
  const own = s.mods.list.filter((m) => !m.bundled && m.status !== 'invalid');
  const box = $<HTMLInputElement>('bk-files');
  box.disabled = own.length === 0;
  if (own.length === 0) box.checked = false;
  $('bk-files-label').textContent = own.length === 0 ? 'Mods you installed (none yet)' : `Mods you installed (${own.length})`;
  $('bk-files-hint').textContent = own.length ? own.map((m) => m.name).join(', ') : 'built-in mods come with Adapt';
}

let backupBusy = false;
async function backupTask(btn: HTMLButtonElement, task: () => Promise<{ ok: boolean; message: string }>): Promise<void> {
  if (backupBusy) return;
  backupBusy = true;
  const label = btn.textContent;
  btn.disabled = true;
  btn.innerHTML = '<span class="a-spinner" aria-hidden="true"></span> Working…';
  try {
    const r = await task();
    if (r.message) toast(r.message);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err));
  } finally {
    btn.textContent = label;
    btn.disabled = false;
    backupBusy = false;
  }
}

function wireBackup(): void {
  const save = $<HTMLButtonElement>('backup-save');
  const sync = () => {
    save.disabled = !['bk-settings', 'bk-setup', 'bk-files'].some((id) => $<HTMLInputElement>(id).checked);
  };
  for (const id of ['bk-settings', 'bk-setup', 'bk-files']) $(id).addEventListener('change', sync);
  save.addEventListener('click', () =>
    void backupTask(save, () =>
      api.createBackup({
        settings: $<HTMLInputElement>('bk-settings').checked,
        modSetup: $<HTMLInputElement>('bk-setup').checked,
        modFiles: $<HTMLInputElement>('bk-files').checked,
      }),
    ),
  );
  const restore = $<HTMLButtonElement>('backup-restore');
  restore.addEventListener('click', () => void backupTask(restore, () => api.restoreBackupPick()));
}

// ---------------------------------------------------------------- boot

async function boot(): Promise<void> {
  wire();
  selectTab(initialTab());
  api.onState(render);
  api.onToast(toast);
  api.onSelectTab((tab) => selectTab(tab));
  api.onInstallBusy((busy) => $('dropzone').classList.toggle('busy', busy));
  api.onFrames((batch) => {
    frames.push(...batch);
    if (frames.length > 500) frames = frames.slice(-500);
    scheduleFrames();
  });
  api.onFramesCleared(() => {
    frames = [];
    expanded.clear();
    renderFrames();
  });
  api.onEvents((batch) => {
    gameEvents.push(...batch);
    if (gameEvents.length > MAX_EVENTS) gameEvents = gameEvents.slice(-MAX_EVENTS);
    scheduleEvents();
  });
  api.onModLogs((batch) => {
    modLogs.push(...batch);
    if (modLogs.length > 1000) modLogs = modLogs.slice(-1000);
    if (state?.layout.drawerOpen) renderConsole();
  });
  modLogs = await api.getModLogs();
  frames = await api.getFrames();
  gameEvents = await api.getEvents();
  let savedView: string | null = null;
  try {
    savedView = localStorage.getItem(VIEW_KEY);
  } catch {
    /* ignore */
  }
  selectLiveView(savedView === 'raw' ? 'raw' : 'events');
  render(await api.getState());
  document.body.dataset.ready = '1';
}

void boot();
