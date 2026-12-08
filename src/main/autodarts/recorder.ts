// Writes redacted WebSocket traffic to JSONL files in {userData}/recordings for schema discovery.

import fs from 'node:fs';
import path from 'node:path';
import type { RecordingView } from '../../shared/ipc';
import type { Logger } from '../logger';
import type { RawFrame } from './cdp-sniffer';
import { redactUrl, redactValue } from './redact';

const MAX_FILE_BYTES = 25 * 1024 * 1024;

function stamp(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function frameToRecord(f: RawFrame): Record<string, unknown> {
  return {
    kind: 'frame',
    t: f.t,
    cdpTs: f.cdpTs,
    dir: f.dir,
    socket: f.socketId,
    url: redactUrl(f.url),
    opcode: f.opcode,
    size: f.size,
    format: f.payload.format,
    payload: redactValue(f.payload.value),
  };
}

export class Recorder {
  private stream: fs.WriteStream | null = null;
  private part = 1;
  private baseName = '';
  private state: RecordingView = { active: false, file: null, frames: 0, bytes: 0, startedAt: null, lastFile: null, error: null };
  private fileBytes = 0;

  constructor(
    readonly dir: string,
    private readonly log: Logger,
    private readonly onChange: () => void,
  ) {}

  get view(): RecordingView {
    return { ...this.state };
  }

  start(header: Record<string, unknown>): string {
    if (this.stream) return this.state.file ?? '';
    fs.mkdirSync(this.dir, { recursive: true });
    this.baseName = `rec-${stamp()}`;
    this.part = 1;
    this.state = { active: true, file: null, frames: 0, bytes: 0, startedAt: Date.now(), lastFile: this.state.lastFile, error: null };
    this.openPart();
    this.writeLine({ kind: 'header', format: 'adapt-recording/1', startedAt: new Date().toISOString(), ...header });
    this.log.info('recording started', this.state.file);
    this.onChange();
    return this.state.file ?? '';
  }

  stop(): RecordingView {
    if (this.stream) {
      this.writeLine({ kind: 'end', t: Date.now(), frames: this.state.frames });
      this.stream.end();
      this.stream = null;
      this.log.info('recording stopped', this.state.file, `${this.state.frames} frames`);
    }
    this.state = { ...this.state, active: false, lastFile: this.state.file ?? this.state.lastFile };
    this.onChange();
    return this.view;
  }

  writeFrame(f: RawFrame): void {
    if (!this.stream) return;
    this.state.frames++;
    this.writeLine(frameToRecord(f));
  }

  /** Context lines (socket open/close, navigation, frontend hash) that help interpret frames later. */
  writeEvent(kind: string, data: Record<string, unknown>): void {
    if (!this.stream) return;
    this.writeLine({ kind, t: Date.now(), ...(redactValue(data) as Record<string, unknown>) });
  }

  private openPart(): void {
    const name = this.part === 1 ? `${this.baseName}.jsonl` : `${this.baseName}-part${this.part}.jsonl`;
    const file = path.join(this.dir, name);
    this.fileBytes = 0;
    this.stream = fs.createWriteStream(file, { flags: 'a' });
    this.stream.on('error', (err) => {
      this.log.error('recording write failed', err);
      this.stream = null;
      this.state = { ...this.state, active: false, error: err.message, lastFile: this.state.file };
      this.onChange();
    });
    this.state.file = file;
  }

  private writeLine(obj: Record<string, unknown>): void {
    if (!this.stream) return;
    let line: string;
    try {
      line = `${JSON.stringify(obj)}\n`;
    } catch (err) {
      this.log.warn('unserializable record skipped', err);
      return;
    }
    const n = Buffer.byteLength(line);
    if (this.fileBytes + n > MAX_FILE_BYTES && this.fileBytes > 0) {
      this.stream.end();
      this.part++;
      this.openPart();
      if (!this.stream) return;
    }
    this.stream.write(line);
    this.fileBytes += n;
    this.state.bytes += n;
  }
}
