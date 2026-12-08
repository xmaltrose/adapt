# Project Specification: Autodarts Moddable Desktop Wrapper & WLED Engine

## 1. Objective & Core Concept
Build a cross-platform (Windows, macOS, Linux/Raspberry Pi) desktop application using **Electron + TypeScript** that wraps `https://autodarts.io` in a dedicated Chromium view. 

Instead of requiring external browser extensions, OAuth brokers, or API secrets, the application uses the **Chrome DevTools Protocol (CDP)** inside Electron to:
1. Intercept live WebSocket frames directly from `play.autodarts.io`.
2. Detect upstream frontend updates via asset bundle hashes and **automatically pause all installed mods** with a user warning when Autodarts updates.
3. Provide a sandboxed, event-driven **Modding SDK** so community mods (including a built-in WLED controller mod) can react to dart throws, takeouts, match states, and inject custom CSS/JS safely.

---

## 2. AI Agent Execution Rules (CRITICAL — READ FIRST)
1. **Build in Two Distinct Phases (Do NOT one-shot the entire codebase):**
   - **Phase 1 (Steps 1–3):** Implement the Electron shell, persistent `play.autodarts.io` session, CDP WebSocket frame logger, and Frontend Version Guard. **Stop after Phase 1** and provide instructions for the user to run the app, log into Autodarts, and test WebSocket capture + a simulated asset hash change.
   - **Phase 2 (Steps 4–6):** Only after Phase 1 is verified—and after the user pastes 2–3 real raw WebSocket JSON frames captured from their live board—implement `event-parser.ts` using those exact payload schemas, followed by `mod-manager.ts`, the UI drawer, and the bundled `wled-controller` mod.
2. **Design `event-parser.ts` for Easy Schema Updates:**
   - Isolate all Autodarts-specific JSON field mappings inside a single, well-typed file (`src/main/event-parser.ts`) with defensive optional chaining (`?.`) and fallback handling so upstream WebSocket schema tweaks can be patched in one place without touching mods.
   - Include a built-in **"Copy Sample Raw WS Frame"** button in the Live Event Console so users/modders can easily capture and inspect live payloads.

---

## 3. Tech Stack & Dependencies
- **Runtime:** Electron (latest stable) + Node.js
- **Language:** TypeScript (strict mode)
- **Bundler / Packaging:** Electron Forge or `electron-builder` (configured for Win `.exe`, macOS `.dmg`, Linux `.AppImage`/`.deb`)
- **UI Framework (Shell/Mod Drawer):** Lightweight HTML/CSS/TS or React/Svelte (keep minimal to preserve RAM on Raspberry Pi)
- **Networking / Discovery:** `ws` (WebSocket client for WLED), `bonjour-service` (mDNS auto-discovery for `wled-*.local` devices)
- **State Persistence:** `electron-store` (or typed JSON file in `app.getPath('userData')`)

---

## 4. Application Architecture

Use Electron's modern **`BaseWindow` + `WebContentsView`** API (preferred over deprecated `BrowserView`):

1. **Main Process (`src/main/`)**
   - Manages the `BaseWindow` and two `WebContentsView` instances:
     - **Autodarts View (`autodartsView`):** Loads `https://autodarts.io` with `backgroundThrottling: false` and persistent session partition (`persist:autodarts`) so user login cookies persist across restarts.
     - **Shell / Overlay UI View (`uiView`):** Renders a collapsible top warning banner and a slide-out Mod Manager & WLED settings drawer over/beside the Autodarts view.
   - **CDP Interceptor (`cdp-sniffer.ts`):** Attaches `autodartsView.webContents.debugger` (`1.3`) to monitor network requests and WebSocket frames.
   - **Version Guard (`version-guard.ts`):** Tracks frontend bundle hashes and triggers the global mod pause switch upon changes.
   - **Mod Host & Event Bus (`mod-manager.ts`):** Loads mods from `{userData}/mods/`, validates `manifest.json`, isolates execution with `try/catch` error boundaries, and broadcasts parsed game events.

2. **Preload Scripts (`src/preload/`)**
   - `ui-preload.ts`: Exposes IPC bridges (`contextBridge`) for the Mod Manager UI (list mods, toggle enabled/paused state, configure mod settings, dismiss update warnings, copy raw WS frames).
   - `autodarts-preload.ts`: Minimal bridge allowing approved DOM-injection mods to receive events safely if needed, without exposing raw Node.js APIs to `play.autodarts.io`.

---

## 5. Core Technical Requirements

### A. Frontend Version Detection & Auto-Pause Kill Switch (`version-guard.ts`)
- **Detection Mechanism:**
  - Use `session.fromPartition('persist:autodarts').webRequest.onCompleted` (or CDP `Network.responseReceived`) filtered to `https://autodarts.io/*`.
  - Match main entry JS/CSS asset URLs containing content hashes (e.g., `/assets/index-[a-zA-Z0-9_-]+\.js` or HTML `<script type="module" src="...">` hash).
