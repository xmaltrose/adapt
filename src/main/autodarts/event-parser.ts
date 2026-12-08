// Autodarts WebSocket frames → normalized Adapt events. ALL Autodarts payload knowledge lives here.
//
// Schema verified against a real session recorded 2026-12-04 (see test/fixtures/session-x01.jsonl):
//   in:  { channel, topic, data } | { type: 'error', channel, topic, error }
//   autodarts.boards        <boardId>.state        data: { status, event, connected, numThrows }
//   autodarts.matches       <matchId>.game-events  data: { event: throw|turn_start|turn_end|game_shot, matchId, body }
//   autodarts.matches       <matchId>.state        data: full match snapshot (players, gameScores, scores, turns[current], stats…)
//
// Ordering quirk: the dart that ENDS a turn (3rd dart, bust, checkout) arrives AFTER its turn_end / game_shot event.
// The parser therefore holds the end-of-turn briefly and completes it once that dart (and ideally the next state) is in.

import { EventEmitter } from 'node:events';
import { SELF_TOPIC_CHANNELS } from './constants';
import {
  EVENT_API_VERSION,
  type AdaptEventEnvelope,
  type AdaptEventName,
  type AdaptEvents,
  type ChannelHealth,
  type MatchState,
  type MatchStateDart,
  type Multiplier,
  type ParserHealth,
  type ThrowEvent,
} from '../../shared/events';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);

/** Wait after the turn-ending dart for a state update (busted flag / remaining) before completing the turn. */
const FINAL_DART_GRACE_MS = 150;
/** turn_end / game_shot without a following dart (e.g. manual "next") is completed after this. */
const PENDING_TIMEOUT_MS = 1000;
const HEALTH_WINDOW = 20;
const HEALTH_MIN_SAMPLES = 10;

export interface ParserFrame {
  t: number;
  dir: 'in' | 'out';
  url: string;
  payload: unknown;
}

export interface ParserOptions {
  /** Schedules a callback; returns a cancel function. Injectable for deterministic tests. */
  setTimer?: (fn: () => void, ms: number) => () => void;
  now?: () => number;
}

interface Turn {
  matchId: string;
  player?: string;
  playerId?: string;
  startRemaining?: number;
  darts: ThrowEvent[];
}

interface PendingEnd {
  matchId: string;
  createdAt: number;
  turnEndPoints?: number;
  gameShot?: { player?: string; type?: string };
  finalDartAt?: number;
  deadline: number;
  cancelTimer?: () => void;
}

/** Who the logged-in user is in Autodarts (never derived from tokens — only from match data). */
export interface SelfIdentity {
  userId: string;
  /** May be empty until the account profile or a match reveals it. */
  name: string;
  /** session = from the page's own subscriptions/profile (reliable) · auto = guessed from match data · manual = chosen */
  source: 'session' | 'auto' | 'manual';
}

interface ParserEvents {
  event: [AdaptEventEnvelope];
  health: [ParserHealth];
  /** A confident new detection of the logged-in user (persist it). */
  self: [SelfIdentity];
}

/** Topic kinds the parser understands; everything else is passed through as raw only. */
type TopicKind = 'board.state' | 'match.state' | 'match.game-events' | 'lobby.state' | 'lobby.events';

function topicKind(channel: string | undefined, topic: string | undefined): TopicKind | null {
  const suffix = topic?.slice(topic.lastIndexOf('.') + 1);
  if (channel === 'autodarts.boards' && suffix === 'state') return 'board.state';
  if (channel === 'autodarts.matches' && suffix === 'state') return 'match.state';
  if (channel === 'autodarts.matches' && suffix === 'game-events') return 'match.game-events';
  if (channel === 'autodarts.lobbies' && suffix === 'state') return 'lobby.state';
  if (channel === 'autodarts.lobbies' && suffix === 'events') return 'lobby.events';
  return null;
}

function topicId(topic: string | undefined): string | undefined {
  if (!topic) return undefined;
  const id = topic.slice(0, topic.lastIndexOf('.'));
  return id || undefined;
}

function toMultiplier(v: unknown): Multiplier | undefined {
  return v === 0 || v === 1 || v === 2 || v === 3 ? v : undefined;
}

