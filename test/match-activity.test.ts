import { describe, expect, it } from 'vitest';
import { MatchActivity } from '../src/main/autodarts/match-activity';
import type { MatchState } from '../src/shared/events';

const ID = '0f8a7a3e-1111-2222-3333-444455556666';
const page = `https://play.autodarts.com/matches/${ID}`;
const state = (o: Partial<MatchState> = {}): MatchState => ({
  matchId: ID, variant: 'Cricket', players: [], currentTurn: { points: 0, busted: false, darts: [] }, finished: false, selfIndex: 0, updatedAt: 1000, ...o,
});

describe('match activity', () => {
  it('counts a running match the user plays in, on its page', () => {
    const a = new MatchActivity();
    expect(a.update(state(), page, 2000)).toBeNull();
    expect(a.playing).toBe(true);
  });

  it('reports the variant when the match finishes or the user leaves it', () => {
    const a = new MatchActivity();
    a.update(state(), page, 2000);
    expect(a.update(state({ finished: true }), page, 3000)).toBe('Cricket');
    expect(a.playing).toBe(false);
    expect(a.update(state({ finished: true }), page, 4000)).toBeNull(); // only once

    const b = new MatchActivity();
    b.update(state(), page, 2000);
    expect(b.update(state(), 'https://play.autodarts.com/lobbies', 3000)).toBe('Cricket');
  });

  it('ignores matches the user only watches, and abandoned ones', () => {
    const a = new MatchActivity();
    a.update(state({ selfIndex: undefined }), page, 2000);
    expect(a.playing).toBe(false);
    a.update(state(), page, 2000);
    a.update(state(), page, 1000 + 31 * 60_000);
    expect(a.playing).toBe(false);
  });
});
