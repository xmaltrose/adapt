// WLED Live Effects 2 — bundled reference mod for Adapt.
// Each game event maps to an action: a saved preset, a solid colour, a built-in WLED effect, or "off".
// Configuration lives in ctx.storage ('config') and is edited in pages/config.html via ctx.pages.handle().

const EVENTS = [
  { key: 'throw', label: 'Any dart', group: 'Darts', hint: 'Fallback for every dart without a more specific effect' },
  { key: 'triple', label: 'Triple', group: 'Darts' },
  { key: 'bullseye', label: 'Bull / bullseye', group: 'Darts' },
  { key: 'miss', label: 'Miss', group: 'Darts' },
  { key: 'high_turn', label: '100+ turn', group: 'Turns', hint: 'A turn scoring 100–179' },
  { key: 'one_eighty', label: '180', group: 'Turns' },
  { key: 'bust', label: 'Bust', group: 'Turns' },
  { key: 'game_on', label: 'Game on', group: 'Match', hint: 'A new match starts' },
  { key: 'checkout', label: 'Checkout', group: 'Match', hint: 'Fires before Leg/Match won' },
  { key: 'leg_won', label: 'Leg / set won', group: 'Match' },
  { key: 'match_won', label: 'Match won', group: 'Match' },
  { key: 'takeout_started', label: 'Takeout started', group: 'Board', hint: 'Stays on until the next player is up — and as long as a takeout is stuck' },
  { key: 'takeout_finished', label: 'Takeout finished', group: 'Board', hint: 'Plays when the takeout look ends' },
  { key: 'board_stopped', label: 'Board stopped', group: 'Board', hint: 'Stays on until the board is started again' },
  { key: 'board_offline', label: 'Board offline', group: 'Board', hint: 'The board lost its connection. Stays on until it is started again' },
  { key: 'board_started', label: 'Board started', group: 'Board', hint: 'Also ends the stopped / offline look' },
  { key: 'calibration_started', label: 'Calibration started', group: 'Board' },
  { key: 'calibration_finished', label: 'Calibration finished', group: 'Board' },
];
/** Board looks that stay on until the board is started again. */
const BOARD_DOWN = ['board_stopped', 'board_offline'];
const EVENT_KEYS = EVENTS.map((e) => e.key);
const MAX_DEVICES = 8;

// ------------------------------------------------------------------ validation (shared with the page via getConfig)

const int = (v, min, max) => (Number.isInteger(v) && v >= min && v <= max ? v : undefined);
const rgb = (v) => (Array.isArray(v) && v.length === 3 && v.every((x) => int(x, 0, 255) !== undefined) ? [v[0], v[1], v[2]] : undefined);
const str = (v, max) => (typeof v === 'string' && v.length <= max ? v : undefined);

