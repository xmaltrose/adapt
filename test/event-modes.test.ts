// The parser on every game mode except X01 (covered by session-x01.jsonl): one full game each, recorded 2026-12-05
// on a non-Plus account with manual scoring, anonymized (scripts/anonymize-recording.mjs), match channel only.
//   Cricket (vs bot, won) · CountUp · ATC (with a miss and a wrong number) · Random Checkout (checkout, bust,
//   checkout after "Next Leg") · RTW · Segment Training · Bob's 27 (lost below zero) · Shanghai (won by Shanghai)
//   · Gotcha (vs guest, two resets) · Bermuda
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AdaptEventEnvelope, MatchEvent, MatchState } from '../src/shared/events';
import { EventParser, type ParserFrame } from '../src/main/autodarts/event-parser';

type Line = ParserFrame & { kind: string; payload: { topic?: string; data?: Record<string, any> } };
const frames = readFileSync(path.join(__dirname, 'fixtures/session-modes.jsonl'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l) as Line)
  .filter((l) => l.kind === 'frame');

const matchOf = (l: Line) => /^([0-9a-f-]{36})\./.exec(String(l.payload.topic ?? ''))?.[1];
const raw = new Map<string, { variant: string; throws: number; final: Record<string, any> }>();
const rawThrows = new Map<string, number>();
for (const l of frames) {
  const id = matchOf(l);
  const d = l.payload.data;
  if (!id || !d) continue;
  if (String(l.payload.topic).endsWith('.state') && d.variant) raw.set(id, { variant: d.variant, throws: 0, final: d });
  else if (d.event === 'throw') rawThrows.set(id, (rawThrows.get(id) ?? 0) + 1);
}
for (const [id, r] of raw) r.throws = rawThrows.get(id) ?? 0;
const byVariant = (v: string) => [...raw.entries()].find(([, r]) => r.variant === v)!;

let now = 0;
const parser = new EventParser({ setTimer: () => () => undefined, now: () => now });
const events: AdaptEventEnvelope[] = [];
parser.on('event', (e) => events.push(e));
for (const f of frames) {
  now = f.t;
  parser.handle(f);
}
parser.flush();
const of = <T>(name: string, matchId: string) =>
  events.filter((e) => e.name === name && (e.data as { matchId?: string }).matchId === matchId).map((e) => e.data as T);
const matchEvents = (matchId: string) => of<MatchEvent>('match_event', matchId).map((e) => e.type);

const VARIANTS = ['Cricket', 'CountUp', 'ATC', 'Random Checkout', 'RTW', 'Segment Training', "Bob's 27", 'Shanghai', 'Gotcha', 'Bermuda'];

describe('EventParser on every other game mode', () => {
  it('has one game of each mode, under the names Autodarts uses', () => {
    expect(new Set([...raw.values()].map((r) => r.variant))).toEqual(new Set(VARIANTS));
  });

  it.each(VARIANTS)('%s: every dart exactly once, a start, and the user recognized as playing', (variant) => {
    const [id, r] = byVariant(variant);
    expect(of('throw', id)).toHaveLength(r.throws);
    expect(r.throws).toBeGreaterThan(0);
    expect(matchEvents(id)).toContain('game_on');
    const states = of<MatchState>('match_state', id);
    expect(states.at(-1)?.finished).toBe(true);
    expect(states.every((s) => s.selfIndex === 0)).toBe(true);
  });

  it.each(VARIANTS.filter((v) => v !== "Bob's 27"))('%s: won by the user, with the game mode on its events', (variant) => {
    const [id] = byVariant(variant);
    const evs = of<MatchEvent>('match_event', id);
    expect(evs.map((e) => e.type)).toContain('match_won');
    expect(evs.every((e) => e.variant === variant)).toBe(true);
    expect(of<MatchState>('match_state', id).at(-1)?.winnerIndex).toBe(0);
  });

  it("Bob's 27 lost below zero: a bust and a finished match without a winner, no checkout, no win", () => {
    const [id, r] = byVariant("Bob's 27");
    expect(r.final.winner).toBe(-1); // what Autodarts says
    expect(matchEvents(id)).toEqual(['game_on', 'bust']);
    const last = of<MatchState>('match_state', id).at(-1)!;
    expect(last.finished).toBe(true);
    expect(last.winnerIndex).toBeUndefined();
  });

  it('Random Checkout: a checkout, a bust, and a checkout after "Next Leg" (the match finishes once per leg)', () => {
    const [id] = byVariant('Random Checkout');
    expect(matchEvents(id)).toEqual(['game_on', 'checkout', 'match_won', 'bust', 'checkout', 'match_won']);
    expect(of<MatchEvent>('match_event', id).filter((e) => e.type === 'checkout').map((e) => e.score)).toEqual([109, 141]);
  });

  it('Gotcha with a guest: both players, scores counting up to 301', () => {
    const [id, r] = byVariant('Gotcha');
    expect(r.final.gameScores).toEqual([301, 3]);
    const last = of<MatchState>('match_state', id).at(-1)!;
    expect(last.players.map((p) => p.remaining)).toEqual([301, 3]);
  });
});
