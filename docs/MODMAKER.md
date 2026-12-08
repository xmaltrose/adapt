<!-- adapt:managed — Adapt copies this file into the mods folder as AGENTS.md and keeps it up to date. -->
# MODMAKER — building Adapt mods (guide for AI agents)

Dense, rule-first reference for agents that write mods for **Adapt**, a desktop wrapper for Autodarts. Humans: see
`MODDING.md`. Everything here is enforced by the app or by `--check-mod`. When in doubt, follow the starter template
(`templates/my-mod` in the Adapt repo): it uses events, `settingsSchema`, an action, a page with storage, a display with
the dartboard, and stats, each part marked with what it needs.

## 0. Definition of done

A mod is done when **all** of these hold:

1. `adapt --check-mod <mod-folder>` prints `PASS` and exits 0, with no `✖` lines.
   - Dev checkout: `npm run check-mod -- <folder>`.
   - Packaged: `Adapt.AppImage --check-mod <folder>`, `Adapt.exe --check-mod <folder>`, or `Adapt.app/Contents/MacOS/Adapt --check-mod <folder>`.
   - It presses every action once and warns (`!`) about declared permissions the code never uses: remove those.
   - If the mod has pages, add `--check-call <method1,method2>` with the page methods that take no parameters (e.g. `getConfig`). Each must succeed.
2. Every `!` warning is fixed, or you can state why it doesn't apply.
3. The checker's runtime section shows the subscriptions you intended, and the log lines you expect.
4. User-facing text is plain language. No stack traces or jargon in pages or status lines.
5. The mod follows the Adapt guidelines (§1, "Autodarts rules"). The checker prints no `guidelines:` lines, or each
   one is a false positive you can explain (e.g. "Killer" is the name of a light effect, not the game mode).

## 1. Hard rules

MUST:
- Put the mod in its own folder, named exactly like `manifest.json` → `id`.
- Write `main.js` as **CommonJS**: `module.exports = { init(ctx) {...}, destroy() {...} }`. No ESM `import`/`export`, no build step, no `node_modules`.
- Declare every permission you use. Undeclared ones throw at call time.
- Validate and normalise **everything** a page sends to `ctx.pages.handle` handlers.
- Catch expected failures yourself, e.g. an unreachable device. 5 uncaught errors in a row stop the mod.
- Set Autodarts-provided text (player names!) with `textContent`, never `innerHTML`.
- Keep pages and displays self-contained: every script and style is a file in the mod, or `/adapt/ui.css`, `/adapt/ui.js`, `/adapt/page.js` (pages), `/adapt/client.js` (displays) or `/adapt/board.js` (dartboard, both).

MUST NOT:
- Open network servers or sockets, use `http`/`net`/`dgram`/`ws`, or call `process.exit`. Use `ctx.wled`, displays and pages.
- Read or write files outside `ctx.storage`, or touch Adapt's config or other mods.
- Use inline `<script>` blocks, inline event handlers (`onclick=`), remote scripts, styles or fonts (CDNs), or `eval`. The Content Security Policy blocks them.
- Fetch the network from pages or displays. Only same-origin Adapt endpoints work; go through `adaptPage.call` → `main.js`.
- Modify or inject into the Autodarts page. Adapt doesn't allow it, and there is no API for it.

### Autodarts rules (the Adapt guidelines)

Adapt is unofficial. Mods stay within the Autodarts Terms of Service, **never take what Autodarts Plus sells**, and
don't load Autodarts' servers. The full text is `docs/GUIDELINES.md` in the Adapt repository. These rules are as
binding as the ones above.

