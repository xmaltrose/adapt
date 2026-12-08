// Dev tool: replays a recording (.jsonl) through the real parser → event hub → mods/displays pipeline,
// so mods can be developed and demoed without throwing darts.  Flags: --replay=<file> [--replay-speed=4]

import fs from 'node:fs';
import { parseFramePayload } from './autodarts/frame-parse';
import type { RawFrame } from './autodarts/cdp-sniffer';
import type { Logger } from './logger';

interface RecordedFrame {
  kind: 'frame';
  t: number;
  dir: 'in' | 'out';
  url: string;
  opcode?: number;
  payload: unknown;
}

export function loadRecording(file: string): RecordedFrame[] {
  const out: RecordedFrame[] = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const o = JSON.parse(line) as Partial<RecordedFrame>;
      if (o.kind === 'frame' && typeof o.t === 'number' && (o.dir === 'in' || o.dir === 'out')) out.push(o as RecordedFrame);
    } catch {
      /* skip bad line */
    }
  }
  return out;
}

/** Plays frames with their original spacing divided by `speed` (gaps capped at 5 s). Returns a stop function. */
export function startReplay(file: string, speed: number, onFrame: (f: RawFrame) => void, log: Logger, onDone?: () => void): () => void {
  const frames = loadRecording(file);
  log.info(`replaying ${frames.length} frames from ${file} at ${speed}x`);
  let i = 0;
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  const step = () => {
    if (stopped) return;
    const f = frames[i];
    if (!f) {
      log.info('replay finished');
      onDone?.();
      return;
    }
    const text = typeof f.payload === 'string' ? f.payload : JSON.stringify(f.payload);
    onFrame({
      seq: i + 1,
      t: Date.now(),
      cdpTs: 0,
      dir: f.dir,
      socketId: 'replay',
      url: f.url,
      opcode: f.opcode ?? 1,
      size: text.length,
      payload: parseFramePayload(f.opcode ?? 1, text),
    });
    const next = frames[i + 1];
    i++;
    const gap = next ? Math.min(5000, Math.max(0, next.t - f.t)) / Math.max(0.1, speed) : 0;
    timer = setTimeout(step, gap);
  };
  step();
  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
  };
}
