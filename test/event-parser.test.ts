import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AdaptEventEnvelope, MatchEvent, ThrowEvent, TurnCompleteEvent } from '../src/shared/events';
import { EventParser, type ParserFrame } from '../src/main/autodarts/event-parser';

type Line = { kind: string; t: number; dir: 'in' | 'out'; url: string; payload: Record<string, unknown> };
const lines: Line[] = readFileSync(path.join(__dirname, 'fixtures/session-x01.jsonl'), 'utf8')
  .split('\n')
  .filter(Boolean)
  .map((l) => JSON.parse(l) as Line);
const frames = lines.filter((l) => l.kind === 'frame');
const data = (l: Line) => l.payload.data as Record<string, any> | undefined;

function replay(input: ParserFrame[] = frames) {
  let now = 0;
  const parser = new EventParser({ setTimer: () => () => undefined, now: () => now });
  const events: AdaptEventEnvelope[] = [];
  parser.on('event', (e) => events.push(e));
  for (const f of input) {
    now = f.t;
    parser.handle(f);
  }
  parser.flush();
  const of = <T>(name: string) => events.filter((e) => e.name === name).map((e) => e.data as T);
  return { parser, events, of };
}

// Independent facts computed straight from the raw fixture.
const rawThrows = frames.filter((l) => data(l)?.event === 'throw').length;
const rawGameShots = frames.filter((l) => data(l)?.event === 'game_shot').length;
const rawTakeoutStarts = frames.filter((l) => data(l)?.event === 'Takeout started').length;
const states = frames.filter((l) => l.payload.channel === 'autodarts.matches' && String(l.payload.topic).endsWith('.state') && data(l)?.id);
const rawBusts = new Set(states.filter((l) => data(l)!.turnBusted).map((l) => `${data(l)!.id}:${data(l)!.round}:${data(l)!.player}`)).size;
const finalStates = new Map<string, Record<string, any>>();
for (const s of states) finalStates.set(data(s)!.id, data(s)!);

describe('EventParser on a real recorded session', () => {
  const { of, parser } = replay();
  const throws = of<ThrowEvent>('throw');
  const turns = of<TurnCompleteEvent>('turn_complete');
  const matchEvents = of<MatchEvent>('match_event');

  it('emits every dart exactly once with sane fields', () => {
    expect(throws.length).toBe(rawThrows);
    expect(rawThrows).toBeGreaterThan(100);
    for (const t of throws) {
      expect([1, 2, 3]).toContain(t.dartNumber);
      expect(t.score).toBe(t.multiplier === 0 ? 0 : t.number * t.multiplier);
      expect(t.isMiss).toBe(t.multiplier === 0);
    }
    // Only a match's very first darts can precede the first state (no player known yet).
    expect(throws.filter((t) => !t.player).length).toBeLessThanOrEqual(finalStates.size * 3);
    expect(throws.filter((t) => t.isMiss).length).toBeGreaterThan(0);
  });

  it('turn totals add up to each player\'s actual score progress (base − final remaining)', () => {
    for (const [matchId, st] of finalStates) {
      const base = st.settings.baseScore as number;
      st.players.forEach((p: { id: string; name: string }, i: number) => {
        const sum = turns.filter((t) => t.matchId === matchId && (t.playerId ? t.playerId === p.id : t.player === p.name)).reduce((s, t) => s + t.total, 0);
        expect(sum, `${matchId} ${p.name}`).toBe(base - st.gameScores[i]);
      });
    }
  });

  it('every completed turn has 1–3 darts (manual corrections removed) and its total never exceeds its darts', () => {
    for (const t of turns) {
      expect(t.darts.length).toBeGreaterThanOrEqual(1);
      expect(t.darts.length).toBeLessThanOrEqual(3);
      expect(t.total).toBeLessThanOrEqual(t.darts.reduce((s, d) => s + d.score, 0));
    }
  });

  it('detects busts, once each, and marks the turn as busted with 0 points', () => {
    expect(rawBusts).toBeGreaterThan(0);
    expect(matchEvents.filter((e) => e.type === 'bust').length).toBe(rawBusts);
    const bustedTurns = turns.filter((t) => t.busted);
    expect(bustedTurns.length).toBe(rawBusts);
    for (const t of bustedTurns) expect(t.total).toBe(0);
  });

  it('reports checkouts and match wins, with the checkout dart included in the final turn', () => {
    expect(matchEvents.filter((e) => e.type === 'checkout').length).toBe(rawGameShots);
    expect(matchEvents.filter((e) => e.type === 'match_won').length).toBe(rawGameShots);
    for (const e of matchEvents.filter((x) => x.type === 'checkout')) {
      const last = turns.filter((t) => t.matchId === e.matchId).at(-1)!;
      expect(last.remaining).toBe(0);
      expect(last.darts.at(-1)!.multiplier).toBe(2); // double out
      expect(e.score).toBe(last.total);
    }
  });

  it('emits game_on once per match and takeouts per board transition', () => {
    expect(matchEvents.filter((e) => e.type === 'game_on').length).toBe(finalStates.size);
    expect(of<{ phase: string }>('takeout').filter((t) => t.phase === 'started').length).toBe(rawTakeoutStarts);
  });

  it('keeps a normalized match_state snapshot', () => {
    const s = parser.matchState!;
    expect(s.variant).toBe('X01');
    expect(s.players.length).toBeGreaterThanOrEqual(1);
    expect(s.finished).toBe(true);
    expect(s.winnerIndex).toBe(0);
    expect(s.players[0]!.remaining).toBe(0);
    expect(s.players[0]!.legs).toBe(1);
  });

  it('reports healthy parsing for the real schema', () => {
    const h = parser.getHealth();
    expect(h.degraded).toBe(false);
    for (const c of h.channels) expect(c.unrecognized).toBe(0);
  });
});