MUST NOT:
- **Build statistics of their own.** Don't keep throws, turns, scores or results to count, average, chart or rank
  them later, in `ctx.storage` or anywhere else. This rules out:
  - match history, averages or checkout rates worked out over time;
  - counters and records (number of 180s, best leg);
  - saved or summed dart positions and heatmaps, trends and leaderboards;
  - going through past matches to collect numbers;
  - exports of games to files or services.

  Using what Autodarts' stats page shows is allowed: declare the `stats` permission and read `ctx.stats` (§5).
  Adapt fetches and caches them itself. Never fetch them yourself, and never save them to `ctx.storage` either.
- **Offer or imitate an Autodarts Plus feature:**
  - **AI Referee / Referee:** no checking or correcting scores.
  - **Advanced Statistics:** see above.
  - **Premium caller:** don't use its voice.
  - **Custom darts.**
  - **Private tournaments:** no tournaments or brackets.
  - **Killer and 121 Checkout:** don't implement these game modes, under any name.
  - **Unlimited Lens:** nothing that works around the Lens limit.

  The live list at <https://docs.autodarts.com/getting-started/autodarts-plus/> wins if it differs.
- **Use caller voices without the rights to them.** Score callers are fine with your own recordings, text-to-speech
  or voice packs whose licence allows it. Recordings of professional callers (e.g. Russ Bray) or of the Premium caller
  are not allowed unless the user holds a licence. Never bundle them in a mod.
- **Reach Autodarts' servers directly:** no API calls, polling, scraping, bots, or automating play or the website.
  Mods get Autodarts data only through `ctx`.
- **Influence a game:** no changing or faking scores or throws, and no affecting matchmaking or rankings.
- **Store or pass on other players' data**, e.g. usernames from `raw_ws_frame`.
- **Be made for clubs, leagues, venues or other organisations, or to make money** (selling, paid access, paying
  guests), unless Autodarts gave written consent. Personal use needs no consent.

ALLOWED:
- reacting to the current game while it happens (lights, sounds, effects, score callers with free voices);
- displays that show the current match as Autodarts shows it (scores, legs and sets, the live average).

`ctx.storage` is for **settings and setup only**, never game data.

**If you are asked to build something on the MUST NOT list**, don't build that part. Say briefly that Adapt mods
don't do this and why (it is an Autodarts Plus feature, or the Terms forbid it), and offer an alternative that fits.
For example, a stats tracker can become a live effect for the current match, and a caller with a professional's
voice can use text-to-speech or the user's own recordings.

## 2. Workflow

1. Copy `templates/my-mod` into the mods folder. Rename the folder **and** `id`. Delete the template's parts the mod doesn't need (each is marked in `main.js` with its permission, manifest entry and files).
2. Edit `manifest.json`: name, description, permissions, `settingsSchema` / `pages` / `displays` / `actions`.
3. Write `main.js`: subscribe in `init`, clean up in `destroy`.
4. Run `--check-mod`. Fix every `✖` and `!`. Repeat.
5. To hand the mod to a user, give them a **zip of the mod folder named `<id>-<version>.adaptmod`**, with `manifest.json` at the zip root or inside one folder. They install it by double-clicking it, or by dropping it onto **Mods → Install a mod**. `.zip` works for dropping too.
   - Bump `version` for updates; installing a higher version replaces the old one and restarts the mod.
   - Installation rejects:
     - zips over 50 MB, or unpacking to more than 80 MB;
     - more than 2000 files;
     - `..` or absolute paths;
     - an invalid manifest, or any script that doesn't parse.
   - Symlinks and `__MACOSX` / `.DS_Store` / `.git` / `node_modules` are dropped.
6. Optional, to see it in the app: `adapt --replay=<recording.jsonl> --replay-speed=4` plays a recorded match. Then enable the mod in Mods (the user approves permissions) and watch Developer → Mod console.

## 3. Folder and manifest

```text
<mods folder>/<id>/
  manifest.json      required
  main.js            optional — required for pages/actions
  pages/*.html|js|css  optional — interactive pages (settings UIs)
  displays/*.html|js|css|images  optional — pages shown outside Adapt (OBS, TV, tablet, window)
```

