import type { OrcaGmailClient, OrcaMessage } from "./orca.ts";
import { performance } from "node:perf_hooks";

export type EmailCodeResult =
  | { kind: "code"; code: string }
  | { kind: "link"; sender: string; subject: string }
  | { kind: "ask-candidate" };

export interface VerificationEmailConfig {
  senders: readonly string[];
  /** Must capture the code in group 1 and anchor the expected wording to a full line. */
  codePattern: RegExp;
  /** Full-body pattern identifying an ATS verification link message. */
  linkPattern?: RegExp;
}

export interface ReaderOptions {
  client: OrcaGmailClient;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  pollWindowMs?: number;
  initialDelayMs?: number;
  /** Per-thread cap; primarily allows the reader to continue to later refs. */
  readTimeoutMs?: number;
  /** Per-search cap; the caller still enforces the overall poll deadline. */
  searchTimeoutMs?: number;
}

const DEFAULT_WINDOW_MS = 180_000;
const DEFAULT_DELAY_MS = 1_000;
const MAX_DELAY_MS = 30_000;
const MAX_SEARCH_MS = 30_000;
const SAFE_SENDER = /^[A-Za-z0-9](?:[A-Za-z0-9._+-]{0,62}[A-Za-z0-9])?@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;
const LINK_PATTERN = /https?:\/\/[^\s<>"']+/i;
const withDeadline = async <T>(
  timeoutMs: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T | undefined> => {
  const controller = new AbortController();
  let timer!: ReturnType<typeof setTimeout>;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve(undefined);
    }, timeoutMs);
  });
  try {
    return await Promise.race([run(controller.signal), timeout]);
  } finally {
    clearTimeout(timer);
  }
};
const defaultSleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

const validConfig = (config: VerificationEmailConfig): boolean =>
  config.senders.length > 0 &&
  config.senders.every((sender) => SAFE_SENDER.test(sender)) &&
  config.codePattern.source.startsWith("^") &&
  config.codePattern.source.endsWith("$");

const codeFrom = (body: string, pattern: RegExp): string | undefined => {
  pattern.lastIndex = 0;
  const normalizedBody = body.trim();
  const match = pattern.exec(normalizedBody);
  if (!match || match[0] !== normalizedBody) return undefined;
  return match[1];
};

const isAfterTrigger = (message: OrcaMessage, triggerMs: number): boolean => {
  const received = Date.parse(message.receivedAt);
  return Number.isFinite(received) && received > triggerMs;
};

/** Polls only configured senders, and returns no message content besides the extracted code. */
export async function readVerificationCode(
  config: VerificationEmailConfig,
  triggeringTimestamp: number | Date,
  options: ReaderOptions,
): Promise<EmailCodeResult> {
  if (!validConfig(config)) return { kind: "ask-candidate" };
  const triggerMs =
    triggeringTimestamp instanceof Date
      ? triggeringTimestamp.getTime()
      : triggeringTimestamp;
  if (!Number.isFinite(triggerMs)) return { kind: "ask-candidate" };

  const now = options.now ?? (() => performance.now());
  const sleep = options.sleep ?? defaultSleep;
  const windowMs = Math.max(
    0,
    Math.min(options.pollWindowMs ?? DEFAULT_WINDOW_MS, DEFAULT_WINDOW_MS),
  );
  let delay = Math.max(
    1,
    Math.min(options.initialDelayMs ?? DEFAULT_DELAY_MS, MAX_DELAY_MS),
  );
  const deadline = now() + windowMs;

  while (now() < deadline) {
    let linkCandidate: OrcaMessage | undefined;
    for (const sender of config.senders) {
      const searchTimeout = Math.min(deadline - now(), options.searchTimeoutMs ?? MAX_SEARCH_MS, MAX_SEARCH_MS);
      if (searchTimeout <= 0) break;
      let refs: readonly string[];
      try {
        const result = await withDeadline(Math.min(deadline - now(), searchTimeout + 250), (signal) => options.client.search(
          `from:(${sender}) newer_than:1d`, searchTimeout, signal,
        ));
        refs = result ?? [];
      } catch {
        continue;
      }
      if (now() >= deadline) break;
      for (const ref of refs) {
        const readTimeout = Math.min(deadline - now(), Math.max(1, Math.min(options.readTimeoutMs ?? 15_000, 15_000)));
        if (readTimeout <= 0) break;
        let messages: readonly OrcaMessage[];
        try {
          const result = await withDeadline(readTimeout, (signal) => options.client.read(ref, readTimeout, signal));
          messages = result ?? [];
        } catch {
          continue;
        }
        if (now() >= deadline) break;
        for (const message of messages) {
          if (now() >= deadline) break;
          if (message.complete === false ||
            message.sender.toLowerCase() !== sender.toLowerCase() ||
            !isAfterTrigger(message, triggerMs)
          ) {
            continue;
          }
          const code = codeFrom(message.body, config.codePattern);
          if (code) return { kind: "code", code };
          if (config.linkPattern) config.linkPattern.lastIndex = 0;
          if (config.linkPattern && config.linkPattern.test(message.body) && LINK_PATTERN.test(message.body)) {
            linkCandidate ??= message;
          }
        }
      }
    }
    if (linkCandidate) {
      if (linkCandidate.subjectIsExact === false) {
        if (linkCandidate.ref.startsWith("gmail:msg:")) {
          const remainingMs = deadline - now();
          if (remainingMs > 0) {
            try {
              const exactMessages = await withDeadline(remainingMs, (signal) => options.client.read(
                linkCandidate.ref, remainingMs, signal,
              ));
              const exact = exactMessages?.find((item) => item.ref === linkCandidate.ref);
              if (exact && exact.subjectIsExact !== false) {
                return { kind: "link", sender: linkCandidate.sender, subject: exact.subject };
              }
            } catch {
              // Without a message-scoped subject, leave the final choice to the candidate.
            }
          }
        }
        return { kind: "ask-candidate" };
      }
      return { kind: "link", sender: linkCandidate.sender, subject: linkCandidate.subject };
    }
    const remaining = deadline - now();
    if (remaining <= 0) break;
    const waitMs = Math.min(delay, remaining);
    await sleep(waitMs);
    delay = Math.min(delay * 2, MAX_DELAY_MS);
  }
  return { kind: "ask-candidate" };
}
