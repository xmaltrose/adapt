// Frontend Version Guard: detects new Autodarts frontend deployments and pauses mods (spec §5.A).

import { EventEmitter } from 'node:events';
import type { Session, WebContents } from 'electron';
import type { BannerView, FrontendView } from '../shared/ipc';
import { ASSET_URL_FILTER, hostOf, isAppHost } from './autodarts/constants';
import type { CdpSniffer } from './autodarts/cdp-sniffer';
import type { ConfigStore } from './config';
import type { Logger } from './logger';
import { decide, extractEntryAssets, hashFromEntryUrl, type GuardDecision } from './version-guard-core';

interface PendingLoad {
  url: string;
  docRequestId: string | null;
  firstAssetHash: string | null;
  decided: boolean;
}

/** In-memory pause state for the current session (persisted pauses live in config.modsPaused). */
interface SessionPause {
  kind: 'unknown' | 'simulated';
  oldHash: string | null;
  newHash: string | null;
}

interface GuardEvents {
  change: [];
  decision: [GuardDecision & { simulated: boolean; source: FrontendView['source'] }];
}

export class VersionGuard extends EventEmitter<GuardEvents> {
  private pending: PendingLoad | null = null;
  private current: Pick<FrontendView, 'currentHash' | 'cssHash' | 'source' | 'verdict' | 'checkedAt'> = {
    currentHash: null,
    cssHash: null,
    source: null,
    verdict: 'none',
    checkedAt: null,
  };
  private sessionPause: SessionPause | null = null;
  private simulateNext: boolean;

  constructor(
    private readonly wc: WebContents,
    ses: Session,
    sniffer: CdpSniffer,
    private readonly config: ConfigStore,
    private readonly log: Logger,
    opts: { simulateOnFirstLoad?: boolean } = {},
  ) {
    super();
    this.simulateNext = opts.simulateOnFirstLoad ?? false;

    wc.on('did-start-navigation', (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      this.pending = { url: details.url, docRequestId: null, firstAssetHash: null, decided: false };
    });

    wc.on('did-finish-load', () => {
      const load = this.pending;
      if (!load || load.decided) return;
      // The document-body hash usually arrives before did-finish-load; give an in-flight fetch a moment.
      setTimeout(() => this.finalizeLoad(load), load.docRequestId ? 1500 : 0);
    });

    wc.on('did-fail-load', (_e, errorCode, errorDescription, _url, isMainFrame) => {
      if (!isMainFrame || errorCode === -3 /* aborted, e.g. superseded navigation */) return;
      if (this.pending && !this.pending.decided) {
        this.pending.decided = true;
        this.log.warn(`page load failed (${errorCode} ${errorDescription}); no version verdict for this load`);
      }
    });

    sniffer.on('cdp', (method, params, sessionId) => {
      if (sessionId) return; // only the page target's own document
      if (method === 'Network.responseReceived' && params.type === 'Document') {
        const url = (params.response as { url?: string } | undefined)?.url ?? '';
        if (this.pending && !this.pending.decided && isAppHost(hostOf(url))) {
          this.pending.docRequestId = String(params.requestId);
        }
      } else if (method === 'Network.loadingFinished' && this.pending && String(params.requestId) === this.pending.docRequestId) {
        const load = this.pending;
        void sniffer.getResponseBody(String(params.requestId)).then((body) => {
          if (load !== this.pending || load.decided || body === null) return;
          const { jsHash, cssHash } = extractEntryAssets(body);
          if (jsHash) this.apply(load, jsHash, cssHash, 'document');
        });
      }
    });

    // Fallback: the first entry-bundle request after navigation start. NOTE: Electron allows only one
    // onCompleted listener per session — if another module needs it later, route it through here.
    ses.webRequest.onCompleted({ urls: [ASSET_URL_FILTER] }, (details) => {
      const hash = hashFromEntryUrl(details.url);
      if (hash && this.pending && !this.pending.decided && this.pending.firstAssetHash === null) {
        this.pending.firstAssetHash = hash;
      }
    });
  }

  /** Whether mods must not run right now. */
  get modsPaused(): boolean {
    return this.config.get().modsPaused.paused || this.sessionPause !== null;
  }

  get banner(): BannerView | null {
    if (this.sessionPause) {
      return {
        kind: this.sessionPause.kind === 'unknown' ? 'unknown' : 'update',
        oldHash: this.sessionPause.oldHash,
        newHash: this.sessionPause.newHash,
        simulated: this.sessionPause.kind === 'simulated',
      };
    }
    const p = this.config.get().modsPaused;
    return p.paused ? { kind: 'update', oldHash: p.oldHash, newHash: p.newHash, simulated: false } : null;
  }

