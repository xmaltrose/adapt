<p align="center">
  <img src="assets/logo/adapt-icon.svg" width="132" alt="Adapt logo: a single flat-topped chevron pointing up, like an A, with a red bull beneath its notch" />
</p>

<h1 align="center">Adapt</h1>

<p align="center"><strong>The moddable Autodarts client</strong><br />WLED light effects · stream overlays · your own mods</p>

<p align="center">
  <img alt="Platforms: Windows, macOS, Linux" src="https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-3fb6a8?style=flat-square" />
  <img alt="Built with Electron and TypeScript" src="https://img.shields.io/badge/built%20with-Electron%20%2B%20TypeScript-2f343d?style=flat-square" />
  <img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-3fb6a8?style=flat-square" />
  <img alt="Hobby project, not affiliated with Autodarts" src="https://img.shields.io/badge/hobby%20project-not%20affiliated%20with%20Autodarts-e5483d?style=flat-square" />
</p>

---

Adapt is an Electron app that wraps `https://play.autodarts.com`. It passively watches the page's WebSocket traffic through the Chrome
DevTools Protocol, turns it into clean game events, and hands those to isolated mods: WLED light effects, scoreboards
for your stream or a TV, and whatever the community builds. The Autodarts page itself is never modified.

Full spec: [`project_adapt.md`](project_adapt.md). Writing mods: [`docs/MODDING.md`](docs/MODDING.md). What mods may
and may not do: [`docs/GUIDELINES.md`](docs/GUIDELINES.md).

## Why “Adapt”?

The name had a few jobs. It should sound like modding, and it should sound like Autodarts. So it starts with **AD**,
for **A**uto**d**arts. What do you do with that?

- **adapt** /əˈdæpt/: *to make something suitable for a new purpose; to become fit for new circumstances.*
  Loading mods into your Autodarts client is exactly that: adapting it to your board, your lights, your stream, your way
  of playing.
- **AD-apt**: `apt` is the package manager on Ubuntu and Debian, the command you run to add things to your
  system. Adapt plays that part for Autodarts: you add mods, update them, share them and remove them again. It's
  a little package manager of its own, just for darts.

Autodarts + apt, and the client adapts. 🎯

**The logo** comes from the same idea. Autodarts' logo is made of three chevrons; Adapt takes just one, with the same
flat, slightly arched crown and flat notch, and points it up. That's almost an **A**, with a bull where the crossbar
would sit.

## Ground rules