export class EventParser extends EventEmitter<ParserEvents> {
  private seq = 0;
  private turn: Turn | null = null;
  private pending: PendingEnd | null = null;
  private readonly gameOnSent = new Set<string>();
  /** bullOffMode per lobby/match id (from lobby state). */
  private readonly bullOff = new Map<string, string>();
  private readonly bustKeys = new Set<string>();
  private lastState: MatchState | null = null;
  /** Game mode per match ("X01", "Cricket", "Bob's 27", …), for match events. */
  private readonly variants = new Map<string, string>();
  private lastRawState: Obj | null = null;
  private lastBoard = new Map<string, string>();
  /** Leg starter per "<matchId>:<set>:<leg>" — once known it stays fixed for that leg. */
  private readonly legStarters = new Map<string, number>();
  private lastRound: { key: string; round: number } | null = null;
  private self: SelfIdentity | null = null;
  /** Boards the Autodarts page itself subscribed to (= the user's own board(s)). */
  private readonly ownBoards = new Set<string>();
  private readonly health = new Map<TopicKind, { received: number; parsed: number; unrecognized: number; window: boolean[] }>();
  private wasDegraded = false;
  private failures: unknown[] = [];
  private readonly setTimer: NonNullable<ParserOptions['setTimer']>;
  private readonly now: () => number;

  constructor(opts: ParserOptions = {}) {
    super();
    this.setTimer =
      opts.setTimer ??
      ((fn, ms) => {
        const h = setTimeout(fn, ms);
        h.unref?.();
        return () => clearTimeout(h);
      });
    this.now = opts.now ?? Date.now;
  }

  /** Known identity of the logged-in user (from config, a manual choice or an earlier detection). */
  setSelf(self: SelfIdentity | null): void {
    this.self = self;
  }

  get selfIdentity(): SelfIdentity | null {
    return this.self;
  }

  /** The logged-in account as seen at page load (WebSocket subscriptions or the account profile). */
  setSessionAccount(userId: string, name?: string): void {
    if (this.self?.source === 'manual') return;
    const sameUser = this.self?.userId === userId;
    const next: SelfIdentity = { userId, name: name || (sameUser ? (this.self?.name ?? '') : ''), source: 'session' };
    if (sameUser && this.self?.source === 'session' && this.self.name === next.name) return;
    this.self = next;
    this.emit('self', next);
  }

  /** Latest normalized match snapshot (replayed to late subscribers such as displays). */
  get matchState(): MatchState | null {
    return this.lastState;
  }

  getHealth(): ParserHealth {
    const channels: ChannelHealth[] = [];
    for (const [channel, h] of this.health) {
      const fails = h.window.filter((ok) => !ok).length;
      const rate = h.window.length ? fails / h.window.length : 0;
      channels.push({
        channel,
        received: h.received,
        parsed: h.parsed,
        unrecognized: h.unrecognized,
        recentFailureRate: rate,
        degraded: h.window.length >= HEALTH_MIN_SAMPLES && rate > 0.5,
      });
    }
    return { degraded: channels.some((c) => c.degraded), channels };
  }

  /** Feed one WebSocket frame. Never throws. */
  handle(frame: ParserFrame): void {
    try {
      this.expirePending(frame.t);
      this.emitEvent('raw_ws_frame', { direction: frame.dir, url: frame.url, timestamp: frame.t, payload: frame.payload }, frame.t);
      if (frame.dir === 'out' && isObj(frame.payload)) this.trackOutgoing(frame.payload);
      if (frame.dir !== 'in' || !isObj(frame.payload)) return;
      const p = frame.payload;
      const kind = topicKind(str(p.channel), str(p.topic));
      if (!kind) return;
      if (p.type === 'error') return; // subscription errors (e.g. "match not found") are not schema failures
      const ok = this.dispatch(kind, str(p.topic), p.data, frame.t);
      if (!ok) {
        this.failures.push(frame.payload);
        if (this.failures.length > 20) this.failures.shift();
      }
      this.recordHealth(kind, ok);
    } catch {
      // Defensive: a parser bug must never break capture. Counted as unrecognized where possible.
    }
  }

