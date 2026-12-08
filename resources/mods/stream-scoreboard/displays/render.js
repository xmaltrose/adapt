// Stream Scoreboard — shared style model + renderer.
// Loaded by: the display (OBS / display window), the configuration page (live preview) and main.js (validation).
// UMD: module.exports in Node, window.Scoreboard in the browser. All Autodarts text is set via textContent.

(function (root, factory) {
  const lib = factory();
  if (typeof module === 'object' && module.exports) module.exports = lib;
  else root.Scoreboard = lib;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // ------------------------------------------------------------------ style model

  const DEFAULT_STYLE = {
    theme: 'dark',
    colors: {
      panel: '#0e1014',
      panelOpacity: 88,
      text: '#f3f5f8',
      muted: '#a3abb8',
      row: '#ffffff',
      rowOpacity: 4,
      active: '#00c2a8',
      activeOpacity: 18,
      accent: '#00c2a8',
      bust: '#ff5a4f',
      highlight: '#ffc940',
      starter: '#ffffff',
    },
    shape: { radius: 14, rowRadius: 9, scale: 100, width: 560, accentEdge: true, shadow: true },
    font: { family: 'system', uppercase: false },
    /** Whose turn it is: row highlight plus an optional icon. */
    active: { indicator: 'none', highlightRow: true },
    /** Static marker for the player who threw first in the current leg. */
    starter: { show: true, shape: 'dot' },
    show: { header: true, round: true, legs: true, sets: true, averages: true, dartsThrown: false, turn: true, turnTotal: true },
    event: {
      enabled: false,
      title: '',
      subtitle: '',
      position: 'top',
      /** accent = accent background · panel = same as the board · custom = own colours below */
      style: 'panel',
      bg: '#0e1014',
      bgOpacity: 90,
      titleColor: '#ffffff',
      subtitleColor: '#c7ccd6',
      align: 'left',
      stripe: true,
      uppercase: false,
      titleSize: 20,
      subtitleSize: 14,
    },
    /** What names to show. "You" is detected by Adapt from the Autodarts session (match_state players[].isSelf). */
    names: { selfName: '', hideOpponents: false, opponentLabel: 'Opponent' },
    /** Text sizes in px (before the overall scale) and the weight of player names. */
    sizes: { name: 22, remaining: 38, stats: 15, header: 13, turn: 16, nameWeight: 650 },
    behavior: { hideWhenIdle: true, animations: true },
  };

  /** Theme presets only set colours/shape/font; everything else stays as the user chose. */
  const THEMES = {
    dark: { label: 'Dark', colors: { ...DEFAULT_STYLE.colors }, shape: { radius: 14, rowRadius: 9, accentEdge: true, shadow: true }, font: { family: 'system', uppercase: false } },
    light: {
      label: 'Light',
      colors: { panel: '#fafbfd', panelOpacity: 94, text: '#12151a', muted: '#5b6472', row: '#000000', rowOpacity: 4, active: '#00967f', activeOpacity: 14, accent: '#00967f', bust: '#d93025', highlight: '#e0a100', starter: '#12151a' },
      shape: { radius: 14, rowRadius: 9, accentEdge: true, shadow: true },
      font: { family: 'system', uppercase: false },
    },
    broadcast: {
      label: 'Broadcast',
      colors: { panel: '#0b1d3a', panelOpacity: 96, text: '#ffffff', muted: '#9fb3d9', row: '#ffffff', rowOpacity: 6, active: '#e10600', activeOpacity: 85, accent: '#e10600', bust: '#ff8a00', highlight: '#ffd200', starter: '#ffd200' },
      shape: { radius: 2, rowRadius: 0, accentEdge: false, shadow: true },
      font: { family: 'condensed', uppercase: true },
    },
    neon: {
      label: 'Neon',
      colors: { panel: '#07060d', panelOpacity: 90, text: '#f5f0ff', muted: '#a597c7', row: '#ffffff', rowOpacity: 3, active: '#ff2bd6', activeOpacity: 22, accent: '#29f2ff', bust: '#ff3b3b', highlight: '#b6ff2b', starter: '#b6ff2b' },
      shape: { radius: 18, rowRadius: 12, accentEdge: true, shadow: true },
      font: { family: 'rounded', uppercase: false },
    },
    minimal: {
      label: 'Minimal',
      colors: { panel: '#000000', panelOpacity: 55, text: '#ffffff', muted: '#d0d0d0', row: '#ffffff', rowOpacity: 0, active: '#ffffff', activeOpacity: 12, accent: '#ffffff', bust: '#ff6b6b', highlight: '#ffe066', starter: '#ffffff' },
      shape: { radius: 6, rowRadius: 4, accentEdge: false, shadow: false },
      font: { family: 'system', uppercase: false },
    },
  };

  const FONTS = {
    system: { label: 'System', css: "system-ui, -apple-system, 'Segoe UI', Roboto, Ubuntu, sans-serif", stretch: 'normal' },
    condensed: { label: 'Condensed', css: "'Roboto Condensed', 'Arial Narrow', 'Liberation Sans Narrow', 'Helvetica Neue', 'Ubuntu Condensed', system-ui, sans-serif", stretch: 'condensed' },
    rounded: { label: 'Rounded', css: "ui-rounded, 'SF Pro Rounded', 'Nunito', 'Varela Round', 'Arial Rounded MT Bold', system-ui, sans-serif", stretch: 'normal' },
    mono: { label: 'Monospace', css: "ui-monospace, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace", stretch: 'normal' },
  };
  const INDICATORS = ['none', 'arrow', 'bar'];
  const STARTER_SHAPES = ['dot', 'ring', 'diamond'];
  const NAME_WEIGHTS = [[400, 'Regular'], [500, 'Medium'], [650, 'Semibold'], [750, 'Bold'], [900, 'Black']];

  const isHex = (v) => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);
  const num = (v, min, max, d) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : d);
  const bool = (v, d) => (typeof v === 'boolean' ? v : d);
  const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
  const oneOf = (v, list, d) => (list.includes(v) ? v : d);
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

  /** Validate untrusted style input; anything missing or invalid falls back to the default. */
  function normalizeStyle(raw) {
    const r = obj(raw);
    const d = DEFAULT_STYLE;
    const c = obj(r.colors);
    const s = obj(r.shape);
    const f = obj(r.font);
    const a = obj(r.active);
    const st = obj(r.starter);
    const sh = obj(r.show);
    const e = obj(r.event);
    const b = obj(r.behavior);
    const z = obj(r.sizes);
    const nm = obj(r.names);
    const ds = d.sizes;
    const de = d.event;
    const colors = {};
    for (const k of Object.keys(d.colors)) {
      colors[k] = k.endsWith('Opacity') ? num(c[k], 0, 100, d.colors[k]) : isHex(c[k]) ? c[k].toLowerCase() : d.colors[k];
    }
    const show = {};
    for (const k of Object.keys(d.show)) show[k] = bool(sh[k], d.show[k]);
    return {
      theme: oneOf(r.theme, [...Object.keys(THEMES), 'custom'], d.theme),
      colors,
      shape: {
        radius: num(s.radius, 0, 40, d.shape.radius),
        rowRadius: num(s.rowRadius, 0, 30, d.shape.rowRadius),
        scale: num(s.scale, 50, 300, d.shape.scale),
        width: num(s.width, 320, 1600, d.shape.width),
        accentEdge: bool(s.accentEdge, d.shape.accentEdge),
        shadow: bool(s.shadow, d.shape.shadow),
      },
      font: { family: oneOf(f.family, Object.keys(FONTS), d.font.family), uppercase: bool(f.uppercase, d.font.uppercase) },
      active: { indicator: oneOf(a.indicator, INDICATORS, d.active.indicator), highlightRow: bool(a.highlightRow, d.active.highlightRow) },
      starter: { show: bool(st.show, d.starter.show), shape: oneOf(st.shape, STARTER_SHAPES, d.starter.shape) },
      show,
      event: {
        enabled: bool(e.enabled, d.event.enabled),
        title: text(e.title, 80),
        subtitle: text(e.subtitle, 80),
        position: oneOf(e.position, ['top', 'bottom'], de.position),
        style: oneOf(e.style, ['accent', 'panel', 'custom'], de.style),
        bg: isHex(e.bg) ? e.bg.toLowerCase() : de.bg,
        bgOpacity: num(e.bgOpacity, 0, 100, de.bgOpacity),
        titleColor: isHex(e.titleColor) ? e.titleColor.toLowerCase() : de.titleColor,
        subtitleColor: isHex(e.subtitleColor) ? e.subtitleColor.toLowerCase() : de.subtitleColor,
        align: oneOf(e.align, ['left', 'center', 'right'], de.align),
        stripe: bool(e.stripe, de.stripe),
        uppercase: bool(e.uppercase, de.uppercase),
        titleSize: num(e.titleSize, 10, 72, de.titleSize),
        subtitleSize: num(e.subtitleSize, 8, 48, de.subtitleSize),
      },
      names: {
        selfName: text(nm.selfName, 40).trim(),
        hideOpponents: bool(nm.hideOpponents, d.names.hideOpponents),
        opponentLabel: text(nm.opponentLabel, 30).trim() || d.names.opponentLabel,
      },
      sizes: {
        name: num(z.name, 10, 72, ds.name),
        remaining: num(z.remaining, 14, 120, ds.remaining),
        stats: num(z.stats, 8, 40, ds.stats),
        header: num(z.header, 8, 36, ds.header),
        turn: num(z.turn, 8, 40, ds.turn),
        nameWeight: oneOf(z.nameWeight, NAME_WEIGHTS.map((w) => w[0]), ds.nameWeight),
      },
      behavior: { hideWhenIdle: bool(b.hideWhenIdle, d.behavior.hideWhenIdle), animations: bool(b.animations, d.behavior.animations) },
    };
  }

  /** Apply a theme preset on top of a style. */
  function applyTheme(style, name) {
    const t = THEMES[name];
    if (!t) return normalizeStyle(style);
    return normalizeStyle({
      ...style,
      theme: name,
      colors: { ...t.colors },
      shape: { ...style.shape, ...t.shape },
      font: { ...t.font },
      event: { ...style.event, uppercase: t.font.uppercase },
    });
  }

  // ------------------------------------------------------------------ colour helpers

  function rgba(hex, opacityPct) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${(opacityPct / 100).toFixed(2)})`;
  }
  /** Black or white text, whichever reads better on `hex`. */
  function readableOn(hex) {
    const n = parseInt(hex.slice(1), 16);
    const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
      const x = v / 255;
      return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? '#0b0d10' : '#ffffff';
  }

  // ------------------------------------------------------------------ demo data

  const DEMO_STATE = {
    variant: 'X01',
    baseScore: 501,
    outMode: 'Double',
    leg: 3,
    set: 1,
    round: 7,
    finished: false,
    currentPlayerIndex: 0,
    legStarterIndex: 1,
    selfIndex: 0,
    players: [
      { name: 'Player One', isSelf: true, remaining: 141, legs: 1, sets: 0, legAverage: 62.4, dartsThrown: 18 },
      { name: 'Player Two', remaining: 220, legs: 1, sets: 0, legAverage: 48.9, dartsThrown: 18 },
    ],
    currentTurn: { points: 80, busted: false, darts: [{ segment: 'T20' }, { segment: 'S20' }] },
  };

  /** Name to display for player i, applying the "your name" override and opponent hiding. */
  function displayName(style, state, i) {
    const p = state.players[i] || {};
    const n = style.names;
    if (p.isSelf) return n.selfName || p.name || `Player ${i + 1}`;
    if (!n.hideOpponents) return p.name || `Player ${i + 1}`;
    const opponents = state.players.map((x, j) => (x && x.isSelf ? -1 : j)).filter((j) => j >= 0);
    return opponents.length > 1 ? `${n.opponentLabel} ${opponents.indexOf(i) + 1}` : n.opponentLabel;
  }

  // ------------------------------------------------------------------ renderer (browser only)

  function createScoreboard(container) {
    const doc = container.ownerDocument;
    const el = (tag, cls, txt) => {
      const e = doc.createElement(tag);
      if (cls) e.className = cls;
      if (txt !== undefined && txt !== null) e.textContent = txt;
      return e;
    };

    const wrap = el('div', 'sb');
    const eventBar = el('div', 'sb-event');
    const evTitle = el('div', 'sb-event-title');
    const evSub = el('div', 'sb-event-sub');
    eventBar.append(evTitle, evSub);
    const board = el('div', 'sb-board');
    const meta = el('header', 'sb-meta');
    const metaLeft = el('span', 'sb-meta-left');
    const metaRight = el('span', 'sb-meta-right');
    meta.append(metaLeft, metaRight);
    const players = el('ol', 'sb-players');
    const turn = el('footer', 'sb-turn');
    const turnDarts = el('span', 'sb-darts');
    const turnTotal = el('span', 'sb-total');
    turn.append(turnDarts, turnTotal);
    board.append(meta, players, turn);
    wrap.append(eventBar, board);
    container.append(wrap);

    let style = normalizeStyle(null);
    let state = null;
    let active = true;
    let forceVisible = false;

    function setStyle(s) {
      style = normalizeStyle(s);
      const c = style.colors;
      const v = wrap.style;
      v.setProperty('--sb-panel', rgba(c.panel, c.panelOpacity));
      v.setProperty('--sb-text', c.text);
      v.setProperty('--sb-muted', c.muted);
      v.setProperty('--sb-row', rgba(c.row, c.rowOpacity));
      v.setProperty('--sb-row-active', rgba(c.active, c.activeOpacity));
      v.setProperty('--sb-accent', c.accent);
      v.setProperty('--sb-on-accent', readableOn(c.accent));
      v.setProperty('--sb-on-active', c.activeOpacity >= 60 ? readableOn(c.active) : c.text);
      v.setProperty('--sb-bust', rgba(c.bust, 55));
      v.setProperty('--sb-hl', rgba(c.highlight, 60));
      v.setProperty('--sb-starter', c.starter);
      const z = style.sizes;
      v.setProperty('--sb-fs-name', `${z.name}px`);
      v.setProperty('--sb-fw-name', String(z.nameWeight));
      v.setProperty('--sb-fs-rem', `${z.remaining}px`);
      v.setProperty('--sb-fs-stats', `${z.stats}px`);
      v.setProperty('--sb-fs-header', `${z.header}px`);
      v.setProperty('--sb-fs-turn', `${z.turn}px`);
      const ev = style.event;
      v.setProperty('--sb-fs-ev-title', `${ev.titleSize}px`);
      v.setProperty('--sb-fs-ev-sub', `${ev.subtitleSize}px`);
      v.setProperty('--sb-ev-bg', rgba(ev.bg, ev.bgOpacity));
      v.setProperty('--sb-ev-title', ev.titleColor);
      v.setProperty('--sb-ev-sub', ev.subtitleColor);
      v.setProperty('--sb-ev-align', ev.align);
      v.setProperty('--sb-radius', `${style.shape.radius}px`);
      v.setProperty('--sb-row-radius', `${style.shape.rowRadius}px`);
      v.setProperty('--sb-width', `${style.shape.width}px`);
      v.setProperty('--sb-font', FONTS[style.font.family].css);
      v.setProperty('--sb-stretch', FONTS[style.font.family].stretch);
      v.transform = style.shape.scale === 100 ? '' : `scale(${style.shape.scale / 100})`;
      const cls = ['sb', `ind-${style.active.indicator}`, `start-${style.starter.shape}`, `ev-${style.event.position}`, `ev-${style.event.style}`];
      if (style.active.highlightRow) cls.push('hl-row');
      if (!style.starter.show) cls.push('no-starter');
      if (style.event.stripe) cls.push('ev-stripe');
      if (style.event.uppercase) cls.push('ev-upper');
      if (style.font.uppercase) cls.push('upper');
      if (style.shape.accentEdge) cls.push('edge');
      if (style.shape.shadow) cls.push('shadow');
      if (style.behavior.animations) cls.push('anim');
      for (const [k, on] of Object.entries(style.show)) if (!on) cls.push(`no-${k}`);
      wrap.className = cls.join(' ');
      // event bar placement
      if (style.event.position === 'bottom') wrap.append(eventBar);
      else wrap.prepend(eventBar);
      render();
    }

    function setState(s) {
      state = s;
      render();
    }

    function setActive(a) {
      active = a;
      render();
    }

    /** Preview mode: always visible, even without a match. */
    function setForceVisible(v) {
      forceVisible = v;
      render();
    }

    function render() {
      const s = state;
      const visible = forceVisible || (active && (!!s || !style.behavior.hideWhenIdle));
      wrap.classList.toggle('sb-hidden', !visible);
      const ev = style.event;
      eventBar.hidden = !ev.enabled || (!ev.title && !ev.subtitle);
      evTitle.textContent = ev.title;
      evSub.textContent = ev.subtitle;
      evSub.hidden = !ev.subtitle;
      if (!s) {
        metaLeft.textContent = 'Waiting for a match…';
        metaRight.textContent = '';
        players.replaceChildren();
        turnDarts.replaceChildren();
        turnTotal.textContent = '';
        return;
      }
      metaLeft.textContent = [s.variant, s.baseScore, s.outMode ? `${s.outMode} out` : ''].filter(Boolean).join(' · ');
      metaRight.textContent = s.finished ? 'Final' : [s.set ? `Set ${s.set}` : '', s.leg ? `Leg ${s.leg}` : '', s.round ? `Round ${s.round}` : ''].filter(Boolean).join(' · ');

      players.replaceChildren(
        ...(s.players || []).map((p, i) => {
          const li = el('li', 'sb-player');
          if (!s.finished && i === s.currentPlayerIndex) li.classList.add('active');
          if (s.finished && i === s.winnerIndex) li.classList.add('winner');
          const legs = el('span', 'sb-legs');
          const legsPart = el('span', 'sb-legs-l');
          legsPart.append('L ', el('b', '', String(p.legs ?? 0)));
          const setsPart = el('span', 'sb-legs-s');
          setsPart.append('S ', el('b', '', String(p.sets ?? 0)));
          legs.append(setsPart, legsPart);
          const avg = p.legAverage ?? p.matchAverage;
          const start = el('span', 'sb-start');
          if (!s.finished && i === s.legStarterIndex) {
            start.classList.add('on');
            start.title = 'Threw first this leg';
          }
          li.append(
            el('span', 'sb-ind'),
            start,
            el('span', 'sb-name', displayName(style, s, i)),
            legs,
            el('span', 'sb-avg', avg !== undefined && avg !== null ? `Ø ${Number(avg).toFixed(1)}` : ''),
            el('span', 'sb-thrown', p.dartsThrown !== undefined && p.dartsThrown !== null ? `${p.dartsThrown} darts` : ''),
            el('span', 'sb-rem', p.remaining !== undefined && p.remaining !== null ? String(p.remaining) : '–'),
          );
          return li;
        }),
      );
      const t = s.currentTurn || { darts: [], points: 0, busted: false };
      turnDarts.replaceChildren(
        ...(s.finished
          ? []
          : [0, 1, 2].map((i) => {
              const d = t.darts[i];
              return el('span', d ? '' : 'empty', d ? d.segment : '·');
            })),
      );
      turnTotal.textContent = s.finished ? '' : t.busted ? 'BUST' : t.points ? String(t.points) : '';
      wrap.classList.toggle('finished', !!s.finished);
    }

    function flash(kind) {
      if (!style.behavior.animations) return;
      const row = players.querySelector('.sb-player.active') || players.querySelector('.sb-player.winner');
      if (!row) return;
      row.classList.remove('flash-bust', 'flash-hl');
      void row.offsetWidth; // restart the animation
      row.classList.add(kind === 'bust' ? 'flash-bust' : 'flash-hl');
    }

    setStyle(style);
    return { setStyle, setState, setActive, setForceVisible, flash, get style() { return style; } };
  }

  return { DEFAULT_STYLE, THEMES, FONTS, INDICATORS, STARTER_SHAPES, NAME_WEIGHTS, DEMO_STATE, displayName, normalizeStyle, applyTheme, createScoreboard, readableOn };
});
