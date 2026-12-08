// Client library for mod pages, served at /adapt/page.js.
// Usage:  <script src="/adapt/page.js"></script>
//         const presets = await adaptPage.call('presets', { host });   // → ctx.pages.handle('presets', …) in main.js
// The app opens pages with a per-mod key in the URL fragment; it is kept in sessionStorage (survives reloads,
// never sent in URLs) and sent as the X-Adapt-Key header.

(() => {
  const modId = location.pathname.split('/')[2] ?? '';
  const storeKey = `adapt.pageKey.${modId}`;
  const m = /[#&]key=([^&]+)/.exec(location.hash);
  let key = '';
  try {
    if (m?.[1]) {
      key = decodeURIComponent(m[1]);
      sessionStorage.setItem(storeKey, key);
      history.replaceState(null, '', location.pathname + location.search);
    } else {
      key = sessionStorage.getItem(storeKey) ?? '';
    }
  } catch {
    key = m?.[1] ? decodeURIComponent(m[1]) : '';
  }

  async function call<T = unknown>(method: string, params?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`/mod/${encodeURIComponent(modId)}/api`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Adapt-Key': key },
        body: JSON.stringify({ method, params: params ?? null }),
      });
    } catch {
      throw new Error('Adapt is not reachable (is the app still running?)');
    }
    let body: { ok?: boolean; value?: T; error?: string };
    try {
      body = (await res.json()) as typeof body;
    } catch {
      throw new Error(`HTTP ${res.status}`);
    }
    if (!body.ok) throw new Error(body.error ?? 'request failed');
    return body.value as T;
  }

  (window as unknown as { adaptPage: unknown }).adaptPage = { modId, call, hasKey: key !== '' };
})();
