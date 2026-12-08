// Pure navigation / popup rules for the Autodarts view. Electron wiring lives in navigation-policy.ts.

import type { NavAction } from '../shared/ipc';
import { redactUrl } from './autodarts/redact';
import {
  isAppHost,
  isAutodartsHost,
  isExternalAutodartsHost,
  isLegacyAppHost,
  isLoginProviderUrl,
} from './autodarts/constants';

export interface NavDecision {
  action: NavAction;
  reason: string;
}

function parse(raw: string): URL | null {
  try {
    return new URL(raw);
  } catch {
    return null;
  }
}

/** Classify an in-app place that belongs inside the wrapper (app, login, IdP). Null = not in-app. */
function inAppReason(url: URL): string | null {
  const host = url.hostname.toLowerCase();
  if (isAppHost(host)) return 'autodarts app';
  if (isLegacyAppHost(host)) return 'legacy autodarts host (redirects)';
  if (isExternalAutodartsHost(host)) return null;
  if (isAutodartsHost(host)) return 'autodarts domain (login/account)';
  if (isLoginProviderUrl(url)) return 'login provider';
  return null;
}

/**
 * Top-level navigation inside a view.
 * - main view: only Autodarts + login providers; everything else goes to the system browser.
 * - popup (login windows): any https page is allowed so multi-hop login flows work.
 */
export function classifyNavigation(raw: string, where: 'main' | 'popup'): NavDecision {
  const url = parse(raw);
  if (!url) return { action: 'deny', reason: 'invalid url' };
  if (raw === 'about:blank') {
    return where === 'popup' ? { action: 'allow', reason: 'blank popup' } : { action: 'deny', reason: 'about:blank in main view' };
  }
  if (url.protocol === 'mailto:') return { action: 'external', reason: 'mail link' };
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { action: 'deny', reason: `scheme ${url.protocol}` };
  const reason = inAppReason(url);
  if (reason) return { action: 'allow', reason };
  if (where === 'popup' && url.protocol === 'https:') return { action: 'allow', reason: 'popup login flow' };
  return { action: 'external', reason: 'external site' };
}

/** `window.open` / `target=_blank` from an in-app page. */
export function classifyWindowOpen(raw: string): NavDecision {
  if (raw === 'about:blank' || raw === '') return { action: 'allow', reason: 'blank popup' };
  const url = parse(raw);
  if (!url) return { action: 'deny', reason: 'invalid url' };
  if (url.protocol === 'mailto:') return { action: 'external', reason: 'mail link' };
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return { action: 'deny', reason: `scheme ${url.protocol}` };
  const reason = inAppReason(url);
  if (reason) return { action: 'allow', reason };
  return { action: 'external', reason: 'external site' };
}

/**
 * URL as written to the navigation log: full (redacted) for Autodarts hosts; origin + path only for everything
 * else, because third-party login URLs carry transaction tokens, emails and session ids in their query.
 */
export function urlForLog(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return redactUrl(raw);
  }
  if (isAutodartsHost(url.hostname.toLowerCase())) return redactUrl(raw);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return `${url.protocol}…`;
  return `${url.origin}${url.pathname}${url.search || url.hash ? '?…' : ''}`;
}