Adapt is unofficial and meant for **personal use**. It and its mods respect the
[Autodarts Terms of Service](https://autodarts.com/legal/terms-app) and **never offer what
[Autodarts Plus](https://docs.autodarts.com/getting-started/autodarts-plus/) sells**:

- no statistics of their own (what Autodarts' stats pages show may be used);
- no AI Referee or score correction;
- no custom darts, private tournaments, or Killer and 121 Checkout game modes;
- no Premium caller voice, and no caller voices without a licence (e.g. professional callers);
- no polling Autodarts' servers or automating anything.

Anything made for a club or other organisation, or to make money, needs Autodarts' written consent first.

Lights, sounds, callers, effects and stream overlays for the match you're playing are what Adapt is for. Details, and the
reasoning behind each rule: [`docs/GUIDELINES.md`](docs/GUIDELINES.md).

**Status: Phase 2 (Steps 4–7) done.** Event parser, mod system, WLED controller and displays.

## Download

> ⚠️ **Early alpha.** Adapt is far from finished: expect bugs, missing pieces and breaking changes between versions.

Installers for Windows, macOS, Ubuntu/Debian (.deb) and any other Linux (AppImage) are on the
[Releases page](https://github.com/xmaltrose/adapt/releases). They aren't code-signed yet, so Windows and macOS will
warn you the first time; each release's notes explain how to get past that. Adapt is only tested on Linux: the
Windows and macOS builds are made automatically but haven't been tried on real Windows or Mac machines, so reports
from Windows and Mac users are especially welcome.

Every release file is built by GitHub Actions from the tagged source, never by hand. You can check where a file came
from with `gh attestation verify <file> --repo xmaltrose/adapt` or `SHA256SUMS.txt`, or skip the downloads and build
it yourself (see [Setup](#setup) and `npm run dist:*`).

### Making a release

Set `version` in `package.json` (e.g. `0.1.0-alpha.2`), commit, then tag and push:

```bash
git tag v0.1.0-alpha.2 && git push origin main v0.1.0-alpha.2
```

GitHub Actions runs the checks, builds every platform and publishes a pre-release.

## Setup

```bash
npm install
npm run dev          # build + launch (dev mode: logs to terminal, F12 opens DevTools)
```

Requires Node ≥ 22.12.

| Command | What it does |
|---|---|
| `npm run dev` | Build and start the app |
| `npm run watch` | Rebuild TS on change (restart the app to pick up main-process changes) |
| `npm run check` | Typecheck + unit/integration tests |
| `npm run smoke` | Headless end-to-end check with a throwaway profile (needs internet, no login) |
| `npm run dist:linux` / `dist:win` / `dist:mac` | Package installers into `release/` |
| `npm run icons` | Re-render all app icons from `assets/logo/adapt-icon.svg` (needs `rsvg-convert`) |

| Flag | Effect |
|---|---|
| `--replay=<file.jsonl>` `--replay-speed=4` | Feed a recording through the parser → mods → displays (no board needed) |
| `--safe-mode` | Start with all mods off |
| `<play.autodarts.com link>` | Open that page (also when Adapt is already running) |
| `--kiosk` / `--fullscreen` / `--windowed` | Open this way for this launch only, instead of the setting under Settings → Window. `--windowed` is the way back to a normal window |
| `--record` | Starts a recording 5 s after launch, as if from the developer tools (stopped when Adapt closes) |
| `--simulate-frontend-update` | The next load pretends Autodarts deployed a new frontend |
| `--smoke-test` | Hidden self-test, exits 0/1. Combine with `--replay=test/fixtures/session-x01.jsonl` to also test mods and displays |
| `--dev` | Dev logging and DevTools |
| `--password-store=<basic\|gnome-libsecret\|kwallet6\|…>` | Linux, Chromium's own switch: where the Autodarts sign-in key is kept. When given, it wins over Settings → Account → Don't ask for the keyring |
| `--check-mod <folder>` [`--check-call a,b`] [`--json`] | Validate a mod and dry-run it against a recorded match; prints PASS/FAIL (exit code 0/1) |
| `--inspect-api` [`--show`] [`--inspect-seconds=60`] [`--inspect-url=/statistics`] [`--inspect-types`] [`--inspect-depth=3`] | Loads your session (hidden, or visible with `--show` so you can click around; closing the window ends it early) and lists Autodarts API calls with query keys, the field names they send and get back (types with `--inspect-types`, deeper with `--inspect-depth`, up to 5; never values), and for failed calls the HTTP status and Autodarts' error message, then exits |

## Using it

- **Ctrl/Cmd+Shift+M** or the corner button opens the menu (Home · Mods · Displays · Settings; technical tools under
  Settings → Show developer tools). Developer tools include:
  - **Live Events**: parsed game events (or raw frames), a live match card, parser health, recording, and "Copy sample raw WS frame".
  - **Mods**: enable mods (you approve their permissions first), edit settings, test buttons, status, errors. A mod's
    own settings page (e.g. **Configure effects**) opens inside the window above Autodarts, which keeps running;
    **Back to Autodarts** closes it.
  - **Displays**: pages mods show outside Adapt (a stream overlay in OBS, a scoreboard on a TV or tablet): URLs,
    windows, port, and access from other devices on your network.
  - **Console**: output from each mod.
  - **App**: Autodarts version guard, reload, fullscreen, sign out, navigation and permission logs.
- Shortcuts: F11 fullscreen · F5 / Ctrl+R reload · Ctrl +/−/0 zoom.
- **Opening a shared link** (a private lobby, say): Adapt has no address bar, so:
  - **Home → Open an Autodarts link** takes a link, or a whole chat message with one in it. **Ctrl+L** goes there,
    and **Paste** fills in the link from the clipboard.
  - **Copy a lobby link and come back to Adapt**: a strip at the top offers to open it. It never opens anything on
    its own. Adapt looks at the clipboard only when its window gets focus, only uses play.autodarts.com lobby and
    invite links (`/lobby/…`, `/join/…`),
    and offers each link once. You can turn this off on Home.
  - **`adapt <link>`** opens a link, also when Adapt is already running (for shortcuts or scripts).
  - Only play.autodarts.com links open (play.autodarts.io becomes .com). During a match Adapt asks first, because
    the link leaves the match page.
  - **Invite links** (`/join/…`) join by themselves. If Autodarts says no (lobby full, lobby gone), Autodarts' page
    stays empty. Adapt instead shows the reason at the top ("Couldn't join the lobby: Lobby is already full") and
    opens the lobby page. This works for invite links opened any way, also ones clicked inside Autodarts.
- **Settings → Window**, for a computer at the board:
  - **Start Adapt when I log in.** Linux uses an autostart entry in `~/.config/autostart/adapt.desktop`; Windows and
    macOS use login items. The switch shows what your system has, and nothing about it is stored in Adapt's settings.
  - **When Adapt starts**: as you left it, fullscreen, or in kiosk mode.
  - **Kiosk mode** fills the screen and keeps Adapt in front of other windows. Display windows stay above it
    (mod pages open inside the main window anyway). It locks nothing:
    - every tab of the menu shows **Exit kiosk mode**;
    - closing Adapt works as usual;
    - `--windowed` opens a normal window once.

    On Wayland, the desktop decides whether a window may stay in front; fullscreen works everywhere.
- **Settings → Account → Don't ask for the keyring** (Linux only, off by default). Chromium encrypts the Autodarts
  sign-in with a key from the system keyring (GNOME Keyring, KWallet). If you log in to your computer without a
  password, nothing unlocks the keyring, so it asks for its password when Adapt starts. With this on, Adapt starts
  with `--password-store=basic`. You get no prompt, but the key is built into Chromium, so anyone who can read Adapt's
  data folder can use the sign-in. Turning it on restarts Adapt and you sign in once more. Turning it off signs you out
  so that nothing saved without the keyring stays behind. It isn't part of backups. Windows (DPAPI) and macOS
  (Keychain) unlock with your login and don't need it.
- Bundled mods (installed disabled): **WLED Live Effects** and **Stream Scoreboard**.
- Install more mods by double-clicking a `.adaptmod` file (Windows/macOS installers, Linux .deb) or by dropping it (or a `.zip`) onto **Mods → Install a mod**.
- **Settings → Backup & restore** saves your setup as one `.adaptbackup` file: Adapt settings, each mod's setup and
  data (WLED devices, scoreboard look, …) and optionally the mods you installed. Use it as a backup, to move to another
  computer or to share a setup. Restore it with the button, by dropping it onto the menu or by double-clicking it. Your
  Autodarts sign-in, cached stats, recordings and logs are never included; turning restored mods on asks for your OK.
- **Settings → Your Autodarts stats**: mods with the `stats` permission can show your stats as your Statistics page
  shows them, for every game mode you've opened there.
  - Adapt keeps a copy when you open that page.
  - While such a mod is on, Adapt updates the played mode after each match. That happens at most every 15 minutes,
    never during a match.
  - It also checks in the background, hourly by default (configurable, or never).
  - You can turn all of that off, or forget the copy.

Data lives in the Electron userData folder (Linux `~/.config/Adapt`, Windows `%APPDATA%\Adapt`,
macOS `~/Library/Application Support/Adapt`):

| Path | Contents |
|---|---|
| `config.json` | Settings |
| `mods/` | Installed mods |
| `mod-storage/` | Data mods saved for themselves |
| `stats-cache.json` | Your Autodarts stats as your Statistics page shows them, for mods with the `stats` permission |
| `recordings/` | Recorded WebSocket traffic |
| `logs/app.log` | App log |

## Phase 2 test checklist

1. `npm run dev`, then log in. **Live Events → Events** shows throws, turns, busts, checkouts and takeouts while you play.
   The match card shows remaining scores. The parser chip should say "Parser OK".
2. **Mods → WLED Live Effects**: enable it (approve permissions), then click **Configure effects**. Add your device
   (*Find devices* or IP). Pick an idle look, then per event a saved preset, a solid colour or a WLED effect like Rainbow.
   Use *Preview on lights* or *Live preview* while editing.
3. Click **Test** on a few rows. The LEDs should react, and the mod card shows "connected".
4. Play a leg. Effects fire on triples, busts, the checkout and takeouts, and the strip returns to idle after the configured delay.
5. **Mods → Stream Scoreboard**: enable it, then click **Configure scoreboard**. Pick a theme, adjust colours, rounding,
   the active-player indicator and visible elements, and add an event bar (title and location).
   **Displays → Open in window** or *Copy URL* (Browser source, about 900 × 300). Changes show up live.
   Append `?demo=1` to the URL to position it without a match.
6. Robustness: App → **Simulate frontend update** pauses all mods, and the scoreboard hides. **Re-enable all mods** resumes them.
7. Send back anything that looked off: Console output, screenshots, or a new recording.

## Layout

| Folder | Contents |
|---|---|
| `src/main/autodarts/` | All Autodarts-specific knowledge: constants, CDP sniffer, recorder, redaction, frame parsing, event parser |
| `src/main/mods/` | Manifest validation, mod manager (main), mod host (utilityProcess) and worker bootstrap (worker_threads), bundled mods |
| `src/main/wled/` | WLED client (WebSocket + HTTP fallback) and mDNS discovery |
| `src/main/display/` | Display server (static files + SSE feed) and display windows |
| `src/main/` | Window/layout, navigation and permission policy, version guard, config, event hub, IPC controller, replay, smoke test |
| `src/web/` | `adapt-client.js` (for displays) and `adapt-page.js` (for mod pages), served by the display server |
| `src/preload/` | UI preload (contextBridge). The Autodarts view has no preload |
| `src/shared/` | Types shared by main, preload, UI, mods and displays (events, mods, IPC) |
| `src/ui/` | Shell UI (plain TS, no framework) |
| `resources/mods/` | Bundled mods: `wled-controller`, `stream-scoreboard` |
| `scripts/` | Build, recording anonymizer |
| `test/` | vitest: parser on a real (anonymized) session, mod isolation with real workers, WLED end-to-end, display server security |

## License

[MIT](LICENSE). Autodarts is a trademark of its owners; Adapt is an unofficial hobby project and not affiliated with
them.
