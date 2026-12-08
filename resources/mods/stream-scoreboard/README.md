# Stream Scoreboard

Bundled mod for Adapt: a broadcast-style scoreboard, as a stream overlay in OBS or on a TV.

**Set up:** Adapt → Mods → Stream Scoreboard → enable → **Configure scoreboard**. Pick a theme (Dark, Light,
Broadcast, Neon, Minimal), then adjust colours, corner rounding, the active-player indicator, which elements are
shown, an optional **event bar** (title + subtitle, e.g. "Friday Night Darts · Leg practice" / "Live from the garage"), and
**names**: override how your own name appears, or hide opponents' names (shown as "Opponent").
The preview on the right uses the same renderer as the scoreboard; changes show up everywhere immediately.

**OBS:** Adapt → Displays → *Copy URL* → add a **Browser** source, size about 900 × 300.

**TV or tablet:** Adapt → Displays → turn on *Allow other devices on my network* → open the network URL in the
device's browser.

Per-scene URL options override the saved look: `?theme=light`, `?scale=1.25`, `?accent=ff8800`, `?averages=0`,
`?demo=1` (sample data for positioning).
