// WLED Live Effects — configuration page. Talks to main.js through adaptPage.call(method, params).
// Everything from devices (preset/effect names) is rendered with textContent.
(() => {
  const api = window.adaptPage;
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  };
  const button = (label, cls, onClick) => {
    const b = el('button', cls, label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  };

  // ---------------------------------------------------------------- colour helpers
  const toHex = (c) => `#${c.map((x) => x.toString(16).padStart(2, '0')).join('')}`;
  const fromHex = (h) => {
    const m = /^#?([0-9a-f]{6})$/i.exec(h || '');
    if (!m) return [255, 255, 255];
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const SWATCHES = ['#ff0000', '#ff6a00', '#ffb300', '#ffe600', '#7cff00', '#00ff3c', '#00ffd5', '#00a2ff', '#0026ff', '#8000ff', '#ff00d4', '#ffffff'];

  // ---------------------------------------------------------------- state
  let config = null;
  let events = [];
  const deviceInfo = new Map(); // host -> info | { error }
  let presetsCache = null; // [{id,name,playlist}]
  let fxCache = null; // { effects, palettes }
  /** Loading state of the lists read from the first device: idle | loading | ready | error. */
  const lists = { presets: { state: 'idle', error: '' }, fx: { state: 'idle', error: '' } };

  /** Kit-styled "loading…" row. */
  function loadingRow(text, tag = 'div') {
    const row = el(tag, 'a-loading');
    row.setAttribute('role', 'status');
    const sp = el('span', 'a-spinner');
    sp.setAttribute('aria-hidden', 'true');
    row.append(sp, el('span', '', text));
    return row;
  }

  /** Turn low-level network errors into something a player understands. */
  function friendlyError(host, message) {
    if (/fetch failed|no answer|ECONNREFUSED|EHOSTUNREACH|ENOTFOUND|timed out|did not answer/i.test(message || '')) {
      return `Couldn’t reach ${host}. Is the WLED device switched on and on the same network?`;
    }
    return message || 'Something went wrong.';
  }

  /** Kit-styled error row with a retry button. */
  function errorRow(text, onRetry, tag = 'div') {
    const row = el(tag, 'list-error');
    row.append(el('span', '', text), button('Try again', 'a-btn a-btn-sm', onRetry));
    return row;
  }

  // ---------------------------------------------------------------- toast / save state
  let toastTimer;
  function toast(msg, bad = false) {
    const t = $('toast');
    t.textContent = msg;
    t.className = `toast${bad ? ' bad' : ''}`;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), 3500);
  }
  function saveState(text, cls = '') {
    const s = $('save-state');
    s.textContent = text;
    s.className = `save-state ${cls}`;
  }

  let saveTimer;
  function save() {
    saveState('Saving…');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      try {
        config = await api.call('saveConfig', config);
        saveState('All changes saved', 'ok');
      } catch (err) {
        saveState('Not saved', 'bad');
        toast(err.message, true);
      }
    }, 250);
  }

  // ---------------------------------------------------------------- action chips
  function actionChip(action, holdMs) {
    const chip = el('span', 'chip');
    if (!action) {
      chip.classList.add('none');
      chip.append(el('span', 't', 'Not set'));
      return chip;
    }
    if (action.type === 'preset') {
      chip.append(el('span', 'ico', '★'), el('span', 't', `Preset ${action.id}${action.name ? ` · ${action.name}` : ''}`));
    } else if (action.type === 'color') {
      const sw = el('span', 'sw');
      sw.style.background = toHex(action.color);
      chip.append(sw, el('span', 't', `Solid ${toHex(action.color)}${action.brightness ? ` · ${Math.round((action.brightness / 255) * 100)}%` : ''}`));
    } else if (action.type === 'effect') {
      chip.append(el('span', 'ico', '✦'), el('span', 't', action.name || `Effect ${action.fx}`));
      for (const c of action.colors || []) {
        const sw = el('span', 'sw');
        sw.style.background = toHex(c);
        chip.append(sw);
      }
    } else if (action.type === 'off') {
      chip.append(el('span', 'ico', '○'), el('span', 't', 'Lights off'));
    }
    if (holdMs !== null && holdMs !== undefined) chip.append(el('span', 'hold', `· ${holdMs / 1000}s`));
    return chip;
  }

  // ---------------------------------------------------------------- devices
  async function loadDevice(host) {
    try {
      deviceInfo.set(host, await api.call('device', { host }));
    } catch (err) {
      deviceInfo.set(host, { error: err.message });
    }
    renderDevices();
  }

  function renderDevices() {
    const list = $('devices');
    if (config.devices.length === 0) {
      list.replaceChildren(el('li', 'empty', 'No device yet. Click “Find devices” or enter the IP address of your WLED controller.'));
      return;
    }
    list.replaceChildren(
      ...config.devices.map((host, i) => {
        const info = deviceInfo.get(host);
        const li = el('li', 'device');
        const dot = info ? el('span', `dot ${info.error ? 'bad' : 'ok'}`) : el('span', 'a-spinner');
        if (!info) dot.setAttribute('aria-hidden', 'true');
        const grow = el('div', 'grow');
        grow.append(el('div', 'name', info && !info.error ? info.name : host));
        grow.append(
          el(
            'div',
            'meta',
            !info ? `${host} · checking…` : info.error ? `${host} · not reachable — is it switched on and on the same network?` : `${host} · ${info.leds ?? '?'} LEDs · WLED ${info.version}${i === 0 ? ' · presets & effects are read from this device' : ''}`,
          ),
        );
        li.append(
          dot,
          grow,
          button('Retry', 'a-btn a-btn-sm a-btn-ghost', () => void loadDevice(host)),
          button('Remove', 'a-btn a-btn-sm a-btn-ghost', () => {
            config.devices = config.devices.filter((h) => h !== host);
            if (i === 0) resetLists();
            renderDevices();
            save();
          }),
        );
        return li;
      }),
    );
  }

  function addDevice(host) {
    const h = String(host || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
    if (!/^[a-z0-9.-]+(:\d{1,5})?$/.test(h)) return toast('That doesn’t look like an IP address or hostname', true);
    if (config.devices.includes(h)) return toast('Already added');
    if (config.devices.length >= 8) return toast('Up to 8 devices', true);
    config.devices.push(h);
    if (config.devices.length === 1) {
      resetLists();
      void ensureLists();
    }
    renderDevices();
    save();
    void loadDevice(h);
  }

  async function discover() {
    const discoverBtn = $('discover');
    discoverBtn.disabled = true;
    const sp = el('span', 'a-spinner');
    sp.setAttribute('aria-hidden', 'true');
    discoverBtn.replaceChildren(sp, document.createTextNode(' Searching…'));
    const found = $('found');
    try {
      const list = (await api.call('discover')).filter((d) => !config.devices.includes(d.host));
      found.hidden = list.length === 0;
      found.replaceChildren(
        ...list.map((d) => {
          const li = el('li');
          const grow = el('div', 'grow');
          grow.append(el('strong', '', d.name), document.createTextNode(` · ${d.host}`));
          li.append(
            grow,
            button('Add', 'discoverBtn discoverBtn-sm', () => {
              addDevice(d.host);
              li.remove();
              if (!found.children.length) found.hidden = true;
            }),
          );
          return li;
        }),
      );
      toast(list.length ? `Found ${list.length} new device${list.length === 1 ? '' : 's'}` : 'No new WLED devices found — enter the IP manually');
    } catch (err) {
      toast(err.message, true);
    } finally {
      discoverBtn.disabled = false;
      discoverBtn.textContent = 'Find devices';
    }
  }

  // ---------------------------------------------------------------- effects list
  function renderEffects() {
    const wrap = $('effects');
    const groups = [];
    for (const ev of events) {
      let g = groups.find((x) => x.name === ev.group);
      if (!g) groups.push((g = { name: ev.group, items: [] }));
      g.items.push(ev);
    }
    wrap.replaceChildren(
      ...groups.flatMap((g) => [
        el('div', 'group-title', g.name),
        ...g.items.map((ev) => {
          const e = config.effects[ev.key];
          const row = el('div', 'effect-row');
          const label = el('div', 'ev');
          label.append(el('div', 'ev-label', ev.label));
          if (ev.hint) label.append(el('div', 'ev-hint', ev.hint));
          const slot = el('div', 'chip-slot');
          slot.append(actionChip(e.action, e.holdMs));
          const acts = el('div', 'row-actions');
          acts.append(button(e.action ? 'Edit' : 'Choose…', 'a-btn a-btn-sm', () => openEditor(ev.key)));
          const test = button('Test', 'a-btn a-btn-sm a-btn-ghost', () => void preview(e.action, e.holdMs));
          test.disabled = !e.action;
          acts.append(test);
          row.append(label, slot, acts);
          return row;
        }),
      ]),
    );
  }

  // ---------------------------------------------------------------- idle looks
  const LOOKS = {
    idle: { label: 'Idle (fallback)', hint: 'No match, or no turn-specific look set', title: 'Idle look (fallback)' },
    idleSelf: { label: 'Your turn', hint: 'While it is your turn', title: 'Idle — your turn' },
    idleOpponent: { label: "Opponent's turn", hint: 'While anyone else is throwing', title: "Idle — opponent's turn" },
  };
  const isLookKey = (key) => key in LOOKS || key.startsWith('player:');
  function actionOf(key) {
    if (key in LOOKS) return config[key];
    if (key.startsWith('player:')) return config.playerLooks[Number(key.slice(7))]?.action ?? null;
    return config.effects[key].action;
  }
  function setActionOf(key, action) {
    if (key in LOOKS) config[key] = action;
    else if (key.startsWith('player:')) config.playerLooks[Number(key.slice(7))].action = action;
  }

  function lookRow(key, labelNode, hint) {
    const row = el('div', 'effect-row');
    const label = el('div', 'ev');
    label.append(labelNode);
    if (hint) label.append(el('div', 'ev-hint', hint));
    const slot = el('div', 'chip-slot');
    slot.append(actionChip(actionOf(key), null));
    const acts = el('div', 'row-actions');
    acts.append(button(actionOf(key) ? 'Edit' : 'Choose…', 'a-btn a-btn-sm', () => void openEditor(key)));
    const test = button('Test', 'a-btn a-btn-sm a-btn-ghost', () => void preview(actionOf(key), null));
    test.disabled = !actionOf(key);
    acts.append(test);
    row.append(label, slot, acts);
    return { row, acts };
  }

  function renderIdle() {
    $('idle-rows').replaceChildren(...Object.entries(LOOKS).map(([key, l]) => lookRow(key, el('div', 'ev-label', l.label), l.hint).row));
    $('player-rows').replaceChildren(
      ...config.playerLooks.map((pl, i) => {
        const input = el('input', 'a-input name-input');
        input.type = 'text';
        input.placeholder = 'Player name';
        input.value = pl.name;
        input.setAttribute('list', 'player-names');
        input.spellcheck = false;
        input.addEventListener('change', () => {
          config.playerLooks[i].name = input.value.trim();
          save();
        });
        const { row, acts } = lookRow(`player:${i}`, input, null);
        acts.append(
          button('Remove', 'a-btn a-btn-sm a-btn-ghost', () => {
            config.playerLooks.splice(i, 1);
            renderIdle();
            save();
          }),
        );
        return row;
      }),
    );
    if (!config.playerLooks.length) $('player-rows').replaceChildren(el('div', 'empty small', 'None yet — e.g. a colour for a regular opponent or a family member.'));
    $('add-player').disabled = config.playerLooks.length >= 16;
    $('revert').value = String(config.revertMs / 1000);
    $('instant').checked = config.instant;
    $('takeout-hold').checked = config.takeoutHold;
  }

  async function refreshPlayers() {
    try {
      const { self, players } = await api.call('players');
      $('self-hint').textContent = self
        ? `You are “${self}” — detected by Adapt from your Autodarts session (change it in Adapt → Settings).`
        : 'Adapt doesn’t know which player you are yet — it finds out during your next match (or set it in Adapt → Settings). Until then the fallback idle look is used.';
      $('player-names').replaceChildren(
        ...players.map((n) => {
          const o = el('option');
          o.value = n;
          return o;
        }),
      );
    } catch {
      /* the mod may not be running yet */
    }
  }

  async function preview(action, holdMs) {
    if (!action) return;
    try {
      await api.call('preview', { action, holdMs: holdMs ?? null });
    } catch (err) {
      toast(err.message, true);
    }
  }

  // ---------------------------------------------------------------- editor
  const ed = { key: null, draft: null, tab: 'preset' };

  function resetLists() {
    presetsCache = fxCache = null;
    lists.presets = { state: 'idle', error: '' };
    lists.fx = { state: 'idle', error: '' };
  }

  /** Re-render the editor tab if it is open (lists arrive in the background). */
  function refreshOpenEditor() {
    if ($('editor').open) renderTab();
  }

  /** Load presets and effects from the first device, in parallel. Safe to call repeatedly. */
  function ensureLists() {
    const host = config.devices[0];
    if (!host) return Promise.resolve();
    const jobs = [];
    if (lists.presets.state === 'idle' || lists.presets.state === 'error') {
      lists.presets = { state: 'loading', error: '' };
      jobs.push(
        api.call('presets', { host }).then(
          (p) => {
            if (config.devices[0] !== host) return;
            presetsCache = p;
            lists.presets = { state: 'ready', error: '' };
          },
          (err) => {
            if (config.devices[0] !== host) return;
            lists.presets = { state: 'error', error: err.message };
          },
        ),
      );
    }
    if (lists.fx.state === 'idle' || lists.fx.state === 'error') {
      lists.fx = { state: 'loading', error: '' };
      jobs.push(
        api.call('effects', { host }).then(
          (f) => {
            if (config.devices[0] !== host) return;
            fxCache = f;
            lists.fx = { state: 'ready', error: '' };
          },
          (err) => {
            if (config.devices[0] !== host) return;
            lists.fx = { state: 'error', error: err.message };
          },
        ),
      );
    }
    if (!jobs.length) return Promise.resolve();
    refreshOpenEditor();
    return Promise.all(jobs).then(refreshOpenEditor);
  }

  function retryLists() {
    if (lists.presets.state === 'error') lists.presets.state = 'idle';
    if (lists.fx.state === 'error') lists.fx.state = 'idle';
    void ensureLists();
  }

  async function openEditor(key) {
    ed.key = key;
    const current = actionOf(key);
    ed.draft = current ? JSON.parse(JSON.stringify(current)) : { type: 'preset' };
    const ev = events.find((x) => x.key === key);
    $('ed-title').textContent = key in LOOKS
      ? LOOKS[key].title
      : key.startsWith('player:')
        ? `Idle — ${config.playerLooks[Number(key.slice(7))]?.name || 'this player'}'s turn`
        : `When: ${ev ? ev.label : key}`;
    $('hold-wrap').hidden = isLookKey(key);
    const hold = isLookKey(key) ? null : config.effects[key].holdMs;
    $('hold').value = hold === null || hold === undefined ? '' : String(hold / 1000);
    $('ed-clear').hidden = !current;
    $('editor').showModal();
    selectTab(ed.draft.type === 'color' || ed.draft.type === 'effect' || ed.draft.type === 'off' ? ed.draft.type : 'preset');
    document.querySelector(`.tabs button[data-tab="${ed.tab}"]`)?.focus();
    void ensureLists();
    renderTab();
  }

  function selectTab(tab) {
    ed.tab = tab;
    for (const b of document.querySelectorAll('.tabs button')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
    for (const p of document.querySelectorAll('.tab-panel')) p.classList.toggle('active', p.dataset.panel === tab);
    if (ed.draft.type !== tab) {
      if (tab === 'color') ed.draft = { type: 'color', color: [255, 0, 0], brightness: 255 };
      else if (tab === 'off') ed.draft = { type: 'off' };
      else if (tab === 'preset') ed.draft = { type: 'preset' };
      else if (tab === 'effect') ed.draft = { type: 'effect' };
    }
    renderTab();
    livePreview();
  }

  function renderTab() {
    if (ed.tab === 'preset') renderPresets();
    else if (ed.tab === 'color') renderColor();
    else if (ed.tab === 'effect') renderFx();
  }

  function noDeviceNote(target) {
    target.replaceChildren(el('li', 'empty', 'Add a WLED device first — presets and effects are read from it.'));
  }

  function renderPresets() {
    const list = $('preset-list');
    if (!config.devices.length) return noDeviceNote(list);
    $('preset-empty').hidden = true;
    if (lists.presets.state === 'loading' || lists.presets.state === 'idle') {
      list.replaceChildren(loadingRow(`Loading saved presets from ${config.devices[0]}…`, 'li'));
      return;
    }
    if (lists.presets.state === 'error') {
      list.replaceChildren(errorRow(friendlyError(config.devices[0], lists.presets.error), retryLists, 'li'));
      return;
    }
    const q = $('preset-search').value.trim().toLowerCase();
    const items = (presetsCache || []).filter((p) => !q || p.name.toLowerCase().includes(q) || String(p.id) === q);
    $('preset-empty').hidden = (presetsCache || []).length > 0;
    $('preset-empty').textContent = 'This device has no saved presets yet. Create them in the WLED app, or use Colour/Effect.';
    list.replaceChildren(
      ...items.map((p) => {
        const li = el('li');
        const b = button('', '', () => {
          ed.draft = { type: 'preset', id: p.id, name: p.name };
          renderPresets();
          livePreview();
        });
        b.setAttribute('aria-pressed', String(ed.draft.type === 'preset' && ed.draft.id === p.id));
        b.append(el('span', 'id', `#${p.id}`), el('span', '', p.name));
        if (p.playlist) b.append(el('span', 'tag', 'playlist'));
        li.append(b);
        return li;
      }),
    );
  }

  function renderColor() {
    const d = ed.draft;
    $('color-input').value = toHex(d.color);
    $('color-bri').value = String(d.brightness ?? 255);
    $('color-bri-out').textContent = `${Math.round(((d.brightness ?? 255) / 255) * 100)}%`;
    $('swatches').replaceChildren(
      ...SWATCHES.map((hex) => {
        const b = button('', '', () => {
          ed.draft.color = fromHex(hex);
          renderColor();
          livePreview();
        });
        b.style.background = hex;
        b.title = hex;
        b.setAttribute('aria-label', hex);
        return b;
      }),
    );
  }

  function renderFx() {
    const list = $('fx-list');
    const controls = $('fx-controls');
    if (!config.devices.length) {
      noDeviceNote(list);
      controls.replaceChildren();
      return;
    }
    if (lists.fx.state === 'loading' || lists.fx.state === 'idle') {
      list.replaceChildren(loadingRow(`Loading effects from ${config.devices[0]}…`, 'li'));
      controls.replaceChildren(el('p', 'muted', 'The effect list is loading — this can take a few seconds.'));
      return;
    }
    if (lists.fx.state === 'error') {
      list.replaceChildren(errorRow(friendlyError(config.devices[0], lists.fx.error), retryLists, 'li'));
      controls.replaceChildren();
      return;
    }
    const q = $('fx-search').value.trim().toLowerCase();
    const show2D = $('fx-2d').checked;
    const all = (fxCache && fxCache.effects) || [];
    const items = all.filter((f) => (show2D || !f.only2D || f.id === ed.draft.fx) && (!q || f.name.toLowerCase().includes(q)));
    list.replaceChildren(
      ...items.map((f) => {
        const li = el('li');
        const b = button('', '', () => {
          const prev = ed.draft;
          ed.draft = {
            type: 'effect',
            fx: f.id,
            name: f.name,
            speed: f.defaults.speed ?? prev.speed ?? 128,
            intensity: f.defaults.intensity ?? prev.intensity ?? 128,
            brightness: prev.brightness ?? 255,
            ...(f.palette ? { palette: f.defaults.palette ?? prev.palette ?? 0 } : {}),
            ...(f.colors.length ? { colors: f.colors.map((_, i) => (prev.colors && prev.colors[i]) || [[255, 160, 0], [0, 0, 0], [0, 0, 255]][i]) } : {}),
          };
          renderFx();
          livePreview();
        });
        b.setAttribute('aria-pressed', String(ed.draft.type === 'effect' && ed.draft.fx === f.id));
        b.append(el('span', 'id', `#${f.id}`), el('span', '', f.name));
        if (f.audio) b.append(el('span', 'tag', 'audio'));
        else if (f.only2D) b.append(el('span', 'tag', '2D'));
        li.append(b);
        return li;
      }),
    );

    const fx = all.find((f) => f.id === ed.draft.fx);
    if (!fx) {
      controls.replaceChildren(el('p', 'muted', 'Pick an effect on the left. Rainbow, Colorloop, Breathe, Fireworks and Chase are good starting points.'));
      return;
    }
    const nodes = [el('h3', '', fx.name)];
    if (fx.audio) nodes.push(el('p', 'muted small', 'Audio-reactive: needs a WLED build with a microphone to move.'));
    const slider = (label, key, min = 0, max = 255) => {
      const l = el('label', 'slider');
      const input = el('input');
      input.type = 'range';
      input.min = String(min);
      input.max = String(max);
      input.value = String(ed.draft[key] ?? 128);
      const out = el('output', '', input.value);
      input.addEventListener('input', () => {
        ed.draft[key] = Number(input.value);
        out.textContent = input.value;
        livePreview();
      });
      l.append(el('span', '', label), input, out);
      return l;
    };
    if (fx.sliders[0]) nodes.push(slider(fx.sliders[0], 'speed'));
    if (fx.sliders[1]) nodes.push(slider(fx.sliders[1], 'intensity'));
    nodes.push(slider('Brightness', 'brightness', 1));
    if (fx.palette && fxCache.palettes.length) {
      const f = el('label', 'field');
      const sel = el('select', 'a-select');
      for (const p of fxCache.palettes) {
        const o = el('option', '', p.name);
        o.value = String(p.id);
        sel.append(o);
      }
      sel.value = String(ed.draft.palette ?? 0);
      sel.addEventListener('change', () => {
        ed.draft.palette = Number(sel.value);
        livePreview();
      });
      f.append(el('span', '', 'Palette'), sel);
      nodes.push(f);
    }
    if (fx.colors.length) {
      const row = el('div', 'colors');
      fx.colors.forEach((label, i) => {
        const l = el('label');
        const input = el('input');
        input.type = 'color';
        input.value = toHex((ed.draft.colors && ed.draft.colors[i]) || [255, 255, 255]);
        input.addEventListener('input', () => {
          ed.draft.colors = ed.draft.colors || [];
          ed.draft.colors[i] = fromHex(input.value);
          livePreview();
        });
        l.append(el('span', '', label), input);
        row.append(l);
      });
      nodes.push(row);
    }
    controls.replaceChildren(...nodes);
  }

  function draftValid() {
    const d = ed.draft;
    return (d.type === 'preset' && Number.isInteger(d.id)) || (d.type === 'color' && d.color) || (d.type === 'effect' && Number.isInteger(d.fx)) || d.type === 'off';
  }

  function holdMs() {
    const v = $('hold').value.trim();
    if (v === '' || isLookKey(ed.key)) return null;
    const n = Math.round(Number(v) * 1000);
    return Number.isFinite(n) && n >= 0 ? Math.min(n, 600000) : null;
  }

  let liveTimer;
  function livePreview() {
    if (!$('live').checked || !draftValid()) return;
    clearTimeout(liveTimer);
    liveTimer = setTimeout(() => void preview(ed.draft, holdMs()), 300);
  }

  function closeEditor() {
    clearTimeout(liveTimer);
    $('editor').close();
  }

  function commit(action) {
    if (isLookKey(ed.key)) setActionOf(ed.key, action);
    else config.effects[ed.key] = { action, holdMs: action ? holdMs() : null };
    closeEditor();
    renderIdle();
    renderEffects();
    save();
  }

  // ---------------------------------------------------------------- wiring
  function wire() {
    $('discover').addEventListener('click', () => void discover());
    $('add-device').addEventListener('submit', (e) => {
      e.preventDefault();
      addDevice($('add-host').value);
      $('add-host').value = '';
    });
    $('add-player').addEventListener('click', () => {
      config.playerLooks.push({ name: '', action: null });
      renderIdle();
      $('player-rows').querySelector('.effect-row:last-child input')?.focus();
    });
    $('idle-apply').addEventListener('click', () => void api.call('idle').catch((err) => toast(err.message, true)));
    $('revert').addEventListener('change', () => {
      const n = Math.round(Number($('revert').value) * 1000);
      config.revertMs = Number.isFinite(n) && n >= 0 ? Math.min(n, 600000) : 3000;
      save();
    });
    $('instant').addEventListener('change', () => {
      config.instant = $('instant').checked;
      save();
    });
    $('takeout-hold').addEventListener('change', () => {
      config.takeoutHold = $('takeout-hold').checked;
      save();
    });
    for (const b of document.querySelectorAll('.tabs button')) b.addEventListener('click', () => selectTab(b.dataset.tab));
    $('preset-search').addEventListener('input', renderPresets);
    $('fx-search').addEventListener('input', renderFx);
    $('fx-2d').addEventListener('change', renderFx);
    $('color-input').addEventListener('input', () => {
      ed.draft.color = fromHex($('color-input').value);
      livePreview();
    });
    $('color-bri').addEventListener('input', () => {
      ed.draft.brightness = Number($('color-bri').value);
      $('color-bri-out').textContent = `${Math.round((ed.draft.brightness / 255) * 100)}%`;
      livePreview();
    });
    $('ed-preview').addEventListener('click', async () => {
      if (!draftValid()) return toast('Pick something first');
      const b = $('ed-preview');
      b.disabled = true;
      b.textContent = 'Sending…';
      try {
        await preview(ed.draft, holdMs());
      } finally {
        b.disabled = false;
        b.textContent = 'Preview on lights';
      }
    });
    $('ed-cancel').addEventListener('click', closeEditor);
    $('ed-clear').addEventListener('click', () => commit(null));
    $('ed-save').addEventListener('click', () => {
      if (!draftValid()) return toast('Pick a preset, colour or effect first');
      commit(JSON.parse(JSON.stringify(ed.draft)));
    });
    $('editor').addEventListener('cancel', () => clearTimeout(liveTimer));
  }

  async function boot() {
    if (!api || !api.hasKey) {
      $('page-loading').hidden = true;
      $('fatal').hidden = false;
      $('fatal').textContent = 'Open this page from Adapt (Mods → WLED Live Effects → Configure effects).';
      return;
    }
    wire();
    try {
      const res = await api.call('getConfig');
      config = res.config;
      events = res.events;
    } catch (err) {
      $('page-loading').hidden = true;
      $('fatal').hidden = false;
      $('fatal').textContent = `Couldn’t load the configuration: ${err.message}`;
      return;
    }
    $('page-loading').hidden = true;
    for (const sec of document.querySelectorAll('[data-after-load]')) sec.hidden = false;
    void ensureLists(); // prefetch, so the editor is ready when it opens
    renderDevices();
    renderIdle();
    renderEffects();
    for (const host of config.devices) void loadDevice(host);
    void refreshPlayers();
    setInterval(() => void refreshPlayers(), 5000);
  }

  void boot();
})();
