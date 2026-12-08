// ALL Autodarts-specific knowledge (hostnames, URL patterns) lives here and in event-parser.ts.
// If Autodarts changes something upstream, this is the place to patch it.
//
// Entries marked UNVERIFIED are educated guesses that Phase 1 testing must confirm or correct
// (see project_adapt.md §9 Open Questions).

/** The page the wrapper loads. Verified 2026-12-04. */
export const AUTODARTS_START_URL = 'https://play.autodarts.com/';

/** Hosts that serve the Autodarts web app itself. Verified 2026-12-04. */
export const APP_HOSTS: readonly string[] = ['play.autodarts.com'];

/** Deprecated hosts that only redirect to APP_HOSTS (play.autodarts.io → 301 → play.autodarts.com). Verified 2026-12-04. */
export const LEGACY_APP_HOSTS: readonly string[] = ['play.autodarts.io'];

/** Registrable domains owned by Autodarts. Sub-domains not listed elsewhere (e.g. the login host) are allowed in-app. */
export const AUTODARTS_DOMAINS: readonly string[] = ['autodarts.com', 'autodarts.io'];

/**
 * Autodarts hosts that are regular websites (shop, docs, marketing), opened in the system browser
 * rather than inside the wrapper. UNVERIFIED list — extend as discovered in the navigation log.
 */
export const EXTERNAL_AUTODARTS_HOSTS: readonly string[] = [
  'autodarts.com',
  'www.autodarts.com',
  'autodarts.io',
  'www.autodarts.io',
  'shop.autodarts.com',
  'shop.autodarts.io',
  'docs.autodarts.com',
  'docs.autodarts.io',
  'help.autodarts.com',
  'help.autodarts.io',
];

/**
 * Third-party identity providers that may be part of the login flow. UNVERIFIED: the Step 1 navigation
 * log shows which ones the Autodarts login page actually uses; remove the rest.
 * `paths` restricts in-app navigation to login-related paths on hosts that also serve normal content.
 */
