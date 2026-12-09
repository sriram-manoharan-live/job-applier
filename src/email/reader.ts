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
}

export interface ReaderOptions {
  client: OrcaGmailClient;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  pollWindowMs?: number;
  initialDelayMs?: number;
}

const DEFAULT_WINDOW_MS = 180_000;
const DEFAULT_DELAY_MS = 1_000;
const MAX_DELAY_MS = 30_000;
const SAFE_SENDER = /^[A-Za-z0-9](?:[A-Za-z0-9._+-]{0,62}[A-Za-z0-9])?@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;
const LINK_PATTERN = /https?:\/\/[^\s<>"']+/i;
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
    for (const sender of config.senders) {
      const searchTimeout = deadline - now();
      if (searchTimeout <= 0) break;
      let refs: readonly string[];
      try {
        refs = await options.client.search(
          `from:(${sender}) newer_than:1d`,
          searchTimeout,
        );
      } catch {
        continue;
      }
      if (now() >= deadline) break;
      for (const ref of refs) {
        const readTimeout = deadline - now();
        if (readTimeout <= 0) break;
        let messages: readonly OrcaMessage[];
        try {
          messages = await options.client.read(ref, readTimeout);
        } catch {
          continue;
        }
        if (now() >= deadline) break;
        for (const message of messages) {
          if (now() >= deadline) break;
          if (
            message.sender.toLowerCase() !== sender.toLowerCase() ||
            !isAfterTrigger(message, triggerMs)
          ) {
            continue;
          }
          const code = codeFrom(message.body, config.codePattern);
          if (code) return { kind: "code", code };
          if (LINK_PATTERN.test(message.body)) {
            return {
              kind: "link",
              sender: message.sender,
              subject: message.subject,
            };
          }
        }
      }
    }
    const remaining = deadline - now();
    if (remaining <= 0) break;
    const waitMs = Math.min(delay, remaining);
    await sleep(waitMs);
    delay = Math.min(delay * 2, MAX_DELAY_MS);
  }
  return { kind: "ask-candidate" };
}
