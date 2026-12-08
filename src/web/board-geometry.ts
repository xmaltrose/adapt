// Dartboard geometry for Autodarts dart positions. Pure: no DOM, testable, bundled into /adapt/board.js.
//
// Autodarts' coordinates (verified 2026-12-05 against 609 recorded darts):
//   (0, 0) is the centre of the bull; +x is right, +y is up (towards the 20); 1.0 is the outer edge of the double ring
//   (170 mm on a standard board). Darts outside the board go beyond 1.0.
//   A dart without a position (some misses, darts entered by hand) comes as exactly (0, 0).
// The event's `segment` is what Autodarts scored; positions are for drawing. Near a wire the two can disagree slightly,
// because each board is calibrated on its own.

/** Numbers clockwise from the top. */
export const NUMBERS = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5] as const;

/** Board radius in millimetres: coordinate 1.0. */
export const BOARD_MM = 170;

/** Standard ring edges, as fractions of the board radius (multiply by BOARD_MM for millimetres). */
export const RINGS = {
  bull: 6.35 / BOARD_MM,
  outerBull: 15.9 / BOARD_MM,
  tripleInner: 99 / BOARD_MM,
  tripleOuter: 107 / BOARD_MM,
  doubleInner: 162 / BOARD_MM,
  doubleOuter: 1,
} as const;

export interface Coords {
  x: number;
  y: number;
}

/** True when a dart has a real position (not missing, not the (0, 0) Autodarts sends for "unknown"). */
export function hasPosition(c: unknown): c is Coords {
  if (!c || typeof c !== 'object') return false;
  const { x, y } = c as { x?: unknown; y?: unknown };
  return typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y) && !(x === 0 && y === 0) && Math.hypot(x, y) < 3;
}

export interface Polar {
  /** Distance from the centre: 1.0 = outer edge of the double ring. */
  r: number;
  /** The same in millimetres on a standard board. */
  mm: number;
  /** Degrees clockwise from the top (the middle of the 20), 0–360. */
  angle: number;
  /** The number of the wedge at that angle (whatever the ring). */
  number: number;
}

export function polar(c: Coords): Polar {
  const r = Math.hypot(c.x, c.y);
  const angle = (((Math.atan2(c.x, c.y) * 180) / Math.PI) % 360 + 360) % 360;
  const number = NUMBERS[Math.floor(((angle + 9) % 360) / 18)] as number;
  return { r, mm: r * BOARD_MM, angle, number };
}

/** Index (0–19) of a number in NUMBERS, or -1. */
export function wedgeIndex(n: number): number {
  return (NUMBERS as readonly number[]).indexOf(n);
}

/** Point on the board in SVG space (y down) at radius r and angle in degrees clockwise from the top. */
export function point(r: number, angle: number): { x: number; y: number } {
  const a = (angle * Math.PI) / 180;
  return { x: r * Math.sin(a), y: -r * Math.cos(a) };
}

/** SVG coordinates (y down) for Autodarts coordinates (y up). */
export function toSvg(c: Coords): { x: number; y: number } {
  return { x: c.x, y: -c.y };
}

const f = (n: number) => Number(n.toFixed(5));

/** SVG path of a ring sector: between radii r0 < r1, for the wedge of `index` (0–19). */
export function sectorPath(index: number, r0: number, r1: number): string {
  const a0 = index * 18 - 9;
  const a1 = a0 + 18;
  const p0 = point(r1, a0);
  const p1 = point(r1, a1);
  const p2 = point(r0, a1);
  const p3 = point(r0, a0);
  return `M${f(p0.x)} ${f(p0.y)}A${f(r1)} ${f(r1)} 0 0 1 ${f(p1.x)} ${f(p1.y)}L${f(p2.x)} ${f(p2.y)}A${f(r0)} ${f(r0)} 0 0 0 ${f(p3.x)} ${f(p3.y)}Z`;
}

export interface SegmentLike {
  number?: number;
  bed?: string;
  isMiss?: boolean;
}

/**
 * The area a scored dart hit, from what Autodarts scored (not from the position): a ring sector of a wedge, the outer
 * bull ring, or the bull. Null for misses and anything unknown.
 */
export function hitArea(t: SegmentLike): { kind: 'sector'; index: number; r0: number; r1: number } | { kind: 'ring'; r0: number; r1: number } | { kind: 'bull'; r: number } | null {
  if (t.isMiss || t.bed === 'Outside') return null;
  // Bulls (verified): "Bull" is { number: 25, bed: 'Double' }, the outer bull "25" is { number: 25, bed: 'Single' }.
  if (t.number === 25) return t.bed === 'Double' ? { kind: 'bull', r: RINGS.bull } : { kind: 'ring', r0: RINGS.bull, r1: RINGS.outerBull };
  const index = wedgeIndex(t.number ?? -1);
  if (index < 0) return null;
  switch (t.bed) {
    case 'Triple':
      return { kind: 'sector', index, r0: RINGS.tripleInner, r1: RINGS.tripleOuter };
    case 'Double':
      return { kind: 'sector', index, r0: RINGS.doubleInner, r1: RINGS.doubleOuter };
    case 'SingleInner':
      return { kind: 'sector', index, r0: RINGS.outerBull, r1: RINGS.tripleInner };
    case 'SingleOuter':
      return { kind: 'sector', index, r0: RINGS.tripleOuter, r1: RINGS.doubleInner };
    default:
      return null;
  }
}