  /** Last (up to 20) frames the parser could not understand, for "Copy failing frames". */
  get recentFailures(): unknown[] {
    return [...this.failures];
  }

  /** Complete anything still pending (end of a replay, app shutdown). */
  flush(): void {
    if (this.pending) this.completePending(this.pending.deadline);
  }

  // ------------------------------------------------------------------ dispatch

  private dispatch(kind: TopicKind, topic: string | undefined, data: unknown, t: number): boolean {
    if (!isObj(data)) return false;
    switch (kind) {
      case 'board.state':
        return this.onBoardState(topicId(topic), data, t);
      case 'match.state':
        return this.onMatchState(data, t);
      case 'match.game-events':
        return this.onGameEvent(data, t);
      case 'lobby.state':
        return this.onLobbyState(topicId(topic), data);
      case 'lobby.events':
        return this.onLobbyEvent(data, t);
    }
  }

  /** Remember whether a bull-off decides who starts (then the starter isn't known at match start). */
  private onLobbyState(lobbyId: string | undefined, d: Obj): boolean {
    const id = str(d.id) ?? lobbyId;
    if (!id) return false;
    const mode = str(d.bullOffMode);
    if (mode) this.bullOff.set(id, mode);
    return true;
  }

  /**
   * Lobby "start" carries the new match (same id, players, settings) the moment it begins — Autodarts sends no
   * match state until the first dart. Emits game_on and an initial match_state (everyone on the base score).
   */
  private onLobbyEvent(d: Obj, t: number): boolean {
    const event = str(d.event);
    if (!event) return false;
    if (event !== 'start' || !isObj(d.body)) return true;
    const b = d.body;
    const matchId = str(b.id) ?? str(d.id);
    const players = Array.isArray(b.players) ? b.players.filter(isObj) : null;
    if (!matchId || !players || players.length === 0) return false;
    const settings = isObj(b.settings) ? b.settings : {};
    const base = num(settings.baseScore);
    const starter = this.bullOff.get(matchId) === 'Off' ? 0 : undefined;
    const startVariant = str(b.variant);
    if (startVariant) this.rememberVariant(matchId, startVariant);
    this.emitGameOn(matchId, t);
    if (this.lastState?.matchId === matchId) return true; // a real state already arrived
    const initial: Obj = {
      id: matchId,
      variant: str(b.variant) ?? 'unknown',
      type: str(b.type),
      host: b.host,
      settings,
      players,
      scores: Array.isArray(b.scores) ? b.scores : players.map(() => ({ legs: 0, sets: 0 })),
      gameScores: str(b.variant) === 'X01' && base !== undefined ? players.map(() => base) : [],
      ...(starter !== undefined ? { player: starter } : {}),
      round: 1,
      leg: 1,
      set: 1,
      turnScore: 0,
      turnBusted: false,
      turns: [],
      finished: false,
      winner: -1,
    };
    this.onMatchState(initial, t);
    return true;
  }

  /**
   * A match state loaded over HTTP by the page (e.g. when opening a match that is already running).
   * Finished matches (history pages) are ignored. Returns whether it was used.
   */
  ingestHttpMatchState(d: unknown, t: number): boolean {
    if (!isObj(d) || bool(d.finished) === true) return false;
    if (!str(d.id) || !Array.isArray(d.players) || !str(d.variant) || !Array.isArray(d.gameScores)) return false;
    try {
      return this.onMatchState(d, t);
    } catch {
      return false;
    }
  }

  private onBoardState(boardId: string | undefined, d: Obj, t: number): boolean {
    const status = str(d.status);
    if (status === undefined) return false;
    const event = str(d.event);
    const key = `${status}|${event ?? ''}|${String(d.numThrows)}|${String(d.connected)}`;
    if (this.lastBoard.get(boardId ?? '') !== key) {
      this.lastBoard.set(boardId ?? '', key);
      this.emitEvent('board_status', { boardId, status, event, connected: bool(d.connected), numThrows: num(d.numThrows) }, t);
      if (event === 'Takeout started') this.emitEvent('takeout', { boardId, phase: 'started' }, t);
      else if (event === 'Takeout finished') this.emitEvent('takeout', { boardId, phase: 'finished' }, t);
    }
    return true;
  }

