# Writing mods for Adapt

> Using an AI coding agent? Point it at [`MODMAKER.md`](MODMAKER.md) — a rule-first version of this guide with exact
> contracts and a self-check command. Adapt also places it in your mods folder as `AGENTS.md`.

A mod is a folder with a `manifest.json` and a `main.js` and/or display pages. Mods react to normalized game events;
they never touch the Autodarts page.

**Installing a mod (users):**
- **Double-click a `.adaptmod` file**. This works once Adapt is installed with the Windows or macOS installer or the Linux .deb; with the AppImage it needs a desktop integration tool. Or, in **Mods**, drop the mod’s `.adaptmod`/`.zip` (or its folder) onto **Install a mod**, or click **Choose file…**.
- Adapt shows what the mod can do. Pick **Install and turn on** or **Install only**.
- Installing a newer version of the same mod updates it.
- **Save as file** on a mod card exports it as a `.adaptmod` file (a zip) that others can install with a double-click. **Remove** moves it to the trash.
- Copying folders into the mods folder (**Open mods folder** → **Reload**) still works as a fallback.

**Sharing your mod:** zip the mod folder, either with `manifest.json` at the top of the zip or inside one folder; any folder name works. Adapt installs it into a folder named after the `id`. Rename the zip to `.adaptmod` so users can install it with a double-click.

> **Mods run code on the user's computer.** Mods are isolated from each other and from the app, so a broken
> mod can't freeze or crash it, but this is **not** a security sandbox. Users are asked to approve a mod's
> permissions before it runs. Only publish mods you'd run yourself.

## Ground rules