- **Kill Switch Behavior:**
  - Compare the newly detected asset hash against `lastKnownFrontendHash` stored in config.
  - **If `lastKnownFrontendHash` exists AND `newHash !== lastKnownFrontendHash`:**
    1. Immediately set global state `modsPaused = true` and mark every installed mod's runtime state as `paused: true` (unless the mod's manifest explicitly lists `compatibleHashes` containing `newHash`).
    2. Halt all background mod event dispatching and skip injecting any `inject.js`/`inject.css` into `autodartsView`.
    3. Update `lastKnownFrontendHash = newHash` and store `previousFrontendHash`.
    4. Emit an IPC event `frontend-updated` to `uiView` displaying a prominent, non-blocking top banner:
       > *"⚠️ Autodarts updated its frontend (`{oldHash}` → `{newHash}`). All mods have been automatically paused to prevent errors. [Review & Re-enable Mods]"*
  - Include a dev/debug command or button (`Simulate Frontend Update`) to test the auto-pause banner without waiting for a real Autodarts deployment.

### B. WebSocket Interception & Game Event Parser (`cdp-sniffer.ts` & `event-parser.ts`)
- Attach debugger to `autodartsView.webContents`:
  ```ts
  webContents.debugger.attach('1.3');
  webContents.debugger.sendCommand('Network.enable');
  ```
- Listen to `Network.webSocketFrameReceived` and `Network.webSocketFrameSent`.
- Parse JSON payloads safely and normalize them into a typed internal Event Bus (`TypedEventEmitter`):
  - `raw_ws_frame`: `{ direction: 'in' | 'out', url: string, timestamp: number, payload: unknown }`
  - `throw`: `{ segment: string, multiplier: 1 | 2 | 3, score: number, coords?: { x: number, y: number }, turnTotal: number, dartNumber: 1 | 2 | 3 }`
  - `takeout`: `{ boardId?: string }`
  - `match_event`: `{ type: 'bust' | 'checkout' | 'leg_won' | 'set_won' | 'match_won' | 'game_on', player?: string, score?: number }`
  - `board_status`: `{ status: string }`
- Ensure parser fails gracefully on unknown message schemas (log debug warning, never crash the app).

### C. Modding System Specification (`mod-manager.ts`)
- **Directory Structure:**
  ```text
  {userData}/mods/
    └── <mod-id>/
        ├── manifest.json
        ├── main.js          # Optional: Runs in Main Process context with Mod SDK
        ├── inject.js        # Optional: Injected into play.autodarts.io when unpaused
        └── inject.css       # Optional: Injected CSS into play.autodarts.io when unpaused
  ```
- **`manifest.json` Schema:**
  ```json
  {
    "id": "wled-controller",
    "name": "WLED Live Effects",
    "version": "1.0.0",
    "author": "Community",
    "description": "Triggers WLED presets on dart throws, 180s, busts, and checkouts.",
    "permissions": ["events", "wled", "dom_inject", "storage"],
    "compatibleHashes": [],
    "settingsSchema": [
      { "key": "wledIp", "label": "WLED IP / Hostname", "type": "string", "default": "wled.local" },
      { "key": "preset180", "label": "180 Preset ID", "type": "number", "default": 1 }
    ]
  }
  ```
- **Mod SDK (`ModContext` passed to `main.js` `init(ctx)`):**
  - `ctx.on(eventName, handler)`: Subscribes to normalized game events (`throw`, `takeout`, `match_event`, `raw_ws_frame`). Automatically unsubscribed when the mod is disabled or paused.
  - `ctx.storage.get(key)` / `ctx.storage.set(key, val)`: Scoped persistent settings per mod.
  - `ctx.wled.sendJson(ip, payload)` / `ctx.wled.triggerPreset(ip, presetId)`: Built-in helper using persistent WebSocket (`ws://<ip>/ws`) with automatic reconnection and HTTP fallback (`POST http://<ip>/json/state`).
  - `ctx.log.info(...)` / `ctx.log.error(...)`: Prefixed logging viewable in a built-in Mod Console drawer.
- **Fault Isolation (Error Boundary):**
  - Wrap every mod lifecycle hook (`init`, `destroy`) and event callback in `try/catch`.
  - Track consecutive runtime errors per mod. If a mod throws **5 consecutive errors**, auto-pause *only that mod*, set its status to `error`, and notify the user in the UI.

### D. Built-in Reference Mod: `wled-controller`
Bundle a default pre-installed mod (`wled-controller`) in `{userData}/mods/wled-controller` on first launch so the app works out of the box:
- Uses `bonjour-service` to scan for `_wled._tcp` on the local network and populate a dropdown in its settings UI.
- Maintains a low-latency persistent WebSocket connection (`ws://<ip>/ws`) to selected WLED controller(s).
- Maps events (`throw`, `180`, `bullseye`, `bust`, `takeout`, `match_won`) to configurable WLED Preset IDs (`{"ps": <id>}`) with optional revert-to-idle timer after `N` milliseconds.

---

## 6. UI / UX Requirements (`uiView`)
- **Top Bar / Floating Pill:** Minimal non-intrusive toggle button in the corner (`Mods [Active: 1]` or `⚠️ Mods Paused`) so `play.autodarts.io` occupies 98%+ of the screen.
- **Update Warning Banner:** High-visibility amber banner when `modsPaused === true` showing old vs. new asset hash, a **"Re-enable All Mods"** button, and a **"Open Mod Manager"** button.
- **Slide-Over Mod Manager Drawer:**
  - Lists all discovered mods with Name, Version, Author, Status badge (`Active`, `Paused - Update`, `Disabled`, `Error`).
