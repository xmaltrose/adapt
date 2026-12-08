// Central distribution point for normalized events: UI, mod host and display server all subscribe here.

import { EventEmitter } from 'node:events';
import type { AdaptEventEnvelope, MatchState } from '../shared/events';

const RECENT = 300;

export class EventHub extends EventEmitter<{ event: [AdaptEventEnvelope] }> {
  private recent: AdaptEventEnvelope[] = [];
  private lastMatchState: AdaptEventEnvelope<'match_state'> | null = null;

  constructor() {
    super();
    this.setMaxListeners(50);
  }

  publish(env: AdaptEventEnvelope): void {
    if (env.name === 'match_state') {
      this.lastMatchState = env as AdaptEventEnvelope<'match_state'>;
    } else if (env.name !== 'raw_ws_frame') {
      this.recent.push(env);
      if (this.recent.length > RECENT) this.recent.splice(0, this.recent.length - RECENT);
    }
    this.emit('event', env);
  }

  /** Recent game events (no raw frames / snapshots) for the Live Events tab. */
  recentEvents(): AdaptEventEnvelope[] {
    return [...this.recent];
  }

  get matchState(): MatchState | null {
    return this.lastMatchState?.data ?? null;
  }

  get matchStateEnvelope(): AdaptEventEnvelope<'match_state'> | null {
    return this.lastMatchState;
  }
}
