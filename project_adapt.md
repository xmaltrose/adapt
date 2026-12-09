# Project Specification: Autodarts Moddable Desktop Wrapper & WLED Engine

> **Revision 5 (2026-12-04).** Changes are summarized in [Appendix A](#appendix-a-changelog). The original rev 1 is kept as `project_adapt.orig.md`.

## 1. Objective & Core Concept
Build a lightweight cross-platform desktop app (Windows, macOS, Linux incl. Raspberry Pi 4/5 arm64 and Steam Deck) using **Electron + TypeScript** that wraps **`https://play.autodarts.com`** in a dedicated Chromium view. (`play.autodarts.io` is deprecated and 301-redirects to `.com`.)

The goal is to make Autodarts **mod-able in a way that is easier to understand than installing browser extensions** and **robust against mods breaking anything**. The app uses the **Chrome DevTools Protocol (CDP)** to **passively observe** what the official web app already does:
1. Read live WebSocket frames between `play.autodarts.com` and the Autodarts backend.
2. Detect upstream frontend deployments via the entry bundle's content hash and **automatically pause all mods** with a clear warning.
3. Provide a small event-driven **Mod SDK** so community mods (starting with a bundled WLED controller) can react to throws, takeouts and match states.
4. Let mods ship **overlays** (e.g. a stream scoreboard) that the app serves via a built-in local overlay server (OBS browser source) and can show in sandboxed mod windows — rendered from parsed event data, never by cutting up the Autodarts page.

### Design principles
1. **The page is untouchable.** Mods never modify `play.autodarts.com` — no DOM, CSS or script injection. Autodarts must behave exactly as in a normal browser regardless of what mods do, whether mods are paused, or whether the sniffer/parser fails.
2. **Mods can only break themselves.** A crashing, hanging or misbehaving mod is stopped and flagged; it cannot freeze the window, the Autodarts view, or other mods.
3. **Observe, never act.** The app does not submit scores or automate anything on the user's behalf. The one exception is the stats refresh (§5.F): while a mod with the `stats` permission is on, Adapt re-requests exactly what the Statistics page loaded. It does so after matches and rarely in the background, at most every 15 minutes per mode, never during a match, and staggered.
4. **No credentials.** The user logs in on the site itself; the app never sees passwords and never stores, logs or shares tokens. The one exception, for the stats refresh: the page's current `Authorization` header is borrowed in memory, only its expiry is read, and it is only sent to `api.autodarts.com`.
5. **Small footprint.** Minimal dependencies and UI framework; must run comfortably on a Raspberry Pi.
6. **Understandable for non-technical users.** Installing a mod = drop a folder (later: a zip) and flip a toggle; every mod shows plainly what it can do.
7. **Respect Autodarts' Terms and Autodarts Plus.** Neither Adapt nor its mods build statistics of their own or offer anything that is part of Autodarts Plus (AI Referee, Advanced Statistics, Premium caller, custom darts, private tournaments, Killer and 121 Checkout, unlimited Lens). What Autodarts' stats pages show may be used, cached and refreshed at most every 15 minutes. No licensed caller voices without a licence. Personal use; anything for clubs or organisations, or to make money, needs Autodarts' written consent. The rules are in [`docs/GUIDELINES.md`](docs/GUIDELINES.md), and features that would break them are not built, even if the SDK could support them.

**Non-goals (for now):** DOM/CSS/JS modding of the page (see §10 Future), headless mode without the web view, calling Autodarts APIs.

---

## 2. AI Agent Execution Rules (CRITICAL — READ FIRST)
1. **Build in two phases. Do NOT one-shot the codebase.** Steps are defined in [§8](#8-implementation-steps).
   - **Phase 1 (Steps 1–3):** Electron shell + in-view login, CDP WebSocket recorder, Frontend Version Guard. **Stop after Phase 1** and give the user the test checklist from §8.
   - **Phase 2 (Steps 4–7):** Only after Phase 1 is verified **and** the user has supplied real captured frames (the JSONL recording from Step 2, covering a lobby/idle period, a full X01 match with two players including at least one bust, one checkout and one takeout), implement `event-parser.ts` from those exact schemas, then the mod host, UI drawer, `wled-controller` mod, and finally the overlay server, mod windows and `stream-scoreboard` mod.
2. **Isolate all Autodarts-specific knowledge** (hostnames, WS URLs, channel/topic names, JSON field paths, asset URL patterns) in `src/main/autodarts/` — primarily `constants.ts` and `event-parser.ts` — with defensive optional chaining and fallbacks, so upstream changes are patched in one place without touching mods.
3. **Never handle user credentials.** The recorder must redact anything token-like (§5.B).
4. **Do not invent Autodarts payload schemas.** Anything not confirmed by captured frames is marked `// UNVERIFIED` and must fail soft.
5. **Nothing may be injected into the Autodarts page** (no preload, `insertCSS`, `executeJavaScript`) in this version.

---

## 3. Tech Stack & Dependencies
- **Runtime:** Electron — pin an exact current stable major at project start; Node.js LTS for tooling.
- **Language:** TypeScript (`strict: true`).
- **Build / Packaging:** `electron-vite` (or `tsc` + `esbuild`) for building; **`electron-builder`** for Win NSIS `.exe`, macOS `.dmg` (x64 + arm64; the builds are not codesigned, so Gatekeeper and SmartScreen warn on first launch), Linux `.AppImage` + `.deb` for **x64 and arm64**.
- **Shell/Drawer UI:** Plain TS + HTML/CSS (or Preact if it clearly saves effort). No heavy framework.
- **Runtime deps (keep it to these):** `ws` (WLED WebSocket client), `bonjour-service` (mDNS `_wled._tcp` discovery). Persistence via a small typed JSON store in `app.getPath('userData')` with atomic writes (no `electron-store` needed).
- **Testing:** `vitest` for parser, version guard and mod error boundary, using recorded JSONL frames as fixtures; optional Playwright `_electron` smoke test.

---

## 4. Application Architecture

Use Electron's **`BaseWindow` + `WebContentsView`** (not deprecated `BrowserView`).

```text
BaseWindow
 ├─ autodartsView  (WebContentsView)  partition 'persist:autodarts', sandbox, contextIsolation, NO preload
 │     └─ webContents.debugger (CDP 1.3, read-only) ──► cdp-sniffer ──► recorder (JSONL)
 │                                                              └──► event-parser ──► event bus
 └─ uiView         (WebContentsView)  bundled files only: pill + banner + drawer

Main process
 ├─ navigation-policy  (allowlist, popups, permissions)
 ├─ version-guard      (entry-bundle hash → global pause switch)
 ├─ mod-manager        (manifests, enable/pause state, settings, event routing)
 ├─ mod-host           (Electron utilityProcess; one worker_thread per mod running main.js)  [Phase 2]
 ├─ overlay-server     (one http + ws server, serves mods' overlays/ + per-mod event feed) [Step 7]
 └─ mod-windows        (sandboxed BrowserWindows showing a mod's overlay page)            [Step 7]
```

1. **Main process (`src/main/`)**
   - `window.ts` — `BaseWindow`, both views, layout/resize, fullscreen/kiosk toggle (Pi/Deck).
   - `navigation-policy.ts` — see §5.0.
   - `autodarts/constants.ts`, `autodarts/cdp-sniffer.ts`, `autodarts/recorder.ts`, `autodarts/event-parser.ts`.
   - `version-guard.ts`, `mod-manager.ts`, `mod-host/` (Phase 2), `config.ts`.
2. **Preload (`src/preload/ui-preload.ts`)** — `contextBridge` API for the drawer only: list mods, toggle enable/pause, edit settings, banner actions, copy sample raw frame, recorder start/stop, sign out, simulate frontend update (dev). **`autodartsView` has no preload at all.**
3. **Electron security baseline (both views):** `sandbox: true`, `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`; `setWindowOpenHandler` + `will-navigate` enforcement; `session.setPermissionRequestHandler` that denies everything except what §5.0 allows; uiView loads only bundled files.
4. **CDP usage is read-only:** only `Network.enable` and `Network.getResponseBody`. No `Runtime.evaluate`, `Fetch` interception, or request modification.

---

## 5. Core Technical Requirements

### 5.0 Authentication & Session
**Decision: the user logs in on the site's own login page inside `autodartsView`. No separate OAuth flow.**

- Whatever auth provider Autodarts uses is irrelevant to us: the page authenticates itself and we only read its traffic. A wrapper-owned OAuth flow would require Autodarts to register an API client for us and is only needed for calling Autodarts APIs directly or running headless — both non-goals.
- `autodartsView` uses partition `persist:autodarts` so the session survives restarts; users log in once.
- **Navigation allowlist** (`constants.ts`): `play.autodarts.com`, the login host(s) and any social IdPs the login page actually uses (**discover in Step 1**). Allowed login popups open as child windows in the same partition; every other link opens in the system browser via `shell.openExternal`. Links to the deprecated `play.autodarts.io` are allowed only as a redirect to `.com`.
- **Known risk — Google sign-in in embedded browsers:** Google blocks OAuth in embedded user agents (`disallowed_useragent`). If Autodarts offers "Sign in with Google", it may fail inside Electron. Do **not** spoof the user agent. Show a hint on failure ("Use email/password login instead"). Test in Step 1.
- **Permissions:** allow `media` (camera/mic, in case Autodarts uses them) and `fullscreen` only for the `play.autodarts.com` origin, with a one-time user prompt; deny everything else.
- Drawer has **Sign out / Clear session** (`session.clearStorageData()` for the partition).
- **Dev/test account:** credentials are only typed into the login page by a human, or — for the optional automated smoke test — read from a git-ignored `.env.local` (`AD_TEST_USER`, `AD_TEST_PASS`). Never commit, log, or paste them into chat/tools.

### 5.A Frontend Version Detection & Auto-Pause Kill Switch (`version-guard.ts`)
- **Detection** (verified 2026-12-04 on `play.autodarts.com`: the HTML loads `<script type="module" crossorigin src="/assets/index-CXz3MadO.js">` and `/assets/index-C05_eEw7.css`, i.e. Vite-style content hashes; the ~30 `modulepreload` chunks are ignored):
  - Primary: on each main-frame **document** response for `https://play.autodarts.com/*` (CDP `Network.responseReceived` with `type === 'Document'` → `Network.getResponseBody`), parse the entry `<script type="module" src="/assets/index-<hash>.js">`. Fallback: `session.webRequest.onCompleted` for `^https://play\.autodarts\.com/assets/index-([A-Za-z0-9_-]+)\.js$`.
  - `frontendHash` = entry JS hash (CSS hash stored for display only). Patterns live in `constants.ts`.
  - If **no** entry hash can be found on a load → treat as "unknown version": pause mods (fail safe) with a distinct banner ("Couldn't verify Autodarts version").
- **First run:** no `lastKnownFrontendHash` → store as baseline, no pause.
- **On change** (`lastKnownFrontendHash` exists and `newHash !== lastKnownFrontendHash`):
  1. Set `modsPaused = true`; mark every mod `paused: 'update'` **unless** `newHash` is in that mod's user-level `approvedHashes`.
  2. Stop dispatching events to paused mods (their workers receive `pause` and get no further events).
  3. Persist `previousFrontendHash = old`, `lastKnownFrontendHash = new`.
  4. IPC `frontend-updated { oldHash, newHash }` → banner:
     > ⚠️ Autodarts was updated. Mods have been paused as a precaution. **[Re-enable All Mods]** **[Open Mod Manager]**  *(details: `{oldHash}` → `{newHash}`)*
- **Re-enabling** a mod for the current hash appends it to that mod's `approvedHashes` in user config.
- **Dev:** `Simulate Frontend Update` button + `--simulate-frontend-update` CLI flag (pretends the next load has hash `SIMULATED-<timestamp>`).
- Since mods don't touch the page, a frontend update can't make a mod break Autodarts; the pause protects mods from acting on misparsed events. Backend WS schema changes can happen **without** a new bundle — covered by parser health (§5.B).

### 5.B WebSocket Interception, Recording & Event Parsing
**`cdp-sniffer.ts`**
- Load `about:blank` first, then `webContents.debugger.attach('1.3')` + `Network.enable` (+ `Target.setAutoAttach` for workers/iframes), then navigate to Autodarts — CDP commands never resolve while the view has no renderer (found in Step 2), and attaching before the real navigation guarantees the first document response is seen. All CDP commands have a timeout. Handle `debugger.on('detach')` (renderer crash, process swap) with back-off re-attach and a status indicator in the drawer. A sniffer failure must never affect the page.
- Track `Network.webSocketCreated` → `requestId → url`; listen to `Network.webSocketFrameReceived` / `Sent` / `webSocketClosed`. Forward only sockets whose host matches the Autodarts allowlist (exact WS URL **discovered in Step 2**).
- `opcode 1` → text (`JSON.parse`, keep raw string on failure); `opcode 2` → base64 binary, recorded, not parsed.
- **Visibility caveat:** CDP only sees what the page subscribes to. Step 2 documents which screens (lobby, board page, match page) receive board/match events; the UI tells the user if mods need a particular screen open.

**`recorder.ts`** (Phase 1, kept as a dev tool)
- Writes `{userData}/recordings/<timestamp>.jsonl`, one `{ t, dir, url, opcode, payload }` per line, size-capped with rotation.
- **Redaction before writing or copying:** recursively replace values of keys matching `/token|authorization|password|secret|cookie|session/i` and JWT-looking strings (`/^eyJ[\w-]+\.[\w-]+\.[\w-]+$/`) with `"[REDACTED]"`. Recordings still contain usernames/board IDs — say so when exporting.
- **"Copy Sample Raw WS Frame"** copies the last N (default 1) redacted frames, optionally filtered by channel/topic.

**`event-parser.ts`** (Phase 2, from real frames only)
- Normalize into a typed event bus (`TypedEventEmitter<AdaptEvents>`):
  - `raw_ws_frame`: `{ direction: 'in' | 'out'; url: string; timestamp: number; payload: unknown }` (requires the `raw_frames` permission)
  - `throw`: `{ segment: string; multiplier: 0 | 1 | 2 | 3; score: number; coords?: { x: number; y: number }; dartNumber: 1 | 2 | 3; turnTotal: number; isBull: boolean }` (`multiplier 0` = miss)
  - `turn_complete`: `{ player?: string; total: number; darts: ThrowEvent[]; remaining?: number }` — 180s derived here, centrally
  - `takeout`: `{ boardId?: string; phase: 'started' | 'finished' }`
  - `match_event`: `{ type: 'game_on' | 'bust' | 'checkout' | 'leg_won' | 'set_won' | 'match_won'; player?: string; score?: number }`
  - `board_status`: `{ status: string; boardId?: string }`
  - `match_state` *(Step 7)*: full snapshot so a consumer opening mid-match renders correctly at once — `{ matchId?: string; variant: string; players: { name: string; remaining?: number; legs?: number; sets?: number; average?: number }[]; currentPlayerIndex?: number; currentTurn: ThrowEvent[]; legNumber?: number; setNumber?: number; finished: boolean }`. Emitted on every change; the latest snapshot is cached and replayed to new subscribers. Exact fields depend on what the recordings contain (full state vs. deltas) — decide in Step 4, fill in Step 7.
- Every event carries `apiVersion: 1` so the SDK can evolve without silently breaking mods. Events are deep-frozen/cloned before dispatch so one mod can't alter what another receives.
- Unknown/invalid frames: rate-limited debug log, never throw.
- **Parser health:** rolling counters per channel (received / parsed / unrecognized). If a previously working channel starts failing (e.g. >50% unrecognized over 20 frames) → "Parser degraded — Autodarts may have changed something" badge, auto-pause of mods subscribed to the affected events, and a "Copy failing frames" button.

### 5.C Modding System (`mod-manager.ts` + `mod-host/`)
- **Directory structure:**
  ```text
  {userData}/mods/
    └── <mod-id>/
        ├── manifest.json
        ├── main.js      # optional — runs in the mod host with the Mod SDK
        └── overlays/    # optional — static HTML/CSS/JS/images served by the overlay server (Step 7)
  ```
- **`manifest.json`:**
  ```json
  {
    "id": "wled-controller",
    "name": "WLED Live Effects",
    "version": "1.0.0",
    "sdkVersion": 1,
    "author": "Community",
    "description": "Triggers WLED presets on dart throws, 180s, busts and checkouts.",
    "permissions": ["events", "wled", "storage"],
    "settingsSchema": [
      { "key": "wledHost", "label": "WLED device", "type": "wled-device", "default": "" },
      { "key": "preset180", "label": "180 Preset ID", "type": "number", "default": 1 }
    ]
  }
  ```
  - Validated against a JSON schema; mods with an unsupported `sdkVersion` or invalid manifest are listed as `Invalid` with a readable reason, never loaded.
  - `settingsSchema.type` ∈ `string | number | boolean | select | wled-device` (renders the mDNS dropdown). Settings UI is generated by the app — mods ship no UI code.
  - **Permissions** (shown in plain language in the UI): `events` ("sees your throws and match events"), `raw_frames` ("sees raw Autodarts traffic, incl. usernames"), `storage`, `wled` ("controls WLED lights on your network"), `network` ("can talk to other devices on your network"), `overlay` ("provides overlay pages, e.g. for streaming").
  - **Overlays** (Step 7, requires `overlay`): `"overlays": [{ "id": "scoreboard", "entry": "overlays/scoreboard.html", "title": "Scoreboard", "width": 800, "height": 200, "transparent": true }]`.
  - **Mod guideline:** mods must not open their own network servers; use the overlay server. (Not technically preventable — mods aren't a security sandbox — so it's covered by the install warning and review guidelines.)
- **Execution model:**
  - All mods' `main.js` run in **one Electron `utilityProcess` (mod host)**, each in its own **`worker_thread`** with `resourceLimits` (memory cap). The SDK is message-passing over `MessagePort`; nothing is shared with the main process.
  - **Failure isolation:** a mod that throws, crashes, leaks or busy-loops is stopped without affecting the window, the Autodarts view or other mods. Per-worker heartbeat (e.g. every 2 s) lets the host `terminate()` a hung mod. If the mod host process itself dies, the main process restarts it (max 3 times per 5 min, then disables mods with a notice).
  - **Not a security sandbox:** worker threads still have Node built-ins, so permissions are declarative consent enforced at the SDK boundary. Show "Mods run code on your computer — only install mods you trust" on install, with the permission list.
- **Mod SDK (`ctx` passed to `init(ctx)`; optional `destroy()`):**
  - `ctx.on(event, handler)` — auto-unsubscribed on disable/pause.
  - `ctx.settings` (current values) + `ctx.onSettingsChange(fn)`; `ctx.storage.get/set` (scoped per mod).
  - `ctx.wled.triggerPreset(host, id)`, `ctx.wled.sendJson(host, payload)`, `ctx.wled.discover()` — one shared WLED client in the host: persistent `ws://<host>/ws` per device with reconnect + back-off, HTTP fallback `POST http://<host>/json/state`, coalescing of rapid commands.
  - `ctx.log.info/warn/error` — shown in the Mod Console.
  - `ctx.overlay.send(data)` *(Step 7)* — pushes JSON-serializable custom data (e.g. computed stats) to this mod's own overlay feed only; size-limited and rate-limited.
- **Fault isolation rules:** every lifecycle call and event callback is wrapped; **5 consecutive errors**, a crash, or a missed heartbeat → that mod alone goes to `Error`, is terminated, and the user sees a notice with the last error. A successful callback resets the counter. `destroy()` gets a 1 s deadline before forced termination.
- **Lifecycle on pause/disable:** stop dispatch → call `destroy()` → terminate worker. Re-enable starts a fresh worker. No mod state leaks across restarts except via `ctx.storage`.

### 5.D Bundled Reference Mod: `wled-controller`
Ship inside the app (`resources/mods/wled-controller`); copy to `{userData}/mods/` on first launch **only if absent**; on app updates, update it only if the user hasn't modified it (compare stored content hash).
- Discovery: `bonjour-service` browse `_wled._tcp`; show name + IP; allow manual host entry (mDNS is often blocked on Windows/guest Wi-Fi).
- Multiple devices (each mapping targets "all" or a specific device).
- Mappings (each → preset ID or "none", optional revert-to-idle after N ms, idle preset ID): `throw`, `triple`, `bullseye`, `miss`, `one_eighty` (from `turn_complete.total === 180`), `bust`, `checkout`, `leg_won`, `match_won`, `takeout_started`, `takeout_finished`, `game_on`.
- "Test" button per mapping; connection status per device in the settings panel.

### 5.E Overlay Server & Mod Windows (Step 7)
Overlays are **display-only pages built from event data**; they never load or embed `play.autodarts.com`. The app owns all network listening — mods only ship static files.

**`overlay-server.ts`**
- One Node `http` server + `ws` on a single configurable port (default fixed, e.g. `41780`; stays stable across restarts so OBS setups survive). Started only if at least one enabled mod declares an overlay; port-in-use → clear error in the App tab with a "change port" field.
- **Binding:** `127.0.0.1` by default. "Allow other devices on my network" (for a separate streaming PC) is opt-in, binds `0.0.0.0` and requires a random access token in the URL (`?t=…`, regenerable).
- **Routes:**
  - `GET /overlay/<mod-id>/<path>` — static files from that mod's `overlays/` folder only. Path normalization + `realpath` check against the folder (no traversal, no symlink escapes), allowlisted MIME types, `Cache-Control: no-store`, and a strict CSP (`default-src 'self'; connect-src 'self' ws://<host>:<port>; img-src 'self' data:`) — overlays can't load remote code or phone home.
  - `GET /overlay/<mod-id>/feed` (WebSocket) — per-mod feed: initial `{ type: 'hello', modStatus, match_state }`, then the events that mod's permissions allow, `match_state` updates, the mod's own `ctx.overlay.send` data, and status messages (`paused`, `resumed`, `error`).
  - `GET /overlay/adapt-client.js` — tiny shared client lib (auto-reconnect, `adapt.on(event, fn)`, `adapt.state`), so mod authors don't hand-roll the protocol.
- **Resilience:** if a mod is paused, errored, disabled or missing, its URLs keep answering — the HTML is still served and the feed sends a status message so the page can show a "paused" placeholder or go blank (transparent). Feeds resume automatically. Overlay server failures never affect the page or the mod host.
- Limits: max clients per mod (e.g. 10), back-pressure (drop oldest events for slow clients, always keep latest `match_state`).

**`mod-windows.ts`**
- Opens a mod's overlay entry in a `BrowserWindow` loading the **same `http://127.0.0.1` URL** (write once, works in a window and in OBS). `sandbox: true`, `contextIsolation`, no preload, no Node; navigation locked to the overlay origin; `setWindowOpenHandler` denies all.
- Options from the manifest: size, `transparent`, user-toggleable always-on-top and frameless; window bounds remembered per overlay.
- Windows close when the mod is disabled/uninstalled; on pause they stay open and show the placeholder.
- Cost: ~one renderer process per open window (~50–80 MB) — fine for 1–2 windows on a Pi.

**Bundled example mod: `stream-scoreboard`**
- No `main.js` needed (pure overlay); permissions `events`, `overlay`.
- `overlays/scoreboard.html`: player names, remaining scores, legs/sets, active-player marker, current turn's darts; transparent background; theming via URL params (`?theme=dark&scale=1.2`) so streamers can tweak without editing files.
- Doubles as the reference implementation for overlay authors.

---

### 5.F Your Autodarts stats (`profile-stats.ts`, `stats-refresher.ts`)
- **Source:** Autodarts' own stats endpoint (`PROFILE_STATS_URL_RE`). Adapt never computes statistics (principle 7).
- **Passive:** when the Statistics page loads the stats in the Autodarts view, the response is picked up via CDP.
  - Only numbers are kept, under Autodarts' field names.
  - It is cached in `userData/stats-cache.json`, together with the normalized URL (origin, path and `limit` only).
- **Account:** the cache belongs to the account from `/auth/v1/account/me`. Another account, or signing out, clears it. It is not part of backups.
- **Refresh**, the one place Adapt calls the Autodarts API itself:
  - Only while a mod with the `stats` permission runs, and only for modes the page itself loaded, with the same URL. Any mode works; nothing is hardcoded.
  - **Never during a match.** `match-activity.ts` counts a match as played when it is unfinished, the user plays in it (`selfIndex`), the page is on `/matches/<id>`, and there was activity within 30 min.
  - **After a match**, when it finishes or the user leaves it: that variant's mode is refreshed once, as soon as `STATS_MIN_REFRESH_MS` (15 min) has passed since that mode's last update.
    - Variants map to stats modes by comparing names without case and punctuation, among the known modes.
    - A mode the page never loaded is not guessed: the UI asks the user to open it once.
  - **In the background**, for games played elsewhere: each mode once per interval, counted from its last page load or attempt. The interval is 15, 30, 60 (the default) or 120 min, or 0 for only after matches, and never below 15 min.
  - **The page counts as a refresh:** a Statistics page load updates the cache, which restarts that mode's timers. `pageLoaded()` drops a pending after-match refresh of that mode when the load came after the match ended. Nothing else goes out within 2 min of a page load.
  - **Staggered:** no two stats requests within `STATS_STAGGER_MS` (2 min). Background refreshes of N modes are at least interval/N apart. One attempt per after-match refresh; the background covers failures.
  - The page's latest `Authorization: Bearer …` header for `https://api.autodarts.com/…` is kept in memory only. Just its `exp` is read, so an expired sign-in is never sent.
  - The header is dropped on sign-out and on 401/403. It is never logged, recorded, put in state or passed to mods.
  - The request goes out through the Autodarts session with `credentials: 'omit'`.
- **Advanced Statistics (Plus)** (`ADVANCED_STATS_URL_RE`, verified 2026-12-05 on a Plus account): the X01 page loads `GET /us/v0/profile/stats/x01/advanced?start,end,interval` in addition to the basic stats, which are identical with and without Plus.
  - Picked up from the page only, never refreshed: they're per timeframe, and much heavier. They are not a "mode" and never reach the refresher.
  - Kept: numbers up to two levels (`performance`, `highVisits`, `doublePerformance.d20`, `gameCounts`, …). Dropped: `bestGames`, `bestCheckouts`, `graphs`, `dartsPerLeg`, `checkouts` lists, which may include opponents.
  - Gate: `GET /auth/v0/permissions` → `autodarts-play.feature-advanced-statistics`. Only that flag is read. Mods see Advanced Statistics only once this session's permissions said true; false deletes them and refuses new ones. Unknown (before the page loaded its permissions) hides them.
- **Mods:**
  - Start specs carry the cache. Changes are pushed to the host (`{type:'stats'}`) and from there to workers with the permission.
  - `ctx.stats` throws without the permission.

## 6. UI / UX Requirements (`uiView`)
- **Floating pill** (user-selectable corner, remembered; dragging deferred): `Mods · 1 active`, `⚠️ Mods paused`, or `● Not connected`. Autodarts occupies ≥98% of the window when the drawer is closed; uiView is click-through outside the pill/banner/drawer.
- **Banner** (amber, non-blocking) when `modsPaused`: plain-language message, **Re-enable All Mods**, **Open Mod Manager**, hash details collapsed. Variants for "unknown version" and "parser degraded".
- **Slide-over drawer** with tabs:
  1. **Mods** — name, version, author, status badge (`Active`, `Paused – Update`, `Disabled`, `Error`, `Invalid`), enable toggle, permissions in plain language, generated settings form, "Open mods folder", "Reload mods".
  2. **Live Events** — stream of normalized events (filterable), connection/CDP status, parser health, **Copy Sample Raw WS Frame**, Start/Stop recording, Open recordings folder.
  3. **Console** — per-mod log output, filterable, copyable.
  4. **App** — current/previous frontend hash, Simulate Frontend Update (dev), Sign out / Clear session, kiosk/fullscreen, launch at login, about/version.
  5. **Overlays** *(Step 7)* — every overlay from enabled mods with **Copy OBS URL**, **Open in window**, a status dot (clients connected), port setting, and the "allow other devices" toggle + token regenerate.
- Keyboard: `Ctrl/Cmd+Shift+M` toggles the drawer, `Esc` closes it. Touch-friendly (Pi touchscreen, Steam Deck).
- **Safe mode:** holding `Shift` at launch or `--safe-mode` starts with all mods disabled — a one-step escape for users if a mod misbehaves.

---

## 7. Configuration & Data Layout
```text
{userData}/
  config.json         # configVersion, lastKnownFrontendHash, previousFrontendHash, modsPaused, per-mod {enabled, approvedHashes, settings}, UI prefs
  mods/<id>/...
  mod-storage/<id>.json
  recordings/*.jsonl  # redacted
  logs/app.log        # rotating, never contains tokens
```
Atomic writes (temp + rename); a corrupt config falls back to defaults with a backup of the bad file. Unknown keys preserved; `configVersion` enables migrations.

---

## 8. Implementation Steps

### Phase 1
**Step 1 — Shell & session**
- Scaffold (TS strict, lint, build, `electron-builder` config), `BaseWindow` + both views, security baseline, navigation policy, permission handler, `persist:autodarts`, kiosk/fullscreen toggle, minimal uiView with pill + App tab (Sign out, hashes).
- Discover and record in `constants.ts`: login host(s), social IdPs offered, popup vs. redirect behavior.

**Step 2 — CDP sniffer & recorder**
- `cdp-sniffer.ts` with re-attach, `recorder.ts` with redaction, Live Events tab showing **raw** frames, Copy Sample Raw WS Frame, Start/Stop recording.
- Discover and record in `constants.ts`: WS URL(s), subscription message shapes, which screens receive board/match events.

**Step 3 — Version guard**
- `version-guard.ts` per §5.A, banner, Simulate Frontend Update (button + CLI flag), unit tests for hash extraction (saved HTML fixture) and the pause decision table.

**➡️ STOP. Hand the user this checklist:**
1. `npm install && npm run dev` opens a window showing `play.autodarts.com`.
2. Log in with the dev account (also try any social login offered and note the result). Quit and relaunch → still logged in.
3. External links open in the system browser; login works without leaving the app.
4. Open a board page, start recording, throw a few darts, do a takeout, play a full X01 match with two players (at least one bust and one checkout), stop recording. Frames appear live in the Live Events tab.
5. Open the JSONL and confirm no tokens/passwords are present.
6. **Simulate Frontend Update** → banner appears; relaunch → baseline updated, no banner.
7. Send back: the JSONL recording (or relevant excerpts), login host/IdP findings, anything that looked off.

### Phase 2
**Step 4 — Event parser:** implement from the user's recordings; recordings become `vitest` fixtures; parser health + badges; Live Events tab shows normalized events alongside raw.
**Step 5 — Mod system:** manifest validation, config, mod host (`utilityProcess` + workers, heartbeat, host restart), SDK, error boundary, safe mode, Mods + Console tabs, install warning. Include a deliberately broken test mod (throws, busy-loops, leaks memory) to prove isolation.
**Step 6 — `wled-controller`:** shared WLED client (WS + HTTP fallback, reconnect), mDNS discovery, bundled mod with mappings, test buttons, first-launch install/update logic.
**Step 7 — Overlays:** `match_state` snapshot in the parser (from the recordings), `overlay-server.ts` (static serving + per-mod feed + `adapt-client.js`), `ctx.overlay.send`, `mod-windows.ts`, Overlays tab, bundled `stream-scoreboard` mod. Tests: path traversal/symlink escape, token enforcement in LAN mode, feed filtering by permission, placeholder on pause, reconnect. Verify in OBS (browser source) on the dev machine.
Then packaging builds for Win/macOS/Linux x64+arm64 and a smoke test on a Raspberry Pi.

---

## 9. Open Questions (resolve during Phase 1)
1. ~~Login host(s) and whether social logins work in Electron.~~ **Resolved 2026-12-04:** Autodarts' own auth at `api.autodarts.com/auth/v1/providers/<provider>/…` (client `autodarts-play`), callback `play.autodarts.com/auth/google/callback`. Google login works inside Electron (no `disallowed_useragent`), but needs the `accounts.youtube.com/accounts/SetSID` cookie-sync hop allowed. Only `screen-wake-lock` was requested as a permission.
2. ~~WS URL(s) and channel layout.~~ **Resolved 2026-12-04:** one socket `wss://play.ws.autodarts.com/ms/v0/subscribe?code=<one-time code>`; messages `{type: subscribe|unsubscribe, channel, topic}` out, `{channel, topic, data}` / `{type: 'error', error}` in. Channels seen: `autodarts.boards` (`<boardId>.state`: status/event/numThrows — incl. takeout), `autodarts.matches` (`<matchId>.state` full snapshot, `.game-events` throw/turn_start/turn_end/game_shot, `.events`, `.viewers`, `.corrections`, `.referee`, `.challenge`), `autodarts.boards.images` (camera frame URLs only, no image data), `autodarts.lobbies`, `autodarts.friends`, `autodarts.chat`. Board state is subscribed from the lobby onwards; match channels only on `/matches/<id>`.
3. Whether the Autodarts Board Manager's local LAN API (on the board PC; port/paths unverified) exposes throw/takeout events — a possible second, lower-latency event source for WLED. Investigate only.
4. Does `play.autodarts.com` use a service worker that serves a cached `index.html`? If so the guard may see a new hash one load late — acceptable, document it.

---

## 10. Future (explicitly out of scope now)
- **Page mods** (`inject.css` / `inject.js`): would need isolated-world injection, live CSS removal on pause, a `destroy()` contract, and a "Reload Autodarts" flow — the version guard's injection-gating would then become critical. Revisit only once event mods are stable.
- **Mod install from zip / mod catalog** with signature or checksum display.
- **Headless/kiosk mode without the web view** — requires an official API client from Autodarts.

---

## Appendix A: Changelog
**Rev 26 (2026-12-05)**
- **Board camera images** (new `camera` permission, event `board_image`), verified live: Autodarts announces each
  image on `autodarts.boards.images` (topic `<boardId>.live?cam=0&warp=true`, data `{ url: "/requests/<id>",
  internalURL, bytes }`), then the page loads `GET https://boards.ws.autodarts.com/requests/<id>` (image/jpeg,
  60–90 KB). `BoardImages` (`src/main/autodarts/board-images.ts`) reads that response from the page's traffic
  (`CdpSniffer.getResponseBodyBytes`), only while a mod with `camera` is turned on (display-only ones too), never
  requesting anything itself. Last 8
  images, 5 minutes, memory only. Displays load them from `/display/<id>/_camera/<imageId>` via `adapt.imageUrl(e)`;
  `main.js` gets metadata only. `player`/`isSelf`: whose turn it is; after a match (images keep coming), the
  player that board had during it unless players shared it (`ImageOwners`).
  - Tested live with a display-only test mod: 229 images in one online match, own and opponent's board labelled
    correctly, 1000×1000 straightened JPEGs.
  - `eventPermission(name)` in `shared/events.ts` decides which permission an event needs (worker, mod routing,
    display feeds, `--check-mod`); `--check-mod` treats `camera` as used when the code mentions `'board_image'`.
  - Guidelines: the images show dartboards; showing them live (also on stream, opponents' included) is fine, just not
    keeping a collection. The starter template leaves `camera` out.
  - Live Events shows "Camera image · your board / <player>'s board · N KB".
- **Board status values documented** (stop, start, calibration, offline, verified live) and **WLED Live Effects
  2.1.0**: "Board stopped" and "Board offline" stay on until the board is started again; "Board started",
  "Calibration started", "Calibration finished".
- The first camera probe of Rev 25 only looked at the devices page with the board stopped; images are only there
  during a match. Rev 25's "out of scope" note is superseded.

**Rev 25 (2026-12-05)**
- **Dart positions documented** (MODDING "Dart positions and the dartboard", MODMAKER §8a), verified against 609
  recorded darts: (0,0) bull centre, +y towards the 20, 1.0 = outer double edge (170 mm); exactly (0,0) = no
  position; segment is authoritative; live use only.
- **`/adapt/board.js`** (`window.AdaptBoard`, `src/web/adapt-board.ts` + `board-geometry.ts`): a virtual dartboard
  for pages and displays. `create(el, opts)`, `follow(adapt)` (current turn, cleared on `turn_start` or dart 1),
  `show/add/clear`, `polar`, `hasPosition`; CSS-variable colours. Markers only (Custom darts is Plus), keeps nothing.
  Allowed by `--check-mod`, shown in the UI kit gallery, used by the starter template's display.
- Camera images: out of scope (not in the match traffic; Adapt calls no other resources).
- `tsconfig.web.json` still included `src/overlay` after the rename, so `src/web` wasn't typechecked; fixed.

**Rev 24 (2026-12-05)**
- **Starter template covers what mods can do**: game events (180s), `settingsSchema` (celebrate on/off, which
  average to show), an action ("Test celebration"), a page with storage (message, colour), a display (`displays/card`:
  last turn from events, celebration and average from `ctx.display.send`, `?demo=1`, ignores a celebration replayed
  on connect) and stats (`ctx.stats.get`/`onChange`, with the "open Statistics once" state). Each part in `main.js`
  is marked with what it needs. Left out on purpose: `wled`/`network` (see wled-controller) and `raw_frames`
  (other players' usernames).
- **`--check-mod`**:
  - warns about declared permissions the code never uses (`network` always: it has no API; `display` without
    displays; storage use in pages doesn't count);
  - presses every action once during the dry run.
- MODMAKER's manifest table now lists `stats` among the permissions.

**Rev 23 (2026-12-05)**
- **Mod pages open inside the main window** instead of a window each: a WebContentsView between Autodarts and the UI,
  with a "← Back to Autodarts · <page> · <mod> · Adapt menu" bar (part of the UI view, below the banner strip if one is
  shown). Autodarts keeps running underneath. Same isolation as before: the `mod-pages` session with no permissions,
  sandboxed, no Node, navigation locked to the local server, no popups.
  - One page at a time; it closes when its mod is turned off or removed, when an Autodarts link is opened, or if it
    crashes. The menu opens over it.
  - Manifest `width`/`height` of pages are accepted but ignored.
  - Display windows stay separate windows (and above the main window in kiosk mode). The developer UI kit gallery is
    still a window.
  - The WLED and scoreboard pages pointed to "Adapt → App" for the player setting; it's Settings now.
  - Smoke test: `modPageInWindow`.

**Rev 22 (2026-12-05)**
- **"Overlays" are now "Displays"**: the same pages also serve a scoreboard on a TV, a tablet by the board or a
  second monitor, not only stream overlays. Older entries below keep the old word.
  - Renamed outright (no third-party mods existed yet):
    - manifest `overlays` → `displays` and the folder `overlays/` → `displays/`;
    - permission `overlay` → `display`; `ctx.overlay.send` → `ctx.display.send`;
    - URL `/overlay/<id>/…` → `/display/<id>/…`; tab Overlays → Displays;
    - `src/main/overlay/` → `src/main/display/` (DisplayServer, DisplayWindows); `src/overlay/` → `src/web/`;
      `dist/overlay` → `dist/web`.
  - Carried over: `config.overlay` (port, network access, token, window positions) is read as `config.display`;
    approved `overlay` permissions count as `display`; backups with `overlay` restore.
  - Stream Scoreboard 2.1.0. The Displays tab explains OBS, TV/tablet (network URL) and windows. "Copy OBS URL" is
    now "Copy URL".
  - Smoke test: the counter mod logs from its first dart. The simulated update pauses mods mid-replay, so the
    every-10-darts log never came (it failed since at least 7b5824c).

**Rev 21 (2026-12-05)**
- **Settings → Window: start at login, start mode, kiosk mode** (planned in §6 "App").
  - Start at login (`src/main/autostart.ts`):
    - Linux: an XDG autostart entry starting the AppImage file (not its mount), the installed binary, or in a dev
      checkout Electron with the app folder. An entry the user wrote themselves is switched off with `Hidden=true`,
      not deleted. Flatpak and Snap show "not available".
    - Windows/macOS: Electron login items.
    - The operating system is the only record, so the switch can't disagree with it. Not in backups.
  - `config.startup.mode`: `window` (as left: size, maximized, fullscreen), `fullscreen` or `kiosk`. It is in
    backups ("Adapt settings").
  - Kiosk: `setKiosk` + always on top. Adapt's mod page and overlay windows become its children while it's on, so
    they aren't hidden behind it.
    - Never a lock: a bar with **Exit kiosk mode** on every menu tab, F11 explains where to leave it, and closing
      works as usual.
    - Saving the window state ignores kiosk, so leaving it doesn't turn into "fullscreen as you left it".
  - `--kiosk` / `--fullscreen` / `--windowed` for one launch; `--windowed` is the way back.
- **Opening shared links** (no address bar, so no way into a private lobby before): `src/main/autodarts/links.ts`
  finds the first play.autodarts.com / .io link in any text and normalizes it to https on play.autodarts.com.
  Lobby links are `/lobby/<uuid>` (seen in recordings) and invites `/join/<uuid>`: the page joins by itself
  (`POST /gs/v0/lobbies/<id>/players` with `{boardId, name, userId}`; verified 2026-12-05). The test lobby was
  private, 1/1, hosted by the signed-in account itself, so Autodarts answered 400 "lobby is already full" (twice).
  That came from Autodarts, not Adapt.
  - `--inspect-api` now also shows the field names a call sends, and for failed calls the status and Autodarts'
    error code and message.
  - With room for more players (X01, 2/6) the invite joined by itself, as a second account (verified).
  - A failed invite leaves Autodarts' page empty. `src/main/autodarts/lobby-join.ts` watches the two calls,
    read-only. A lobby that doesn't exist fails at `GET /gs/v0/lobbies/<id>` → 404 "lobby not found" and never
    reaches the join. While the page is still `/join/<id>`:
    - Adapt shows "Couldn't join the lobby: <Autodarts' message>. Showing the lobby instead." in the strip at the
      top (`UiState.notice`, OK, gone after a minute);
    - and opens `/lobby/<id>`.
  - Autodarts' lobby page says "timed out due to inactivity" for a lobby that doesn't exist (2026-12-05).
  - Home → **Open an Autodarts link** (Ctrl+L, Paste). Paste asks main, which returns only an Autodarts link and
    never other clipboard text.
  - On window focus a new lobby link in the clipboard is offered in the banner strip: Open / Not now, gone after
    2 min, each link once, not the page you're on. `config.ui.clipboardLinks`, on by default.
  - `adapt <link>`, first launch or second instance.
  - During a match Adapt asks before leaving the page. The log keeps the path with ids replaced.
  - Links clicked in other apps still open the browser. Adapt doesn't register as a handler for https links, and
    Autodarts has no special links of its own.

**Rev 20 (2026-12-05)**
- **Your Autodarts stats for mods** (§5.F):
  - New `stats` permission and `ctx.stats.get(mode)` / `.all()` / `.onChange(fn)`, deep-frozen and read-only.
  - `--check-mod` runs stats mods against example stats with the verified shape.
  - The guidelines scan doesn't flag "statistics" wording for mods with the `stats` permission. The storage check still fails mods that build their own.
- **Endpoint** (verified 2026-12-05 with `--inspect-api --inspect-url=/statistics --inspect-types`):
  - `GET api.autodarts.com/us/v0/profile/stats/<mode>?limit=N` returns counts plus `average`, `averageLast`, `best` and `bestLast` objects of numbers.
  - `--inspect-url` (only on play.autodarts.com) and `--inspect-types` are new inspector options. Query keys are now listed by name.
- Design principles 3 and 4 have one documented exception: the stats refresh.
- Settings → **Your Autodarts stats**: status per mode, "keep them up to date", a background check interval (never/15/30/60/120 min, default 60) and "forget cached stats". The refresh setting is stored as `config.stats`.
- Refresh policy, as agreed with Autodarts:
  - after a match, only the played mode, once 15 min have passed since its last update;
  - never during a match;
  - staggered, never two requests within 2 min;
  - opening the Statistics page counts as a refresh: it resets that mode's timers and replaces a pending after-match refresh;
  - background checks only for games played elsewhere.
- Every game mode with stats is covered (any `/profile/stats/<mode>` the page loads).
  - Verified 2026-12-05: `x01`, `cricket`, `countup`, `random-checkout`, `killer`, `bobs27`. All share the same top level; the `average`, `averageLast`, `best` and `bestLast` objects hold each mode's own figures (table in MODDING.md).
  - `STATS_MODE_NAMES` gives them display names; it is for display only.
  - Match variants, verified 2026-12-05 by starting a game of each: `X01`, `Cricket`, `CountUp`, `Random Checkout`, `Killer`, `Bob's 27`. The matching (case and punctuation ignored) maps each to its stats mode; the match parser recognised the player in every mode.
  - With data (checked on a second account): `random-checkout` adds `averagePerTarget` / `averageLastPerTarget` per checkout range, and `bobs27` adds `targetStats` per target inside `average` / `averageLast`. The parser keeps numbers three levels deep and accepts numeric and range keys (`20`, `1-20`). These are basic stats available to every account, so no Plus check.
- `--inspect-depth=N` (1–5) shows field names deeper.
- **Every game mode checked** with a full game each (non-Plus account, manual scoring, driven by Claude with
  `xdotool`): Cricket, CountUp, ATC, Random Checkout, RTW, Segment Training, Bob's 27, Shanghai, Gotcha, Bermuda.
  The anonymized recording is `test/fixtures/session-modes.jsonl` (match and lobby channels only), tested in `test/event-modes.test.ts`.
  - Every dart, turn, start and end came through in every mode.
  - Fixed: Autodarts sends `game_shot` when any game ends. A lost Bob's 27 (below zero, `winner: -1`) fired
    `checkout` and `match_won`. A game ending on a busted turn now fires neither.
  - New: `match_event.variant`. `checkout` keeps firing for the winning turn in every mode (the WLED mod relies on
    it), so mods check `variant` when they want X01 only.
  - Documented in MODDING.md "Game modes": `remaining` follows the big number Autodarts shows (points left, points
    scored, target or hits), and "Next Leg" continues a finished match.
- **The two Plus modes**, 121 and Killer, were played by hand on a Plus account and recorded:
  `test/fixtures/session-plus-modes.jsonl`, tested in `test/event-plus-modes.test.ts`. That makes 13 of 13 modes.
  - 121 ran out without a winner: no `game_shot`, no win events.
  - New: Killer's `killer_became_killer` / `killer_killed` game events become `match_event` `became_killer` and
    `killed` (`player` = the killer, the player on turn, and `victims`). They used to count as unrecognized frames.
- `--record` starts a recording at launch.
- **Advanced Statistics (Plus)** for mods: `ctx.stats.advanced(mode)`, from the page only, only while the account's permissions include `feature-advanced-statistics` (§5.F).
- `--inspect-api --show`: closing the window ends the inspection early and prints the results (it used to quit silently).

**Rev 19 (2026-12-05)**
- **Guidelines** (`docs/GUIDELINES.md`, design principle 7): what mods may and may not do, based on the Autodarts Terms of Service (§3.2, §3.4–3.6, §6.1) and the Autodarts Plus feature list.
  - Not allowed:
    - statistics of a mod's own, worked out from live games or by going through past matches;
    - Plus features;
    - caller voices without a licence (e.g. professional callers);
    - load on Autodarts' servers (frequent polling, crawling, scraping);
    - influencing games, and other players' data;
    - use for clubs or organisations, or for money, without written consent.
  - Allowed:
    - reacting live to the current game, including score callers with free-to-use voices;
    - overlays showing the current match as Autodarts shows it;
    - using what Autodarts' stats pages show, cached and refreshed at most every 15 minutes (`ctx.stats`, Rev 20). Mods must not fetch it themselves.
- `src/main/mods/guidelines.ts`: static scan shared by `--check-mod` and the install prompt.
  - Autodarts server addresses in scripts: a violation, and `--check-mod` fails.
  - Wording that points to statistics, a referee, tournaments, custom darts, Killer or 121 Checkout, or names a professional caller (Russ Bray, Huw Ware): a warning.
- `--check-mod` fails when a mod writes `ctx.storage` while the recorded match is replayed (game data persisted).
- Install prompt: always states the rule in one line. When the scan finds something, it lists it, turns into a warning and defaults to Cancel. Backup restore lists the findings for mods it installs.
- MODMAKER (and so `AGENTS.md`): an "Autodarts rules" section, telling agents to decline those features and offer an alternative. Definition of done, mistakes table and checklist updated. MODDING: "Ground rules".
- Starter template: no longer keeps a lifetime 180 counter in storage. It celebrates the 180 live and stores settings only.

**Rev 18 (2026-12-05)**
- **Backup & restore** (`src/main/backup.ts`, Settings → Backup & restore). One `.adaptbackup` file (zip):
  - Contents: `backup.json` (format, version, date, parts, mod list), `app.json` (menu button corner, zoom, developer tools, overlay port and window options), `mods/<id>/setup.json` (on/off + settings), `mods/<id>/data.json` (mod storage) and `mods/<id>/files/…` (user-installed mods only; built-in mods ship with Adapt).
  - Never included: Autodarts session, detected identity, overlay LAN switch and token, media permissions, window bounds, frontend hashes, permission approvals, recordings, logs.
  - Restore merges (mods not in the backup are untouched), shows one prompt listing everything, validates mod files like any install, keeps newer installed versions and built-in mods, and asks before turning mods on (permissions listed; checkbox). Affected mods are held stopped while their files/data are replaced.
  - Restore entry points: button, drop onto the menu, double-click (file association `application/x-adaptbackup`).
- Fix: removing a mod could restart it right away (the stop acknowledgement re-ran reconcile while the folder still existed), leaving it running until Adapt restarted. Uninstall now holds the mod.
- Fix: `--smoke-test` exited 0 on failure (window-all-closed quit before the result was reported).

**Rev 17 (2026-12-05)**
- **Logo and app icon:** a single upward chevron in the style of Autodarts' three (flat arched crown, flat notch, flat feet) that reads as an "A", with a red bull where the crossbar would sit.
  - Master SVG in `assets/logo/adapt-icon.svg`, mark-only `adapt-mark.svg`; `npm run icons` renders `build/icon.png` plus `build/icons/*` (16–1024).
  - electron-builder uses them for Windows, macOS and Linux (hicolor in the .deb).
  - The window icon is set on all app windows (Wayland via xdg-toplevel-icon, e.g. KDE Plasma 6). The menu header shows the mark.
  - README has a centred logo header; `assets/logo/social-preview.png` (1280×640) is for GitHub's social preview.

**Rev 16 (2026-12-05)**
- **`.adaptmod` file association** (electron-builder `fileAssociations`, MIME `application/x-adaptmod`):
  - Registered by the Windows NSIS installer and the Linux .deb (MIME package + desktop `MimeType`, databases refreshed on install), and by macOS once the app is in Applications and has been opened. Not for the plain AppImage.
  - Opened files arrive via argv (first launch), the `second-instance` argv (already running; paths or `file://` URIs) or macOS `open-file`. Adapt comes to the front, opens Mods and shows the install prompt.
  - "Save as file" defaults to `.adaptmod`.
- `package.json` homepage: https://github.com/xmaltrose/adapt (required for .deb builds).

**Rev 15 (2026-12-05)**
- **Installing mods from files:** Mods tab drop area (drag a `.zip`/`.adaptmod` or folder; drag-over highlight; "Installing…" state) plus file and folder pickers.
  - Install prompt: name, version, author, description and plain-language permissions, with Install and turn on / Install only / Cancel. "Turn on" counts as permission approval.
  - Updates show old → new version and mark new permissions; a running mod restarts with the new code.
  - Safe extraction with fflate (zip-slip and absolute paths rejected, size and count limits, symlinks and junk skipped), manifest and syntax validation before anything is written, atomic replace.
  - Per-mod **Save as file** (zip export) and **Remove** (to trash; built-in mods can only be turned off).
  - The manual mods folder remains as a fallback.

**Rev 14 (2026-12-04)**
- `docs/MODMAKER.md`: a rule-first guide for AI agents (exact contracts, limits, patterns, mistakes table, definition of done). Copied into the mods folder as `AGENTS.md` (managed marker; never overwrites user files).
- `adapt --check-mod <folder>`:
  - checks the manifest and that scripts parse;
  - checks page/overlay markup against the CSP (inline scripts and handlers, remote assets, unserved paths);
  - flags risky patterns (innerHTML, own servers, `process.exit`);
  - dry-runs `main.js` against the bundled recording with stubbed WLED services, optionally calling page methods.
  - Exit 0/1, `--json`.
- The sample recording is packaged under `resources/samples`.
- `templates/my-mod`: starter template (config pattern, UI kit page, autosave).

**Rev 13 (2026-12-04)**
- UI kit: `a-spinner` / `a-loading` (`AdaptUI.spinner()`, `AdaptUI.loading(text, {block})`).
- WLED config page shows a loading state everywhere it waits:
  - "Loading your settings…" until the config arrives; a spinner while checking devices or searching for them; "Sending…" on preview.
  - Presets and effects load in parallel with their own loading / error rows ("Couldn't reach … — is it switched on and on the same network?" + Try again), and are prefetched when the page opens.

**Rev 12 (2026-12-04)**
- **Approachable menu:** tabs Home · Mods · Overlays · Settings.
  - Home: connection status, who you are, the match, your mods with Configure buttons.
  - Mods: cards with avatar, on/off switch, plain-language status with one helpful action, details folded away.
  - Technical tools (live events, raw frames, recording, mod console, version guard, logs) move to a **Developer** tab, off by default (Settings → Advanced, persisted as `ui.devTools`). Version hashes in the update banner only show with developer tools on.
- **Adapt UI kit:** `/adapt/ui.css` (tokens and `a-*` component classes) plus optional `/adapt/ui.js` (`window.AdaptUI` builders, toast, autosave), with a gallery at `/adapt/ui-kit.html`.
  - Opt-in and themeable via `--a-*` variables.
  - Adapt's menu and both bundled config pages use it.
  - The local server also runs while developer tools are on, so the gallery is reachable.
- Test: every bundled mod script must parse.

**Rev 11 (2026-12-04)**
- **WLED takeout look** (`takeoutHold`, on by default): "Takeout started" ignores the hold time and stays on until the next player is up.
  - End signals: a match_state for a new turn; or `turn_start`, deferred to the following state because it arrives a few ms earlier, so the new player's idle look shows without flicker.
  - It also ends when play continues (a throw).
  - Stuck takeouts (never finished, or no switch) keep the look indefinitely.
  - After a match ends and outside matches, the normal hold time applies.

**Rev 10 (2026-12-04)**
- **Match start:** Autodarts sends no match state until the first dart, but the lobby channel's `start` event carries the new match (id, players, scores, settings).
  - The parser now fires `game_on` there and emits an initial `match_state` with everyone on the base score.
  - Player 1 is marked to throw unless the lobby has a bull-off (`bullOffMode` from lobby state).
- `game_on` is no longer emitted when Adapt first sees a match already in progress. Fallback when the start event was missed: the first state of round 1, leg 1 with no darts thrown.
- **Running matches:** match states the page loads over HTTP (`MATCH_HTTP_URL_RE`, endpoint UNVERIFIED, shape-checked, finished matches ignored) are fed to the parser. Opening a running match therefore fills scoreboards and turn-based idle looks without waiting for the next dart.
- `--inspect-api --show --inspect-seconds=N` for interactive API discovery.

**Rev 9 (2026-12-04)**
- **Self detection now comes from the session at page load.** The page subscribes to `autodarts.users|notifications|permissions` with the account id as topic (verified equal to the id from `GET /auth/v1/account/me`; `autodarts.friends` is not). The username is read from that profile response; only `id` and `username` are kept.
- Priority: manual > session > match-data guesses (used only when there is no session signal). While spectating with a known session, nobody is marked as you. Signing out clears a non-manual identity.
- Dev flag `--inspect-api`: lists the Autodarts API calls at load with response *field names only*; this is how the profile endpoint was found.

**Rev 8 (2026-12-04)**
- **Self detection:** `match_state.selfIndex` and `players[].isSelf`, derived only from match data:
  - local match → the host is the logged-in user;
  - online → the only player on a board the Autodarts page subscribed to;
  - then the remembered identity; the host is used only as an unremembered last resort.
  - Confident detections are persisted (`config.self`). The App tab shows the result and allows a manual choice, which always wins.
- **WLED:** idle looks for "your turn" and "opponent's turn", plus per-player looks matched by name (case-insensitive, highest priority). The idle look follows turn changes immediately unless an effect is showing, and is only re-sent when the resolved look changes.
- **Scoreboard:** "Your name" override, and hiding opponents' names ("Opponent", numbered with several).

**Rev 7 (2026-12-04)**
- **Stream Scoreboard 2.0:** configuration page with live preview.
  - Themes: Dark, Light, Broadcast, Neon, Minimal.
  - Full colour control with opacities, corner and row rounding, scale, width, font, uppercase, accent edge and shadow.
  - Active-player indicator (arrow, side bar, dot, none) and row highlight; show/hide for every element.
  - Event bar: title and subtitle, above or below, accent or panel style. Hide when idle; animation toggle.
  - The style is stored by a small `main.js` and pushed to overlays via `ctx.overlay.send`; per-scene URL options still override it.
  - One shared `render.js` (UMD) is used by the overlay, the page preview and `main.js` validation.
- **Mods whose update requests new permissions** now stay off until the user re-approves them (shown on the card). Previously they kept running.
- The "Mods · N active" count includes overlay-only mods.
- `match_state.legStarterIndex`: who threw first in the current leg. Autodarts doesn't send it, so it is derived from the per-player chalkboards (the earliest player in turn order who already threw this round), with a round-change fallback, and fixed once known. Fixtures now keep chalkboards.
- Scoreboard event bar: background "like the board", accent or custom (own background with opacity, title and subtitle colours), alignment, accent stripe, uppercase, and title/subtitle sizes. The default is now "like the board". New "Text sizes" section (names, name weight, remaining, stats, header, current darts) under the overall scale.
- Scoreboard: the leg-starter marker (dot, ring or diamond with its own colour) is separate from the active-player row highlight, which has an optional arrow or side-bar icon (default: none).

**Rev 6 (2026-12-04)**
- **Mod pages (SDK):** manifest `pages`, served by the local server at `/mod/<id>/…` and opened in an app window (separate `mod-pages` session). Pages call `main.js` via `POST /mod/<id>/api` (`adaptPage.call` → `ctx.pages.handle`).
  - Security: localhost only (even in LAN mode); Host header must be `127.0.0.1`/`localhost` (DNS-rebinding defence); per-mod HMAC key passed in the URL fragment and sent as `X-Adapt-Key`; Origin check; JSON only; 256 KB limit.
  - Page request errors go back to the page and don't count towards the 5-error limit.
- `ctx.wled.getJson(host, path)`: read-only, whitelisted WLED endpoints.
- **WLED Live Effects 2.0:** a configuration page replaces the settings form.
  - Each event maps to a saved preset (browsed by name), a solid colour, a built-in WLED effect (palette, colours, speed/intensity, brightness, using WLED's fxdata metadata: defaults, 2D-only and audio flags), or off.
  - Per-event hold time, idle look, instant switching (`tt: 0`), live preview.
  - New event: "100+ turn". Configuration lives in mod storage. Needs the `storage` permission, so users are asked again.

**Rev 5 (Phase 2 implementation notes, 2026-12-04)**
- **Parser (Step 4):** built from a real recorded session. Autodarts delivers the dart that *ends* a turn (3rd dart, bust, checkout) **after** its `turn_end` / `game_shot`; the parser holds the turn end briefly. Busts exist only in match state (`turnBusted`). Manual corrections remove darts from the state's current turn; the state is authoritative. The first turn of a match has no `turn_start`. Added `turn_start` and `match_state` events (match_state moved from Step 7 to Step 4). `game_shot.type` (`leg|set|match`) maps to `leg_won|set_won|match_won`, preceded by `checkout`.
- **Dev replay:** `--replay=<recording>` feeds recordings through the full pipeline; `scripts/anonymize-recording.mjs` makes shareable fixtures.
- **Mods (Step 5):** permission consent dialog (`approvedPermissions` in config, asked again when permissions grow). Safe mode is `--safe-mode` only; Electron can't read held keys at launch. Mod storage is a synchronous in-memory API persisted by the host. Rate limits: log 50/s, overlay.send 30/s and 64 KB. Heap limit 96 MB per mod.
- **SDK additions:** manifest `actions` (buttons → `ctx.onAction`), `ctx.status.set()` status line, `ctx.wled.status()`.
- **WLED (Step 6):** uses Node's built-in WebSocket/fetch (no `ws` dependency). mDNS discovery runs in main (`bonjour-service`). Multiple devices are supported, but every effect targets all of them (per-effect device targeting dropped for a simpler UI).
- **Overlays (Step 7):** the feed is **Server-Sent Events** (`/overlay/<id>/feed`) instead of WebSocket: one-way, auto-reconnecting, no server dependency. Client library at `/adapt/client.js`; the mod's `overlays/` folder is served at `/overlay/<id>/`. In LAN mode the token can come via `?t=` or a cookie, so relative assets work. Overlay windows use a separate `overlay` session. Overlay-only mods pause with everything else.

**Rev 4****Rev 4.1 (Phase 1 implementation notes)**
- CDP attach order: blank page → attach → navigate (§5.B). Pill position is corner-selectable instead of draggable; launch-at-login deferred to Phase 2.
- Unauthenticated visitors land on `play.autodarts.com/landing?redirect=%2F` and open no WebSockets — recordings require a logged-in session.

**Rev 4**
- Added overlays: §5.E built-in overlay server (localhost by default, opt-in LAN with token), sandboxed mod windows, `match_state` snapshot event, `overlay` permission + manifest `overlays`, `ctx.overlay.send`, Overlays tab, bundled `stream-scoreboard` mod, Step 7. Mods ship static files only; they don't run servers.
- Phase 1 recording now asks for a full two-player match (needed for `match_state`).

**Rev 3**
- Domain is now `play.autodarts.com` (`.io` 301-redirects; verified the same `index-<hash>.js` entry pattern on `.com`).
- Removed all auth-provider (Keycloak) assumptions; auth is just "the site's own login in the view".
- **Removed DOM modding** (`inject.js`/`inject.css`, page bridge, `dom_inject`/`page_scripts` permissions, `compatibleHashes`, autodarts preload) → moved to §10 Future. Added design principles (§1) centered on "the page is untouchable" and "mods can only break themselves".
- Robustness additions: read-only CDP rule, frozen per-mod event copies, mod-host auto-restart, `destroy()` deadline, `Invalid` mod status, safe mode, corrupt-config recovery, parser-degraded auto-pause, broken test mod in Step 5.
- Leaner deps: dropped `electron-store` in favor of a small typed JSON store.

**Rev 2** (vs. rev 1)
- Added §5.0 Authentication (in-view login decision, navigation/popup policy, Google embedded-login risk, permissions, sign-out, dev credentials).
- Version guard: verified entry-bundle pattern, document-response detection, fail-safe on unknown version, user-owned `approvedHashes`, backend-schema limitation.
- Sniffer: requestId→URL mapping, binary frames, debugger re-attach, visibility caveat, redacting JSONL recorder, parser health.
- Events: `turn_complete`, `isBull`, miss multiplier, takeout phases, `apiVersion`.
- Mods: honest failure-isolation model (`utilityProcess` + worker threads + heartbeat) instead of the "sandboxed" claim.
- Completed the truncated UI section; added data layout, concrete Steps 1–6 with Phase 1 checklist, open questions; pinned Electron, chose `electron-builder`, added `vitest`.
