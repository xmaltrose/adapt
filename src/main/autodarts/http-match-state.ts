// Picks up match states the Autodarts page loads over HTTP (e.g. opening a match that is already running), so the
// scoreboard and turn-based effects work immediately instead of waiting for the next dart.

import type { CdpSniffer } from './cdp-sniffer';
import { MATCH_HTTP_URL_RE } from './constants';
import type { EventParser } from './event-parser';

const MAX_BODY = 2 * 1024 * 1024;

export function watchHttpMatchStates(sniffer: CdpSniffer, parser: EventParser, onUsed?: (url: string) => void): void {
  const pending = new Map<string, string>();
  sniffer.on('cdp', (method, params, sessionId) => {
    if (sessionId) return;
    if (method === 'Network.requestWillBeSent') {
      const r = params.request as { url?: string; method?: string } | undefined;
      if (r?.method === 'GET' && MATCH_HTTP_URL_RE.test(r.url ?? '')) pending.set(String(params.requestId), r.url ?? '');
    } else if (method === 'Network.loadingFinished') {
      const id = String(params.requestId);
      const url = pending.get(id);
      if (url === undefined) return;
      pending.delete(id);
      void sniffer.getResponseBody(id).then((body) => {
        if (!body || body.length > MAX_BODY) return;
        let json: unknown;
        try {
          json = JSON.parse(body);
        } catch {
          return;
        }
        if (parser.ingestHttpMatchState(json, Date.now())) onUsed?.(url);
      });
    } else if (method === 'Network.loadingFailed') {
      pending.delete(String(params.requestId));
    }
  });
}
