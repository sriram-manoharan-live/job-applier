import { appendFileSync } from "node:fs";
import type { FieldStatus } from "../types.ts";
import { createRedactor, REDACTED } from "./redact.ts";
import { safeDecode, sanitizeUrl, sanitizeUrlsInText } from "./url.ts";

export type LogLevel = "debug" | "info" | "warn" | "error";
export type LogStatus =
  FieldStatus["status"] | "corrected" | "started" | "done" | "failed" | "blocked";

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
  /** Scrub profile values learned after the logger was created. */
  addSensitive(values: string | Iterable<string>): void;
  /** Scrub an opaque credential even when embedded in another string. */
  addSecret(value: string): void;
}

export interface LoggerOptions {
  sink: LogSink;
  /** Values (e.g. every string leaf of the profile) scrubbed from every message. */
  sensitiveValues?: string | Iterable<string>;
  level?: LogLevel;
  now?: () => Date;
}

const RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

/** Longest text field kept, after redaction (so a cut can never expose part of a value). */
export const MAX_TEXT_LENGTH = 2048;
const TRUNCATED = "…[truncated]";
const cap = (s: string): string =>
  s.length > MAX_TEXT_LENGTH ? s.slice(0, MAX_TEXT_LENGTH) + TRUNCATED : s;

/** Drops a query or fragment that only appeared once percent-escapes were decoded. */
const stripQuery = (s: string): string => s.replace(/[?#][^]*$/, "");

export function createLogger(options: LoggerOptions): Logger {
  const {
    sink,
    sensitiveValues = [],
    level = "info",
    now = () => new Date(),
  } = options;
  if (!Object.hasOwn(RANK, level))
    throw new Error(`Unknown log level: ${String(level)}`);
  const redactor = createRedactor(sensitiveValues);
  const secrets = new Set<string>();
  const encodedSecrets = new Set<string>();
  const addSecret = (value: string): void => {
    if (value.length === 0) return;
    const normalized = value.normalize("NFC");
    secrets.add(normalized);
    encodedSecrets.add(encodeURIComponent(normalized.toWellFormed()));
  };
  const containsSecret = (value: string): boolean => {
    const normalized = value.normalize("NFC");
    for (const secret of secrets) {
      if (normalized.includes(secret)) return true;
    }
    const encoded = normalized.replace(/%[\da-f]{2}/gi, (escape) => escape.toUpperCase());
    for (const secret of encodedSecrets) {
      if (encoded.includes(secret)) return true;
    }
    return false;
  };
  const checkSerialized = (value: string): string =>
    containsSecret(JSON.stringify(value).slice(1, -1)) ? REDACTED : value;
  // String() so a wrong-typed field from untyped callers is logged, not thrown.
  // Raw input is bounded before the regexes run, so one huge message cannot stall the event loop.
  const text = (s: string): string =>
    containsSecret(s) ? REDACTED : checkSerialized(cap(redactor.text(s.slice(0, MAX_TEXT_LENGTH * 4))));
  // Drop credential-bearing fields before sanitization can reinterpret delimiters.
  const clean = (s: unknown, sanitize: (raw: string) => string): string => {
    const raw = String(s);
    if (containsSecret(raw)) return REDACTED;
    const decoded = safeDecode(sanitize(raw));
    return containsSecret(decoded) ? REDACTED : sanitizeUrlsInText(decoded);
  };
  const free = (s: unknown): string => text(clean(s, sanitizeUrlsInText));
  const path = (s: string): string => containsSecret(s) ? REDACTED : checkSerialized(cap(redactor.path(s)));
  let sinkFailed = false;

  const emit = (lvl: LogLevel, event: LogEvent): void => {
    if (RANK[lvl] < RANK[level]) return;
    // Copy only whitelisted keys: anything else smuggled in through a cast is dropped.
    const record: Record<string, unknown> = {
      ts: now().toISOString(),
      level: lvl,
      step: free(event.step),
    };
    if (event.fieldKey !== undefined) record.fieldKey = free(event.fieldKey);
    if (event.status !== undefined) record.status = free(event.status);
    if (
      typeof event.durationMs === "number" &&
      Number.isFinite(event.durationMs)
    ) {
      record.durationMs = event.durationMs;
    }
    // Decode before sanitizing too: an encoded nested URL (a redirect target) would otherwise come
    // back with its query once decoded.
    if (event.url !== undefined) {
      record.url = path(stripQuery(clean(event.url, sanitizeUrl)));
    }
    if (event.msg !== undefined) {
      record.msg = free(event.msg);
    }
    // Logging must never break the step being logged: report a failing sink once, then drop.
    try {
      sink.write(JSON.stringify(record) + "\n");
    } catch (err) {
      if (!sinkFailed) {
        sinkFailed = true;
        const why = err instanceof Error ? err.message : String(err);
        try {
          process.stderr.write(`step log write failed: ${free(why)}\n`);
        } catch {
          // stderr closed: nothing left to report to.
        }
      }
    }
  };

  const at = (lvl: LogLevel) => (event: LogEvent) => emit(lvl, event);
  return {
    debug: at("debug"),
    info: at("info"),
    warn: at("warn"),
    error: at("error"),
    addSensitive: (values) => redactor.add(values),
    addSecret,
  };
}

/**
 * Appends to a file created 0600. An existing file keeps its mode (Node ignores `mode` then);
 * the startup permission check (R25) owns that, and the parent directory is the state store's job.
 */
export function fileSink(path: string): LogSink {
  return { write: (line) => appendFileSync(path, line, { mode: 0o600 }) };
}

/** stderr by default: stdout is reserved for the CLI's JSON result. */
export function consoleSink(
  stream: { write(s: string): unknown } = process.stderr,
): LogSink {
  return { write: (line) => void stream.write(line) };
}

export function memorySink(): LogSink & { lines: string[] } {
  const lines: string[] = [];
  return { lines, write: (line) => void lines.push(line) };
}
