// /adapt/board.js — a virtual dartboard for mod pages and displays: window.AdaptBoard.
//
//   const board = AdaptBoard.create(document.getElementById('board'));
//   board.follow(adapt);          // displays: shows the darts of the current turn, live
//   board.show([throw1, throw2]); // or set the darts yourself (throw events, or { coords, number, bed })
//   board.clear();
//
// It draws what it is given and keeps nothing: no history, no heatmaps (that would be building statistics, see
// GUIDELINES.md). Darts are plain markers; it offers no dart designs (Custom darts is an Autodarts Plus feature).
// Colours and size come from CSS variables, see STYLE below.

import { hasPosition, hitArea, NUMBERS, point, RINGS, sectorPath, toSvg, wedgeIndex, polar, BOARD_MM, type Coords } from './board-geometry';

const SVG = 'http://www.w3.org/2000/svg';
/** Shown area: the board plus the number ring and darts just outside it (1.0 = outer edge of the double ring). */
const VIEW = 1.34;
const NUMBER_RING = 1.17;

const STYLE = `
.adapt-board { display: block; width: 100%; height: 100%; }
.adapt-board .ab-surround { fill: var(--adapt-board-surround, #111317); }
.adapt-board .ab-dark { fill: var(--adapt-board-dark, #1d1f22); }
.adapt-board .ab-light { fill: var(--adapt-board-light, #e8dcc0); }
.adapt-board .ab-red { fill: var(--adapt-board-red, #d0312d); }
.adapt-board .ab-green { fill: var(--adapt-board-green, #1f8a4c); }
.adapt-board .ab-wire { fill: none; stroke: var(--adapt-board-wire, #9aa3ad); stroke-width: 0.004; stroke-opacity: 0.55; }
.adapt-board .ab-number { fill: var(--adapt-board-number, #f2f4f7); font: 700 0.11px system-ui, sans-serif; text-anchor: middle; dominant-baseline: central; }
.adapt-board .ab-hit { fill: var(--adapt-board-highlight, #00c2a8); fill-opacity: 0.55; }
.adapt-board .ab-dart { fill: var(--adapt-board-marker, #00c2a8); stroke: var(--adapt-board-marker-outline, #ffffff); stroke-width: 0.012; }
.adapt-board .ab-dart-old { fill-opacity: 0.6; }
.adapt-board .ab-label { fill: var(--adapt-board-marker-text, #ffffff); font: 700 0.06px system-ui, sans-serif; text-anchor: middle; dominant-baseline: central; pointer-events: none; }
`;

export interface DartLike {
  coords?: Coords | null;
  number?: number;
  bed?: string;
  isMiss?: boolean;
  dartNumber?: number;
}

export interface BoardOptions {
  /** Numbers around the board (default true). */
  numbers?: boolean;
  /** Highlight the bed each dart scored in (default true). */
  highlight?: boolean;
  /** Dart number (1–3) inside each marker (default true). */
  labels?: boolean;
  /** Marker radius in board units (default 0.05 ≈ 8.5 mm). Use more on a small board, e.g. 0.08 below 200 px. */
  markerSize?: number;
}

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, parent?: Element): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  parent?.appendChild(e);
  return e;
}

function drawBoard(svg: SVGSVGElement, opts: Required<BoardOptions>): void {
  el('style', {}, svg).textContent = STYLE;
  el('circle', { class: 'ab-surround', cx: 0, cy: 0, r: VIEW }, svg);
  const g = el('g', {}, svg);
  for (let i = 0; i < 20; i++) {
    const even = i % 2 === 0; // the 20 is dark with red rings
    el('path', { class: even ? 'ab-dark' : 'ab-light', d: sectorPath(i, RINGS.outerBull, RINGS.doubleOuter) }, g);
    el('path', { class: even ? 'ab-red' : 'ab-green', d: sectorPath(i, RINGS.tripleInner, RINGS.tripleOuter) }, g);
    el('path', { class: even ? 'ab-red' : 'ab-green', d: sectorPath(i, RINGS.doubleInner, RINGS.doubleOuter) }, g);
  }
  el('circle', { class: 'ab-green', cx: 0, cy: 0, r: RINGS.outerBull }, g);
  el('circle', { class: 'ab-red', cx: 0, cy: 0, r: RINGS.bull }, g);
  const wires = el('g', { class: 'ab-wire' }, svg);
  for (const r of [RINGS.bull, RINGS.outerBull, RINGS.tripleInner, RINGS.tripleOuter, RINGS.doubleInner, RINGS.doubleOuter]) el('circle', { cx: 0, cy: 0, r }, wires);
  for (let i = 0; i < 20; i++) {
    const a = point(RINGS.outerBull, i * 18 - 9);
    const b = point(RINGS.doubleOuter, i * 18 - 9);
    el('line', { x1: a.x, y1: a.y, x2: b.x, y2: b.y }, wires);
  }
  if (opts.numbers) {
    NUMBERS.forEach((n, i) => {
      const p = point(NUMBER_RING, i * 18);
      el('text', { class: 'ab-number', x: p.x, y: p.y }, svg).textContent = String(n);
    });
  }
}