describe('EventParser robustness', () => {
  const base = { t: 1000, dir: 'in' as const, url: 'wss://play.ws.autodarts.com/x' };

  it('never throws on garbage and passes raw frames through', () => {
    const { events } = replay([
      { ...base, payload: null },
      { ...base, payload: 'text' },
      { ...base, payload: { channel: 'autodarts.matches', topic: 'x.game-events', data: 42 } },
      { ...base, payload: { channel: 'autodarts.matches', topic: 'x.state', data: { id: 1 } } },
      { ...base, dir: 'out', payload: { type: 'subscribe' } },
    ]);
    expect(events.filter((e) => e.name === 'raw_ws_frame').length).toBe(5);
    expect(events.filter((e) => e.name !== 'raw_ws_frame').length).toBe(0);
  });

  it('flags a degraded channel when the schema changes', () => {
    const broken = Array.from({ length: 12 }, (_, i) => ({
      ...base,
      t: 1000 + i,
      payload: { channel: 'autodarts.matches', topic: 'm.game-events', data: { event: 'throw', matchId: 'm', body: { seg: 'T20' } } },
    }));
    const { parser } = replay(broken);
    const h = parser.getHealth();
    expect(h.degraded).toBe(true);
    expect(h.channels.find((c) => c.channel === 'match.game-events')?.degraded).toBe(true);
  });

  it('ignores subscription errors instead of counting them as schema failures', () => {
    const errs = Array.from({ length: 12 }, () => ({ ...base, payload: { type: 'error', channel: 'autodarts.matches', topic: '.game-events', error: 'nats: invalid subject' } }));
    expect(replay(errs).parser.getHealth().degraded).toBe(false);
  });

  it('completes a turn_end without a following dart after the timeout', () => {
    const ge = (t: number, event: string, body: object) => ({ ...base, t, payload: { channel: 'autodarts.matches', topic: 'm.game-events', data: { event, matchId: 'm', body } } });
    const seg = { segment: { name: 'S20', number: 20, multiplier: 1, bed: 'SingleOuter' } };
    const { of } = replay([ge(0, 'throw', seg), ge(10, 'turn_end', { points: 20 }), { ...base, t: 5000, payload: { channel: 'autodarts.boards', topic: 'b.state', data: { status: 'Throw' } } }]);
    const turns = of<TurnCompleteEvent>('turn_complete');
    expect(turns).toHaveLength(1);
    expect(turns[0]!.total).toBe(20);
  });
});

