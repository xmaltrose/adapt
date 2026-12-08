// Reads the logged-in account's id + username from the profile the Autodarts page loads at start-up
// (GET /auth/v1/account/me). Only `id` and `username` are kept; everything else (email, names, …) is discarded.

import type { CdpSniffer } from './cdp-sniffer';
import { ACCOUNT_ME_URL_RE } from './constants';

/** Pure: extract {id, username} from a response body, or null. */
export function extractAccount(body: string | null): { id: string; username: string } | null {
  if (!body) return null;
  try {
    const j = JSON.parse(body) as { id?: unknown; username?: unknown };
    if (typeof j.id === 'string' && /^[0-9a-f-]{36}$/i.test(j.id)) {
      return { id: j.id.toLowerCase(), username: typeof j.username === 'string' ? j.username.slice(0, 80) : '' };
    }
  } catch {
    /* not JSON */
  }
  return null;
}

export function watchSessionAccount(sniffer: CdpSniffer, onAccount: (a: { id: string; username: string }) => void): void {
  const pending = new Set<string>();
  sniffer.on('cdp', (method, params, sessionId) => {
    if (sessionId) return;
    if (method === 'Network.requestWillBeSent') {
      const r = params.request as { url?: string; method?: string } | undefined;
      if (r?.method === 'GET' && ACCOUNT_ME_URL_RE.test(r.url ?? '')) pending.add(String(params.requestId));
    } else if (method === 'Network.loadingFinished' && pending.has(String(params.requestId))) {
      pending.delete(String(params.requestId));
      void sniffer.getResponseBody(String(params.requestId)).then((body) => {
        const a = extractAccount(body);
        if (a) onAccount(a);
      });
    }
  });
}