  private onGameEvent(d: Obj, t: number): boolean {
    const event = str(d.event);
    const matchId = str(d.matchId);
    const body = isObj(d.body) ? d.body : {};
    if (!event || !matchId) return false;

    switch (event) {
      case 'throw':
        return this.onThrow(matchId, body, t);
      case 'turn_start': {
        if (this.pending) this.completePending(t);
        else if (this.turn && this.turn.darts.length > 0) this.completeTurn(this.turn, t, {});
        const player = str(body.player);
        const playerId = str(body.playerId);
        const remaining = num(body.score);
        this.turn = { matchId, player, playerId, startRemaining: remaining, darts: [] };
        this.emitEvent('turn_start', { matchId, player, playerId, remaining, isCheckout: bool(body.isCheckout) ?? false }, t);
        return true;
      }
      case 'turn_end': {
        const pending = this.ensurePending(matchId, t);
        pending.turnEndPoints = num(body.points);
        return true;
      }
      case 'game_shot': {
        const pending = this.ensurePending(matchId, t);
        pending.gameShot = { player: str(body.player), type: str(body.type) };
        return true;
      }
      case 'killer_became_killer':
      case 'killer_killed':
        return this.onKiller(event, matchId, body, t);
      default:
        return false;
    }
  }

  /**
   * Killer (Plus), verified 2026-12-05: `killer_became_killer` { players: [{ id, name }] } names who became a killer;
   * `killer_killed` { players: [...] } names the killer and whoever lost lives. The killer is the player whose turn
   * it is (the list's order isn't relied on).
   */
  private onKiller(event: string, matchId: string, body: Obj, t: number): boolean {
    const players = (Array.isArray(body.players) ? body.players : []).filter(isObj).map((p) => ({ id: str(p.id), name: str(p.name) }));
    if (players.length === 0) return false;
    const variant = this.variantOf(matchId);
    if (event === 'killer_became_killer') {
      for (const p of players) this.emitEvent('match_event', { type: 'became_killer', matchId, ...variant, player: p.name }, t);
      return true;
    }
    const s = this.lastState?.matchId === matchId ? this.lastState : null;
    const currentId = s && s.currentPlayerIndex !== undefined ? s.players[s.currentPlayerIndex]?.id : undefined;
    const killer = players.find((p) => p.id !== undefined && p.id === currentId);
    const victims = players.filter((p) => p !== killer).map((p) => p.name).filter((n): n is string => n !== undefined);
    this.emitEvent('match_event', { type: 'killed', matchId, ...variant, player: killer?.name, victims }, t);
    return true;
  }

  private onThrow(matchId: string, body: Obj, t: number): boolean {
    const seg = isObj(body.segment) ? body.segment : null;
    const multiplier = toMultiplier(seg?.multiplier);
    const number = num(seg?.number);
    if (!seg || multiplier === undefined || number === undefined) return false;

    // A dart outside a pending end-of-turn with a full turn already means we missed a turn boundary.
    if (this.turn && this.turn.matchId === matchId && this.turn.darts.length >= 3 && !this.pending) {
      this.completeTurn(this.turn, t, {});
      this.turn = null;
    }
    if (!this.turn || this.turn.matchId !== matchId) {
      const cur = this.currentPlayer(matchId);
      this.turn = { matchId, player: cur?.name, playerId: cur?.id, startRemaining: cur?.remaining, darts: [] };
    }

    const bullMode = str(isObj(this.lastRawState?.settings) ? (this.lastRawState.settings as Obj).bullMode : undefined);
    const isBull = number === 25 && multiplier > 0;
    const score = multiplier === 0 ? 0 : isBull && bullMode === '50/50' ? 50 : number * multiplier;
    const prev = this.turn.darts.reduce((s, x) => s + x.score, 0);
    const coords = isObj(body.coords) && num(body.coords.x) !== undefined && num(body.coords.y) !== undefined ? { x: body.coords.x as number, y: body.coords.y as number } : undefined;
    const ev: ThrowEvent = {
      matchId,
      segment: str(seg.name) ?? `${multiplier}x${number}`,
      number,
      multiplier,
      bed: str(seg.bed) ?? '',
      score,
      ...(coords ? { coords } : {}),
      dartNumber: Math.min(3, this.turn.darts.length + 1),
      turnTotal: prev + score,
      isBull,
      isMiss: multiplier === 0,
      ...(this.turn.player ? { player: this.turn.player } : {}),
    };
    this.turn.darts.push(ev);
    this.emitEvent('throw', ev, t);

    if (this.pending && this.pending.matchId === matchId && this.pending.finalDartAt === undefined) {
      this.pending.finalDartAt = t;
      this.reschedule(this.pending, t + FINAL_DART_GRACE_MS);
    }
    return true;
  }