| Field | Type / limits | Notes |
|---|---|---|
| `id` | `^[a-z0-9][a-z0-9._-]{0,63}$` | Must equal the folder name. |
| `name` | string ≤ 80 | |
| `version` | `^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$` | |
| `sdkVersion` | `1` | Anything else is refused. |
| `author` | string ≤ 80 | Optional. |
| `description` | string ≤ 500 | Optional. Shown on the mod card. |
| `permissions` | subset of `events`, `raw_frames`, `storage`, `wled`, `network`, `display`, `stats`, `camera` | Unknown values are an error. Each must be used (`--check-mod` warns). |
| `main` | relative `.js` path | Default `main.js` if it exists. |
| `settingsSchema` | array, see below | Adapt renders a simple form on the mod card. |
| `actions` | `[{ id: ^[A-Za-z][A-Za-z0-9_]{0,63}$, label ≤ 60, group? ≤ 60 }]` | Buttons → `ctx.onAction(id)`. Need `main`. |
| `pages` | `[{ id: mod-id regex, entry: "pages/….html", title ≤ 80, width, height (accepted, ignored: pages fill the window) }]` | Need `main`. Open from a "Configure" button, inside Adapt's window. |
| `displays` | `[{ id, entry: "displays/….html", title, width 50–4000 (default 800), height 50–4000 (default 300), transparent: bool }]` | Need the `display` permission. |

A mod needs `main.js` and/or displays.

`settingsSchema` entries: `{ key: ^[A-Za-z][A-Za-z0-9_]{0,63}$ (unique), label ≤ 120, type, default?, description? ≤ 300, group? ≤ 60 }`.
- `type` is one of `string`, `number` (with `min`/`max`/`step`), `boolean`, `select` (`options: [string | {value, label}]`, required) or `wled-device`.
- `default` must match the type.
- Prefer `settingsSchema` for a few simple options, and a page for anything richer: lists, colors, previews, device data.

Permissions:

| Permission | Unlocks | Shown to the user as |
|---|---|---|
| `events` | `ctx.on(<game events>)`; game events in display feeds | Sees your throws, turns and match events |
| `raw_frames` | `ctx.on('raw_ws_frame')` | Sees raw Autodarts traffic, including usernames |
| `storage` | `ctx.storage` | Saves its own data on this computer |
| `wled` | `ctx.wled.*` | Controls WLED lights on your network |
| `network` | reserved (no API yet) | Can talk to other devices on your network |
| `display` | `displays`, `ctx.display.send` | Shows pages outside Adapt, e.g. a stream overlay or a scoreboard on a TV |
| `stats` | `ctx.stats.*` | Sees your Autodarts statistics, as your stats page shows them |
| `camera` | `board_image` events; images in displays via `adapt.imageUrl()` | Sees the board camera images Autodarts shows during a match, including your opponents' boards |

Ask for the minimum. When an update adds permissions, users must re-approve, and the mod stays off until they do.

## 4. Runtime model

- Each mod's `main.js` runs in its own `worker_thread` inside a separate mod-host process. It shares nothing with the app.
- `init(ctx)` may be async. Throwing, or a missing `init` export, means "init failed" and the mod is stopped.
- Lifecycle: `init` → events → `destroy()`, which happens on disable, pause, update or app quit. `destroy` gets **1 s**, then the worker is killed. State survives only through `ctx.storage`.
- Mods are **paused** automatically when Autodarts deploys a new frontend, or when Adapt stops understanding messages your mod subscribes to. You get `destroy()`, then a fresh `init()` later.
- Limits:
  - **5 consecutive** handler errors (sync throw or rejected promise) → the mod is stopped. A successful handler resets the count.
  - An event loop blocked for about **5 s** → killed ("stopped responding").
  - Heap **96 MB** → killed.
  - `ctx.log` **50 lines/s**, 4000 chars per line.
  - `ctx.display.send` **30/s**, ≤ 64 KB JSON.
  - Storage ≤ **1 MB** JSON.
  - Page requests time out after **15 s**.
