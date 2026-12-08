// Autodarts links someone shared (a private lobby, a match, a tournament), for opening inside Adapt, which has no
// address bar. Pure: no Electron.
//
// Lobby links (verified 2026-12-05):
//   https://play.autodarts.com/lobby/<uuid>  the lobby page
//   https://play.autodarts.com/join/<uuid>   an invite: the page joins by itself (GET /gs/v0/lobbies/<id>, then
//                                            POST /gs/v0/lobbies/<id>/players {boardId, name, userId})
// Any page of the app host is accepted; play.autodarts.io links are rewritten to play.autodarts.com (it only
// redirects there).

import { APP_HOSTS, LEGACY_APP_HOSTS } from './constants';

const MAX_TEXT = 4000;
const HOSTS = [...APP_HOSTS, ...LEGACY_APP_HOSTS].map((h) => h.replace(/\./g, '\\.')).join('|');
/** A link inside any text, with or without https://, e.g. "join me: play.autodarts.com/lobby/…". */
const LINK_RE = new RegExp(`(?:https?://)?(?:${HOSTS})(?=[/?#]|$)[^\\s<>"'\`]*`, 'i');

/**
 * The first Autodarts app link in `text` (pasted by the user, copied in a chat, passed on the command line), as a
 * normalized https URL on the app host, or null.
 */
export function findAutodartsLink(text: string): string | null {
  if (typeof text !== 'string' || text.length === 0) return null;
  const m = LINK_RE.exec(text.slice(0, MAX_TEXT));
  if (!m) return null;
  // Chat punctuation around a link isn't part of it: "(play.autodarts.com/lobby/x)." → without ")."
  let raw = m[0].replace(/[).,;:!?\]}>]+$/, '');
  if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username || url.password || (url.port && url.port !== '443')) return null;
  url.protocol = 'https:';
  url.port = '';
  if (LEGACY_APP_HOSTS.includes(url.hostname.toLowerCase())) url.hostname = APP_HOSTS[0] as string;
  return url.toString();
}

/** A lobby or invite link (the only kinds Adapt offers on its own, when one is copied). */
export function isLobbyLink(url: string): boolean {
  try {
    return /^\/(?:lobby|join)\/[^/]+\/?$/i.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/** Short form for the menu and the offer: "play.autodarts.com/lobby/1a2b3c…". */
export function displayLink(url: string): string {
  try {
    const u = new URL(url);
    const p = u.pathname.replace(/([0-9a-f]{8})-[0-9a-f-]{27}/gi, '$1…');
    return `${u.hostname}${p}`;
  } catch {
    return url.slice(0, 80);
  }
}

/** Same page, ignoring a trailing slash, query and hash (so the lobby you're already in isn't offered). */
export function samePage(a: string, b: string): boolean {
  try {
    const [x, y] = [new URL(a), new URL(b)];
    return x.hostname === y.hostname && x.pathname.replace(/\/$/, '') === y.pathname.replace(/\/$/, '');
  } catch {
    return false;
  }
}