  private onMatchState(d: Obj, t: number): boolean {
    const matchId = str(d.id);
    const players = Array.isArray(d.players) ? d.players.filter(isObj) : null;
    if (!matchId || !players) return false;
    this.lastRawState = d;
    if (this.looksLikeStart(d)) this.emitGameOn(matchId, t);

    const gameScores = Array.isArray(d.gameScores) ? d.gameScores : [];
    const scores = Array.isArray(d.scores) ? d.scores : [];
    const stats = Array.isArray(d.stats) ? d.stats : [];
    const settings = isObj(d.settings) ? d.settings : {};
    const turns = Array.isArray(d.turns) ? d.turns.filter(isObj) : [];
    const current = turns[turns.length - 1];
    const darts: MatchStateDart[] = (Array.isArray(current?.throws) ? current.throws : []).filter(isObj).map((th) => {
      const seg = isObj(th.segment) ? th.segment : {};
      const m = toMultiplier(seg.multiplier) ?? 0;
      const n = num(seg.number) ?? 0;
      return { segment: str(seg.name) ?? '', multiplier: m, score: m === 0 ? 0 : n * m };
    });
    const winner = num(d.winner);
    const userIds = players.map((p) => str(p.userId) ?? (isObj(p.user) ? str(p.user.id) : undefined));
    const selfIndex = this.detectSelf(d, players, userIds);
    const legStarterIndex = this.legStarter(matchId, d, players.length);
    const state: MatchState = {
      matchId,
      variant: str(d.variant) ?? 'unknown',
      type: str(d.type),
      baseScore: num(settings.baseScore),
      inMode: str(settings.inMode),
      outMode: str(settings.outMode),
      players: players.map((p, i) => {
        const sc = isObj(scores[i]) ? scores[i] : {};
        const st = isObj(stats[i]) ? stats[i] : {};
        const leg = isObj(st.legStats) ? st.legStats : {};
        const match = isObj(st.matchStats) ? st.matchStats : {};
        return {
          id: str(p.id),
          userId: userIds[i],
          isSelf: i === selfIndex,
          name: str(p.name) ?? `Player ${i + 1}`,
          remaining: num(gameScores[i]),
          legs: num(sc.legs) ?? 0,
          sets: num(sc.sets) ?? 0,
          legAverage: num(leg.average),
          matchAverage: num(match.average),
          dartsThrown: num(match.dartsThrown) ?? num(leg.dartsThrown),
        };
      }),
      currentPlayerIndex: num(d.player),
      selfIndex,
      legStarterIndex,
      round: num(d.round),
      leg: num(d.leg),
      set: num(d.set),
      currentTurn: { points: num(d.turnScore) ?? 0, busted: bool(d.turnBusted) ?? false, darts },
      finished: bool(d.finished) ?? false,
      winnerIndex: winner !== undefined && winner >= 0 ? winner : undefined,
      updatedAt: t,
    };
    this.rememberVariant(matchId, state.variant);

    // Bust: reported only via state. Emit once per (match, round, player).
    if (state.currentTurn.busted) {
      const key = `${matchId}:${String(state.round)}:${String(state.currentPlayerIndex)}`;
      if (!this.bustKeys.has(key)) {
        this.bustKeys.add(key);
        const p = state.currentPlayerIndex !== undefined ? state.players[state.currentPlayerIndex] : undefined;
        this.emitEvent('match_event', { type: 'bust', matchId, ...this.variantOf(matchId), player: p?.name, score: p?.remaining }, t);
      }
    }

    this.lastState = state;
    this.reconcileTurn(state);
    // A state after the turn-ending dart carries the final busted flag / remaining: complete now.
    if (this.pending && this.pending.matchId === matchId && this.pending.finalDartAt !== undefined) this.completePending(t);
    this.emitEvent('match_state', state, t);
    return true;
  }

