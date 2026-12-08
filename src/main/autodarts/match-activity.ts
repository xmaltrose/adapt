// "Is the user playing a match right now, and which one just ended?" for the stats refresh: no refreshing during a
// match, and one refresh of the played mode after it. Pure; fed with match states and the page URL.

import type { MatchState } from '../../shared/events';

/** A match nobody has thrown in for this long no longer counts as being played (abandoned, app left open). */
export const MATCH_STALE_MS = 30 * 60_000;

/** The match page is /matches/<id>. Verified 2026-12-04 (match channels are only subscribed there). */
const MATCH_PAGE_RE = /\/matches\/([0-9a-f-]{36})(?:[/?#]|$)/i;

export class MatchActivity {
  private current: { matchId: string; variant: string } | null = null;

  /** Re-evaluate. Returns the variant of the match the user just stopped playing (finished or left), if any. */
  update(state: MatchState | null, pageUrl: string, now: number): string | null {
    const page = MATCH_PAGE_RE.exec(pageUrl)?.[1]?.toLowerCase();
    const playing =
      state !== null &&
      !state.finished &&
      state.selfIndex !== undefined &&
      page === state.matchId.toLowerCase() &&
      now - state.updatedAt < MATCH_STALE_MS;
    const prev = this.current;
    this.current = playing ? { matchId: state.matchId, variant: state.variant } : null;
    return prev && prev.matchId !== this.current?.matchId ? prev.variant : null;
  }

  get playing(): boolean {
    return this.current !== null;
  }
}
