import { appendFileSync } from 'node:fs';
import type { FieldStatus } from '../types.ts';
import { createRedactor } from './redact.ts';
import { safeDecode, sanitizeUrl } from './url.ts';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogStatus = FieldStatus['status'] | 'started' | 'done' | 'failed' | 'blocked';

/** What may be logged. There is deliberately no field for a field's value. */
export interface LogEvent {
  step: string;
  fieldKey?: string;
  status?: LogStatus;
  durationMs?: number;
  url?: string;
  msg?: string;
}

export interface LogSink {
  write(line: string): void;
}

export interface Logger {
  debug(event: LogEvent): void;
  info(event: LogEvent): void;
  warn(event: LogEvent): void;
  error(event: LogEvent): void;
}

export interface LoggerOptions {
  sink: LogSink;
  /** Values (e.g. every string leaf of the profile) scrubbed from every message. */
  sensitiveValues?: Iterable<string>;
  level?: LogLevel;
  now?: () => Date;
}

const RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

export function createLogger(options: LoggerOptions): Logger {
  const { sink, sensitiveValues = [], level = 'info', now = () => new Date() } = options;
  const redact = createRedactor(sensitiveValues);

  const emit = (lvl: LogLevel, event: LogEvent): void => {
    if (RANK[lvl] < RANK[level]) return;
    // Copy only whitelisted keys: anything else smuggled in through a cast is dropped.
    const record: Record<string, unknown> = {
      ts: now().toISOString(),
      level: lvl,
      step: redact(event.step),
    };
    if (event.fieldKey !== undefined) record.fieldKey = redact(event.fieldKey);
    if (event.status !== undefined) record.status = redact(event.status);
    if (typeof event.durationMs === 'number' && Number.isFinite(event.durationMs)) {
      record.durationMs = event.durationMs;
    }
    if (event.url !== undefined) record.url = redact(safeDecode(sanitizeUrl(event.url)));
    if (event.msg !== undefined) record.msg = redact(event.msg);
    sink.write(JSON.stringify(record) + '\n');
  };

  return {
    debug: (e) => emit('debug', e),
    info: (e) => emit('info', e),
    warn: (e) => emit('warn', e),
    error: (e) => emit('error', e),
  };
}

/** Appends to a file created 0600. The parent directory is the state store's job. */
export function fileSink(path: string): LogSink {
  return { write: (line) => appendFileSync(path, line, { mode: 0o600 }) };
}

/** stderr by default: stdout is reserved for the CLI's JSON result. */
export function consoleSink(stream: { write(s: string): unknown } = process.stderr): LogSink {
  return { write: (line) => void stream.write(line) };
}

export function memorySink(): LogSink & { lines: string[] } {
  const lines: string[] = [];
  return { lines, write: (line) => void lines.push(line) };
}