function normalizeHost(h) {
  if (typeof h !== 'string') return undefined;
  const s = h.trim().replace(/^(https?|wss?):\/\//i, '').replace(/\/.*$/, '').toLowerCase();
  return /^[a-z0-9.-]+(:\d{1,5})?$/.test(s) ? s : undefined;
}

function normalizeAction(a) {
  if (!a || typeof a !== 'object') return null;
  switch (a.type) {
    case 'preset': {
      const id = int(a.id, 1, 250);
      return id === undefined ? null : { type: 'preset', id, ...(str(a.name, 64) ? { name: a.name } : {}) };
    }
    case 'color': {
      const color = rgb(a.color);
      if (!color) return null;
      const out = { type: 'color', color };
      if (int(a.brightness, 1, 255) !== undefined) out.brightness = a.brightness;
      return out;
    }
    case 'effect': {
      const fx = int(a.fx, 0, 255);
      if (fx === undefined) return null;
      const out = { type: 'effect', fx };
      if (str(a.name, 64)) out.name = a.name;
      for (const k of ['palette', 'speed', 'intensity']) if (int(a[k], 0, 255) !== undefined) out[k] = a[k];
      if (int(a.brightness, 1, 255) !== undefined) out.brightness = a.brightness;
      if (Array.isArray(a.colors)) {
        const cols = a.colors.slice(0, 3).map(rgb);
        if (cols.every(Boolean) && cols.length) out.colors = cols;
      }
      return out;
    }
    case 'off':
      return { type: 'off' };
    default:
      return null;
  }
}

function normalizeConfig(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  const devices = [...new Set((Array.isArray(c.devices) ? c.devices : []).map(normalizeHost).filter(Boolean))].slice(0, MAX_DEVICES);
  const effects = {};
  for (const key of EVENT_KEYS) {
    const e = c.effects && typeof c.effects === 'object' ? c.effects[key] : undefined;
    effects[key] = {
      action: normalizeAction(e && e.action),
      holdMs: e && int(e.holdMs, 0, 600000) !== undefined ? e.holdMs : null,
    };
  }
  const playerLooks = (Array.isArray(c.playerLooks) ? c.playerLooks : [])
    .slice(0, 16)
    .map((p) => ({ name: str(p && p.name, 64) !== undefined ? p.name.trim() : '', action: normalizeAction(p && p.action) }));
  return {
    version: 2,
    devices,
    idle: normalizeAction(c.idle),
    idleSelf: normalizeAction(c.idleSelf),
    idleOpponent: normalizeAction(c.idleOpponent),
    playerLooks,
    revertMs: int(c.revertMs, 0, 600000) ?? 3000,
    instant: c.instant !== false,
    /** Keep the takeout look until the next player is up (and while a takeout is stuck). */
    takeoutHold: c.takeoutHold !== false,
    effects,
  };
}

/** Action → WLED JSON state. Segment changes use the object form so they apply to the selected segments. */
function toState(action, instant) {
  const tt = instant ? { tt: 0 } : {};
  switch (action.type) {
    case 'preset':
      return { ps: action.id, ...tt };
    case 'color':
      return { on: true, ...(action.brightness ? { bri: action.brightness } : {}), ...tt, seg: { fx: 0, col: [action.color] } };
    case 'effect': {
      const seg = { fx: action.fx };
      if (action.speed !== undefined) seg.sx = action.speed;
      if (action.intensity !== undefined) seg.ix = action.intensity;
      if (action.palette !== undefined) seg.pal = action.palette;
      if (action.colors) seg.col = action.colors;
      return { on: true, ...(action.brightness ? { bri: action.brightness } : {}), ...tt, seg };
    }
    case 'off':
      return { on: false, ...tt };
    default:
      return null;
  }
}

/**
 * WLED effect metadata, e.g. "!,Duty cycle;!,!;!;01;sx=24,pal=50":
 *   sliders ; colours ; palette ; flags (1 = 1D, 2 = 2D, v/f = audio) ; defaults
 * '' = unused, '!' = default label. An empty string means "no metadata" (all controls), except Solid (id 0).
 */
function parseFxData(fxId, raw) {
  const all = { sliders: ['Speed', 'Intensity'], colors: ['Colour 1', 'Colour 2', 'Colour 3'], palette: true, only2D: false, audio: false, defaults: {} };
  if (typeof raw !== 'string') return all;
  const s = raw.replace(/^@/, '');
  if (s === '') return fxId === 0 ? { ...all, sliders: [null, null], colors: ['Colour'], palette: false } : all;
  const [sl = '', co = '', pa = '', fl = '', df = ''] = s.split(';');
  const label = (x, d) => (x === undefined || x === '' ? null : x === '!' ? d : x);
  const sliders = sl.split(',');
  const colors = co
    .split(',')
    .map((x, i) => label(x, ['Fx', 'Bg', 'Cs'][i] ?? `Colour ${i + 1}`))
    .filter((x) => x !== null);
  const defaults = {};
  for (const kv of df.split(',')) {
    const [k, v] = kv.split('=');
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > 255) continue;
    if (k === 'sx') defaults.speed = n;
    else if (k === 'ix') defaults.intensity = n;
    else if (k === 'pal') defaults.palette = n;
  }
  return {
    sliders: [label(sliders[0], 'Speed'), label(sliders[1], 'Intensity')],
    colors,
    palette: pa !== '',
    only2D: fl.includes('2') && !fl.includes('1'),
    audio: /[vf]/.test(fl),
    defaults,
  };
}