function create(container: Element, options: BoardOptions = {}) {
  const opts: Required<BoardOptions> = { numbers: true, highlight: true, labels: true, markerSize: 0.05, ...options };
  const svg = el('svg', { class: 'adapt-board', viewBox: `${-VIEW} ${-VIEW} ${VIEW * 2} ${VIEW * 2}`, role: 'img', 'aria-label': 'Dartboard' });
  drawBoard(svg, opts);
  const hits = el('g', {}, svg);
  const darts = el('g', {}, svg);
  container.appendChild(svg);
  let shown: DartLike[] = [];

  const render = () => {
    hits.replaceChildren();
    darts.replaceChildren();
    shown.forEach((d, i) => {
      if (opts.highlight) {
        const area = hitArea(d);
        if (area?.kind === 'sector') el('path', { class: 'ab-hit', d: sectorPath(area.index, area.r0, area.r1) }, hits);
        else if (area?.kind === 'ring') el('path', { class: 'ab-hit', d: `M${area.r1} 0A${area.r1} ${area.r1} 0 1 0 ${-area.r1} 0A${area.r1} ${area.r1} 0 1 0 ${area.r1} 0ZM${area.r0} 0A${area.r0} ${area.r0} 0 1 1 ${-area.r0} 0A${area.r0} ${area.r0} 0 1 1 ${area.r0} 0Z`, 'fill-rule': 'evenodd' }, hits);
        else if (area?.kind === 'bull') el('circle', { class: 'ab-hit', cx: 0, cy: 0, r: area.r }, hits);
      }
      if (!hasPosition(d.coords)) return;
      const p = toSvg(d.coords);
      const last = i === shown.length - 1;
      el('circle', { class: `ab-dart${last ? '' : ' ab-dart-old'}`, cx: p.x, cy: p.y, r: opts.markerSize }, darts);
      if (opts.labels) el('text', { class: 'ab-label', x: p.x, y: p.y }, darts).textContent = String(d.dartNumber ?? i + 1);
    });
  };

  const board = {
    /** The <svg> element. */
    element: svg,
    /** Show these darts (replaces what is shown). The last one is drawn on top and brighter. */
    show(list: DartLike[]) {
      shown = Array.isArray(list) ? list.slice(-12) : [];
      render();
      return board;
    },
    /** Add one dart to what is shown. */
    add(d: DartLike) {
      return board.show([...shown, d]);
    },
    clear() {
      return board.show([]);
    },
    /**
     * Displays: follow the live game through the display client (`adapt` from /adapt/client.js). Shows the darts of the
     * current turn, and clears when the next turn starts (on turn_start, or on its first dart: the first turn of a
     * match has no turn_start). Returns a function that stops following.
     */
    follow(client: { on: (name: string, fn: (data: unknown) => void) => () => void }) {
      const offs = [
        client.on('turn_start', () => board.clear()),
        client.on('throw', (t) => {
          const d = t as DartLike;
          if (d.dartNumber === 1) board.show([d]);
          else board.add(d);
        }),
      ];
      return () => offs.forEach((off) => off());
    },
    /** Remove the board from the page. */
    destroy() {
      svg.remove();
    },
  };
  return board;
}

const api = {
  create,
  /** Geometry helpers, e.g. AdaptBoard.polar({ x, y }) → { r, mm, angle, number }. */
  hasPosition,
  polar,
  wedgeIndex,
  NUMBERS,
  RINGS,
  BOARD_MM,
};

(window as unknown as { AdaptBoard: typeof api }).AdaptBoard = api;
