// Shared client library for displays (pages a mod shows outside Adapt), served at /adapt/client.js.
// Usage in a display:  <script src="/adapt/client.js"></script>
//   adapt.on('throw', (t) => …);  adapt.on('match_state', (s) => …);  adapt.onData((d) => …);
//   adapt.onStatus(({ active, status }) => …);  adapt.state  // latest match_state or null
//   adapt.on('board_image', (e) => (img.src = adapt.imageUrl(e)));  // camera images (needs "camera")
// Reconnects automatically; works the same in OBS browser sources and Adapt's display windows.

type Listener = (data: unknown, meta: { name: string; t: number; seq: number }) => void;

interface FeedMessage {
  type: 'hello' | 'event' | 'data' | 'status';
  name?: string;
  t?: number;
  seq?: number;
  data?: unknown;
  status?: string;
  active?: boolean;
  mod?: { id: string; name: string };
}

(() => {
  const segs = location.pathname.split('/');
  const modId = segs[1] === 'display' ? (segs[2] ?? '') : '';
  const listeners = new Map<string, Set<Listener>>();
  const dataListeners = new Set<(d: unknown) => void>();
  const statusListeners = new Set<(s: { status: string; active: boolean; connected: boolean }) => void>();
  const params = new URLSearchParams(location.search);

  const api = {
    modId,
    /** URL query parameters, e.g. ?theme=light&scale=1.5 → adapt.params.get('theme'). */
    params,
    state: null as unknown,
    status: 'connecting',
    active: false,
    connected: false,
    mod: null as { id: string; name: string } | null,
    on(name: string, fn: Listener) {
      let set = listeners.get(name);
      if (!set) listeners.set(name, (set = new Set()));
      set.add(fn);
      if (name === 'match_state' && api.state) fn(api.state, { name, t: Date.now(), seq: 0 });
      return () => set.delete(fn);
    },
    onData(fn: (d: unknown) => void) {
      dataListeners.add(fn);
      return () => dataListeners.delete(fn);
    },
    /**
     * URL of a board camera image from a board_image event (mods with the "camera" permission), for an <img>. Images
     * live in Adapt's memory for a few minutes; show them live, never save them.
     */
    imageUrl(e: { imageId?: unknown }) {
      const id = typeof e?.imageId === 'string' && /^[0-9a-f-]{36}$/.test(e.imageId) ? e.imageId : '';
      const t = params.get('t');
      return id ? `/display/${encodeURIComponent(modId)}/_camera/${id}${t ? `?t=${encodeURIComponent(t)}` : ''}` : '';
    },
    onStatus(fn: (s: { status: string; active: boolean; connected: boolean }) => void) {
      statusListeners.add(fn);
      fn({ status: api.status, active: api.active, connected: api.connected });
      return () => statusListeners.delete(fn);
    },
  };

  const safe = (fn: () => void) => {
    try {
      fn();
    } catch (err) {
      console.error('[adapt display]', err);
    }
  };
  const emitStatus = () => {
    for (const fn of statusListeners) safe(() => fn({ status: api.status, active: api.active, connected: api.connected }));
  };

  const token = params.get('t');
  const es = new EventSource(`/display/${encodeURIComponent(modId)}/feed${token ? `?t=${encodeURIComponent(token)}` : ''}`);
  es.onopen = () => {
    api.connected = true;
    emitStatus();
  };
  es.onerror = () => {
    api.connected = false;
    emitStatus();
  };
  es.onmessage = (ev: MessageEvent<string>) => {
    let msg: FeedMessage;
    try {
      msg = JSON.parse(ev.data) as FeedMessage;
    } catch {
      return;
    }
    if (msg.type === 'hello' || msg.type === 'status') {
      if (msg.mod) api.mod = msg.mod;
      api.status = msg.status ?? 'unknown';
      api.active = msg.active === true;
      emitStatus();
    } else if (msg.type === 'data') {
      for (const fn of dataListeners) safe(() => fn(msg.data));
    } else if (msg.type === 'event' && msg.name) {
      if (msg.name === 'match_state') api.state = msg.data;
      const meta = { name: msg.name, t: msg.t ?? Date.now(), seq: msg.seq ?? 0 };
      for (const fn of listeners.get(msg.name) ?? []) safe(() => fn(msg.data, meta));
      for (const fn of listeners.get('*') ?? []) safe(() => fn(msg.data, meta));
    }
  };

  (window as unknown as { adapt: typeof api }).adapt = api;
})();