- Event payloads are deep-frozen. Copy them before you modify anything.

## 5. `ctx` API (complete)

```ts
ctx.id: string
ctx.apiVersion: 1
ctx.settings: Readonly<Record<string, unknown>>                  // validated values from settingsSchema
ctx.onSettingsChange(fn: (settings) => void): () => void
ctx.on(event: EventName, fn: (payload, meta: { name, t, seq, apiVersion }) => void | Promise<void>): () => void   // needs events | raw_frames
ctx.onAction(actionId: string, fn: () => void | Promise<void>): () => void
ctx.status.set(text: string | null): void                        // ≤ 200 chars, shown on the mod card (e.g. "connected")
ctx.log.info|warn|error(...args): void                           // Developer → Mod console; console.log works too
ctx.storage.get(key: string): unknown                            // sync, returns a copy · needs storage · settings only, never game data
ctx.storage.set(key: string, value: JSON | undefined): void      // sync; undefined deletes; persisted automatically
ctx.storage.keys(): string[]
ctx.pages.handle(method: string, fn: (params: unknown) => unknown | Promise<unknown>): () => void
    // method: ^[A-Za-z][A-Za-z0-9_.:-]{0,63}$ · return value must be JSON-serializable · throw → page gets Error(message)
    // page-handler errors do NOT count towards the 5-error limit
ctx.display.send(data: JSON): void                               // to this mod's displays only · needs display
ctx.stats.get(mode = 'x01'): StatsSnapshot | null                // the user's stats as their stats page shows them · needs stats
    // modes: x01, cricket, countup, random-checkout, killer, bobs27 (only those the user opened on the Statistics page)
ctx.stats.all(): { [mode]: StatsSnapshot }
ctx.stats.advanced(mode = 'x01'): AdvancedStatsSnapshot | null   // Advanced Statistics (Autodarts Plus) as the page loaded them
    // null unless the account has Plus and the user opened them on the Statistics page; never refreshed by Adapt.
    // AdvancedStatsSnapshot = { mode, range: { start, end, interval }, fetchedAt, data }: data.performance.average,
    //   data.highVisits.total180, data.doublePerformance.d20, data.fun.playtime, … (numbers only; see MODDING.md)
ctx.stats.onChange(fn: (all) => void): () => void                 // after the user opens the stats page, or Adapt refreshes them
    // StatsSnapshot = { mode, limit, fetchedAt, source: 'page' | 'refresh', data }   (deep-frozen)
    // data: Autodarts' own field names, numbers only, e.g. data.average.average, data.average.first9Average,
    //   data.average.checkoutPercent, data.average.total180, data.numLegs, data.numLegsWon; averageLast/bestLast cover
    //   the last `limit` games. Each mode has its own figures (cricket: mpr, first9MPR…; killer: kills…); the full
    //   table is in MODDING.md. Fields can change with Autodarts: always use ?. and handle null (nothing cached yet).
ctx.wled.triggerPreset(host: string, presetId: 1..250): Promise<{ via: 'ws' | 'http' }>
ctx.wled.sendJson(host: string, state: object): Promise<{ via }>   // WLED JSON API state, ≤ 16 KB
ctx.wled.getJson(host, path): Promise<unknown>   // read-only; path ∈ /json/info /json/state /json/eff /json/pal /json/fxdata /presets.json
ctx.wled.discover(): Promise<{ name, host, port }[]>             // mDNS, takes ~3 s
ctx.wled.status(host?): Promise<{ host, connected, lastError, lastSentAt, via }[]>
```

- **`host`** is an IP or hostname with an optional `:port`; `http://` and trailing paths are stripped.
- **WLED connection:** WLED calls share one connection per device (WebSocket with HTTP fallback). They reject with `Error("WLED <host>: …")` when the device is unreachable. **Always `.catch`** them, and report through `ctx.status.set`.

