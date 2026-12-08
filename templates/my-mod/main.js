// Starter mod for Adapt. Copy this folder, then rename it AND the "id" in manifest.json (they must match).
//
// It shows one of each thing a mod can do. Each part below is marked with what it needs; delete the parts you don't
// want, together with what the marker names (a permission in manifest.json, a manifest entry, files). Ask for as few
// permissions as you can: users see every one before they turn your mod on. `adapt --check-mod <folder>` warns about
// permissions your code no longer uses.
//
// Not in here, on purpose:
//   - WLED lights (`wled` permission, ctx.wled): see the bundled wled-controller mod.
//   - Raw Autodarts traffic (`raw_frames`): it contains other players' usernames. Use game events instead.
// Rules for mods: docs/GUIDELINES.md. Full API: docs/MODMAKER.md.

// ── Settings page ─── needs: "storage" permission, manifest "pages", pages/ ──────────────────────────────────────────
// Settings that need more than the simple form on the mod card (here a colour) live in ctx.storage, are edited by
// pages/config.html through ctx.pages.handle(), and are checked here: never trust what a page sends.
// ctx.storage is for settings only. Never keep throws, scores or results there: that is building statistics, which
// mods must not do (docs/GUIDELINES.md). React to the game while it happens, then let it go.

const DEFAULT_LOOK = { message: '180!', color: '#00c2a8' };

function normalizeLook(raw) {
  const c = raw && typeof raw === 'object' ? raw : {};
  return {
    message: typeof c.message === 'string' && c.message.trim() && c.message.length <= 40 ? c.message.trim() : DEFAULT_LOOK.message,
    color: typeof c.color === 'string' && /^#[0-9a-f]{6}$/i.test(c.color) ? c.color.toLowerCase() : DEFAULT_LOOK.color,
  };
}

let look = normalizeLook(null);
let celebration = null; // { id, who } — the last one, for the display
let celebrations = 0;

module.exports = {
  init(ctx) {
    look = normalizeLook(ctx.storage.get('look'));
    ctx.pages.handle('getLook', () => ({ look }));
    ctx.pages.handle('saveLook', (raw) => {
      look = normalizeLook(raw);
      ctx.storage.set('look', look);
      sendToDisplay(ctx);
      return look;
    });

    // ── Simple settings ─── needs: manifest "settingsSchema" ───────────────────────────────────────────────────────
    // Adapt draws the form on the mod card and checks the values; ctx.settings always matches the schema.
    ctx.onSettingsChange(() => sendToDisplay(ctx));

    // ── Game events ─── needs: "events" permission ─────────────────────────────────────────────────────────────────
    ctx.status.set('Waiting for a 180');
    ctx.on('turn_complete', (turn) => {
      if (turn.busted || turn.total !== 180) return;
      celebrate(ctx, turn.player ?? 'Someone');
    });

    // ── Button on the mod card ─── needs: manifest "actions" ───────────────────────────────────────────────────────
    ctx.onAction('test', () => celebrate(ctx, 'Test'));

    // ── Your stats from Autodarts ─── needs: "stats" permission ────────────────────────────────────────────────────
    // What the Statistics page in Autodarts shows, fetched and cached by Adapt (refreshed at most every 15 minutes).
    // Nothing is there until the user has opened that page once: always handle null. Never fetch stats yourself.
    ctx.stats.onChange(() => sendToDisplay(ctx));

    sendToDisplay(ctx);
  },
  destroy() {
    // Clear timers and intervals here if you create any. You have 1 second.
  },
};

function celebrate(ctx, who) {
  if (!ctx.settings.celebrate) return;
  celebrations++;
  celebration = { id: celebrations, who };
  ctx.status.set(`${look.message} ${who}`);
  ctx.log.info(`${look.message} ${who}`);
  sendToDisplay(ctx);
}

/** The user's average for the chosen mode, as their stats page shows it, or null. */
function myAverage(ctx) {
  const mode = ctx.settings.statsMode;
  if (mode === 'off') return null;
  const s = ctx.stats.get(mode);
  // Field names are Autodarts' own and can change: use ?. and check the type.
  const value = mode === 'cricket' ? s?.data?.average?.mpr : s?.data?.average?.average;
  return {
    label: mode === 'cricket' ? 'My MPR' : 'My average',
    value: typeof value === 'number' ? value.toFixed(mode === 'cricket' ? 2 : 1) : null,
  };
}

// ── Display ─── needs: "display" permission, manifest "displays", displays/ ─────────────────────────────────────────
// A page shown outside Adapt: OBS, a TV, a tablet, a window. It gets game events by itself (with the "events"
// permission), and draws them on Adapt's dartboard (/adapt/board.js); everything else it needs, main.js sends. The
// last thing sent is replayed when a display connects.
function sendToDisplay(ctx) {
  ctx.display.send({ look, celebration, average: myAverage(ctx) });
}