  private trackOutgoing(p: Obj): void {
    const channel = str(p.channel) ?? '';
    if (p.type === 'subscribe' && SELF_TOPIC_CHANNELS.includes(channel)) {
      const id = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(str(p.topic) ?? '')?.[1];
      if (id) this.setSessionAccount(id.toLowerCase());
      return;
    }
    if (p.channel !== 'autodarts.boards') return;
    const topic = str(p.topic) ?? '';
    if (!topic.endsWith('.state')) return;
    const id = topicId(topic);
    if (!id) return;
    if (p.type === 'subscribe') this.ownBoards.add(id);
    // Unsubscribes are ignored on purpose: it's still the user's board.
  }

  /**
   * Which player is the logged-in user. Never uses tokens:
   *  - manual choice (if that account plays in this match)
   *  - the session account (from the page's own subscriptions / profile at load)
   *  - Local match: the host is the logged-in user (only they can start a local match on their board)
   *  - Online match: the only player on a board the Autodarts page subscribed to
   *  - previously learned identity
   *  - last resort: the host (not learned — online hosts can be the opponent)
   */
  private detectSelf(d: Obj, players: Obj[], userIds: (string | undefined)[]): number | undefined {
    const known = this.self;
    if (known?.source === 'manual' || known?.source === 'session') {
      const i = userIds.indexOf(known.userId);
      if (i >= 0) {
        // Fill in the display name if the session didn't provide one yet.
        const name = str(players[i]?.name);
        if (known.source === 'session' && !known.name && name) {
          this.self = { ...known, name };
          this.emit('self', this.self);
        }
        return i;
      }
      // The logged-in user doesn't play in this match (spectating) — don't guess someone else.
      if (known.source === 'session') return undefined;
    }
    const hostId = isObj(d.host) ? str(d.host.id) : undefined;
    let confident: number | undefined;
    if (str(d.type) === 'Local' && hostId) {
      const i = userIds.indexOf(hostId);
      if (i >= 0) confident = i;
    } else if (this.ownBoards.size > 0) {
      const boardIds = players.map((p) => str(p.boardId));
      const onOwn = boardIds.map((b, i) => (b && this.ownBoards.has(b) ? i : -1)).filter((i) => i >= 0);
      if (onOwn.length === 1 && new Set(boardIds).size === players.length) confident = onOwn[0];
    }
    if (confident !== undefined) {
      const uid = userIds[confident];
      const name = str(players[confident]?.name);
      if (uid && name && known?.source !== 'manual' && known?.userId !== uid) {
        this.self = { userId: uid, name, source: 'auto' };
        this.emit('self', this.self);
      }
      return confident;
    }
    if (known) {
      const i = userIds.indexOf(known.userId);
      if (i >= 0) return i;
    }
    if (hostId) {
      const i = userIds.indexOf(hostId);
      if (i >= 0) return i;
    }
    return undefined;
  }

