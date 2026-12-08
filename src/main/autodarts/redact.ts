// Redaction of credentials / tokens before anything is written to disk, shown in the UI, or copied.
// Deliberately aggressive: losing a harmless value is fine, leaking a token is not.

export const REDACTED = '[REDACTED]';

/** Keys whose primitive values are always redacted (objects under them are still walked). */
export const SENSITIVE_KEY_RE =
  /token|authori[sz]ation|password|passwd|pwd|secret|cookie|session|ticket|api[-_]?key|credential|bearer|signature|otp/i;

const JWT_RE = /eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g;
const BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const MAX_DEPTH = 64;

/** Redact token-looking substrings inside free text. */
export function redactString(value: string): string {
  return value.replace(JWT_RE, REDACTED).replace(BEARER_RE, `$1 ${REDACTED}`);
}

/** Deep-copy a JSON-like value with sensitive values replaced. Never mutates the input. */
export function redactValue(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) return '[MAX_DEPTH]';
  if (typeof value === 'string') return redactString(value);
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => redactValue(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_RE.test(key) && v !== null && typeof v !== 'object') {
      out[key] = REDACTED;
    } else {
      out[key] = redactValue(v, depth + 1);
    }
  }
  return out;
}

function redactParams(params: URLSearchParams): boolean {
  let changed = false;
  for (const key of [...new Set(params.keys())]) {
    const values = params.getAll(key);
    const sensitive = SENSITIVE_KEY_RE.test(key) || /^(code|state|nonce|id_token|access_token)$/i.test(key);
    const next = values.map((v) => (sensitive ? REDACTED : redactString(v)));
    if (next.some((v, i) => v !== values[i])) {
      params.delete(key);
      for (const v of next) params.append(key, v);
      changed = true;
    }
  }
  return changed;
}

/**
 * Redact credentials in a URL: userinfo, sensitive query params (incl. OAuth `code`/`state`),
 * and OAuth implicit-flow fragments. Invalid URLs fall back to string redaction.
 */
export function redactUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return redactString(raw);
  }
  if (url.username || url.password) {
    url.username = '';
    url.password = '';
  }
  redactParams(url.searchParams);
  if (url.hash.length > 1) {
    const fragment = new URLSearchParams(url.hash.slice(1));
    if ([...fragment.keys()].some((k) => SENSITIVE_KEY_RE.test(k) || /^(code|state|id_token|access_token)$/i.test(k))) {
      redactParams(fragment);
      url.hash = fragment.toString();
    }
  }
  return redactString(url.toString());
}
