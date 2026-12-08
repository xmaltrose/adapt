// Normalized game events — the stable contract between Autodarts traffic and mods/displays.
// Versioned: breaking changes bump EVENT_API_VERSION. No runtime dependencies.

export const EVENT_API_VERSION = 1 as const;

export type Multiplier = 0 | 1 | 2 | 3;

export interface ThrowEvent {
  matchId: string;
  /** Autodarts segment name, e.g. "T20", "D16", "S5", "25", "50"/"BULL", "M18" (miss). */
  segment: string;
  /** Number on the board (1–20, 25 for bull); for misses the nearest number. */
  number: number;
  multiplier: Multiplier;
  /** "Single" | "SingleInner" | "SingleOuter" | "Double" | "Triple" | "Outside" (as sent by Autodarts). */
  bed: string;
  /** Points scored by this dart (0 for a miss). */
  score: number;
  coords?: { x: number; y: number };
  /** 1–3 within the current turn. */
  dartNumber: number;
  /** Running total of this turn including this dart. */
  turnTotal: number;
  isBull: boolean;
  isMiss: boolean;
  player?: string;
}

/**
 * A camera image of a board, as Autodarts shows it during a match after each dart (verified 2026-12-05: announced on
 * autodarts.boards.images, then loaded by the page from boards.ws.autodarts.com). Adapt keeps the last few in memory
 * only; displays load one with adapt.imageUrl(event). Needs the "camera" permission.
 */
export interface BoardImageEvent {
  /** Use with adapt.imageUrl() in a display. Valid for a few minutes. */
  imageId: string;
  boardId: string;
  /** Camera number (0 = the first). */
  cam: number;
  /** True for the straightened top-down view Autodarts shows. */
  warped: boolean;
  /** e.g. "image/jpeg". */
  mime: string;
  bytes: number;
  matchId?: string;
  /** Whose board: the player whose turn it was; right after a match, the player that board had (if only one). */
  player?: string;
  /** True when it is your own board's image, false for an opponent's; undefined if unknown. */
  isSelf?: boolean;
}

export interface TurnStartEvent {
  matchId: string;
  player?: string;
  playerId?: string;
  /** Remaining score at the start of the turn (X01). */
  remaining?: number;
  /** Autodarts says the player is on a checkout. */
  isCheckout: boolean;
}

export interface TurnCompleteEvent {
  matchId: string;
  player?: string;
  playerId?: string;
  /** Points scored in the turn (0 on a bust). 180 = maximum. */
  total: number;
  darts: ThrowEvent[];
  remaining?: number;
  busted: boolean;
}

export interface TakeoutEvent {
  boardId?: string;
  phase: 'started' | 'finished';
}

export type MatchEventType = 'game_on' | 'bust' | 'checkout' | 'leg_won' | 'set_won' | 'match_won' | 'became_killer' | 'killed';

export interface MatchEvent {
  type: MatchEventType;
  matchId: string;
  /**
   * The game mode as Autodarts names it: "X01", "Cricket", "CountUp", "ATC", "RTW", "Random Checkout",
   * "Segment Training", "Bob's 27", "Shanghai", "Gotcha", "Bermuda" (verified 2026-12-05). Absent when unknown.
   * `checkout` fires for the winning turn in every mode, so check this to react only to X01 checkouts.
   */
  variant?: string;
  player?: string;
  /** bust: remaining score; checkout: points of the winning turn. */
  score?: number;
  /** killed (Killer): the players who lost lives; `player` is the killer. */
  victims?: string[];
}

export interface BoardStatusEvent {
  boardId?: string;
  status: string;
  /** Last board event, e.g. "Throw detected", "Takeout started", "Manual reset". */
  event?: string;
  connected?: boolean;
  numThrows?: number;
}

export interface MatchStatePlayer {
  id?: string;
  /** Autodarts account id (absent for guests). */
  userId?: string;
  name: string;
  /** This is the logged-in user (see MatchState.selfIndex). */
  isSelf?: boolean;
  /** X01 remaining score. */
  remaining?: number;
  legs: number;
  sets: number;
  /** 3-dart average of the current leg / whole match, if Autodarts sent stats. */
  legAverage?: number;
  matchAverage?: number;
  dartsThrown?: number;
}

export interface MatchStateDart {
  segment: string;
  multiplier: Multiplier;
  score: number;
}

/** Full snapshot; emitted on every Autodarts state update and replayed to new subscribers. */
export interface MatchState {
  matchId: string;
  variant: string;
  /** "Local" | "Online" | … as sent by Autodarts. */
  type?: string;
  baseScore?: number;
  inMode?: string;
  outMode?: string;
  players: MatchStatePlayer[];
  currentPlayerIndex?: number;
  /** The logged-in user's player, if they play in this match (derived from the session; undefined if unknown). */
  selfIndex?: number;
  /** Player who threw first in the current leg (derived; undefined until known). */
  legStarterIndex?: number;
  round?: number;
  leg?: number;
  set?: number;
  currentTurn: { points: number; busted: boolean; darts: MatchStateDart[] };
  finished: boolean;
  winnerIndex?: number;
  /** ms since epoch when this snapshot was received. */
  updatedAt: number;
}

export interface RawFrameEvent {
  direction: 'in' | 'out';
  url: string;
  timestamp: number;
  payload: unknown;
}

/** Event name → payload. Every payload additionally carries `apiVersion` when dispatched to mods. */
export interface AdaptEvents {
  throw: ThrowEvent;
  turn_start: TurnStartEvent;
  turn_complete: TurnCompleteEvent;
  takeout: TakeoutEvent;
  match_event: MatchEvent;
  board_status: BoardStatusEvent;
  match_state: MatchState;
  raw_ws_frame: RawFrameEvent;
  board_image: BoardImageEvent;
}

export type AdaptEventName = keyof AdaptEvents;

export const ADAPT_EVENT_NAMES: readonly AdaptEventName[] = [
  'throw',
  'turn_start',
  'turn_complete',
  'takeout',
  'match_event',
  'board_status',
  'match_state',
  'raw_ws_frame',
  'board_image',
];

/** The mod permission an event needs: raw frames and camera images have their own. */
export function eventPermission(name: AdaptEventName): 'events' | 'raw_frames' | 'camera' {
  return name === 'raw_ws_frame' ? 'raw_frames' : name === 'board_image' ? 'camera' : 'events';
}

/** Envelope used on the wire (UI, mod host, display feeds). */
export interface AdaptEventEnvelope<K extends AdaptEventName = AdaptEventName> {
  apiVersion: typeof EVENT_API_VERSION;
  seq: number;
  t: number;
  name: K;
  data: AdaptEvents[K];
}

export interface ChannelHealth {
  channel: string;
  received: number;
  parsed: number;
  unrecognized: number;
  /** Unrecognized share over the recent window (0–1). */
  recentFailureRate: number;
  degraded: boolean;
}

export interface ParserHealth {
  degraded: boolean;
  channels: ChannelHealth[];
}