describe('leg starter', () => {
  const base = { dir: 'in' as const, url: 'wss://play.ws.autodarts.com/x' };
  const players = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `P${i + 1}` }));
  const state = (t: number, o: { leg?: number; round: number; player: number; n?: number; rows?: number[][]; finished?: boolean }) => ({
    ...base,
    t,
    payload: {
      channel: 'autodarts.matches',
      topic: 'm.state',
      data: {
        id: 'm', variant: 'X01', set: 1, leg: o.leg ?? 1, round: o.round, player: o.player, finished: o.finished ?? false,
        players: players(o.n ?? 2), gameScores: Array(o.n ?? 2).fill(501), scores: [], turns: [],
        ...(o.rows ? { chalkboards: o.rows.map((rounds) => ({ rows: rounds.map((r) => ({ round: r, points: 0, score: 501 })) })) } : {}),
      },
    },
  });
  const starters = (frames: ParserFrame[]) => replay(frames).of<{ legStarterIndex?: number }>('match_state').map((s) => s.legStarterIndex);

  it('is player 1 for every state of the real recorded matches', () => {
    const { of } = replay();
    const live = of<{ finished: boolean; legStarterIndex?: number }>('match_state').filter((s) => !s.finished);
    expect(live.length).toBeGreaterThan(50);
    for (const s of live) expect(s.legStarterIndex).toBe(0);
  });

  it('follows a leg started by player 2 and stays fixed through the leg', () => {
    expect(
      starters([
        state(1, { leg: 2, round: 1, player: 1, rows: [[], []] }),
        state(2, { leg: 2, round: 1, player: 0, rows: [[], [1]] }),
        state(3, { leg: 2, round: 2, player: 1, rows: [[1], [1]] }),
      ]),
    ).toEqual([1, 1, 1]);
  });

  it('works when joining mid-round in a 3-player leg', () => {
    // order this round: P2 (starter), P3, P1 — P1 to throw, P2 and P3 already threw round 4
    expect(starters([state(1, { round: 4, player: 0, n: 3, rows: [[1, 2, 3], [1, 2, 3, 4], [1, 2, 3, 4]] })])).toEqual([1]);
  });

  it('falls back to the first player of a new round without chalkboards', () => {
    expect(starters([state(1, { round: 3, player: 0 }), state(2, { round: 3, player: 1 }), state(3, { round: 4, player: 1 }), state(4, { round: 4, player: 0 })])).toEqual([undefined, undefined, 1, 1]);
  });

  it('starts fresh for the next leg', () => {
    expect(starters([state(1, { leg: 1, round: 1, player: 0, rows: [[], []] }), state(2, { leg: 2, round: 1, player: 1, rows: [[], []] })])).toEqual([0, 1]);
  });
});