## 6. Events

Subscribe with `ctx.on(name, fn)`. All but `raw_ws_frame` need `events`. Types (TypeScript notation):

```ts
throw:         { matchId; segment: string /* "T20","D16","S5","25","50","M18"(miss) */; number: number; multiplier: 0|1|2|3;
                 bed: string; score: number; coords?: {x,y}; dartNumber: 1|2|3; turnTotal: number; isBull: boolean; isMiss: boolean; player?: string }
turn_start:    { matchId; player?; playerId?; remaining?: number; isCheckout: boolean }
turn_complete: { matchId; player?; playerId?; total: number /* 0 on bust */; darts: throw[]; remaining?: number; busted: boolean }
takeout:       { boardId?; phase: 'started' | 'finished' }
match_event:   { type: 'game_on'|'bust'|'checkout'|'leg_won'|'set_won'|'match_won'; matchId; player?; score? }
board_status:  { boardId?; status: string; event?: string; connected?: boolean; numThrows?: number }
               // event (Autodarts' wording): 'Throw detected' 'Takeout started' 'Takeout finished' 'Manual reset' 'Stopping'
               // 'Stopped' 'Starting' 'Started' 'Calibration started' 'Calibration finished' 'Disconnected' (status 'Offline')
board_image:   { imageId; boardId; cam: number; warped: boolean; mime; bytes; matchId?; player?; isSelf? }   // needs camera
match_state:   { matchId; variant: string; type?; baseScore?; inMode?; outMode?;
                 players: { id?; userId?; name; remaining?; legs; sets; legAverage?; matchAverage?; dartsThrown?; isSelf? }[];
                 currentPlayerIndex?; selfIndex?; legStarterIndex?; round?; leg?; set?;
                 currentTurn: { points; busted; darts: { segment; multiplier; score }[] }; finished: boolean; winnerIndex?; updatedAt }
raw_ws_frame:  { direction: 'in'|'out'; url; timestamp; payload }          // needs raw_frames; avoid unless necessary
```

Semantics you can rely on:
- `game_on` fires when a match **starts**, never when Adapt first sees a match already running. A `match_state` with everyone on the base score follows immediately.
- The dart that ends a turn arrives **before** its `turn_complete`, so `darts` is complete.
- Match-winning dart order: `throw` → `turn_complete` → `match_event checkout` → `match_event match_won` (or `leg_won` / `set_won`).
- `turn_start` arrives a few ms **before** the `match_state` that names the new current player. To act on "whose turn", use `match_state.currentPlayerIndex`.
- A 180 is `turn_complete.total === 180 && !busted`. A bust is `match_event.type === 'bust'`; `turn_complete.busted` is also true.
- `selfIndex` and `players[].isSelf` mark the logged-in user, derived from the Autodarts session. They're undefined when the user isn't playing (spectating), or before Adapt knows the user.
- `legStarterIndex` is who threw first in the current leg. It's undefined until known, e.g. while a bull-off decides it.
- Match data only flows while a match page is open in Autodarts. Board and takeout events also arrive in the lobby.
- Fields marked `?` can be missing. Code defensively (`?.`, `??`).

## 7. Pages (settings UIs)

Manifest `pages` → a **Configure** button on the mod card → the page fills Adapt's window (below a "Back to Autodarts" bar; Autodarts keeps running underneath) at `http://127.0.0.1:<port>/mod/<id>/<file>`. Lay it out for any size: `width`/`height` are ignored. It closes when the mod is turned off.

```html
<!-- pages/config.html -->
<link rel="stylesheet" href="/adapt/ui.css">
<body class="a-page"> … <script src="/adapt/page.js"></script><script src="/adapt/ui.js"></script><script src="config.js"></script></body>
```

