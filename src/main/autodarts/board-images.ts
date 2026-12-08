// Board camera images, as Autodarts shows them during a match (verified 2026-12-05):
//   1. autodarts.boards.images, topic "<boardId>.live?cam=0&warp=true":
//      data { url: "/requests/<id>", internalURL: <Autodarts-internal address>, bytes }
//   2. the page loads GET https://boards.ws.autodarts.com/requests/<id> → image/jpeg (≈60–90 KB), shown on the board
// Adapt reads that response from the page's own traffic (Network.getResponseBody), like everything else it watches:
// it never requests anything itself. Images stay in memory only (the last few) and are only read while a running
// mod has the "camera" permission.

import { randomUUID } from 'node:crypto';
import type { CdpSniffer, RawFrame } from './cdp-sniffer';

export const IMAGE_HOST = 'boards.ws.autodarts.com';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const TOPIC_RE = new RegExp(`^(${UUID})\\.live(?:\\?(.*))?$`, 'i');
const PATH_RE = /^\/requests\/[A-Za-z0-9._-]{1,200}$/;
const MAX_IMAGES = 8;
const MAX_BYTES = 3 * 1024 * 1024;
const MAX_AGE_MS = 5 * 60_000;
const IMAGE_MIME = /^image\/(jpeg|png|webp)$/;

export interface ImageSource {
  boardId: string;
  cam: number;
  warped: boolean;
}

/** Board and camera of an images topic, e.g. "<boardId>.live?cam=0&warp=true", or null. */
export function imageTopic(topic: string): ImageSource | null {
  const m = TOPIC_RE.exec(topic);
  if (!m) return null;
  const q = new URLSearchParams(m[2] ?? '');
  const cam = Number(q.get('cam') ?? '0');
  return { boardId: (m[1] as string).toLowerCase(), cam: Number.isInteger(cam) && cam >= 0 && cam < 16 ? cam : 0, warped: q.get('warp') === 'true' };
}

/** The "/requests/<id>" path of an image the page loads, or null for anything else. */
export function imageRequestPath(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === IMAGE_HOST && PATH_RE.test(u.pathname) ? u.pathname : null;
  } catch {
    return null;
  }
}

export interface BoardImage extends ImageSource {
  id: string;
  mime: string;
  data: Buffer;
  t: number;
}

export class BoardImages {
  /** Announced images (request path → source), waiting for the page to load them. */
  private readonly announced = new Map<string, ImageSource>();
  private readonly requests = new Map<string, { path: string; mime: string | null }>();
  private readonly images: BoardImage[] = [];

  constructor(
    sniffer: CdpSniffer,
    private readonly d: { wanted: () => boolean; onImage: (img: BoardImage) => void; now?: () => number },
  ) {
    sniffer.on('frame', (f) => this.onFrame(f));
    sniffer.on('cdp', (method, params, sessionId) => {
      if (sessionId) return;
      const id = String(params.requestId);
      if (method === 'Network.requestWillBeSent') {
        const path = imageRequestPath(String((params.request as { url?: unknown } | undefined)?.url ?? ''));
        if (path && this.announced.has(path)) this.requests.set(id, { path, mime: null });
      } else if (method === 'Network.responseReceived') {
        const r = this.requests.get(id);
        if (r) r.mime = String((params.response as { mimeType?: unknown } | undefined)?.mimeType ?? '');
      } else if (method === 'Network.loadingFinished') {
        const r = this.requests.get(id);
        if (!r) return;
        this.requests.delete(id);
        const source = this.announced.get(r.path);
        this.announced.delete(r.path);
        if (!source || !r.mime || !IMAGE_MIME.test(r.mime) || !this.d.wanted()) return;
        void sniffer.getResponseBodyBytes(id).then((data) => {
          if (data && data.length > 0 && data.length <= MAX_BYTES) this.add({ ...source, mime: r.mime as string, data });
        });
      } else if (method === 'Network.loadingFailed') {
        this.requests.delete(id);
      }
    });
  }

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  private onFrame(f: RawFrame): void {
    if (f.dir !== 'in' || f.payload.format !== 'json') return;
    const p = f.payload.value as { channel?: unknown; topic?: unknown; data?: { url?: unknown } } | null;
    if (!p || p.channel !== 'autodarts.boards.images' || typeof p.topic !== 'string') return;
    const source = imageTopic(p.topic);
    const url = p.data?.url;
    if (!source || typeof url !== 'string' || !PATH_RE.test(url)) return;
    this.announced.set(url, source);
    while (this.announced.size > 32) this.announced.delete(this.announced.keys().next().value as string);
  }

  private add(img: Omit<BoardImage, 'id' | 't'>): void {
    const full: BoardImage = { ...img, id: randomUUID(), t: this.now() };
    this.images.push(full);
    if (this.images.length > MAX_IMAGES) this.images.splice(0, this.images.length - MAX_IMAGES);
    this.d.onImage(full);
  }

  /** One of the last few images, while it is fresh enough. */
  get(id: string): BoardImage | null {
    const img = this.images.find((x) => x.id === id);
    return img && this.now() - img.t <= MAX_AGE_MS ? img : null;
  }

  clear(): void {
    this.images.length = 0;
    this.announced.clear();
  }
}

export interface ImageOwner {
  player: string;
  isSelf?: boolean;
}

/**
 * Whose board an image shows. During a match: the player whose turn it is. After it (Autodarts keeps sending images
 * for a while): the player that board had during the match, unless several players shared it (a local match on one
 * board), where only the turn tells.
 */
export class ImageOwners {
  private matchId: string | null = null;
  private readonly boards = new Map<string, ImageOwner | null>();

  owner(boardId: string, matchId: string | null, current: ImageOwner | null): ImageOwner | null {
    if (matchId !== null && matchId !== this.matchId) {
      this.matchId = matchId;
      this.boards.clear();
    }
    if (!current) return this.boards.get(boardId) ?? null;
    const known = this.boards.get(boardId);
    this.boards.set(boardId, known === undefined || known?.player === current.player ? current : null);
    return current;
  }
}