describe('self detection (who is the logged-in user)', () => {
  const base = { dir: 'in' as const, url: 'wss://play.ws.autodarts.com/x' };
  const match = (t: number, o: { type: string; host: string; players: { userId?: string; boardId: string; name: string }[] }) => ({
    ...base,
    t,
    payload: {
      channel: 'autodarts.matches',
      topic: 'm.state',
      data: { id: 'm', variant: 'X01', type: o.type, host: { id: o.host, name: 'host' }, round: 1, player: 0, players: o.players, gameScores: [501, 501], scores: [], turns: [] },
    },
  });
  const subscribeBoard = (t: number, boardId: string) => ({ ...base, t, dir: 'out' as const, payload: { type: 'subscribe', channel: 'autodarts.boards', topic: `${boardId}.state` } });
  const online = { type: 'Online', host: 'u-opp', players: [{ userId: 'u-opp', boardId: 'b-opp', name: 'Opponent' }, { userId: 'u-me', boardId: 'b-me', name: 'Me' }] };

  function run(frames: ParserFrame[], self: import('../src/main/autodarts/event-parser').SelfIdentity | null = null) {
    const parser = new EventParser({ setTimer: () => () => undefined, now: () => 0 });
    parser.setSelf(self);
    const states: { selfIndex?: number; players: { isSelf?: boolean }[] }[] = [];
    const learned: unknown[] = [];
    parser.on('event', (e) => e.name === 'match_state' && states.push(e.data as never));
    parser.on('self', (s) => learned.push(s));
    for (const f of frames) parser.handle(f);
    return { states, learned };
  }

  it('finds the host in the real local matches and learns them once', () => {
    const { of, parser } = replay();
    const states = of<{ selfIndex?: number; players: { name: string; isSelf?: boolean }[] }>('match_state');
    for (const s of states) {
      expect(s.selfIndex).toBe(0);
      expect(s.players[0]!.isSelf).toBe(true);
    }
    expect(parser.selfIdentity).toMatchObject({ name: 'Player 1', source: 'auto' });
  });

  it('online: the player on the board the page subscribed to — even if the opponent hosts', () => {
    const { states, learned } = run([subscribeBoard(0, 'b-me'), match(1, online)]);
    expect(states[0]!.selfIndex).toBe(1);
    expect(learned).toEqual([{ userId: 'u-me', name: 'Me', source: 'auto' }]);
  });

  it('a manual choice always wins', () => {
    const { states, learned } = run([subscribeBoard(0, 'b-me'), match(1, online)], { userId: 'u-opp', name: 'Opponent', source: 'manual' });
    expect(states[0]!.selfIndex).toBe(0);
    expect(learned).toEqual([]);
  });

  it('uses the learned identity when there is no signal, and the host only as a non-learned last resort', () => {
    expect(run([match(1, online)], { userId: 'u-me', name: 'Me', source: 'auto' }).states[0]!.selfIndex).toBe(1);
    const fallback = run([match(1, online)]);
    expect(fallback.states[0]!.selfIndex).toBe(0);
    expect(fallback.learned).toEqual([]);
  });

  it('is undefined when the user does not play in the match', () => {
    const spectate = { type: 'Online', host: 'u-a', players: [{ userId: 'u-b', boardId: 'b1', name: 'B' }, { userId: 'u-c', boardId: 'b2', name: 'C' }] };
    expect(run([match(1, spectate)]).states[0]!.selfIndex).toBeUndefined();
  });
});

describe('self from the session (page-load subscriptions)', () => {
  const ME = '11111111-2222-4333-8444-555555555555';
  const OPP = '99999999-8888-4777-8666-555555555555';
  const base = { url: 'wss://play.ws.autodarts.com/x' };
  const sub = (channel: string, topic: string) => ({ ...base, t: 0, dir: 'out' as const, payload: { type: 'subscribe', channel, topic } });
  const match = (players: { userId: string; name: string }[], hostId: string) => ({
    ...base,
    t: 1,
    dir: 'in' as const,
    payload: { channel: 'autodarts.matches', topic: 'm.state', data: { id: 'm', variant: 'X01', type: 'Online', host: { id: hostId }, round: 1, player: 0, players: players.map((p, i) => ({ ...p, boardId: `b${i}` })), gameScores: [501, 501], scores: [], turns: [] } },
  });
  function run(frames: ParserFrame[], self: import('../src/main/autodarts/event-parser').SelfIdentity | null = null) {
    const parser = new EventParser({ setTimer: () => () => undefined, now: () => 0 });
    parser.setSelf(self);
    const states: { selfIndex?: number }[] = [];
    const selfEvents: unknown[] = [];
    parser.on('event', (e) => e.name === 'match_state' && states.push(e.data as never));
    parser.on('self', (s) => selfEvents.push({ ...s }));
    for (const f of frames) parser.handle(f);
    return { parser, states, selfEvents };
  }

  it('learns the account id from its own-topic subscriptions, ignoring friends', () => {
    const { parser } = run([sub('autodarts.friends', `${OPP}.status`), sub('autodarts.notifications', ME)]);
    expect(parser.selfIdentity).toEqual({ userId: ME, name: '', source: 'session' });
  });

  it('finds you in an online match the opponent hosts, and fills in your name', () => {
    const { states, parser } = run([sub('autodarts.users', `${ME}.events`), match([{ userId: OPP, name: 'Phil' }, { userId: ME, name: 'test_player' }], OPP)]);
    expect(states[0]!.selfIndex).toBe(1);
    expect(parser.selfIdentity).toEqual({ userId: ME, name: 'test_player', source: 'session' });
  });

  it('does not guess anyone when you only spectate', () => {
    const { states } = run([sub('autodarts.permissions', ME), match([{ userId: OPP, name: 'Phil' }, { userId: 'x', name: 'Bob' }], OPP)]);
    expect(states[0]!.selfIndex).toBeUndefined();
  });

  it('keeps a manual choice over the session', () => {
    const manual = { userId: OPP, name: 'Phil', source: 'manual' as const };
    const { parser, states } = run([sub('autodarts.notifications', ME), match([{ userId: OPP, name: 'Phil' }, { userId: ME, name: 'Me' }], OPP)], manual);
    expect(parser.selfIdentity).toEqual(manual);
    expect(states[0]!.selfIndex).toBe(0);
  });

  it('takes the username from the account profile', () => {
    const { parser } = run([sub('autodarts.notifications', ME)]);
    parser.setSessionAccount(ME, 'test_player');
    expect(parser.selfIdentity).toEqual({ userId: ME, name: 'test_player', source: 'session' });
  });
});