export const LOGIN_PROVIDERS: readonly { host: string; paths?: readonly RegExp[] }[] = [
  // Google: verified 2026-12-04. Flow: api.autodarts.com/auth/v1/providers/google/authorize → accounts.google.com
  // → (cookie sync) accounts.youtube.com/accounts/SetSID → api.autodarts.com/.../callback → play.autodarts.com/auth/google/callback
  { host: 'accounts.google.com' },
  { host: 'accounts.youtube.com', paths: [/^\/accounts\//] },
  // The rest are UNVERIFIED guesses — Autodarts may not offer them at all.
  { host: 'appleid.apple.com' },
  { host: 'login.microsoftonline.com' },
  { host: 'login.live.com' },
  { host: 'discord.com', paths: [/^\/(api\/)?oauth2(\/|$)/, /^\/login(\/|$)/] },
  { host: 'github.com', paths: [/^\/login(\/|$)/, /^\/sessions(\/|$)/] },
  { host: 'www.facebook.com', paths: [/^\/(v[\d.]+\/)?dialog\/oauth(\/|$)/, /^\/login(\/|\.php|$)/] },
];

/** Entry bundle in the HTML: `<script type="module" src="/assets/index-<hash>.js">`. Verified 2026-12-04. */
export const ENTRY_JS_PATH_RE = /^(?:https:\/\/play\.autodarts\.com)?\/?assets\/index-([A-Za-z0-9_-]+)\.js(?:\?.*)?$/;
/** Entry stylesheet: `<link rel="stylesheet" href="/assets/index-<hash>.css">`. Verified 2026-12-04. */
export const ENTRY_CSS_PATH_RE = /^(?:https:\/\/play\.autodarts\.com)?\/?assets\/index-([A-Za-z0-9_-]+)\.css(?:\?.*)?$/;
/** Absolute URL of the entry bundle, used by the webRequest fallback. */
export const ENTRY_JS_URL_RE = /^https:\/\/play\.autodarts\.com\/assets\/index-([A-Za-z0-9_-]+)\.js(?:\?.*)?$/;
/** webRequest URL filter for the fallback detector. */
export const ASSET_URL_FILTER = 'https://play.autodarts.com/assets/*';

export function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function matchesDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

export function isAppHost(host: string | null): boolean {
  return host !== null && APP_HOSTS.includes(host);
}

export function isLegacyAppHost(host: string | null): boolean {
  return host !== null && LEGACY_APP_HOSTS.includes(host);
}

export function isAutodartsHost(host: string | null): boolean {
  return host !== null && AUTODARTS_DOMAINS.some((d) => matchesDomain(host, d));
}

export function isExternalAutodartsHost(host: string | null): boolean {
  return host !== null && EXTERNAL_AUTODARTS_HOSTS.includes(host);
}

export function isLoginProviderUrl(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  const provider = LOGIN_PROVIDERS.find((p) => p.host === host);
  if (!provider) return false;
  if (!provider.paths) return true;
  return provider.paths.some((re) => re.test(url.pathname));
}

/**
 * Channels the page subscribes to with the logged-in user's own account id as topic ("<userId>" or
 * "<userId>.events"). Verified 2026-12-04: users, notifications, matchmaking, permissions all equal the
 * id from /auth/v1/account/me (autodarts.friends does NOT — those are friends' ids).
 */
export const SELF_TOPIC_CHANNELS: readonly string[] = ['autodarts.notifications', 'autodarts.permissions', 'autodarts.users'];

/**
 * HTTP responses that may carry a full match state (the page loads it when a match page opens).
 * UNVERIFIED exact endpoint — matched loosely here; the response body's shape is checked by the parser.
 */
export const MATCH_HTTP_URL_RE = /^https:\/\/api\.autodarts\.com\/[a-z]{2}\/v\d+\/matches\/[0-9a-f-]{36}(?:\/[a-z-]+)?(?:\?.*)?$/i;

/**
 * The logged-in user's own statistics, loaded by the Statistics page (play.autodarts.com/statistics) per game mode:
 * `GET /us/v0/profile/stats/x01?limit=…` → { numLegs, numLegsWon, numLegsLast, totalLegs, legsWon, soloGame,
 * average, averageLast, best, bestLast } where the last four are objects of numbers (average, first9Average,
 * checkoutPercent, total180, …). Group 1 is the game mode.
 * Verified 2026-12-05 for x01, cricket, countup, random-checkout, killer and bobs27 (same top level; the objects hold
 * each mode's own figures, e.g. cricket: mpr, first9MPR, mark5…mark9, whiteHorse).
 */
export const PROFILE_STATS_URL_RE = /^https:\/\/api\.autodarts\.com\/us\/v\d+\/profile\/stats\/([a-z0-9-]{1,32})(?:\?[^#]*)?$/i;

/**
 * Advanced Statistics (Autodarts Plus), loaded on the X01 Statistics page for the chosen timeframe:
 * `GET /us/v0/profile/stats/x01/advanced?start=…&end=…&interval=…` → { numDarts, numGames, numLegsPlayed, numLegsWon,
 * fun, performance, performanceBest, highVisits, doublePerformance, gameCounts, bestGames[], bestCheckouts[],
 * graphs[], dartsPerLeg[], checkouts{…[]} }. Verified 2026-12-05 (x01, Plus account). Group 1 is the game mode.
 */
export const ADVANCED_STATS_URL_RE = /^https:\/\/api\.autodarts\.com\/us\/v\d+\/profile\/stats\/([a-z0-9-]{1,32})\/advanced(?:\?[^#]*)?$/i;

/**
 * The account's feature flags, loaded at page start: { "autodarts-play": { "feature-advanced-statistics": boolean,
 * "plus-member": boolean, … }, … }. Verified 2026-12-05. Adapt reads only "feature-advanced-statistics".
 */
export const PERMISSIONS_URL_RE = /^https:\/\/api\.autodarts\.com\/auth\/v\d+\/permissions(?:\?[^#]*)?$/;

/** Origin of the Autodarts API. The stats refresh only ever sends the page's sign-in to this origin. */
export const AUTODARTS_API_ORIGIN = 'https://api.autodarts.com';

/** The page loads the logged-in account from here at start-up ({id, username, email, …}). Verified 2026-12-04. */
export const ACCOUNT_ME_URL_RE = /^https:\/\/api\.autodarts\.com\/auth\/v1\/account\/me(?:\?.*)?$/;

/**
 * WebSockets whose frames are captured. Verified 2026-12-04: the app uses a single socket
 * `wss://play.ws.autodarts.com/ms/v0/subscribe?code=<one-time code>`; any Autodarts domain is accepted for robustness.
 */
export function isCapturedSocketUrl(url: string): boolean {
  try {
    const u = new URL(url);
    if (u.protocol !== 'wss:' && u.protocol !== 'ws:') return false;
    return isAutodartsHost(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}
