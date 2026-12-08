// Dev tool (`--inspect-api`): loads Autodarts with the normal profile (hidden), and prints which Autodarts HTTP API
// calls the page makes and the *field names* of their JSON responses — never values. Used to find where data
// (e.g. the logged-in user's profile) comes from. Exits after ~25 s.

import type { AppController } from './app-controller';
import { hostOf, isAutodartsHost } from './autodarts/constants';
import type { Logger } from './logger';

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/** Structure without values. `--inspect-types` adds each field's type and goes one level deeper. */
/** Field names (and with `types`, types) of a JSON value, `max` levels deep. Never values. */
function shape(v: unknown, depth = 0, types = false, max = types ? 2 : 1): string {
  if (Array.isArray(v)) return `[${v.length}]${v.length && depth < max ? ` of ${shape(v[0], depth + 1, types, max)}` : ''}`;
  if (v && typeof v === 'object') {
    const entries = Object.entries(v as object);
    if (depth >= max) return `{${entries.length} keys}`;
    const list = entries.slice(0, 25).map(([k, x]) => (types ? `${k}: ${shape(x, depth + 1, types, max)}` : k));
    return `{${list.join(', ')}${entries.length > 25 ? ', …' : ''}}`;
  }
  return v === null ? 'null' : typeof v;
}

export async function runApiInspection(c: AppController, log: Logger, seconds = 25, types = false, depth?: number): Promise<void> {
  const reqs = new Map<string, { method: string; url: string; sent: string; status?: number }>();
  let accountId: string | null = null;
  const topicIds = new Map<string, string>(); // channel -> id in its topic
  const lines: string[] = [];
  c.sniffer.on('cdp', (method, params, sessionId) => {
    if (sessionId) return;
    if (method === 'Network.requestWillBeSent') {
      const r = params.request as { url?: string; method?: string; postData?: string } | undefined;
      const url = r?.url ?? '';
      const host = hostOf(url);
      if (!isAutodartsHost(host) || host === 'play.autodarts.com' || params.type === 'Script' || params.type === 'Stylesheet' || params.type === 'Image') return;
      let sent = '';
      if (r?.postData) {
        try {
          sent = ` sends ${shape(JSON.parse(r.postData) as unknown, 0, types, depth ?? (types ? 2 : 1))}`;
        } catch {
          sent = ` sends non-JSON (${r.postData.length} chars)`;
        }
      }
      reqs.set(String(params.requestId), { method: r?.method ?? 'GET', url, sent });
    } else if (method === 'Network.responseReceived') {
      const req = reqs.get(String(params.requestId));
      const status = (params.response as { status?: unknown } | undefined)?.status;
      if (req && typeof status === 'number') req.status = status;
    } else if (method === 'Network.loadingFinished') {
      const req = reqs.get(String(params.requestId));
      if (!req) return;
      void c.sniffer.getResponseBody(String(params.requestId)).then((body) => {
        let desc = 'no body';
        if (body) {
          try {
            const json = JSON.parse(body) as { id?: unknown; error?: unknown; message?: unknown };
            desc = shape(json, 0, types, depth ?? (types ? 2 : 1));
            // A failed call's own message says why (it carries no personal data); ids are hidden like everywhere.
            if ((req.status ?? 0) >= 400) {
              const err = typeof json.error === 'object' && json.error !== null ? (json.error as { code?: unknown; message?: unknown }) : null;
              const why = [json.error, json.message, err?.code, err?.message].filter((x): x is string => typeof x === 'string').join(' — ').replace(UUID_RE, ':id').slice(0, 200);
              desc = `HTTP ${String(req.status)}${why ? ` "${why}"` : ''}  ${desc}`;
            }
            if (req.url.includes('/auth/v1/account/me') && typeof json.id === 'string') accountId = json.id;
          } catch {
            desc = `non-JSON (${body.length} chars)`;
          }
        }
        const u = new URL(req.url);
        const query = [...new Set(u.searchParams.keys())].join(',');
        lines.push(`${req.method.padEnd(6)} ${u.host}${u.pathname.replace(UUID_RE, ':id')}${query ? `?${query}` : ''}${req.sent}  →  ${desc}`);
      });
    }
  });
  const wsTopics = new Set<string>();
  c.sniffer.on('frame', (f) => {
    const p = f.payload.value as { channel?: string; topic?: string; type?: string } | undefined;
    const m = p?.topic ? /^([0-9a-f-]{36})/i.exec(String(p.topic)) : null;
    if (p?.channel && m?.[1] && f.dir === 'out') topicIds.set(p.channel, m[1]);
    if (p?.channel) wsTopics.add(`${f.dir} ${p.type ?? 'data'} ${p.channel} ${String(p.topic ?? '').replace(UUID_RE, ':id')}`);
  });
  log.info(`inspecting Autodarts API calls for ${seconds} s (or until you close the window)…`);
  await new Promise<void>((r) => {
    setTimeout(r, seconds * 1000);
    c.window.win.once('closed', () => r());
  });
  const same = [...topicIds].map(([ch, id]) => `${ch}: ${accountId === null ? 'no account id' : id === accountId ? 'SAME as account id' : 'different'}`);
  process.stdout.write(`\nTOPIC ID vs ACCOUNT ID:\n${same.join('\n')}\n`);
  process.stdout.write(`\nAPI CALLS (field names only):\n${[...new Set(lines)].join('\n')}\n\nWEBSOCKET:\n${[...wsTopics].join('\n')}\n`);
}