describe('match start', () => {
  it('fires game_on and shows 501s before the first dart of every recorded match', () => {
    const { events } = replay();
    const matchIds = [...new Set(events.filter((e) => e.name === 'throw').map((e) => (e.data as ThrowEvent).matchId))];
    expect(matchIds.length).toBe(2);
    for (const id of matchIds) {
      const firstThrow = events.findIndex((e) => e.name === 'throw' && (e.data as ThrowEvent).matchId === id);
      const gameOn = events.findIndex((e) => e.name === 'match_event' && (e.data as MatchEvent).type === 'game_on' && (e.data as MatchEvent).matchId === id);
      const initial = events.findIndex(
        (e) => e.name === 'match_state' && (e.data as { matchId: string }).matchId === id && (e.data as { players: { remaining?: number }[] }).players.every((p) => p.remaining === 501),
      );
      expect(gameOn).toBeGreaterThanOrEqual(0);
      expect(gameOn).toBeLessThan(firstThrow);
      expect(initial).toBeGreaterThanOrEqual(0);
      expect(initial).toBeLessThan(firstThrow);
      const s = events[initial]!.data as { currentPlayerIndex?: number; legStarterIndex?: number; players: { legs: number }[] };
      expect(s.currentPlayerIndex).toBe(0); // bull-off is off in these lobbies
      expect(s.legStarterIndex).toBe(0);
      expect(s.players.every((p) => p.legs === 0)).toBe(true);
    }
  });

  const startFrame = (bullOff: string) => [
    { t: 0, dir: 'in' as const, url: 'x', payload: { channel: 'autodarts.lobbies', topic: 'L.state', data: { id: 'L', bullOffMode: bullOff } } },
    {
      t: 1,
      dir: 'in' as const,
      url: 'x',
      payload: { channel: 'autodarts.lobbies', topic: 'L.events', data: { event: 'start', id: 'L', body: { id: 'L', variant: 'X01', settings: { baseScore: 301 }, players: [{ name: 'A' }, { name: 'B' }], scores: null } } },
    },
  ];

  it('leaves the starter open when a bull-off decides it', () => {
    const { of } = replay(startFrame('Normal'));
    const s = of<{ currentPlayerIndex?: number; players: { remaining?: number }[] }>('match_state')[0]!;
    expect(s.currentPlayerIndex).toBeUndefined();
    expect(s.players.map((p) => p.remaining)).toEqual([301, 301]);
  });

  it('picks up a running match from HTTP without firing game_on, and ignores finished ones', () => {
    let now = 0;
    const parser = new EventParser({ setTimer: () => () => undefined, now: () => now });
    const events: AdaptEventEnvelope[] = [];
    parser.on('event', (e) => events.push(e));
    const running = { id: 'm', variant: 'X01', round: 5, leg: 1, set: 1, player: 1, players: [{ name: 'A' }, { name: 'B' }], gameScores: [301, 260], scores: [], turns: [], settings: { baseScore: 501 } };
    expect(parser.ingestHttpMatchState({ ...running, id: 'old', finished: true }, 1)).toBe(false);
    expect(parser.ingestHttpMatchState({ nope: true }, 1)).toBe(false);
    expect(parser.ingestHttpMatchState(running, 2)).toBe(true);
    expect(events.filter((e) => e.name === 'match_state').map((e) => (e.data as { players: { remaining?: number }[] }).players.map((p) => p.remaining))).toEqual([[301, 260]]);
    expect(events.some((e) => e.name === 'match_event')).toBe(false);
  });
});