/** Which configured effect a game event triggers (most specific first). */
function effectFor(name, data, config) {
  const has = (k) => !!config.effects[k]?.action;
  const pick = (...keys) => keys.find(has) ?? null;
  switch (name) {
    case 'throw':
      if (data.isBull) return pick('bullseye', 'throw');
      if (data.isMiss) return pick('miss', 'throw');
      if (data.multiplier === 3) return pick('triple', 'throw');
      return pick('throw');
    case 'turn_complete':
      if (data.busted) return null; // the bust match_event handles it
      if (data.total === 180) return pick('one_eighty');
      if (data.total >= 100) return pick('high_turn');
      return null;
    case 'match_event':
      if (data.type === 'set_won') return pick('leg_won');
      return EVENT_KEYS.includes(data.type) ? pick(data.type) : null;
    case 'takeout':
      return pick(data.phase === 'started' ? 'takeout_started' : 'takeout_finished');
    case 'board_status':
      // Autodarts' own wording (verified 2026-12-05). Stopping a board sends "Stopped"; a lost connection
      // "Disconnected" (status "Offline"); "Started" once it detects again (also after a calibration's restart).
      switch (data.event) {
        case 'Stopped':
          return pick('board_stopped');
        case 'Disconnected':
          return pick('board_offline', 'board_stopped');
        case 'Started':
          return pick('board_started');
        case 'Calibration started':
          return pick('calibration_started');
        case 'Calibration finished':
          return pick('calibration_finished');
        default:
          return null;
      }
    default:
      return null;
  }
}

/**
 * The idle look right now: a per-player look (matched by name) > "your turn" / "opponent's turn" > fallback idle.
 * "Opponent" needs to know who you are (match_state.selfIndex, detected by Adapt from your session).
 */
function idleFor(state, config) {
  if (!state || state.finished) return config.idle;
  const p = state.players && state.players[state.currentPlayerIndex];
  if (!p) return config.idle;
  const name = String(p.name || '').trim().toLowerCase();
  const look = config.playerLooks.find((l) => l.action && l.name && l.name.toLowerCase() === name);
  if (look) return look.action;
  if (p.isSelf && config.idleSelf) return config.idleSelf;
  if (!p.isSelf && state.selfIndex !== undefined && state.selfIndex !== null && config.idleOpponent) return config.idleOpponent;
  return config.idle;
}

// ------------------------------------------------------------------ runtime

let ctx;
let config = normalizeConfig(null);
let revertTimer = null;
let statusTimer = null;
const failing = new Set();
let lastState = null;
/** An event effect is on the lights (idle changes wait until it reverts). */
let effectShowing = false;
/** JSON of the idle look currently on the lights, to avoid re-sending it on every state update. */
let idleKey = null;
/** A lingering takeout: the turn it started in. Ends when the next player is up (or play continues). */
let takeout = null;
/** The board is stopped or offline and its look stays on until the board is started again. */
let boardDown = false;

/** Identifies the current turn; changes when the next player is up. */
function turnKey(s) {
  return s ? `${s.matchId}:${s.set}:${s.leg}:${s.round}:${s.currentPlayerIndex}` : null;
}

async function apply(action, hosts = config.devices) {
  const state = toState(action, config.instant);
  if (!state) return;
  if (hosts.length === 0) {
    ctx.status.set('No WLED device yet — open “Configure effects”');
    return;
  }
  await Promise.all(
    hosts.map((h) =>
      ctx.wled.sendJson(h, state).then(
        () => {
          if (failing.delete(h)) ctx.log.info(`${h} is reachable again`);
        },
        (err) => {
          // Unreachable devices must not crash the mod (errors would count towards the 5-error limit).
          if (!failing.has(h)) ctx.log.warn(err.message);
          failing.add(h);
        },
      ),
    ),
  );
  void refreshStatus();
}

