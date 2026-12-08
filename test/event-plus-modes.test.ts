// The parser on the two Plus game modes, recorded 2026-12-05 on a Plus account (played by hand), anonymized, match
// and lobby channels only: 121 (30 turns, not finished: no winner) and Killer (vs a guest, who won).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AdaptEventEnvelope, MatchEvent, MatchState } from '../src/shared/events';
import { EventParser, type ParserFrame } from '../src/main/autodarts/event-parser';

type Line = ParserFrame & { kind: string; payload: { topic?: string; data?: Record<string, any> } };
const frames = readFileSync(path.join(__dirname, 'fixtures/session-plus-modes.jsonl'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l) as Line)
  .filter((l) => l.kind === 'frame');

const rawEvents = (event: string) => frames.filter((l) => l.payload.data?.event === event);
let now = 0;
const parser = new EventParser({ setTimer: () => () => undefined, now: () => now });
const events: AdaptEventEnvelope[] = [];
parser.on('event', (e) => events.push(e));
for (const f of frames) {
  now = f.t;
  parser.handle(f);
}
parser.flush();
const states = (variant: string) => events.filter((e) => e.name === 'match_state' && (e.data as MatchState).variant === variant).map((e) => e.data as MatchState);
const idOf = (variant: string) => states(variant)[0]!.matchId;
const of = <T>(name: string, matchId: string) =>
  events.filter((e) => e.name === name && (e.data as { matchId?: string }).matchId === matchId).map((e) => e.data as T);
const rawThrows = (matchId: string) => rawEvents('throw').filter((l) => l.payload.data?.matchId === matchId).length;

describe('EventParser on the Plus game modes', () => {
  it('121: every dart, every turn, and no win for a game that ran out', () => {
    const id = idOf('121');
    expect(of('throw', id)).toHaveLength(rawThrows(id));
    expect(of('turn_complete', id)).toHaveLength(30);
    const types = of<MatchEvent>('match_event', id).map((e) => e.type);
    expect(types).toContain('game_on');
    expect(types).not.toContain('match_won');
    const last = states('121').at(-1)!;
    expect(last.finished).toBe(true);
    expect(last.winnerIndex).toBeUndefined();
  });

  it('Killer: every dart, who became a killer, who killed whom, and the winner', () => {
    const id = idOf('Killer');
    expect(of('throw', id)).toHaveLength(rawThrows(id));
    const evs = of<MatchEvent>('match_event', id);
    expect(evs.every((e) => e.variant === 'Killer')).toBe(true);
    const last = states('Killer').at(-1)!;
    const [user, guest] = last.players.map((p) => p.name);
    expect(evs.filter((e) => e.type === 'became_killer').map((e) => e.player)).toEqual([guest, user]);
    // The guest (on turn) took the user's last life.
    expect(evs.filter((e) => e.type === 'killed')).toEqual([expect.objectContaining({ player: guest, victims: [user] })]);
    expect(evs.filter((e) => e.type === 'match_won').map((e) => e.player)).toEqual([guest]);
    expect(last.winnerIndex).toBe(1);
  });

  it('keeps the parser healthy: Killer events are recognized', () => {
    expect(parser.getHealth().degraded).toBe(false);
    for (const c of parser.getHealth().channels) expect(c.unrecognized).toBeLessThanOrEqual(c.received * 0.1);
  });
});