  /**
   * Who threw first in the current leg. Autodarts doesn't say, so it is derived:
   *  1. chalkboards: walking backwards from the current player, everyone who already has a row for the current
   *     round threw before them this round — the earliest of those (or the current player) started the leg;
   *  2. fallback: the player to throw at the first state of a new round.
   * Once known it stays fixed for that leg.
   */
  private legStarter(matchId: string, d: Obj, n: number): number | undefined {
    const key = `${matchId}:${String(d.set)}:${String(d.leg)}`;
    const known = this.legStarters.get(key);
    if (known !== undefined) return known;
    const p = num(d.player);
    const round = num(d.round);
    if (p === undefined || round === undefined || n === 0 || bool(d.finished)) return undefined;
    let starter: number | undefined;
    const boards = Array.isArray(d.chalkboards) ? d.chalkboards : null;
    if (boards && boards.length === n) {
      const threwThisRound = (i: number) => {
        const b = boards[i];
        const rows = isObj(b) && Array.isArray(b.rows) ? b.rows : [];
        return rows.some((r) => isObj(r) && r.round === round);
      };
      let k = 0;
      while (k < n - 1 && threwThisRound((((p - k - 1) % n) + n) % n)) k++;
      starter = (((p - k) % n) + n) % n;
    } else {
      const prev = this.lastRound;
      const newRound = round === 1 ? !(prev && prev.key === key && prev.round === 1) : prev !== null && prev.key === key && prev.round !== round;
      if (newRound) starter = p;
    }
    this.lastRound = { key, round };
    if (starter !== undefined) this.legStarters.set(key, starter);
    return starter;
  }

  // ------------------------------------------------------------------ turn bookkeeping

  /**
   * The state's current turn is authoritative:
   * - fills in the player for turns that started without a turn_start (first turn of a match)
   * - drops darts that were removed by a manual correction (state shows fewer darts than we saw)
   */
  private reconcileTurn(state: MatchState): void {
    const turn = this.turn;
    if (!turn || turn.matchId !== state.matchId || this.pending) return;
    const cur = state.currentPlayerIndex !== undefined ? state.players[state.currentPlayerIndex] : undefined;
    if (!turn.player && !turn.playerId && cur) {
      turn.player = cur.name;
      turn.playerId = cur.id;
      if (turn.startRemaining === undefined && cur.remaining !== undefined) turn.startRemaining = cur.remaining + state.currentTurn.points;
    }
    if (cur && turn.playerId && cur.id && cur.id !== turn.playerId) return; // state already moved on to someone else
    const stateDarts = state.currentTurn.darts;
    if (stateDarts.length >= turn.darts.length) return;
    const kept: ThrowEvent[] = [];
    let j = 0;
    for (const d of turn.darts) {
      if (j < stateDarts.length && stateDarts[j]?.segment === d.segment) {
        kept.push(d);
        j++;
      }
    }
    turn.darts = kept;
  }

  /** game_on once per match — only for a real start, never when Adapt first sees a match already in progress. */
  private emitGameOn(matchId: string, t: number): void {
    if (this.gameOnSent.has(matchId)) return;
    this.gameOnSent.add(matchId);
    this.emitEvent('match_event', { type: 'game_on', matchId, ...this.variantOf(matchId) }, t);
  }

  private rememberVariant(matchId: string, variant: string): void {
    if (variant === 'unknown') return;
    this.variants.set(matchId, variant);
    if (this.variants.size > 50) this.variants.delete(this.variants.keys().next().value as string);
  }

  private variantOf(matchId: string): { variant?: string } {
    const v = this.variants.get(matchId);
    return v ? { variant: v } : {};
  }

  /** Fallback when the lobby "start" was missed: first round of the first leg, nobody has thrown yet. */
  private looksLikeStart(d: Obj): boolean {
    if (bool(d.finished) || num(d.round) !== 1 || (num(d.leg) ?? 1) !== 1 || (num(d.set) ?? 1) !== 1) return false;
    const turns = Array.isArray(d.turns) ? d.turns.filter(isObj) : [];
    if (turns.some((tn) => Array.isArray(tn.throws) && tn.throws.length > 0)) return false;
    const base = isObj(d.settings) ? num(d.settings.baseScore) : undefined;
    const scores = Array.isArray(d.gameScores) ? d.gameScores : [];
    return base === undefined || scores.every((s) => s === base);
  }

  private currentPlayer(matchId: string): { name?: string; id?: string; remaining?: number } | undefined {
    const s = this.lastState;
    if (!s || s.matchId !== matchId || s.currentPlayerIndex === undefined) return undefined;
    const p = s.players[s.currentPlayerIndex];
    return p ? { name: p.name, id: p.id, remaining: p.remaining } : undefined;
  }

