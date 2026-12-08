# WLED Live Effects

Bundled reference mod for Adapt. Lights up your [WLED](https://kno.wled.ge/) strip when things happen on the board.

1. Enable the mod in **Adapt → Mods**, then click **Configure effects**.
2. Add your device (**Find devices** or type its IP).
3. Pick an **Idle look**. Optionally use different ones for **your turn** and **your opponent's turn**, or per player by
   name (e.g. a colour for each family member). Adapt detects which player you are from your Autodarts session.
   Then, per event, choose one of:
   - a **saved preset** from your WLED (listed by name),
   - a **solid colour** (with brightness),
   - a **built-in WLED effect** such as Rainbow, Colorloop or Fireworks, with palette, colours, speed and intensity,
   - **off**.
4. Use **Preview on lights** / **Live preview** while editing, and **Test** on each row.

The most specific effect wins (a bull uses "Bull" if set, otherwise "Any dart"). A match-winning dart fires
"Checkout" and then "Match won". Each effect can stay on longer than the default before returning to idle.
**Takeout:** by default the "Takeout started" look stays on until the next player is up, then switches straight to
their idle look (or to "Takeout finished" if set). If a takeout gets stuck (it never finishes, or the switch to the next
player doesn't happen) the look stays on, so you notice. Throwing again after pulling darts mid-turn also ends it.
After a match and outside matches it uses the normal "back to idle" time.

If a device is offline the mod keeps running and shows "unreachable" in its status line.

All devices show the same effects. Configuration is stored in Adapt's mod storage (`mod-storage/wled-controller.json`).
