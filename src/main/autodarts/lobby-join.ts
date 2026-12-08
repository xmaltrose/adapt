// Invite links (play.autodarts.com/join/<id>) join by themselves: the page loads GET api.autodarts.com/gs/v0/lobbies/<id>,
// then sends POST …/lobbies/<id>/players. When either fails, the page stays empty (verified 2026-12-05: 404 "lobby not
// found" for the lobby, 400 "lobby is already full" for the join). Adapt notices the failure (read-only, like all its
// network watching), says why and shows the lobby page instead.

import type { CdpSniffer } from './cdp-sniffer';

const LOBBY_API_RE = /^https:\/\/api\.autodarts\.com\/gs\/v\d+\/lobbies\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/players)?(?:\?[^#]*)?$/i;
const JOIN_PAGE_RE = /^\/join\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;

export interface JoinFailure {
  lobbyId: string;
  /** HTTP status, or null when the request didn't get through at all. */
  status: number | null;
  /** Autodarts' own message, e.g. "Lobby is already full". */
  reason: string | null;
}

/** The lobby id of an invite page's request (loading the lobby, or joining it), or null. */
export function joinRequestLobby(method: string, url: string): string | null {
  const m = LOBBY_API_RE.exec(url);
  if (!m) return null;
  const ok = m[2] ? method === 'POST' : method === 'GET';
  return ok ? (m[1]?.toLowerCase() ?? null) : null;
}

/** The lobby id when `pageUrl` is an invite page (/join/<id>), or null. */
export function joinPageLobby(pageUrl: string): string | null {
  try {
    return JOIN_PAGE_RE.exec(new URL(pageUrl).pathname)?.[1]?.toLowerCase() ?? null;
  } catch {
    return null;
  }
}

/**
 * Autodarts' reason from an error body: `{ error: { code, message } }` (verified) or `{ error, message }` strings.
 * Plain text only, ids removed, first letter capitalized, at most 160 characters.
 */
export function joinFailureReason(body: string | null): string | null {
  if (!body) return null;
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return null;
  }
  if (typeof json !== 'object' || json === null) return null;
  const o = json as { error?: unknown; message?: unknown };
  const err = typeof o.error === 'object' && o.error !== null ? (o.error as { message?: unknown }) : null;
  const raw = [err?.message, o.message, typeof o.error === 'string' ? o.error : undefined].find((x): x is string => typeof x === 'string' && x.trim().length > 0);
  if (!raw) return null;
  const clean = raw
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '')
    .replace(/[\u0000-\u001f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
  return clean ? clean[0]!.toUpperCase() + clean.slice(1) : null;
}

/** Calls `onFailed` whenever loading or joining a lobby fails. */
export function watchLobbyJoins(sniffer: CdpSniffer, onFailed: (f: JoinFailure) => void): void {
  const pending = new Map<string, { lobbyId: string; status: number | null }>();
  sniffer.on('cdp', (method, params, sessionId) => {
    if (sessionId) return;
    const id = String(params.requestId);
    if (method === 'Network.requestWillBeSent') {
      const r = params.request as { url?: string; method?: string } | undefined;
      const lobbyId = joinRequestLobby(r?.method ?? '', r?.url ?? '');
      if (lobbyId) pending.set(id, { lobbyId, status: null });
    } else if (method === 'Network.responseReceived') {
      const p = pending.get(id);
      const status = (params.response as { status?: unknown } | undefined)?.status;
      if (p && typeof status === 'number') p.status = status;
    } else if (method === 'Network.loadingFinished') {
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      if (p.status !== null && p.status < 400) return;
      void sniffer.getResponseBody(id).then((body) => onFailed({ lobbyId: p.lobbyId, status: p.status, reason: joinFailureReason(body) }));
    } else if (method === 'Network.loadingFailed') {
      const p = pending.get(id);
      if (!p) return;
      pending.delete(id);
      // A preflight or a cancelled request isn't a refusal; only report what got no answer for another reason.
      if (params.canceled === true) return;
      onFailed({ lobbyId: p.lobbyId, status: null, reason: null });
    }
  });
}
