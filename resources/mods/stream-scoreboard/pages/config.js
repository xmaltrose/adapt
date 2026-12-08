// Stream Scoreboard — configuration page. Live preview uses the same renderer as the display (render.js).
(() => {
  const api = window.adaptPage;
  const S = window.Scoreboard;
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };

  let style = S.normalizeStyle(null);
  const preview = S.createScoreboard($('preview'));
  preview.setForceVisible(true);

  // ---------------------------------------------------------------- path helpers
  const get = (path) => path.split('.').reduce((o, k) => (o ? o[k] : undefined), style);
  function set(path, value, { custom = false } = {}) {
    const keys = path.split('.');
    const next = JSON.parse(JSON.stringify(style));
    let o = next;
    for (const k of keys.slice(0, -1)) o = o[k];
    o[keys.at(-1)] = value;
    if (custom) next.theme = 'custom';
    style = S.normalizeStyle(next);
    preview.setStyle(style);
    refreshAll();
    save();
  }

  // ---------------------------------------------------------------- saving
  let saveTimer;
  function saveState(text, cls = '') {
    $('save-state').textContent = text;
    $('save-state').className = `save-state ${cls}`;
  }
  function save() {
    saveState('Saving…');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      try {
        style = await api.call('saveStyle', style);
        saveState('Saved — live in OBS', 'ok');
      } catch (err) {
        saveState('Not saved', 'bad');
        toast(err.message, true);
      }
    }, 200);
  }
  let toastTimer;
  function toast(msg, bad = false) {
    const t = $('toast');
    t.textContent = msg;
    t.className = `toast${bad ? ' bad' : ''}`;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), 3500);
  }

  // ---------------------------------------------------------------- field builders
  function group(title, ...children) {
    const g = el('section', 'group');
    g.append(el('h2', '', title), ...children);
    return g;
  }
  function field(label, control) {
    const f = el('div', 'field');
    const l = el('span', 'lbl', label);
    f.append(l, control);
    return f;
  }
  const refreshers = [];
  /** Shows its children only while `pred()` is true (re-evaluated on every change). */
  function when(pred, ...children) {
    const w = el('div', 'when');
    w.append(...children);
    refreshers.push(() => (w.hidden = !pred()));
    return w;
  }
  function color(label, path, opacityPath, opts = { custom: true }) {
    const wrap = el('div', 'inline');
    const c = el('input');
    c.type = 'color';
    c.setAttribute('aria-label', label);
    c.addEventListener('input', () => set(path, c.value, opts));
    wrap.append(c);
    let r;
    let out;
    if (opacityPath) {
      r = el('input');
      r.type = 'range';
      r.min = '0';
      r.max = '100';
      r.setAttribute('aria-label', `${label} opacity`);
      out = el('output');
      r.addEventListener('input', () => {
        out.textContent = `${r.value}%`;
        set(opacityPath, Number(r.value), opts);
      });
      wrap.append(r, out);
    }
    refreshers.push(() => {
      c.value = get(path);
      if (r) {
        r.value = String(get(opacityPath));
        out.textContent = `${r.value}%`;
      }
    });
    return field(label, wrap);
  }
  function range(label, path, min, max, unit = '', opts = {}) {
    const wrap = el('div', 'inline');
    const r = el('input');
    r.type = 'range';
    r.min = String(min);
    r.max = String(max);
    r.setAttribute('aria-label', label);
    const out = el('output');
    r.addEventListener('input', () => {
      out.textContent = `${r.value}${unit}`;
      set(path, Number(r.value), opts);
    });
    wrap.append(r, out);
    refreshers.push(() => {
      r.value = String(get(path));
      out.textContent = `${r.value}${unit}`;
    });
    return field(label, wrap);
  }
  function check(label, path, opts = {}) {
    const l = el('label', 'a-check');
    const c = el('input');
    c.type = 'checkbox';
    c.addEventListener('change', () => set(path, c.checked, opts));
    l.append(c, document.createTextNode(label));
    refreshers.push(() => (c.checked = !!get(path)));
    return l;
  }
  function segmented(label, path, options, opts = {}) {
    const seg = el('div', 'a-seg');
    const buttons = options.map(([value, text]) => {
      const b = el('button', '', text);
      b.type = 'button';
      b.addEventListener('click', () => set(path, value, opts));
      seg.append(b);
      return [value, b];
    });
    refreshers.push(() => buttons.forEach(([v, b]) => b.setAttribute('aria-pressed', String(get(path) === v))));
    const f = field(label, seg);
    f.classList.add('stack');
    return f;
  }
  /** Text field; `hint` is shown as small text below the input (not as a placeholder, which gets cut off). */
  function textInput(label, path, hint, placeholder = '') {
    const i = el('input', 'a-input');
    i.type = 'text';
    i.maxLength = 80;
    i.placeholder = placeholder;
    i.spellcheck = false;
    i.setAttribute('aria-label', label);
    i.addEventListener('input', () => set(path, i.value));
    refreshers.push(() => {
      if (document.activeElement !== i) i.value = get(path);
    });
    const f = field(label, i);
    if (hint) {
      const h = el('span', 'hint', hint);
      h.id = `hint-${path.replace(/\W/g, '-')}`;
      i.setAttribute('aria-describedby', h.id);
      f.append(h);
    }
    return f;
  }
  function select(label, path, options, opts = {}) {
    const s = el('select', 'a-select');
    for (const [value, text] of options) {
      const o = el('option', '', text);
      o.value = value;
      s.append(o);
    }
    s.addEventListener('change', () => set(path, opts.number ? Number(s.value) : s.value, opts));
    refreshers.push(() => (s.value = String(get(path))));
    return field(label, s);
  }

  function resetSizesButton() {
    const b = el('button', 'a-btn a-btn-ghost', 'Reset text sizes');
    b.type = 'button';
    b.addEventListener('click', () => {
      const d = S.DEFAULT_STYLE;
      style = S.normalizeStyle({ ...style, sizes: { ...d.sizes }, event: { ...style.event, titleSize: d.event.titleSize, subtitleSize: d.event.subtitleSize } });
      preview.setStyle(style);
      refreshAll();
      save();
    });
    const wrap = el('div');
    wrap.append(b);
    return wrap;
  }

  // ---------------------------------------------------------------- themes
  const themeBox = el('div', 'themes');
  function renderThemes() {
    themeBox.replaceChildren(
      ...Object.entries(S.THEMES).map(([key, t]) => {
        const b = el('button', 'theme');
        b.type = 'button';
        b.setAttribute('aria-pressed', String(style.theme === key));
        const dots = el('span', 'dots');
        for (const c of [t.colors.panel, t.colors.accent, t.colors.active, t.colors.text]) {
          const d = el('span');
          d.style.background = c;
          dots.append(d);
        }
        b.append(dots, el('span', '', t.label));
        b.addEventListener('click', () => {
          style = S.applyTheme(style, key);
          preview.setStyle(style);
          refreshAll();
          save();
        });
        return b;
      }),
    );
  }

  function refreshAll() {
    renderThemes();
    for (const r of refreshers) r();
  }

  // ---------------------------------------------------------------- build the form
  function build() {
    const shows = el('div', 'checks');
    shows.append(
      check('Header line', 'show.header'),
      check('Set / leg / round', 'show.round'),
      check('Legs', 'show.legs'),
      check('Sets', 'show.sets'),
      check('Averages', 'show.averages'),
      check('Darts thrown', 'show.dartsThrown'),
      check('Current darts', 'show.turn'),
      check('Turn total', 'show.turnTotal'),
    );
    $('controls').replaceChildren(
      group('Theme', themeBox, el('p', 'muted small', 'A theme sets colours, corners and font. Fine-tune anything below.')),
      group(
        'Colours',
        color('Accent', 'colors.accent'),
        color('Panel', 'colors.panel', 'colors.panelOpacity'),
        color('Text', 'colors.text'),
        color('Secondary text', 'colors.muted'),
        color('Rows', 'colors.row', 'colors.rowOpacity'),
        color('Active player', 'colors.active', 'colors.activeOpacity'),
        color('Bust flash', 'colors.bust'),
        color('180 / win flash', 'colors.highlight'),
      ),
      group(
        'Active player (whose turn it is)',
        check('Highlight the row', 'active.highlightRow'),
        segmented('Extra icon', 'active.indicator', [['none', 'None'], ['arrow', 'Arrow'], ['bar', 'Side bar']]),
      ),
      group(
        'Leg starter (threw first this leg)',
        check('Show a marker next to the name', 'starter.show'),
        segmented('Marker', 'starter.shape', [['dot', 'Dot'], ['ring', 'Ring'], ['diamond', 'Diamond']]),
        color('Marker colour', 'colors.starter'),
      ),
      group(
        'Shape & size',
        range('Corner rounding', 'shape.radius', 0, 40, 'px', { custom: true }),
        range('Row rounding', 'shape.rowRadius', 0, 30, 'px', { custom: true }),
        range('Scale', 'shape.scale', 50, 300, '%'),
        range('Width', 'shape.width', 320, 1600, 'px'),
        select('Font', 'font.family', Object.entries(S.FONTS).map(([k, f]) => [k, f.label]), { custom: true }),
        check('Uppercase names', 'font.uppercase', { custom: true }),
        check('Accent edge on the left', 'shape.accentEdge', { custom: true }),
        check('Drop shadow', 'shape.shadow', { custom: true }),
      ),
      group(
        'Names',
        textInput('Your name', 'names.selfName', 'Leave empty to use your Autodarts name.'),
        check("Hide opponents' names", 'names.hideOpponents'),
        when(() => style.names.hideOpponents, textInput('Show them as', 'names.opponentLabel', '', 'Opponent')),
        el('p', 'muted small', 'Adapt detects which player you are from your Autodarts session (see Adapt → Settings). Several opponents are numbered, e.g. “Opponent 1”.'),
      ),
      group('Show', shows),
      group(
        'Event bar',
        check('Show an event bar', 'event.enabled'),
        textInput('Title', 'event.title', 'e.g. Friday Night Darts · Leg practice'),
        textInput('Subtitle', 'event.subtitle', 'e.g. Live from the garage'),
        segmented('Position', 'event.position', [['top', 'Above'], ['bottom', 'Below']]),
        segmented('Alignment', 'event.align', [['left', 'Left'], ['center', 'Centre'], ['right', 'Right']]),
        segmented('Background', 'event.style', [['panel', 'Like the board'], ['accent', 'Accent colour'], ['custom', 'Custom']]),
        when(
          () => style.event.style === 'custom',
          color('Background', 'event.bg', 'event.bgOpacity', {}),
          color('Title colour', 'event.titleColor', null, {}),
          color('Subtitle colour', 'event.subtitleColor', null, {}),
        ),
        when(() => style.event.style !== 'accent', check('Accent stripe on the left', 'event.stripe')),
        check('Uppercase', 'event.uppercase'),
        range('Title size', 'event.titleSize', 10, 72, 'px'),
        range('Subtitle size', 'event.subtitleSize', 8, 48, 'px'),
      ),
      group(
        'Text sizes',
        range('Player names', 'sizes.name', 10, 72, 'px'),
        select('Name weight', 'sizes.nameWeight', S.NAME_WEIGHTS.map(([w, l]) => [String(w), l]), { number: true }),
        range('Remaining score', 'sizes.remaining', 14, 120, 'px'),
        range('Legs / sets / stats', 'sizes.stats', 8, 40, 'px'),
        range('Header line', 'sizes.header', 8, 36, 'px'),
        range('Current darts', 'sizes.turn', 8, 40, 'px'),
        el('p', 'muted small', 'Sizes are before the overall Scale (Shape & size), which multiplies everything.'),
        resetSizesButton(),
      ),
      group('Behaviour', check('Hide when no match is running', 'behavior.hideWhenIdle'), check('Flash on 180, bust and wins', 'behavior.animations')),
    );
  }

  // ---------------------------------------------------------------- preview controls
  function previewState(kind) {
    const s = JSON.parse(JSON.stringify(S.DEMO_STATE));
    if (kind === 'p2') {
      s.currentPlayerIndex = 1;
      s.currentTurn = { points: 26, busted: false, darts: [{ segment: 'S20' }, { segment: 'S5' }, { segment: 'S1' }] };
    } else if (kind === 'final') {
      s.finished = true;
      s.winnerIndex = 0;
      s.players[0].remaining = 0;
      s.players[0].legs = 2;
    }
    preview.setState(s);
    for (const b of document.querySelectorAll('#state-seg button')) b.setAttribute('aria-pressed', String(b.dataset.state === kind));
  }
  function wirePreview() {
    for (const b of document.querySelectorAll('#bg-seg button')) {
      b.addEventListener('click', () => {
        $('stage').className = `stage bg-${b.dataset.bg}`;
        for (const x of document.querySelectorAll('#bg-seg button')) x.setAttribute('aria-pressed', String(x === b));
      });
    }
    document.querySelector('#bg-seg [data-bg="checker"]').setAttribute('aria-pressed', 'true');
    for (const b of document.querySelectorAll('#state-seg button')) b.addEventListener('click', () => previewState(b.dataset.state));
    $('fx-180').addEventListener('click', () => preview.flash('highlight'));
    $('fx-bust').addEventListener('click', () => preview.flash('bust'));
    $('reset').addEventListener('click', async () => {
      try {
        style = await api.call('resetStyle');
        preview.setStyle(style);
        refreshAll();
        saveState('Reset to defaults', 'ok');
      } catch (err) {
        toast(err.message, true);
      }
    });
    previewState('p1');
  }

  async function boot() {
    if (!api || !api.hasKey) {
      $('fatal').hidden = false;
      $('fatal').textContent = 'Open this page from Adapt (Mods → Stream Scoreboard → Configure scoreboard).';
    }
    build();
    wirePreview();
    if (api && api.hasKey) {
      try {
        style = S.normalizeStyle((await api.call('getStyle')).style);
      } catch (err) {
        $('fatal').hidden = false;
        $('fatal').textContent = `Couldn’t load the style: ${err.message}`;
      }
    }
    preview.setStyle(style);
    refreshAll();
  }

  void boot();
})();