```js
// pages/config.js
const cfg = await adaptPage.call('getConfig');        // → ctx.pages.handle('getConfig', …) in main.js
await adaptPage.call('saveConfig', cfg);               // rejects with Error(message) if the handler throws
```

```js
// main.js — the canonical config pattern
const DEFAULTS = { /* … */ };
function normalize(raw) { /* coerce every field, fall back to DEFAULTS, clamp numbers, cap lengths */ }
let config;
module.exports = { init(ctx) {
  config = normalize(ctx.storage.get('config'));
  ctx.pages.handle('getConfig', () => config);
  ctx.pages.handle('saveConfig', (raw) => { config = normalize(raw); ctx.storage.set('config', config); return config; });
} };
```

- **Reach:** pages are only reachable from the same computer, and only from inside Adapt. A per-mod key travels in the URL fragment, so opening the URL in a browser won't work. Don't try to work around this.
- **While waiting:** show a loading state (`a-loading`) on the device or network. Show errors as a sentence plus a retry button, never as an empty list.
- **Saving:** save automatically with a debounce (`AdaptUI.autosave`) and show `AdaptUI.saveIndicator`.
- **CSP for pages and displays:** `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'`. Inline `style=""` is fine; inline scripts are not.

## 8. Displays (OBS, TV, tablet, window)

A display is a page shown outside Adapt (called "overlay" until 2026-12-05). Manifest `displays` + the `display` permission. The files in `displays/` are served at `http://127.0.0.1:<port>/display/<id>/<file>`. Users put that URL in an OBS Browser source, open it in a window from Adapt, or (with network access on) open a network URL with an access code on a TV or tablet. Don't assume a transparent background or a fixed size.

```html
<script src="/adapt/client.js"></script><script src="board.js"></script>
```

```js
adapt.on('match_state', (s) => render(s));     // called at once with the latest state, then on every change; '*' = all events
adapt.on('throw', (t, meta) => …);
adapt.onData((d) => …);                         // whatever main.js sent via ctx.display.send(d) (last value replayed on connect)
adapt.onStatus(({ status, active, connected }) => root.hidden = !active);   // hide while the mod is paused/disabled
adapt.params.get('theme');                      // per-OBS-scene URL options, e.g. ?theme=light&scale=1.5
adapt.on('board_image', (e) => img.src = adapt.imageUrl(e));   // board camera image after each dart · needs camera
adapt.state; adapt.mod; adapt.modId;
```

- **Paused or disabled mods:** the display URL keeps answering (blank page or `active: false`). Never assume events will arrive.
- **Background:** keep the page background transparent, `html, body { background: transparent }`.
- **Camera images** (`camera`): own board and, online, the opponent's while it is their turn (`isSelf`). Memory only in Adapt (last 8, 5 min); main.js gets metadata only. Images show dartboards (yours; online also the opponent's). Show them live (streams are fine); don't keep a collection.
- **Positioning without a match:** support `?demo=1` with sample data, so users can place the display in OBS.
- **Sharing code with `main.js`:** a UMD file in `displays/` (see stream-scoreboard `render.js`) can be loaded by `main.js` with `require('./displays/x.js')`, and by pages via `/display/<id>/x.js`.

## 8a. Dart positions and `/adapt/board.js`

`throw.coords` (verified against 609 recorded darts):
- `(0,0)` = bull centre; `+x` right; `+y` up (towards 20); `1.0` = outer edge of the double ring (170 mm). Off-board darts exceed 1.0.
- Exactly `(0,0)` = **no position** (some misses, manual entries). Never draw it; `AdaptBoard.hasPosition(c)` is false for it.
- Ring edges (×170 = mm): bull 0.037, outer bull 0.094, triple 0.582–0.629, double 0.953–1.0.
- Wedge: `angle = atan2(x, y)` in degrees clockwise from top; 18° wedges, 20 centred on 0°; order `20 1 18 4 13 6 10 15 2 17 3 19 7 16 8 11 14 9 12 5`.
- `segment`/`number`/`bed` are what Autodarts scored and are authoritative; positions are for drawing (can differ slightly near wires).
- **Live only.** Never store positions (no heatmaps, no grouping over time): that is building statistics → rejected.

