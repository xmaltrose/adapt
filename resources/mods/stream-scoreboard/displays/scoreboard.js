// Stream Scoreboard display glue: feed → renderer. The style comes from main.js (ctx.display.send) and can be
// overridden per OBS source with URL options.
(() => {
  const S = window.Scoreboard;
  const adapt = window.adapt;
  const params = adapt ? adapt.params : new URLSearchParams(location.search);
  const board = S.createScoreboard(document.getElementById('root'));
  let base = S.normalizeStyle(null);

  /** URL options win over the saved style, so different OBS scenes can differ. */
  function withUrlOverrides(style) {
    let s = style;
    const theme = params.get('theme');
    if (theme && S.THEMES[theme]) s = S.applyTheme(s, theme);
    const scale = Number(params.get('scale'));
    if (scale) s = { ...s, shape: { ...s.shape, scale: Math.round(scale * 100) } };
    const accent = params.get('accent');
    if (accent && /^[0-9a-fA-F]{6}$/.test(accent)) s = { ...s, colors: { ...s.colors, accent: `#${accent}` } };
    if (params.get('averages') === '0') s = { ...s, show: { ...s.show, averages: false } };
    return S.normalizeStyle(s);
  }
  const applyStyle = () => board.setStyle(withUrlOverrides(base));
  applyStyle();

  if (params.get('demo') === '1' || !adapt) {
    board.setForceVisible(true);
    board.setState(S.DEMO_STATE);
    if (adapt) adapt.onData((d) => d && d.type === 'style' && ((base = d.style), applyStyle()));
    return;
  }

  adapt.onData((d) => {
    if (d && d.type === 'style') {
      base = d.style;
      applyStyle();
    }
  });
  adapt.on('match_state', (s) => board.setState(s));
  adapt.on('turn_complete', (t) => {
    if (t.total === 180) board.flash('highlight');
  });
  adapt.on('match_event', (e) => {
    if (e.type === 'bust') board.flash('bust');
    if (e.type === 'leg_won' || e.type === 'set_won' || e.type === 'match_won') setTimeout(() => board.flash('highlight'), 50);
  });
  adapt.onStatus((st) => board.setActive(st.active));
})();
