import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { hasPosition, hitArea, NUMBERS, point, polar, RINGS, sectorPath, toSvg, wedgeIndex } from '../src/web/board-geometry';

/** Every dart Autodarts sent in the recorded matches: { coords, segment: { name, number, bed, multiplier } }. */
type RecordedDart = { coords?: { x: number; y: number }; segment: { name: string; number: number; bed: string; multiplier: number } };
function recordedDarts(): RecordedDart[] {
  const out: RecordedDart[] = [];
  for (const f of ['session-x01.jsonl', 'session-modes.jsonl', 'session-plus-modes.jsonl']) {
    for (const line of fs.readFileSync(path.join(__dirname, 'fixtures', f), 'utf8').split('\n')) {
      if (!line.includes('"throw"')) continue;
      try {
        const d = (JSON.parse(line) as { payload?: { data?: { event?: string; body?: never } } }).payload?.data;
        if (d?.event === 'throw' && d.body) out.push(d.body);
      } catch {
        /* other frames */
      }
    }
  }
  return out;
}

describe('board geometry', () => {
  const darts = recordedDarts();

  it('has recorded darts to check against', () => {
    expect(darts.length).toBeGreaterThan(300);
  });

  it('finds the number Autodarts scored from the position of every dart in a wedge', () => {
    const inWedge = darts.filter((d) => hasPosition(d.coords) && d.segment.number >= 1 && d.segment.number <= 20 && d.segment.multiplier > 0);
    expect(inWedge.length).toBeGreaterThan(300);
    for (const d of inWedge) expect(polar(d.coords!).number).toBe(d.segment.number);
  });

  it('puts every scored dart within a few millimetres of the ring it scored in', () => {
    const rings: Record<string, [number, number]> = {
      Triple: [RINGS.tripleInner, RINGS.tripleOuter],
      Double: [RINGS.doubleInner, RINGS.doubleOuter],
      SingleInner: [RINGS.outerBull, RINGS.tripleInner],
      SingleOuter: [RINGS.tripleOuter, RINGS.doubleInner],
    };
    const tolerance = 4 / 170; // boards are calibrated individually
    for (const d of darts) {
      if (!hasPosition(d.coords)) continue;
      const r = polar(d.coords).r;
      const ring = d.segment.number === 25 ? (d.segment.bed === 'Double' ? [0, RINGS.bull] : [RINGS.bull, RINGS.outerBull]) : rings[d.segment.bed];
      if (!ring) continue; // misses
      expect(r).toBeGreaterThan(ring[0]! - tolerance);
      expect(r).toBeLessThan(ring[1]! + tolerance);
    }
  });

  it('treats (0, 0) and broken values as "no position"', () => {
    expect(hasPosition({ x: 0, y: 0 })).toBe(false);
    expect(hasPosition(undefined)).toBe(false);
    expect(hasPosition({ x: Number.NaN, y: 0.2 })).toBe(false);
    expect(hasPosition({ x: '0.1', y: 0.2 })).toBe(false);
    expect(hasPosition({ x: 0.002, y: -0.001 })).toBe(true); // a bull right in the middle
    // Darts without a position in the recordings are all misses.
    for (const d of darts) if (!hasPosition(d.coords)) expect(d.segment.multiplier).toBe(0);
  });

  it('orients the board like Autodarts: 20 at the top, 6 on the right, 3 at the bottom, 11 on the left', () => {
    expect(polar({ x: 0, y: 0.5 }).number).toBe(20);
    expect(polar({ x: 0.5, y: 0 }).number).toBe(6);
    expect(polar({ x: 0, y: -0.5 }).number).toBe(3);
    expect(polar({ x: -0.5, y: 0 }).number).toBe(11);
    expect(polar({ x: 0, y: 0.5 }).mm).toBeCloseTo(85);
    expect(toSvg({ x: 0.1, y: 0.5 })).toEqual({ x: 0.1, y: -0.5 }); // SVG's y points down
    expect(point(1, 90).x).toBeCloseTo(1);
    expect(NUMBERS).toHaveLength(20);
    expect(wedgeIndex(20)).toBe(0);
    expect(wedgeIndex(25)).toBe(-1);
  });

  it('knows which area a scored dart hit, from what Autodarts scored', () => {
    expect(hitArea({ number: 20, bed: 'Triple' })).toEqual({ kind: 'sector', index: 0, r0: RINGS.tripleInner, r1: RINGS.tripleOuter });
    expect(hitArea({ number: 5, bed: 'SingleOuter' })).toMatchObject({ kind: 'sector', index: 19 });
    expect(hitArea({ number: 25, bed: 'Double' })).toEqual({ kind: 'bull', r: RINGS.bull });
    expect(hitArea({ number: 25, bed: 'Single' })).toEqual({ kind: 'ring', r0: RINGS.bull, r1: RINGS.outerBull });
    expect(hitArea({ number: 3, bed: 'Outside', isMiss: true })).toBeNull();
    expect(sectorPath(0, 0.5, 1)).toMatch(/^M-?[\d.]+ -[\d.]+A1 1 0 0 1 .*Z$/);
  });
});