Adapt is unofficial, and its mods respect Autodarts' [Terms of Service](https://autodarts.com/legal/terms-app) and
[Autodarts Plus](https://docs.autodarts.com/getting-started/autodarts-plus/). Before you build, read
[`GUIDELINES.md`](GUIDELINES.md). In short:

- **Yes:**
  - react to your games while they happen: lights, sounds, effects, and score callers with free-to-use voices;
  - show the current match in stream overlays the way Autodarts shows it;
  - use it all for yourself, and share mods for free.
- **No:**
  - building statistics of your own: history, averages over time, counters, records, heatmaps, exports, or going
    through past matches. Showing what Autodarts' stats page shows is fine: use [`ctx.stats`](#your-autodarts-stats);
  - anything that is part of Plus: AI Referee, Advanced Statistics, the Premium caller's voice, custom darts, private
    tournaments, Killer and 121 Checkout;
  - caller voices you have no licence for, e.g. recordings of professional callers;
  - reaching Autodarts' servers directly (polling, scraping) or automating anything;
  - influencing games;
  - storing other players' data;
  - mods made for clubs or organisations, or to make money, without Autodarts' written consent.

`ctx.storage` is for settings, never for game data. `--check-mod` and the install prompt point out the common cases.

## Quick start

```text
mods/
  hello-darts/
    manifest.json
    main.js
```

```json
{
  "id": "hello-darts",
  "name": "Hello Darts",
  "version": "1.0.0",
  "sdkVersion": 1,
  "author": "You",
  "description": "Logs every 180.",
  "permissions": ["events"]
}
```

```js
// main.js — CommonJS
module.exports = {
  init(ctx) {
    ctx.on('turn_complete', (turn) => {
      if (turn.total === 180) ctx.log.info(`180 by ${turn.player}!`);
    });
  },
  destroy() {
    // optional: clean up timers. You get 1 second.
  },
};
```

Click **Reload mods**, enable the mod, and watch the **Console** tab.
You don't need a board to test: run Adapt with a recording (see [Testing](#testing)).

## manifest.json

| Field | Required | Notes |
|---|---|---|
| `id` | yes | Lowercase letters, digits, `.`, `_` or `-`. **Must equal the folder name.** |
| `name` | yes | Shown in the Mods tab (max 80 characters). |
| `version` | yes | `1.2.3` |
| `sdkVersion` | yes | `1` |
| `author`, `description` | no | Shown in the Mods tab. |
| `permissions` | no | See below. Anything not listed is refused at runtime. |
| `main` | no | Entry script. Defaults to `main.js` if that file exists. |
| `settingsSchema` | no | Settings form that Adapt generates for you. |
| `actions` | no | Buttons on the mod's card, e.g. "Test". |
| `displays` | no | Pages shown outside Adapt: OBS, a TV or tablet, a window. |
| `pages` | no | Interactive pages (e.g. a configuration UI) opened from the mod card. Need a `main.js`. |

### Permissions

| Permission | Gives access to | Shown to users as |
|---|---|---|
| `events` | `ctx.on(...)` for game events; game events in display feeds | Sees your throws, turns and match events |
| `raw_frames` | `ctx.on('raw_ws_frame')` | Sees raw Autodarts traffic, including usernames |
| `storage` | `ctx.storage` (settings and setup, never game data) | Saves its own data on this computer |
| `wled` | `ctx.wled` | Controls WLED lights on your network |
| `network` | (reserved for direct LAN access) | Can talk to other devices on your network |
| `display` | `displays`, `ctx.display.send` | Shows pages outside Adapt, e.g. a stream overlay or a scoreboard on a TV |
| `stats` | [`ctx.stats`](#your-autodarts-stats) | Sees your Autodarts statistics, as your stats page shows them |
| `camera` | `board_image` events; images in displays via `adapt.imageUrl()` | Sees the board camera images Autodarts shows during a match, including your opponents' boards |

When an updated mod asks for new permissions, users are asked again.

### settingsSchema

```json
"settingsSchema": [
  { "key": "host", "label": "WLED device", "type": "wled-device", "default": "", "group": "Device" },
  { "key": "preset", "label": "Preset", "type": "number", "default": 1, "min": 1, "max": 250 },
  { "key": "loud", "label": "Loud mode", "type": "boolean", "default": false },
  { "key": "mode", "label": "Mode", "type": "select", "options": ["calm", { "value": "wild", "label": "Wild!" }], "default": "calm",
    "description": "Shown under the field." }
]
```

The types are `string`, `number` (with optional `min`, `max` and `step`), `boolean`, `select` (needs `options`), and
`wled-device` (a text field with a "Find devices" button). Invalid values are rejected in the UI. Your mod always sees
valid values, falling back to `default`.

### actions

```json
"actions": [{ "id": "test_flash", "label": "Flash", "group": "Test effects" }]
```

These appear as buttons while the mod is active. Handle them with `ctx.onAction('test_flash', () => …)`.

## The `ctx` API

| API | Permission | Description |
|---|---|---|
| `ctx.on(event, handler)` → `unsubscribe()` | `events` / `raw_frames` | `handler(payload, meta)`; `meta = { name, t, seq, apiVersion }`. Payloads are frozen. |
| `ctx.settings` | – | Current settings, as validated values. |
| `ctx.onSettingsChange(fn)` | – | Called when the user changes a setting. |
| `ctx.onAction(id, fn)` | – | Handler for a manifest action button. |
| `ctx.status.set(text \| null)` | – | Short status line on the mod's card, e.g. "connected". |
| `ctx.log.info/warn/error(...)` | – | Written to the Console tab. Limited to 50 lines per second. |
| `ctx.storage.get(key)` / `.set(key, value)` / `.keys()` | `storage` | Synchronous, JSON values, saved automatically, max 1 MB. |
| `ctx.wled.triggerPreset(host, id)` | `wled` | `host` is an IP or hostname; `id` is 1–250. Resolves to `{ via: 'ws' \| 'http' }`. |
| `ctx.wled.sendJson(host, state)` | `wled` | Any [WLED JSON state](https://kno.wled.ge/interfaces/json-api/), e.g. `{ on: true, bri: 128 }`. |
| `ctx.wled.discover()` | `wled` | `[{ name, host, port }]` found via mDNS (takes about 3 s). |
| `ctx.wled.status(host?)` | `wled` | Connection state per device. |
| `ctx.pages.handle(method, fn)` | – | Answer `adaptPage.call(method, params)` from your pages. Return a value or a Promise. Throwing sends the error to the page; it doesn't count towards the error limit. |
| `ctx.wled.getJson(host, path)` | `wled` | Read-only GET of `/json/info`, `/json/state`, `/json/eff`, `/json/pal`, `/json/fxdata` or `/presets.json`. |
| `ctx.display.send(data)` | `display` | Pushes JSON (max 64 KB, 30 per second) to your own display pages. |
| `ctx.stats.get(mode = 'x01')` / `.all()` / `.onChange(fn)` | `stats` | The user's Autodarts stats, as their stats page shows them. See [below](#your-autodarts-stats). |

`console.log` also ends up in the Console tab.

## Events

Every handler gets `(payload, meta)`. Types are in [`src/shared/events.ts`](../src/shared/events.ts).

| Event | Payload | When |
|---|---|---|
| `throw` | `{ matchId, segment: 'T20', number, multiplier: 0–3, bed, score, coords?, dartNumber: 1–3, turnTotal, isBull, isMiss, player? }` | Every detected dart. |
| `turn_start` | `{ matchId, player, playerId, remaining, isCheckout }` | A player's turn begins. The first turn of a match has none. |
| `turn_complete` | `{ matchId, player, playerId, total, darts: throw[], remaining, busted }` | A turn ends. `total` is 0 on a bust and 180 for a maximum. |
| `match_event` | `{ type, matchId, variant?, player?, score? }` | `type` is `game_on` (fired the moment a match starts, never for a match already in progress), `bust`, `checkout`, `leg_won`, `set_won` or `match_won`; in Killer also `became_killer` and `killed` (with `victims`). `variant` is the game mode ([below](#game-modes)). |
| `takeout` | `{ boardId, phase: 'started' \| 'finished' }` | Darts being pulled. |
| `board_status` | `{ boardId, status, event, connected, numThrows }` | Any board status change. Values [below](#board-status-values). |
| `board_image` | `{ imageId, boardId, cam, warped, mime, bytes, matchId?, player?, isSelf? }` | A board camera image during a match. Needs `camera`. See [Camera images](#camera-images). |
| `match_state` | Full snapshot: players (name, remaining, legs, sets, averages), `currentPlayerIndex`, `legStarterIndex` (who threw first this leg), `selfIndex` / `players[].isSelf` (the logged-in user, from the Autodarts session at page load, never from the login token), `players[].userId`, round/leg/set, current turn, finished, winner | At match start (everyone on the base score), when a running match is opened, and after every change. |
| `raw_ws_frame` | `{ direction, url, timestamp, payload }` | Every Autodarts WebSocket frame. |

Order guarantees:
- The dart that ends a turn is delivered **before** its `turn_complete`, so `darts` is always complete.
- A match-winning dart fires `throw` → `turn_complete` → `checkout` → `match_won`.
- Darts removed by a manual correction in Autodarts are left out of `turn_complete.darts`.

### Board status values

`status` and `event` are Autodarts' own wording (verified 2026-12-05):

| What happened | `status` | `event` |
|---|---|---|
| A dart was detected | `Throw` (`Takeout` after the third dart) | `Throw detected` |
| Takeout | `Takeout in progress`, then `Throw` | `Takeout started`, then `Takeout finished` |
| A new turn was set up | `Throw` | `Manual reset` |
| The board is stopped | `Stopping`, then `Stopped` | `Stopping`, then `Stopped` |
| The board is started | `Starting`, then `Throw` | `Starting`, then `Started` |
| Calibration | `Calibrating`, then `Throw` | `Calibration started`, then `Calibration finished` |
| The board lost its connection | `Offline` (`connected: false`) | `Disconnected` |

Board events arrive in the lobby too, not only during a match.

### Game modes

Events work the same in all 13 game modes Autodarts offers. Each was checked with a full game on 2026-12-05
(`test/event-modes.test.ts`, `test/event-plus-modes.test.ts`). `match_state.variant` and `match_event.variant`
name the mode: `X01`, `Cricket`, `CountUp`, `ATC` (Around The Clock), `RTW` (Round the World), `Random Checkout`,
`Segment Training`, `Bob's 27`, `Shanghai`, `Gotcha`, `Bermuda`, and with Autodarts Plus `121` and `Killer`.

What differs between modes:

- **`checkout` means the winning turn.** It fires in every mode, e.g. for the last bull in Cricket or the
  Shanghai in Shanghai. To react only to real checkouts, check `variant === 'X01'` (or `'Random Checkout'`).
- **A game can end without a winner.** Bob's 27 ends when the score drops below zero, and 121 when the rounds run
  out. You get a final `match_state` with `finished: true` and no `winnerIndex`, but no `checkout` or `match_won`.
- **Killer** adds two events. `became_killer` (`player`) fires when someone hits their number often enough.
  `killed` fires when a killer takes lives: `player` is the killer and `victims` lists who lost lives. Lives and
  numbers are in `raw_frames` (`state.lives`, `state.numbers`, `state.eliminated`).
- **`remaining` is the big number Autodarts shows**, not always "points left":
  - points left in X01 and Random Checkout;
  - points scored in Cricket, CountUp, RTW, Shanghai, Gotcha and Bermuda;
  - the score in Bob's 27, which can go below zero;
  - in ATC, the current target;
  - in Segment Training, hits.

  Averages are only filled where Autodarts shows them (X01, CountUp).
- **"Next Leg" after a finished game** (practice modes) continues the same match: you get `match_won` for each
  leg, and `leg` counts up.
- Mode-specific details (Cricket marks, Killer lives, the current target) aren't in `match_state` yet. They are in
  `raw_frames` (`<matchId>.state`, field `state`) if you need them now.

Autodarts only sends match data while a match page is open in Adapt. Board and takeout events arrive from the lobby on.

## Your Autodarts stats

With the `stats` permission, a mod can show the user's statistics exactly as their Autodarts Statistics page shows
them, e.g. their average in a stream overlay. It must never work them out itself (see [Ground rules](#ground-rules)).

```js
module.exports = {
  init(ctx) {
    const show = () => {
      const x01 = ctx.stats.get('x01');                 // null until the user opened their Statistics page once
      ctx.display.send({ average: x01?.data.average?.average ?? null, checkout: x01?.data.average?.checkoutPercent ?? null });
    };
    show();
    ctx.stats.onChange(show);
  },
};
```

- A snapshot is `{ mode, limit, fetchedAt, source, data }`. `data` uses Autodarts' own field names and contains numbers
  only:
  - every mode has the counts `numLegs`, `numLegsWon`, `numLegsLast`, `totalLegs`, `legsWon` and `soloGame`;
  - every mode has the objects `average`, `averageLast`, `best` and `bestLast`, holding that mode's figures (below).
    `…Last` covers the last `limit` games.

  Autodarts can change these fields, so use `?.` and handle missing values.

| Mode (`ctx.stats.get(…)`) | Figures in `average` / `best` / `…Last` |
|---|---|
| `x01` | `average`, `first9Average`, `checkoutPercent`, `checkouts`, `checkoutsHit`, `checkoutPoints`, `checkoutPointsAverage`, `less60`, `plus60`, `plus100`, `plus140`, `plus170`, `total180`, `averageUntil170`, `dartsUntil170`, `scoreUntil170`, `score`, `first9Score`, `dartsThrown` |
| `cricket` | `mpr`, `first9MPR`, `mark5` … `mark9`, `whiteHorse`, `score`, `dartsThrown` |
| `countup` | `average`, `first9Average`, `less60`, `plus60`, `plus100`, `plus140`, `total180`, `score`, `first9Score`, `dartsThrown` |
| `random-checkout` | `checkoutPercent`, `checkouts`, `checkoutsHit`, `oneDart`, `twoDarts`, `threeDarts`, `averageDartsThrown`, `target`, `dartsThrown`. Also top-level `averagePerTarget` and `averageLastPerTarget`: per checkout range (`'1-20'` … `'161-180'`) `{ total, averageDartsThrown, checkoutPercent }` |
| `killer` | `kills`, `livesGained`, `livesLost`, `dartsThrown` |
| `bobs27` | `average`, `maximumScore`, `highestTarget`, `pointsScored`, `hits`, `hitRate`, `dartsThrown`. In `average` and `averageLast` also `targetStats`: per target (`'1'` … `'20'`, `'25'` for the bull) `{ number, hits, dartsThrown, hitRate }` |

Verified 2026-12-05. A mode appears once the user has opened it on their Statistics page in Adapt. Groups only appear
when there's data for them, e.g. `targetStats` after a few games of Bob's 27.
- Each game mode has its own snapshot (`ctx.stats.all()`). Adapt fills them when the user opens their Statistics
  page in Adapt and picks a mode.
- While a mod with this permission is on, Adapt refreshes the played mode after each match. It waits until 15 minutes
  have passed since that mode's last update. It also checks every mode in the background, hourly by default. Nothing
  is refreshed during a match, so expect `onChange` after games, not during them. When the user opens the
  Statistics page, that counts as a refresh too.
- **Advanced Statistics (Autodarts Plus):** `ctx.stats.advanced('x01')` returns them as the Statistics page loaded
  them, for the timeframe the user picked there (`range`), or `null`.
  - Only for accounts with Plus: Adapt checks the account's permissions each session. Without Plus it returns `null`,
    and when a subscription ends, Adapt deletes what it had kept.
  - Only from the page: Adapt never asks for Advanced Statistics itself, so they're as fresh as the user's last visit.
  - Numbers only: `numDarts`, `numGames`, `numLegsPlayed`, `numLegsWon`, and the groups `fun`, `performance`,
    `performanceBest`, `highVisits`, `doublePerformance` (per double: `d1` … `d20`, `bull`) and `gameCounts`. Game
    lists, graphs and checkout lists are left out.
  - Never show them to people without Plus, e.g. by publishing them somewhere outside your own stream.
- Don't fetch stats yourself, and don't copy them into `ctx.storage`: Adapt already keeps them.
- `--check-mod` runs your mod with example stats.

## Dart positions and the dartboard

Every `throw` has `coords: { x, y }`: where Autodarts detected the dart.

- `(0, 0)` is the centre of the bull. `+x` is right, `+y` is up, towards the 20.
- `1.0` is the outer edge of the double ring: 170 mm on a standard board. Darts outside the board go beyond 1.0.
- A dart without a position comes as exactly `(0, 0)` (some misses, darts entered by hand). Don't draw it as a
  bullseye: `AdaptBoard.hasPosition(coords)` checks for this.
- `segment`, `number` and `bed` are what Autodarts **scored**. Positions are for drawing. Near a wire the two can
  disagree slightly, because every board is calibrated on its own.

Standard ring edges, as fractions of 1.0 (millimetres / 170):

| Edge | mm | Coordinate |
|---|---|---|
| Bull (inner bull) | 6.35 | 0.037 |
| Outer bull | 15.9 | 0.094 |
| Triple ring | 99 – 107 | 0.582 – 0.629 |
| Double ring | 162 – 170 | 0.953 – 1.0 |

The wedge is in the angle: `atan2(x, y)` gives degrees clockwise from the top. The wedges are 18° wide, the 20
centred on 0°, in the order 20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5.

**Use positions live only.** Show where the darts of this turn landed, then let them go. Keeping positions to draw
heatmaps or work out grouping later is building statistics, which mods must not do (see the
[guidelines](GUIDELINES.md)).

### The dartboard (`/adapt/board.js`)

A ready-made virtual dartboard for displays and pages, drawn with the geometry above. Load it next to your other
scripts:

```html
<div id="board" style="width: 300px; height: 300px"></div>
<script src="/adapt/client.js"></script>   <!-- in a display -->
<script src="/adapt/board.js"></script>
```

```js
const board = AdaptBoard.create(document.getElementById('board'), { markerSize: 0.05 });
board.follow(adapt);   // displays: shows the darts of the current turn, live
board.show([t1, t2]);  // or set the darts yourself: throw events, or { coords, number, bed, dartNumber }
board.add(t3);
board.clear();
AdaptBoard.polar({ x, y });   // → { r, mm, angle, number }
AdaptBoard.hasPosition(coords);
```

Options for `create`:

| Option | Default | |
|---|---|---|
| `numbers` | `true` | The numbers around the board. |
| `highlight` | `true` | Highlights the bed each dart scored in (from what Autodarts scored). |
| `labels` | `true` | The dart number (1–3) inside each marker. |
| `markerSize` | `0.05` | Marker radius in board units. On a small board use more, e.g. `0.08` below 200 px. |

The board takes the size of its element. Colours are CSS variables, set on the element or above it:
`--adapt-board-surround`, `--adapt-board-dark`, `--adapt-board-light`, `--adapt-board-red`, `--adapt-board-green`,
`--adapt-board-wire`, `--adapt-board-number`, `--adapt-board-highlight`, `--adapt-board-marker`,
`--adapt-board-marker-outline` and `--adapt-board-marker-text`.

It shows what it is given and keeps nothing. Darts are plain markers on purpose: letting players choose how their
darts look is *Custom darts*, an Autodarts Plus feature. The starter template's display uses the board.

## Camera images

With autoscoring, Autodarts shows a camera image of the board after each dart: your own board, and in online
matches your opponent's while it is their turn. With the `camera` permission your mod gets a `board_image` event for
each of them, and a display can show the image:

```js
// display (needs "camera" and "display")
const img = document.getElementById('cam');
adapt.on('board_image', (e) => {
  if (e.isSelf === false) return; // e.g. only your own board
  img.src = adapt.imageUrl(e);
});
```

- The event says which board and camera it is (`boardId`, `cam`, `warped` for the straightened top-down view),
  whose board it is (`player`, `isSelf`: the player whose turn it was; images keep coming for a while after a match,
  then it is the player that board had, unless players shared it) and the size.
- Adapt reads the images the Autodarts page loads anyway; it never asks for them itself. They are kept in memory
  only (the last 8, for 5 minutes), and only while a mod with `camera` is turned on.
- `main.js` gets the event but not the picture: images are for displays.
- **Use them live.** The images show dartboards: yours and, online, your opponent's. Showing them as they come, on a
  stream too, is fine. Like other live data, don't keep them to build a collection.

## Displays

A display is a page your mod shows outside Adapt: a stream overlay in OBS, a scoreboard on a TV, a tablet next to the
board, a second monitor. (Until 2026-12-05 these were called overlays.)

```json
"permissions": ["events", "display"],
"displays": [{ "id": "board", "entry": "displays/board.html", "title": "Board", "width": 800, "height": 200, "transparent": true }]
```

Everything in `displays/` is served at `http://127.0.0.1:<port>/display/<mod-id>/…`. The URL is shown and copyable in
the **Displays** tab. Users can use it:
- as an OBS **Browser** source;
- in a window from Adapt (**Open in window**);
- with network access turned on, in the browser of a TV, tablet or another computer (a network URL with an access
  code).

Design for different sizes and backgrounds. `transparent: true` suits OBS; on a TV an opaque background looks
better. A mod can consist of nothing but displays (no `main.js`).

```html
<script src="/adapt/client.js"></script>
<script src="board.js"></script>
```

```js
// board.js
adapt.on('match_state', (s) => render(s));        // called immediately with the latest state, then on every change
adapt.on('throw', (t) => flash(t.segment));
adapt.onData((d) => …);                           // whatever your main.js sent with ctx.display.send(d)
adapt.onStatus(({ active, status, connected }) => board.hidden = !active);   // hide while paused
const theme = adapt.params.get('theme');           // your own URL options, e.g. ?theme=light
```

Rules, enforced by Content Security Policy:
- Scripts and styles must come from your `displays/` folder, `/adapt/client.js` or `/adapt/board.js`. No CDNs and no inline `<script>`. Inline styles are allowed.
- No requests to other servers. Push data from `main.js` with `ctx.display.send()`.
- Insert names and other Autodarts text with `textContent`, never `innerHTML`.
- **Don't open your own network servers from `main.js`.** Use displays instead. Adapt's server keeps URLs stable,
  handles pause and resume, and only allows other devices when the user turns that on (with an access token).

See the bundled `stream-scoreboard` mod for a complete example.

## Pages (configuration UIs)

When `settingsSchema` isn't enough, ship your own page:

```json
"pages": [{ "id": "config", "entry": "pages/config.html", "title": "Configure", "width": 1000, "height": 780 }]
```

While the mod is active, its card shows a **Configure** button that opens the page inside Adapt's window, above
Autodarts (which keeps running underneath), with a **Back to Autodarts** bar on top. The page gets the whole window,
so lay it out for any size; `width` and `height` are ignored. One page is open at a time, and it closes when the mod is
turned off. The page talks to
your `main.js` like this:

```html
<script src="/adapt/page.js"></script>
<script src="config.js"></script>
```

```js
// pages/config.js
const cfg = await adaptPage.call('getConfig');
await adaptPage.call('saveConfig', cfg);
```

```js
// main.js
ctx.pages.handle('getConfig', () => ctx.storage.get('config') ?? {});
ctx.pages.handle('saveConfig', (cfg) => { ctx.storage.set('config', validate(cfg)); return true; });
```

- Pages are served at `http://127.0.0.1:<port>/mod/<mod-id>/…` with the same Content Security Policy as displays.
- They are **only reachable from this computer**, even with network access on.
- Calls need a per-mod key that Adapt hands only to the pages it opens. Opening the URL in a normal browser won't work, and one mod's page can't call another mod.
- Validate everything a page sends, just like any other input.

See the bundled `wled-controller` (`pages/config.html`) for a full example with device discovery, a preset browser
and an effect picker.

## UI kit (shared look for pages)

Mod pages can use Adapt's own components, so every settings page looks familiar:

```html
<link rel="stylesheet" href="/adapt/ui.css">
<script src="/adapt/ui.js"></script>   <!-- optional helpers -->
<body class="a-page">
  <main class="a-main">
    <section class="a-card">
      <h2 class="a-section-title">Behaviour</h2>
      <label class="a-switch"><input type="checkbox" role="switch"> Instant switching</label>
      <div class="a-field">
        <label class="a-label" for="name">Your name</label>
        <input class="a-input" id="name">
        <span class="a-hint">Leave empty to use your Autodarts name.</span>
      </div>
      <button class="a-btn a-btn-primary">Save</button>
    </section>
  </main>
</body>
```

- **Classes** cover buttons, inputs and selects, fields with hints, checkboxes, switches, sliders with value, segmented buttons, colour fields, cards, list rows, badges and status dots, banners, tabs, dialogs, empty states, toasts, and loading indicators (`a-spinner`, `a-loading`). Show a loading row whenever your page waits for a device or the network; an empty list looks broken.
- **Opt-in:** nothing is styled unless it has an `a-*` class (or sits in `.a-page`). You can mix in your own elements freely.
- **Theming:** override any `--a-*` variable to restyle.
- **Optional JS (`window.AdaptUI`):** `button`, `field`, `input`, `select`, `checkbox`, `switch`, `range`, `segmented`, `color`, `card`, `listRow`, `badge`, `empty`, `spinner`, `loading`, `toast`, `saveIndicator` and `autosave`. Each returns a normal element, and text is always set safely.
- **Gallery:** every component with its markup is in **Settings → Show developer tools → Developer → Diagnostics → Open UI kit gallery**.

Both bundled mods' configuration pages are built with the kit.

## Robustness rules (what Adapt does to your mod)

| Situation | What happens |
|---|---|
| Your handler throws or rejects 5 times in a row | The mod is stopped with status **Error** and a Restart button. |
| Event loop blocked for about 5 s (endless loop) | The worker is terminated, status **Error**. |
| More than 96 MB of heap | The worker is terminated, status **Error**. |
| `destroy()` takes longer than 1 s | The worker is terminated anyway. |
| Autodarts deploys a new frontend | Every mod is paused until the user re-enables it (**Paused – Update**). |
| Adapt stops understanding Autodarts messages your mod uses | The mod is paused (**Paused – Data**). |
| The mod host process crashes | It restarts automatically. After 3 crashes in 5 minutes, mods stay off until Adapt restarts. |

Catch expected failures yourself, such as an unreachable device, so they don't count towards the error limit.
The bundled `wled-controller` logs an unreachable device once and shows it in its status line.

## Testing

**Self-check:** `adapt --check-mod <your mod folder>` (in a dev checkout: `npm run check-mod -- <folder>`):
- validates the manifest;
- checks every script parses;
- flags page and display markup the browser will block;
- runs `main.js` against a recorded match, with WLED calls going to a stand-in, and presses each action button once;
- warns about permissions your code never uses;
- checks the [guidelines](GUIDELINES.md):
  - fails on Autodarts server addresses;
  - fails when the mod saves data during a match;
  - warns when it mentions Plus features;
- prints PASS or FAIL.

Add `--check-call getConfig` to also call page methods, or `--json` for machine-readable output.

A **starter template** lives in `templates/my-mod`. It shows one of each thing a mod can do:

| Part | Needs |
|---|---|
| Reacts to game events (celebrates 180s) | `events` |
| Simple settings on the mod card | `settingsSchema` |
| A "Test celebration" button on the mod card | `actions` |
| A settings page (message and colour), saved in mod storage | `storage`, `pages`, `pages/` |
| A display for OBS, a TV or a window: the current turn on a dartboard, last turn, celebration, your average | `display`, `displays`, `displays/` |
| Your average from your Autodarts stats | `stats` |

Each part is marked in `main.js`. Delete what you don't need, along with the permission and files the marker names,
and `--check-mod` tells you about permissions left over. WLED and raw traffic are left out on purpose: see the bundled
`wled-controller` for WLED, and use game events instead of raw traffic.

```bash
npm run build
npx electron . --replay=path/to/recording.jsonl --replay-speed=4
```

This replays a recording through the real parser, your mod and its displays. Record your own session with
**Live Events → Start recording**, or use `test/fixtures/session-x01.jsonl`. To share a recording, anonymize it first with
`node scripts/anonymize-recording.mjs in.jsonl out.jsonl`.

`--safe-mode` starts Adapt with every mod off.
