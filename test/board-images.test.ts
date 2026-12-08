import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { BoardImages, ImageOwners, imageRequestPath, imageTopic, type BoardImage } from '../src/main/autodarts/board-images';
import type { CdpSniffer } from '../src/main/autodarts/cdp-sniffer';

const BOARD = '0b1e2c3d-4a5b-4c6d-8e7f-90a1b2c3d4e5';
const PATH = '/requests/00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]);

/** Stand-in for the sniffer: replays what was observed on 2026-12-05 (message, then the page's request). */
function fakeSniffer() {
  const s = new EventEmitter() as EventEmitter & { getResponseBodyBytes: (id: string) => Promise<Buffer | null>; bodyReads: number };
  s.bodyReads = 0;
  s.getResponseBodyBytes = async () => {
    s.bodyReads++;
    return JPEG;
  };
  const announce = (path = PATH, topic = `${BOARD}.live?cam=0&warp=true`) =>
    s.emit('frame', { dir: 'in', payload: { format: 'json', value: { channel: 'autodarts.boards.images', topic, data: { url: path, internalURL: 'http://10.0.0.1' + path, bytes: 63462 } } } });
  const load = (id: string, url = `https://boards.ws.autodarts.com${PATH}`, mime = 'image/jpeg') => {
    s.emit('cdp', 'Network.requestWillBeSent', { requestId: id, type: 'XHR', request: { url, method: 'GET' } }, '');
    s.emit('cdp', 'Network.responseReceived', { requestId: id, response: { status: 200, mimeType: mime } }, '');
    s.emit('cdp', 'Network.loadingFinished', { requestId: id, encodedDataLength: 63462 }, '');
  };
  return { s, announce, load, sniffer: s as unknown as CdpSniffer };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

describe('board camera images', () => {
  it('reads the board and camera from the images topic', () => {
    expect(imageTopic(`${BOARD}.live?cam=0&warp=true`)).toEqual({ boardId: BOARD, cam: 0, warped: true });
    expect(imageTopic(`${BOARD}.live?cam=2`)).toEqual({ boardId: BOARD, cam: 2, warped: false });
    expect(imageTopic(`${BOARD}.state`)).toBeNull();
  });

  it('only accepts image requests to the Autodarts image host', () => {
    expect(imageRequestPath(`https://boards.ws.autodarts.com${PATH}`)).toBe(PATH);
    expect(imageRequestPath(`http://boards.ws.autodarts.com${PATH}`)).toBeNull();
    expect(imageRequestPath(`https://evil.example${PATH}`)).toBeNull();
    expect(imageRequestPath('https://boards.ws.autodarts.com/other/x')).toBeNull();
  });

  it('keeps the image the page loaded after an announcement, when a mod wants it', async () => {
    const { announce, load, sniffer } = fakeSniffer();
    const got: BoardImage[] = [];
    const images = new BoardImages(sniffer, { wanted: () => true, onImage: (i) => got.push(i) });
    announce();
    load('r1');
    await flush();
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject({ boardId: BOARD, cam: 0, warped: true, mime: 'image/jpeg' });
    expect(images.get(got[0]!.id)?.data.equals(JPEG)).toBe(true);
  });

  it("doesn't read anything without a mod that wants images, or for requests that weren't announced", async () => {
    const { s, announce, load, sniffer } = fakeSniffer();
    const got: BoardImage[] = [];
    let wanted = false;
    new BoardImages(sniffer, { wanted: () => wanted, onImage: (i) => got.push(i) });
    announce();
    load('r1');
    wanted = true;
    load('r2'); // same path, no new announcement
    load('r3', 'https://boards.ws.autodarts.com/requests/unannounced');
    announce();
    load('r4', undefined, 'text/html'); // not an image
    await flush();
    expect(got).toHaveLength(0);
    expect(s.bodyReads).toBe(0);
  });

  it('keeps only the last few images, and only for a few minutes', async () => {
    const { announce, load, sniffer } = fakeSniffer();
    let now = 1_000_000;
    const got: BoardImage[] = [];
    const images = new BoardImages(sniffer, { wanted: () => true, onImage: (i) => got.push(i), now: () => now });
    for (let i = 0; i < 10; i++) {
      const path = `/requests/img-${i}`;
      announce(path);
      load(`r${i}`, `https://boards.ws.autodarts.com${path}`);
      await flush();
    }
    expect(got).toHaveLength(10);
    expect(images.get(got[0]!.id)).toBeNull(); // dropped: only the last 8 stay
    expect(images.get(got[9]!.id)).not.toBeNull();
    now += 6 * 60_000;
    expect(images.get(got[9]!.id)).toBeNull();
  });
});

describe('whose board an image shows', () => {
  const me = { player: 'me', isSelf: true };
  const them = { player: 'them', isSelf: false };

  it('uses the turn during the match and the board\'s player after it', () => {
    const o = new ImageOwners();
    expect(o.owner('A', 'm1', me)).toEqual(me);
    expect(o.owner('B', 'm1', them)).toEqual(them);
    expect(o.owner('B', 'm1', null)).toEqual(them); // match over, images still coming
    expect(o.owner('A', 'm1', null)).toEqual(me);
    expect(o.owner('C', 'm1', null)).toBeNull(); // never seen
  });

  it("doesn't guess for a board several players shared, and forgets the last match", () => {
    const o = new ImageOwners();
    o.owner('A', 'm1', me);
    o.owner('A', 'm1', them); // local match on one board
    expect(o.owner('A', 'm1', null)).toBeNull();
    expect(o.owner('A', 'm1', them)).toEqual(them); // the turn still tells
    o.owner('B', 'm1', them);
    expect(o.owner('B', 'm2', null)).toBeNull(); // a new match starts fresh
  });
});