function showIdle(force = false) {
  const look = idleFor(lastState, config);
  if (!look) return;
  const key = JSON.stringify(look);
  if (!force && key === idleKey) return;
  idleKey = key;
  void apply(look);
}

function scheduleRevert(holdMs) {
  if (revertTimer) clearTimeout(revertTimer);
  revertTimer = null;
  const ms = holdMs ?? config.revertMs;
  if (ms > 0) {
    revertTimer = setTimeout(() => {
      effectShowing = false;
      showIdle(true);
    }, ms);
  }
}

function fire(key, { linger = false } = {}) {
  const e = config.effects[key];
  if (!e?.action) return false;
  if (key !== 'takeout_started') takeout = null; // another effect takes over
  if (!BOARD_DOWN.includes(key)) boardDown = false;
  effectShowing = true;
  idleKey = null;
  void apply(e.action);
  if (linger) {
    if (revertTimer) clearTimeout(revertTimer);
    revertTimer = null;
  } else {
    scheduleRevert(e.holdMs);
  }
  return true;
}

/** The takeout is over (next player is up, or play went on): show "takeout finished" or go back to idle. */
function endTakeout() {
  if (takeout && takeout.switchTimer) clearTimeout(takeout.switchTimer);
  takeout = null;
  if (fire('takeout_finished')) return;
  if (revertTimer) clearTimeout(revertTimer);
  revertTimer = null;
  effectShowing = false;
  showIdle(true);
}

function onTakeout(t) {
  // Outside a match, or after it ended, there is no "next player" to wait for: use the normal hold time.
  const inMatch = !!lastState && !lastState.finished;
  if (!config.takeoutHold || !inMatch) {
    const k = effectFor('takeout', t, config);
    if (k) fire(k);
    return;
  }
  if (t.phase === 'started') {
    if (takeout) return; // already showing
    takeout = { turn: turnKey(lastState) };
    if (!fire('takeout_started', { linger: true })) takeout = null;
    return;
  }
  // Finished: only end it if the next player is already up — otherwise the takeout is stuck and the look stays.
  if (takeout && turnKey(lastState) !== takeout.turn) endTakeout();
}

function onBoardStatus(b) {
  const k = effectFor('board_status', b, config);
  if (k && BOARD_DOWN.includes(k)) {
    if (fire(k, { linger: true })) boardDown = true;
    return;
  }
  if (b.event === 'Started' && boardDown) {
    boardDown = false;
    if (k && fire(k)) return;
    if (revertTimer) clearTimeout(revertTimer);
    revertTimer = null;
    effectShowing = false;
    showIdle(true);
    return;
  }
  if (k) fire(k);
}

async function refreshStatus() {
  if (config.devices.length === 0) return ctx.status.set('No WLED device yet — open “Configure effects”');
  const states = await ctx.wled.status().catch(() => []);
  const set = Object.values(config.effects).filter((e) => e.action).length;
  const parts = config.devices.map((h) => {
    const s = states.find((x) => x.host === h);
    if (failing.has(h) || s?.lastError) return `${h}: unreachable`;
    if (s?.connected) return `${h}: connected`;
    return `${h}: ready`;
  });
  ctx.status.set(`${parts.join(' · ')} — ${set} effect${set === 1 ? '' : 's'} set`);
}

async function deviceInfo(host) {
  const info = await ctx.wled.getJson(host, '/json/info');
  return { host, name: info.name || host, version: info.ver || '?', leds: info.leds?.count ?? null, mac: info.mac || null };
}

async function presets(host) {
  const raw = await ctx.wled.getJson(host, '/presets.json');
  return Object.entries(raw || {})
    .filter(([id, p]) => id !== '0' && p && typeof p === 'object' && Object.keys(p).length > 0)
    .map(([id, p]) => ({ id: Number(id), name: typeof p.n === 'string' && p.n ? p.n : `Preset ${id}`, playlist: !!p.playlist }))
    .filter((p) => Number.isInteger(p.id) && p.id >= 1 && p.id <= 250)
    .sort((a, b) => a.id - b.id);
}