  private ensurePending(matchId: string, t: number): PendingEnd {
    if (this.pending && this.pending.matchId !== matchId) this.completePending(t);
    if (!this.pending) {
      this.pending = { matchId, createdAt: t, deadline: t + PENDING_TIMEOUT_MS };
      this.reschedule(this.pending, t + PENDING_TIMEOUT_MS);
    }
    return this.pending;
  }

  private reschedule(p: PendingEnd, deadline: number): void {
    p.deadline = deadline;
    p.cancelTimer?.();
    p.cancelTimer = this.setTimer(() => {
      if (this.pending === p) this.completePending(Math.max(p.deadline, this.now()));
    }, Math.max(0, deadline - this.now()));
  }

  private expirePending(t: number): void {
    if (this.pending && t >= this.pending.deadline) this.completePending(this.pending.deadline);
  }

  private completePending(t: number): void {
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    p.cancelTimer?.();
    const turn = this.turn && this.turn.matchId === p.matchId ? this.turn : null;
    const busted = turn ? this.completeTurn(turn, t, { points: p.turnEndPoints }) : false;
    this.turn = null;

    // Autodarts sends game_shot whenever a game ends, also when it is lost (Bob's 27 below zero, verified
    // 2026-12-05): a game that ends on a busted turn has no checkout and no winner.
    if (p.gameShot && !busted) {
      const player = p.gameShot.player ?? turn?.player;
      const checkoutPoints = turn ? turn.darts.reduce((s, d) => s + d.score, 0) : undefined;
      const variant = this.variantOf(p.matchId);
      this.emitEvent('match_event', { type: 'checkout', matchId: p.matchId, ...variant, player, score: checkoutPoints }, t);
      const type = p.gameShot.type;
      const won = type === 'match' ? 'match_won' : type === 'set' ? 'set_won' : 'leg_won';
      this.emitEvent('match_event', { type: won, matchId: p.matchId, ...variant, player }, t);
    }
  }

  /** Emits turn_complete; returns whether the turn busted. */
  private completeTurn(turn: Turn, t: number, opts: { points?: number }): boolean {
    const s = this.lastState && this.lastState.matchId === turn.matchId ? this.lastState : null;
    const idx = s?.players.findIndex((p) => (turn.playerId && p.id === turn.playerId) || (!turn.playerId && p.name === turn.player));
    const busted = (s?.currentTurn.busted ?? false) && (idx === undefined || idx < 0 || idx === s?.currentPlayerIndex);
    const dartsTotal = turn.darts.reduce((sum, d) => sum + d.score, 0);
    const total = busted ? 0 : (opts.points ?? dartsTotal);
    const remaining = idx !== undefined && idx >= 0 ? s?.players[idx]?.remaining : turn.startRemaining !== undefined ? turn.startRemaining - total : undefined;
    this.emitEvent(
      'turn_complete',
      { matchId: turn.matchId, player: turn.player, playerId: turn.playerId, total, darts: turn.darts, remaining, busted },
      t,
    );
    return busted;
  }

  // ------------------------------------------------------------------ emit / health

  /** Events that don't come from a WebSocket frame (e.g. board_image), numbered in the same sequence. */
  publish<K extends AdaptEventName>(name: K, data: AdaptEvents[K]): void {
    this.emitEvent(name, data, this.now());
  }

  private emitEvent<K extends AdaptEventName>(name: K, data: AdaptEvents[K], t: number): void {
    const env: AdaptEventEnvelope<K> = { apiVersion: EVENT_API_VERSION, seq: ++this.seq, t, name, data };
    this.emit('event', env as AdaptEventEnvelope);
  }

  private recordHealth(kind: TopicKind, ok: boolean): void {
    let h = this.health.get(kind);
    if (!h) {
      h = { received: 0, parsed: 0, unrecognized: 0, window: [] };
      this.health.set(kind, h);
    }
    h.received++;
    if (ok) h.parsed++;
    else h.unrecognized++;
    h.window.push(ok);
    if (h.window.length > HEALTH_WINDOW) h.window.shift();
    const degraded = this.getHealth().degraded;
    if (degraded !== this.wasDegraded || !ok) {
      this.wasDegraded = degraded;
      this.emit('health', this.getHealth());
    }
  }
}