`/adapt/board.js` → `window.AdaptBoard` (pages and displays):

```ts
AdaptBoard.create(el, { numbers?: true, highlight?: true, labels?: true, markerSize?: 0.05 }) → board
board.follow(adapt)        // display client: current turn's darts, cleared on turn_start / dart 1 → returns stop()
board.show(darts) | board.add(dart) | board.clear() | board.destroy() | board.element
  // dart = throw event or { coords, number, bed, dartNumber, isMiss }
AdaptBoard.polar({x,y}) → { r, mm, angle, number }   AdaptBoard.hasPosition(c)   AdaptBoard.NUMBERS / RINGS / BOARD_MM
```

- Sizes to its element (square box). Colours: CSS variables `--adapt-board-{surround,dark,light,red,green,wire,number,highlight,marker,marker-outline,marker-text}`.
- Below ~200 px use `markerSize: 0.08`+ and `labels: false`.
- Markers only. Do not offer dart designs/skins (Custom darts is Autodarts Plus).

## 9. UI kit

`/adapt/ui.css` holds tokens (`--a-*` variables) and opt-in classes. Use them so pages look like Adapt:

- **Page:** `a-page`, `a-topbar`, `a-main`.
- **Layout and cards:** `a-card`, `a-card-head`, `a-section-title`, `a-stack`, `a-row`, `a-spacer`, `a-grid-2`.
- **Buttons:** `a-btn` (`-primary`, `-ghost`, `-danger`, `-sm`, `-lg`).
- **Inputs:** `a-input`, `a-select`, `a-textarea`.
- **Field with hint below:** `a-field` > `a-label` + control + `a-hint`.
- **Choices:** `a-check` (checkbox), `a-switch` (on/off), `a-range` (slider + output), `a-seg` (buttons with `aria-pressed`), `a-color`.
- **Lists and status:** `a-list`, `a-list-row`, `a-badge` (`-ok`, `-warn`, `-bad`, `-accent`), `a-chip`, `a-dot` (`-ok`, `-warn`, `-bad`).
- **Messages and containers:** `a-banner` (`-warn`, `-bad`, `-ok`), `a-tabs`, `dialog.a-dialog` (+ `-head`, `-body`, `-foot`), `a-empty`.
- **Loading:** `a-spinner` (`-lg`), `a-loading` (`-block`).
- **Feedback:** `a-toast`, `a-save`.

`/adapt/ui.js` → `window.AdaptUI` (each builder returns a plain element; text is set safely):

```ts
h(tag, { class?, text?, id?, title?, attrs?, on? }, ...children)
button(label, onClick, { variant?: 'primary'|'ghost'|'danger', size?: 'sm'|'lg' })
field(label, control, { hint?, stack? })
input({ value?, type?: 'text'|'number'|'search', placeholder?, min?, max?, step?, maxLength?, onInput?, onChange? })
select([[value, label]], value, onChange)
checkbox(label, checked, onChange, { hint? })        switch(label, checked, onChange)
range({ min, max, step?, value, unit?, label?, onInput })   // .setValue(v)
segmented([[value, label]], value, onChange)               // .setValue(v)
color('#rrggbb', onInput, { label? })
card(title | null, ...children)   listRow(label, hint | null, ...actions)   badge(text, tone?)   empty(title, text?, action?)
spinner({ large? })   loading(text, { block? })   toast(message, { error?, ms? })
saveIndicator(el) → { saving(), saved(text?), failed(text?) }
autosave(async () => save(), { delay?, indicator?, onError? }) → { schedule() }
```

Gallery with markup for every component: Settings → Show developer tools → Developer → Diagnostics → Open UI kit gallery.

## 10. WLED state cheat sheet (`ctx.wled.sendJson`)

