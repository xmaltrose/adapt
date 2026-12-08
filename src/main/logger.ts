// Small rotating file logger. Everything passes through redactString so tokens never reach disk.

import fs from 'node:fs';
import path from 'node:path';
import { redactString } from './autodarts/redact';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Logger {
  debug(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
  child(scope: string): Logger;
}

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function format(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (arg instanceof Error) return arg.stack ?? `${arg.name}: ${arg.message}`;
  try {
    return JSON.stringify(arg);
  } catch {
    return String(arg);
  }
}

interface Sink {
  write(line: string): void;
}

class FileSink implements Sink {
  private size = 0;
  private fd: number | null = null;

  constructor(
    private readonly file: string,
    private readonly maxBytes: number,
  ) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.open();
  }

  private open(): void {
    try {
      this.fd = fs.openSync(this.file, 'a');
      this.size = fs.fstatSync(this.fd).size;
    } catch {
      this.fd = null;
    }
  }

  write(line: string): void {
    if (this.fd === null) return;
    try {
      if (this.size + line.length > this.maxBytes) this.rotate();
      fs.writeSync(this.fd, line);
      this.size += Buffer.byteLength(line);
    } catch {
      // Logging must never crash the app.
    }
  }

  private rotate(): void {
    if (this.fd !== null) fs.closeSync(this.fd);
    try {
      fs.renameSync(this.file, `${this.file}.1`);
    } catch {
      /* ignore */
    }
    this.open();
  }
}

export function createLogger(opts: { file?: string; level?: LogLevel; echo?: boolean; maxBytes?: number } = {}): Logger {
  const sink: Sink | null = opts.file ? new FileSink(opts.file, opts.maxBytes ?? 5 * 1024 * 1024) : null;
  const min = LEVELS[opts.level ?? 'info'];
  const echo = opts.echo ?? true;

  const make = (scope: string): Logger => {
    const log = (level: LogLevel, args: unknown[]): void => {
      if (LEVELS[level] < min) return;
      const msg = redactString(args.map(format).join(' '));
      const line = `${new Date().toISOString()} ${level.toUpperCase().padEnd(5)} [${scope}] ${msg}\n`;
      sink?.write(line);
      if (echo) (level === 'error' ? process.stderr : process.stdout).write(line);
    };
    return {
      debug: (...a) => log('debug', a),
      info: (...a) => log('info', a),
      warn: (...a) => log('warn', a),
      error: (...a) => log('error', a),
      child: (s) => make(`${scope}:${s}`),
    };
  };
  return make('app');
}
