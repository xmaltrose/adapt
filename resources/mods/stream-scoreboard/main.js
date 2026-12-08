// Stream Scoreboard — stores the display style and pushes it to every connected display (OBS, display windows).
const S = require('./displays/render.js');

let style = S.normalizeStyle(null);

module.exports = {
  init(ctx) {
    style = S.normalizeStyle(ctx.storage.get('style'));
    ctx.display.send({ type: 'style', style });

    ctx.pages.handle('getStyle', () => ({ style, themes: Object.fromEntries(Object.entries(S.THEMES).map(([k, t]) => [k, t.label])) }));
    ctx.pages.handle('saveStyle', (raw) => {
      style = S.normalizeStyle(raw);
      ctx.storage.set('style', style);
      ctx.display.send({ type: 'style', style });
      return style;
    });
    ctx.pages.handle('resetStyle', () => {
      style = S.normalizeStyle(null);
      ctx.storage.set('style', style);
      ctx.display.send({ type: 'style', style });
      return style;
    });
  },
};