  get view(): FrontendView {
    const f = this.config.get().frontend;
    return { ...this.current, lastKnownHash: f.lastKnownHash, previousHash: f.previousHash };
  }

  /** Dev: pretend Autodarts just deployed a new frontend. Not persisted — a relaunch clears it. */
  simulateUpdate(): void {
    const oldHash = this.config.get().frontend.lastKnownHash ?? this.current.currentHash;
    const newHash = `SIMULATED-${Date.now()}`;
    this.sessionPause = { kind: 'simulated', oldHash, newHash };
    this.current = { ...this.current, verdict: 'changed', checkedAt: Date.now() };
    this.log.warn(`simulated frontend update ${oldHash ?? '(none)'} -> ${newHash}`);
    this.emit('decision', {
      kind: 'changed',
      oldHash: oldHash ?? '(none)',
      newHash,
      pauseModIds: Object.keys(this.config.get().mods),
      keepModIds: [],
      simulated: true,
      source: 'simulated',
    });
    this.emit('change');
  }

  /** User reviewed the update: un-pause and approve the current hash for every installed mod. */
  reenableAll(): void {
    const hash = this.current.currentHash;
    this.sessionPause = null;
    this.config.update((c) => {
      c.modsPaused = { paused: false, reason: null, oldHash: null, newHash: null };
      if (hash) {
        for (const m of Object.values(c.mods)) {
          if (!m.approvedHashes.includes(hash)) m.approvedHashes.push(hash);
        }
      }
    });
    this.log.info('mods re-enabled by user', hash ?? '');
    this.emit('change');
  }

  private finalizeLoad(load: PendingLoad): void {
    if (load !== this.pending || load.decided) return;
    const finalHost = hostOf(this.wc.getURL());
    if (!isAppHost(finalHost)) {
      // e.g. the login page — not an app load, no verdict.
      load.decided = true;
      return;
    }
    if (load.firstAssetHash) {
      this.apply(load, load.firstAssetHash, null, 'asset');
    } else {
      this.apply(load, null, null, null);
    }
  }

  private apply(load: PendingLoad, detected: string | null, cssHash: string | null, source: FrontendView['source']): void {
    load.decided = true;
    let hash = detected;
    let simulated = false;
    if (hash && this.simulateNext) {
      this.simulateNext = false;
      simulated = true;
      hash = `SIMULATED-${Date.now()}`;
    }
    const cfg = this.config.get();
    const d = decide(cfg.frontend.lastKnownHash, hash, cfg.mods);
    this.current = { currentHash: detected, cssHash, source: simulated ? 'simulated' : source, verdict: d.kind, checkedAt: Date.now() };

    switch (d.kind) {
      case 'baseline':
        this.log.info(`frontend baseline ${d.hash} (via ${source})`);
        this.config.update((c) => {
          c.frontend = { lastKnownHash: d.hash, lastKnownCssHash: cssHash, previousHash: null, lastSeenAt: Date.now() };
        });
        if (this.sessionPause?.kind === 'unknown') this.sessionPause = null;
        break;
      case 'unchanged':
        this.config.update((c) => {
          c.frontend.lastSeenAt = Date.now();
          if (cssHash) c.frontend.lastKnownCssHash = cssHash;
        });
        if (this.sessionPause?.kind === 'unknown') this.sessionPause = null;
        break;
      case 'changed':
        this.log.warn(`frontend changed ${d.oldHash} -> ${d.newHash}${simulated ? ' (simulated)' : ''}; pausing mods`);
        if (simulated) {
          this.sessionPause = { kind: 'simulated', oldHash: d.oldHash, newHash: d.newHash };
        } else {
          this.sessionPause = null;
          this.config.update((c) => {
            c.frontend = { lastKnownHash: d.newHash, lastKnownCssHash: cssHash, previousHash: d.oldHash, lastSeenAt: Date.now() };
            c.modsPaused = { paused: true, reason: 'update', oldHash: d.oldHash, newHash: d.newHash };
          });
        }
        break;
      case 'unknown':
        this.log.warn('could not determine the Autodarts frontend version; pausing mods for this session');
        this.sessionPause = { kind: 'unknown', oldHash: cfg.frontend.lastKnownHash, newHash: null };
        break;
    }
    this.emit('decision', { ...d, simulated, source: this.current.source });
    this.emit('change');
  }
}
