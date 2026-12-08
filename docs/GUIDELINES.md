# Adapt guidelines: what mods may and may not do

Adapt is an unofficial hobby project. It is not made or endorsed by Autodarts. Autodarts is free to play;
**Autodarts Plus** is the paid subscription that funds the platform. These guidelines draw the line between making
Autodarts *yours* (lights, sounds, callers, stream overlays, your own hardware) and taking what Autodarts sells,
loading its servers, or using what others own.

Adapt can't technically enforce all of this, and it doesn't pretend to. The rules apply anyway: to the mods bundled
with Adapt, to the starter template, to mods made with the agent guide, and to anything you share with others.

> **The Autodarts Terms of Service always come first.** Read them at <https://autodarts.com/legal/terms-app>. This
> page is a practical reading of them for Adapt mods. It is not legal advice, and where it differs from the Terms,
> the Terms win.

## The short version

**Fine:**

- Reacting to **your own games, while they happen**: WLED lights, sounds, effects, celebrations, hardware on your desk.
- **Score callers**, with voices that are free to use. See [Caller voices](#caller-voices).
- **Stream overlays** that show the current match as Autodarts itself shows it: names, scores, legs and sets, the live
  average, the darts of the current turn.
- **Using your stats from Autodarts** somewhere else, e.g. your average in an overlay, cached and refreshed at most
  every 15 minutes. See [Statistics](#statistics).
- **Personal use.** You don't need anyone's permission for it, as long as you respect the Terms. Sharing a mod for
  free, for other people's personal use, is fine too.

**Not allowed:**

1. **Anything that is part of Autodarts Plus**, or that stands in for it. See [the table](#autodarts-plus-features).
2. **Building your own statistics** from games, live or by going through past matches. See
   [Statistics](#statistics).
3. **Putting load on Autodarts' servers**: frequent polling, crawling match history, scraping, bots, or automating
   play or the website (Terms §3.2 (4) and (5)).
4. **Changing the Autodarts page**: no injected scripts, styles or DOM changes (Terms §3.2 (2) and (3)). Adapt offers
   no way to do this, and mods must not try.
5. **Influencing a game**: changing scores, faking or correcting throws, or affecting matchmaking, rankings or
   tournaments.
6. **Caller voices you have no rights to**, such as recordings of professional callers. See
   [Caller voices](#caller-voices).
7. **Collecting other people's data**: `raw_frames` includes other players' usernames. Use it in the moment and
   never store or share it.
8. **Going beyond personal use without Autodarts' written consent.** See
   [Personal use and written consent](#personal-use-and-written-consent).

## Autodarts Plus features

These are the Plus features listed on the
[Autodarts Plus documentation page](https://docs.autodarts.com/getting-started/autodarts-plus/), with what each means
for mods. Autodarts can change that list at any time. **The live list always wins**: if Plus gains a feature, mods
must not offer it either.

| Plus feature | Mods must not … |
|---|---|
| **AI Referee** and **Referee** matches, including *Referee Protected* matchmaking | check, verify or correct scores, or act as a referee in any other way |
| **Advanced Statistics** (activity, scoring, checkouts, trends over time) | work out statistics of their own. Showing what Autodarts' stats pages give your account is fine ([details](#statistics)). |
| **Premium caller** (Huw Ware, the official PDC caller) | use the Premium caller's voice. Callers with free-to-use voices are fine ([details](#caller-voices)). |
| **Custom darts** | let players customise how their darts look |
| **Private tournaments** and entry to *Referee Protected* tournaments | organise tournaments or brackets on top of Autodarts matches |
| **Killer** and **121 Checkout** game modes | implement these game modes, under their names or any other |
| **Unlimited Lens** | work around the Lens match limit for free accounts |

## Statistics

Autodarts' stats pages are the source of statistics. Mods may **use** what those pages show. They must not **build**
statistics of their own.

**Fine:**

- Reading what the stats pages show for your account and caching it to use elsewhere, e.g. your 3-dart average or
  checkout rate in a stream overlay. With Plus, that includes Advanced Statistics.
- Refreshing that cache **at most once every 15 minutes** per game mode. Every 30 seconds is far too often: frequent
  polling adds server load Autodarts doesn't want. Keep the load as low as you can:
  - Fetch only what you show.
  - Refresh **after a match**, for the game mode that was played, rather than on a timer. If the last update was less
    than 15 minutes ago, wait until it wasn't.
  - Don't refresh during a match.
  - Never fetch several game modes at once; stagger them.
  - Background refreshes on a timer only make sense for games played elsewhere. Keep them rare.
- Showing what Autodarts shows in the current match, while it runs: remaining score, legs and sets, the live average,
  darts thrown.
- Saving **settings, setup and cached stats** with `ctx.storage`: device addresses, colours, layouts, the figures
  you last read from the stats page.
- Keeping state for the current turn or match in memory, e.g. "this was the third triple in a row".

**Not allowed:**

- Automatically going through recent matches or your match history to collect numbers and calculate statistics.
- Building statistics from live games: saving throws, scores or results so you can count, average, chart or rank them
  later. That includes 180 counters, records and personal bests, heatmaps from dart positions (`throw.coords`),
  trends and leaderboards.
- Exporting throws or matches to files, spreadsheets or other services.

A simple test: *did the number come from Autodarts' stats pages, as it is shown there?* Then it's fine. *Did the mod
work it out from games?* Then it's not.

**In Adapt**, mods get your stats from Adapt, never from Autodarts directly. A mod with the `stats` permission reads
them with `ctx.stats`. Adapt does the fetching and caching itself, so mods can't get the limits wrong:

- **When you open your Statistics page** in Adapt, Adapt keeps a copy of what the page loaded. That costs Autodarts
  nothing extra.
- **While a mod that uses stats is turned on**, Adapt asks Autodarts again for exactly what the page loaded:
  - **after a match you play in Adapt**: only that game mode, once 15 minutes have passed since its last update;
  - **in the background**, for games played elsewhere: each mode at most once an hour by default (every 15 or 30
    minutes, every 2 hours, or never, under Settings → Your Autodarts stats). Several modes are spread over that time.

  Never during a match, and never two requests within 2 minutes. All of it can be turned off. With no such mod,
  Adapt sends nothing.
- **Opening the Statistics page yourself counts as a refresh.** Adapt updates its copy of that mode and starts the
  mode's timers over. If that mode was waiting for its after-match refresh, Adapt drops it. Adapt also waits
  2 minutes before asking for anything else.
- **Every game mode with stats is covered** (X01, Cricket and the others) once the Statistics page has shown it in
  Adapt. Adapt only asks for URLs the page itself used, so pick each mode you play there once.
- **Advanced Statistics (Plus)** are only kept from the page, never requested by Adapt, and only shown to mods while
  your account has them. If your subscription ends, Adapt deletes them. Graphs and game lists are left out.
- Only numbers are kept, under the names Autodarts uses, for the signed-in account only. Signing out forgets them.

Mods don't reach Autodarts on their own: Adapt gives them no credentials, and `--check-mod` fails scripts that
contain Autodarts server addresses.

## Caller voices

Score callers are welcome. The voice must be one you're allowed to use:

- **Fine:** your own recordings, text-to-speech, and voice packs whose licence allows this use.
- **Not allowed:** recordings of professional callers such as Russ Bray, or of Autodarts' Premium caller, unless you
  hold a licence for them. Don't ship such voices in a mod you share, and don't build mods around them.

Adapt can't tell where a sound file came from. `--check-mod` only gives a hint when a mod names a well-known
professional caller.

## Personal use and written consent

Personal use is fine and needs no permission, as long as it respects the Terms, including these guidelines.

You need **Autodarts' prior written consent** (Terms §3.4) when it goes beyond personal use, for example:

- a mod or setup made specifically for a **darts club, league, venue or other organisation**;
- **making money** with it: selling a mod or access to it, or using it for paying guests or customers.

Ask Autodarts before you build or run something like that.

## When you're unsure

Ask yourself whether your mod gives people something Autodarts charges for, adds load to its servers, or uses
something that belongs to someone else. If it might, leave it out. If you think a rule here is wrong or unclear, open
an issue rather than working around it.

## What Adapt itself does

Adapt is built to stay on the safe side of these rules:

- **It mostly watches.** Adapt reads what the Autodarts page already receives. It never submits anything to
  Autodarts or acts on your behalf. The one request it makes itself is the stats refresh described
  [above](#statistics), and only while a mod uses your stats.
- **The page is untouchable.** Nothing is injected into the Autodarts page. It behaves as in a normal browser.
- **No credentials of its own.** Adapt never sees your password, and never stores, logs or shares your sign-in. For
  the stats refresh it borrows the page's current sign-in, in memory only, and sends it nowhere but the Autodarts API.
- **No statistics of its own.** Adapt keeps no game history. Events go to mods while they happen and only the latest
  match state is held in memory.
- **Camera images stay in memory.** Adapt reads the board images the page loads anyway, only while a mod with the
  `camera` permission runs, keeps the last few for at most 5 minutes and never writes them to disk. They show
  dartboards: yours, and in online matches your opponent's. Showing them live, on a stream too, is fine, just as
  Autodarts shows them in the browser. Mods use them in the moment like any other live data, not to build a
  collection.
- **Recordings are for testing.** The developer tools can record traffic to test mods and report parser bugs. They
  are not a data source for statistics. Anonymize a recording before you share it
  (`node scripts/anonymize-recording.mjs in.jsonl out.jsonl`).

Adapt is meant for personal use. Breaking the Terms can get an Autodarts account suspended or terminated (§6.2,
§10.7).

## How Adapt checks mods

These checks catch common cases. Passing them doesn't make a mod compliant, and they can't stop someone who wants to
break the rules.

- **`--check-mod`**:
  - **fails** a mod whose scripts contain Autodarts server addresses;
  - **fails** a mod that saves data to storage while a match is played;
  - **warns** when a mod mentions statistics, a referee, tournaments, custom darts, Killer or 121 Checkout, or names
    a professional caller.

  A mod is only done when every warning is fixed or clearly doesn't apply (see `MODMAKER.md`).
- **The install prompt** shows the same findings to the user before a mod is installed.
- **Bundled mods and the starter template** follow these guidelines and pass these checks.

## Terms of Service reference

The sections these guidelines rest on, from <https://autodarts.com/legal/terms-app>:

| Section | Topic |
|---|---|
| §3.1 | Limited, non-exclusive, non-transferable licence |
| §3.2 | Private, non-commercial use. Prohibits commercial exploitation, including through third-party software (1); modifying the service beyond its intended use (2); modifying, adapting or creating derivative works, or circumventing technical protection (3); data mining, scraping and other automated extraction (4); and unauthorized connections, emulators or third-party software that access, modify or interfere with the service (5) |
| §3.4, §3.5 | Use beyond that only with prior written consent; what counts as commercial use |
| §3.6 | No reverse engineering beyond what German copyright law (§69e UrhG) permits |
| §6.1, §6.2 | Exclusively private use; consequences of violations |
| §7 | Paid subscriptions (Autodarts Plus) |
| §10.7 | Suspension or termination for violations |