```js
{ ps: 5 }                                              // apply saved preset 5
{ on: true, bri: 200, seg: { fx: 0, col: [[255, 0, 0]] } }            // solid red
{ on: true, seg: { fx: 9, sx: 128, ix: 128, pal: 6 } }                // effect 9 (Rainbow), speed/intensity/palette
{ on: false }                                          // off
{ …, tt: 0 }                                           // switch instantly (no fade) for this call
```

- **Effect lists:** effect and palette names come from `getJson('/json/eff')` and `('/json/pal')`. Per-effect controls and defaults come from `/json/fxdata`: `"sliders;colours;palette;flags;defaults"`, where flag `2` without `1` means 2D-only and `v`/`f` mean audio-reactive.
- **Presets:** `getJson('/presets.json')` returns `{ "<id>": { n: name, playlist? } }`. Skip id `0` and empty entries.
- **Don't spam:** don't send on every `match_state`. Track what is on the lights and send only on change.

## 11. Patterns

- **Most specific wins:** for example a bull, else a triple, else any dart. Compute one decision per event.
- **Whose turn:** keep the latest `match_state`. The current player is `players[currentPlayerIndex]`; "my turn" means `.isSelf`. Fall back gracefully when `selfIndex` is undefined.
- **Timers:** keep handles and clear them in `destroy()`. Re-arm them in `init()`.
- **Device status:** `ctx.status.set('Living room: connected')` beats log spam. Log a failure once, until it recovers.
- **Text from page input:** cap lengths, trim, and allow-list values (`oneOf`), in `main.js`, not only in the page.

## 12. Common mistakes → fix

| Symptom (checker or app) | Fix |
|---|---|
| `"id" … must match the folder name` | Rename the folder or the id so they match. |
| `inline <script> is blocked` / `inline event handlers` | Move the code to a `.js` file and use `addEventListener`. |
| `remote script/stylesheet … blocked` | Download the file into the mod and reference it relatively. |
| `Permission "x" is not declared` | Add it to `permissions` (the user will re-approve). |
| `5 errors in a row` / `main.js reported N error(s)` | Guard against missing fields (`?.`) and catch rejected promises (`ctx.wled.*`). |
| `stopped responding (stuck in a loop?)` | No busy loops or huge synchronous work. Split it up and use timers. |
| `page method "x" failed: unknown method` | Register it with `ctx.pages.handle('x', …)` in `init`. |
| Page shows nothing while waiting | Render `a-loading` first; replace it with data, or an error with retry. |
| Display never updates | Missing `events` permission, or the mod is paused (`adapt.onStatus`). |
| Names show raw HTML | Use `textContent`. |
| `guidelines: Contains Autodarts server addresses` (✖) | Remove every Autodarts URL and host. Mods get everything through `ctx.on`. |
| `guidelines: Saved data to ctx.storage while a match was played` (✖) | Keep game state in memory for the current match only. Save settings only when the user changes them. |
| `guidelines: Mentions statistics / a referee / a professional caller / …` | Remove the feature (§1, Autodarts rules). If it's a false positive, rename it if you can, or explain why it doesn't apply. |

## 13. Final checklist

- [ ] Folder name equals `id`. `version` bumped if this is an update.
- [ ] Minimal `permissions`; every `ctx.*` call is covered by one.
- [ ] `init` registers everything; `destroy` clears timers and intervals.
- [ ] Every `ctx.wled.*` promise has a `.catch`.
- [ ] Page handlers normalise their input. Pages show loading and error states, and save with an indicator.
- [ ] No inline scripts or handlers, no remote assets, no `innerHTML` with Autodarts text.
- [ ] Nothing on the Autodarts rules list (§1): no statistics of its own, no Plus features, no licensed voices, no Autodarts servers, nothing saved about games.
- [ ] `--check-mod` passes (`--check-call` for parameterless page methods).
