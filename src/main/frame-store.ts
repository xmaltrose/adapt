// Ring buffer of recent redacted frames for the Live Events tab and "Copy Sample Raw WS Frame".

import type { FrameView } from '../shared/ipc';
import type { RawFrame } from './autodarts/cdp-sniffer';
import { frameToRecord } from './autodarts/recorder';
import { redactUrl, redactValue } from './autodarts/redact';

const CAPACITY = 500;
const MAX_TEXT = 64 * 1024;

interface StoredFrame {
  view: FrameView;
  /** Redacted record (same shape as a recording line), used for copying. */
  record: Record<string, unknown>;
}

export function toFrameView(f: RawFrame): FrameView {
  const redacted = redactValue(f.payload.value);
  let text = typeof redacted === 'string' ? redacted : JSON.stringify(redacted);
  const truncated = text.length > MAX_TEXT;
  if (truncated) text = text.slice(0, MAX_TEXT);
  return {
    id: f.seq,
    t: f.t,
    dir: f.dir,
    url: redactUrl(f.url),
    socketId: f.socketId,
    opcode: f.opcode,
    size: f.size,
    text,
    truncated,
    format: f.payload.format,
  };
}

export function matchesFilter(view: FrameView, filter: string): boolean {
  const q = filter.trim().toLowerCase();
  if (!q) return true;
  return view.url.toLowerCase().includes(q) || view.text.toLowerCase().includes(q);
}

export class FrameStore {
  private frames: StoredFrame[] = [];

  add(f: RawFrame): FrameView {
    const view = toFrameView(f);
    this.frames.push({ view, record: frameToRecord(f) });
    if (this.frames.length > CAPACITY) this.frames.splice(0, this.frames.length - CAPACITY);
    return view;
  }

  views(): FrameView[] {
    return this.frames.map((f) => f.view);
  }

  clear(): void {
    this.frames = [];
  }

  /** Pretty JSON for the clipboard: one object for count 1, otherwise an array (oldest first). */
  copyText(count: number, filter: string): { text: string; n: number } {
    const picked = this.frames.filter((f) => matchesFilter(f.view, filter)).slice(-Math.max(1, count));
    if (picked.length === 0) return { text: '', n: 0 };
    const records = picked.map((f) => f.record);
    return { text: JSON.stringify(records.length === 1 ? records[0] : records, null, 2), n: records.length };
  }
}
