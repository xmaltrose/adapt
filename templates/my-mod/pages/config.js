// Settings page built from the Adapt UI kit (window.AdaptUI) and the page API (window.adaptPage).
// It opens inside Adapt's window, so lay it out for any size.
(async () => {
  const ui = window.AdaptUI;
  const main = document.getElementById('main');
  const indicator = ui.saveIndicator(document.getElementById('save'));

  let look;
  try {
    ({ look } = await adaptPage.call('getLook'));
  } catch (err) {
    main.replaceChildren(ui.h('div', { class: 'a-banner a-banner-bad', text: `Couldn’t load the settings: ${err.message}` }));
    return;
  }

  const saver = ui.autosave(async () => {
    look = await adaptPage.call('saveLook', look);
  }, { indicator });

  main.replaceChildren(
    ui.card(
      'Celebration',
      ui.field('Message', ui.input({ value: look.message, maxLength: 40, onInput: (v) => ((look.message = v), saver.schedule()) }), {
        hint: 'Shown on the mod card and on the display, with the player’s name.',
      }),
      ui.color(look.color, (v) => ((look.color = v), saver.schedule()), { label: 'Colour on the display' }),
    ),
    ui.card(
      null,
      ui.h('p', {
        class: 'a-hint',
        text: 'Simpler options (celebrate at all, which average to show) are on the mod card: Adapt draws those from settingsSchema in manifest.json. Use a page like this one for anything richer.',
      }),
    ),
  );
})();