async function effects(host) {
  const [eff, pal, fxdata] = await Promise.all([
    ctx.wled.getJson(host, '/json/eff'),
    ctx.wled.getJson(host, '/json/pal'),
    ctx.wled.getJson(host, '/json/fxdata').catch(() => null),
  ]);
  const list = (Array.isArray(eff) ? eff : [])
    .map((name, id) => ({ id, name: String(name), ...parseFxData(id, Array.isArray(fxdata) ? fxdata[id] : undefined) }))
    .filter((e) => e.name && e.name !== 'RSVD' && e.name !== '-');
  const palettes = (Array.isArray(pal) ? pal : []).map((name, id) => ({ id, name: String(name) })).filter((p) => p.name && p.name !== '-');
  return { effects: list, palettes };
}

module.exports = {
  init(c) {
    ctx = c;
    config = normalizeConfig(ctx.storage.get('config'));

    ctx.on('throw', (t) => {
      const k = effectFor('throw', t, config);
      if (takeout && !k) endTakeout(); // play went on after a mid-turn takeout
      else if (k) fire(k);
    });
    // turn_start arrives a few ms before the state that says who is up: end the takeout with that state (so the
    // right player's idle look shows straight away), or shortly after if no state follows.
    ctx.on('turn_start', () => {
      if (takeout && !takeout.switchTimer) takeout.switchTimer = setTimeout(endTakeout, 400);
    });
    ctx.on('turn_complete', (t) => {
      const k = effectFor('turn_complete', t, config);
      if (k) fire(k);
    });
    ctx.on('match_event', (e) => {
      const k = effectFor('match_event', e, config);
      if (k) fire(k);
    });
    ctx.on('takeout', onTakeout);
    ctx.on('board_status', onBoardStatus);
    // Whose turn it is decides the idle look; switch right away unless an effect is showing.
    ctx.on('match_state', (s) => {
      lastState = s;
      if (takeout && (s.finished || turnKey(s) !== takeout.turn || takeout.switchTimer)) endTakeout();
      else if (!effectShowing) showIdle();
    });

    // ---- API for pages/config.html
    ctx.pages.handle('getConfig', () => ({ config, events: EVENTS }));
    ctx.pages.handle('players', () => {
      const players = (lastState && lastState.players) || [];
      const me = players.find((p) => p.isSelf);
      return { self: me ? me.name : null, players: players.map((p) => p.name) };
    });
    ctx.pages.handle('saveConfig', (raw) => {
      config = normalizeConfig(raw);
      ctx.storage.set('config', config);
      failing.clear();
      if (!effectShowing) showIdle();
      void refreshStatus();
      return config;
    });
    ctx.pages.handle('discover', () => ctx.wled.discover());
    ctx.pages.handle('device', (p) => deviceInfo(normalizeHost(p && p.host) ?? ''));
    ctx.pages.handle('presets', (p) => presets(normalizeHost(p && p.host) ?? ''));
    ctx.pages.handle('effects', (p) => effects(normalizeHost(p && p.host) ?? ''));
    ctx.pages.handle('preview', async (p) => {
      const action = normalizeAction(p && p.action);
      if (!action) throw new Error('Nothing to preview');
      if (config.devices.length === 0) throw new Error('Add a WLED device first');
      await apply(action);
      scheduleRevert(p && int(p.holdMs, 0, 600000) !== undefined ? p.holdMs : null);
      if (failing.size === config.devices.length) throw new Error('No device reachable');
      return true;
    });
    ctx.pages.handle('idle', async () => {
      if (revertTimer) clearTimeout(revertTimer);
      effectShowing = false;
      const look = idleFor(lastState, config);
      if (!look) throw new Error('No idle look set');
      idleKey = JSON.stringify(look);
      await apply(look);
      return true;
    });

    void refreshStatus();
    statusTimer = setInterval(() => void refreshStatus(), 10000);
  },
  destroy() {
    if (revertTimer) clearTimeout(revertTimer);
    if (statusTimer) clearInterval(statusTimer);
  },
  // exported for tests
  _internals: { normalizeConfig, normalizeAction, toState, parseFxData, effectFor, idleFor, EVENTS },
};
