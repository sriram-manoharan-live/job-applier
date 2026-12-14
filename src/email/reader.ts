import { MailReadError, SAFE_SENDER, SAFE_SUBJECT_TERM, type MailMessage, type MailProvider } from "./provider.ts";
import { performance } from "node:perf_hooks";

export type EmailCodeResult =
  | { kind: "code"; code: string }
  | { kind: "link"; sender: string; subject: string }
  | { kind: "ask-candidate" };

export interface VerificationEmailConfig {
  senders: readonly string[];
  /** Must capture the code in group 1 and anchor the expected wording to a full line. */
  codePattern: RegExp;
  /** Anchored wording, optionally followed by a link from the provider's structured link metadata. */
  linkPattern?: RegExp;
  /** When set, only mail with exactly this subject counts. */
  subject?: string;
  /** Plain words the provider's search narrows the subject by. */
  subjectTerms?: readonly string[];
  /**
   * The mock ATS's own entry only: Orca's Gmail read reports no authenticated sender, so a message
   * that names none counts when its sender is the allowlisted address. One that names another still fails.
   */
  selfSent?: boolean;
}

export interface ReaderOptions {
  client: MailProvider;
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
const SAFE_CODE_VALUE = /^[A-Za-z0-9]{4,12}$/;
const MAX_DELAY_MS = 30_000;
const MAX_SEARCH_MS = 5_000;
const MAX_READ_MS = 5_000;
const MAX_REFS_PER_SENDER_PER_PASS = 4;
const FINAL_PASS_RESERVE_MS = MAX_SEARCH_MS + MAX_READ_MS;
const FINAL_POLL_INTERVAL_MS = 2_500;
/** A one-line subject of printable text. */
const SAFE_SUBJECT = /^[^\p{Cc}]{1,200}$/u;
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
  isVerificationCodePattern(config.codePattern) &&
  (config.linkPattern === undefined || isSafeEmailPattern(config.linkPattern)) &&
  (config.subject === undefined || (config.subject.trim() === config.subject && SAFE_SUBJECT.test(config.subject))) &&
  (config.subjectTerms ?? []).every((term) => SAFE_SUBJECT_TERM.test(term));

/** Accept only a bounded regex subset to keep untrusted message matching predictable. */
export const isSafeEmailPattern = (pattern: RegExp | string): boolean => {
  const source = typeof pattern === "string" ? pattern : pattern.source;
  if (!source.startsWith("^") || !source.endsWith("$") || /\||\\[1-9]|\(\?/.test(source)) return false;
  const atoms = source.replace(/\\./g, "x").replace(/\[[^\]]*\]/g, "x");
  if (/(^|[^\\])\./.test(atoms)) return false;
  if (/\([^)]*\)(?:[*+?]|\{\d+(?:,\d*)?\})/.test(atoms)) return false;
  const quantifiers = atoms.match(/[*+?]|\{\d+(?:,\d*)?\}/g) ?? [];
  if (quantifiers.length > 1) return false;
  for (const quantifier of quantifiers) {
    if (quantifier.startsWith("{")) {
      const bound = quantifier.match(/^\{\d+(?:,(\d*))?\}$/)?.[1];
      if (bound === "" || (bound !== undefined && Number(bound) > 100)) return false;
    }
  }
  return true;
};

export const isVerificationCodePattern = (pattern: RegExp | string): boolean => {
  if (!isSafeEmailPattern(pattern)) return false;
  const source = typeof pattern === "string" ? pattern : pattern.source;
  const atoms = source.replace(/\\./g, "x").replace(/\[[^\]]*\]/g, "x");
  const captures = atoms.match(/\(/g) ?? [];
  const withoutCapture = atoms.replace(/\([^)]*\)/g, " ");
  return captures.length === 1 && /[A-Za-z]{3}/.test(withoutCapture);
};

const hasVerificationLink = (message: MailMessage, pattern: RegExp): boolean =>
  (message.complete !== false && LINK_PATTERN.test(message.body) && matchesWholeInput(message.body.trim(), pattern)) ||
  (message.links ?? []).some((link) => {
    const candidate = link.text ? `${link.text} ${link.url}` : link.url;
    return LINK_PATTERN.test(link.url) && matchesWholeInput(candidate, pattern);
  });

const codeFrom = (body: string, pattern: RegExp): string | undefined => {
  pattern.lastIndex = 0;
  const normalizedBody = body.trim();
  const match = pattern.exec(normalizedBody);
  if (!match || match[0] !== normalizedBody) return undefined;
  const code = match[1];
  return code && SAFE_CODE_VALUE.test(code) ? code : undefined;
};

const matchesWholeInput = (value: string, pattern: RegExp): boolean => {
  pattern.lastIndex = 0;
  return pattern.exec(value)?.[0] === value;
};

const isAfterTrigger = (message: MailMessage, triggerMs: number): boolean => {
  const received = Date.parse(message.receivedAt);
  return Number.isFinite(received) && received > triggerMs;
};

const hasExactSubject = (message: MailMessage): boolean =>
  message.subjectIsExact !== false && (message.subject.trim().length > 0 || message.subjectIsExact === true);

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

  const client = options.client.createReadScope?.() ?? options.client;
  const now = options.now ?? (() => performance.now());
  const clearReadState = () => client.clearReadState?.();
  const sleep = options.sleep ?? defaultSleep;
  const windowMs = Math.max(
    0,
    Math.min(options.pollWindowMs ?? DEFAULT_WINDOW_MS, DEFAULT_WINDOW_MS),
  );
  const finalPassReserveMs = Math.min(FINAL_PASS_RESERVE_MS, Math.max(1, windowMs / 4));
  let delay = Math.max(
    1,
    Math.min(options.initialDelayMs ?? DEFAULT_DELAY_MS, MAX_DELAY_MS),
  );
  const deadline = now() + windowMs;
  const seenRefsBySender = new Map<string, Set<string>>();
  const failedRefsBySender = new Map<string, Set<string>>();
  const retryAtBySender = new Map<string, Map<string, number>>();
  const readFailureCountBySender = new Map<string, Map<string, number>>();
  const failedRetryCursorBySender = new Map<string, number>();
  const batchCountBySender = new Map<string, number>();
  const refsBySender = new Map<string, readonly string[]>();
  const batchesSinceSearchBySender = new Map<string, number>();
  const refCursorBySender = new Map<string, number>();
  const codeCandidates: Array<{ code: string; receivedAt: string }> = [];
  const linkCandidates: MailMessage[] = [];
  let linkCursor = 0;
  let finalPassStarted = false;

  while (now() < deadline) {
    if (deadline - now() <= finalPassReserveMs) finalPassStarted = true;
    let pendingWork = false;
    let pendingRetryWork = false;
    for (const [senderIndex, sender] of config.senders.entries()) {
      const senderSlots = config.senders.length - senderIndex;
      const seenRefs = seenRefsBySender.get(sender) ?? new Set<string>();
      seenRefsBySender.set(sender, seenRefs);
      const failedRefs = failedRefsBySender.get(sender) ?? new Set<string>();
      failedRefsBySender.set(sender, failedRefs);
      const batchNumber = (batchCountBySender.get(sender) ?? 0) + 1;
      batchCountBySender.set(sender, batchNumber);
      const retryAt = retryAtBySender.get(sender) ?? new Map<string, number>();
      retryAtBySender.set(sender, retryAt);
      const failureCounts = readFailureCountBySender.get(sender) ?? new Map<string, number>();
      readFailureCountBySender.set(sender, failureCounts);
      if (failedRefs.size > 0) pendingRetryWork = true;
      const cachedRefs = refsBySender.get(sender);
      const hasCachedWork = cachedRefs?.some((ref) => !seenRefs.has(ref)) ?? false;
      const batchesSinceSearch = batchesSinceSearchBySender.get(sender) ?? 0;
      const reuseCached = hasCachedWork && batchesSinceSearch < 2 && deadline - now() > finalPassReserveMs;
      const availableForSender = deadline - now();
      if (availableForSender <= 0) break;
      const senderBudget = Math.max(1, availableForSender / senderSlots);
      const searchTimeout = Math.min(senderBudget, options.searchTimeoutMs ?? MAX_SEARCH_MS, MAX_SEARCH_MS);
      if (searchTimeout <= 0) break;
      let refs: readonly string[];
      if (reuseCached) {
        refs = cachedRefs as readonly string[];
        batchesSinceSearchBySender.set(sender, batchesSinceSearch + 1);
      } else {
        try {
          const result = await withDeadline(Math.min(deadline - now(), searchTimeout + 250), (signal) => client.search(
            { senders: [sender], since: triggerMs, ...(config.subjectTerms && { subjectTerms: config.subjectTerms }) },
            searchTimeout, signal,
          ));
          const freshRefs = result ?? [];
          const queuedRefs = cachedRefs?.filter((ref) => !seenRefs.has(ref)) ?? [];
          refs = [...new Set([...freshRefs, ...(cachedRefs ?? []), ...queuedRefs, ...failedRefs])];
          refsBySender.set(sender, refs);
          batchesSinceSearchBySender.set(sender, 0);
        } catch {
          const queuedRefs = [...new Set([...(cachedRefs?.filter((ref) => !seenRefs.has(ref)) ?? []), ...failedRefs])];
          if (queuedRefs.length === 0) continue;
          refs = queuedRefs;
        }
      }
      if (now() >= deadline) break;
      const usableRefs = refs.filter((ref): ref is string => typeof ref === "string" && ref.length > 0);
      if (usableRefs.length > 0) {
        const selected: string[] = [];
        const start = (refCursorBySender.get(sender) ?? 0) % usableRefs.length;
        const head = usableRefs[0] as string;
        if (!failedRefs.has(head)) selected.push(head);
        const hasUnvisited = usableRefs.some((ref) => ref !== head && !seenRefs.has(ref) && !failedRefs.has(ref));
        const failedLimit = hasUnvisited ? MAX_REFS_PER_SENDER_PER_PASS - 1 : MAX_REFS_PER_SENDER_PER_PASS;
        const failedOrder = [...failedRefs];
        const failedStart = failedOrder.length > 0
          ? (failedRetryCursorBySender.get(sender) ?? 0) % failedOrder.length
          : 0;
        for (let offset = 0; offset < failedOrder.length; offset += 1) {
          const ref = failedOrder[(failedStart + offset) % failedOrder.length] as string;
          const readyToRetry = now() >= (retryAt.get(ref) as number);
          if (selected.length >= failedLimit) break;
          if (!readyToRetry) continue;
          selected.push(ref);
        }
        if (failedOrder.length > 0) {
          failedRetryCursorBySender.set(sender, (failedStart + 1) % failedOrder.length);
        }
        for (let offset = 0; offset < usableRefs.length && selected.length < MAX_REFS_PER_SENDER_PER_PASS; offset += 1) {
          const ref = usableRefs[(start + offset) % usableRefs.length];
          if (ref && !seenRefs.has(ref) && !failedRefs.has(ref) && !selected.includes(ref)) selected.push(ref);
        }
        // Threads can receive a new message after their first successful read. Revisit
        // previously scanned refs in cursor order so a busy first thread cannot starve others.
        for (let offset = 0; offset < usableRefs.length && selected.length < MAX_REFS_PER_SENDER_PER_PASS; offset += 1) {
          const ref = usableRefs[(start + offset) % usableRefs.length];
          if (ref && seenRefs.has(ref) && !failedRefs.has(ref) && !selected.includes(ref)) selected.push(ref);
        }
        if (usableRefs.some((ref) => !seenRefs.has(ref) && !failedRefs.has(ref) && !selected.includes(ref))) pendingWork = true;
        const lastIndex = usableRefs.indexOf(selected[selected.length - 1] as string);
        refCursorBySender.set(sender, (lastIndex + 1) % usableRefs.length);
        const reads = selected.map((ref) => {
          const controller = new AbortController();
          const readBudget = Math.min(
            (deadline - now()) / senderSlots,
            Math.max(1, Math.min(options.readTimeoutMs ?? MAX_READ_MS, MAX_READ_MS)),
          );
          if (readBudget <= 0) return { ref, controller, result: Promise.resolve({ messages: [] as readonly MailMessage[], failed: true }) };
          const readTimeout = Math.max(1, readBudget - Math.min(100, readBudget / 4));
          const result = withDeadline(readBudget, (signal) => client.read(
            ref, readTimeout, AbortSignal.any([signal, controller.signal]),
          )).then((messages) => ({ messages: messages ?? [], failed: messages === undefined })).catch((error: unknown) => ({
            messages: error instanceof MailReadError ? client.partialMessagesFor?.(error.ref) ?? [] : [] as readonly MailMessage[],
            failed: true,
          }));
          return { ref, controller, result };
        });
        const pending = new Set(reads);
        while (pending.size > 0 && now() < deadline) {
          const completed = await Promise.race([...pending].map(async (read) => ({ read, outcome: await read.result })));
          pending.delete(completed.read);
          if (completed.outcome.failed) {
            failedRefs.add(completed.read.ref);
            const attempts = (failureCounts.get(completed.read.ref) ?? 0) + 1;
            failureCounts.set(completed.read.ref, attempts);
            retryAt.set(completed.read.ref, now() + Math.min(1_000 * 2 ** Math.min(attempts - 1, 5), 30_000));
            pendingRetryWork = true;
          }
          else {
            failedRefs.delete(completed.read.ref);
            failureCounts.delete(completed.read.ref);
            retryAt.delete(completed.read.ref);
            seenRefs.add(completed.read.ref);
          }
          for (const message of completed.outcome.messages) {
            if (now() >= deadline ||
              message.sender.toLowerCase() !== sender.toLowerCase() ||
              !isAfterTrigger(message, triggerMs) ||
              (config.subject !== undefined && message.subject.trim() !== config.subject) ||
              (message.authenticatedSender ?? (config.selfSent ? message.sender : undefined))?.toLowerCase() !== message.sender.toLowerCase()
            ) continue;
            const code = message.complete === false ? undefined : codeFrom(message.body, config.codePattern);
            if (code) {
              codeCandidates.push({ code, receivedAt: message.receivedAt });
              continue;
            }
            const linkPattern = config.linkPattern && new RegExp(config.linkPattern.source, config.linkPattern.flags.replace("g", "").replace("y", ""));
            if (linkPattern && hasVerificationLink(message, linkPattern)) {
              const duplicate = linkCandidates.findIndex((candidate) => candidate.ref === message.ref);
              if (duplicate < 0) linkCandidates.push(message);
              else if (
                (linkCandidates[duplicate]?.subjectIsExact === false || !linkCandidates[duplicate]?.subject.trim()) &&
                hasExactSubject(message)
              ) linkCandidates[duplicate] = message;
            }
          }
        }
        if (now() >= deadline) break;
    }
    }
    const newestCode = [...codeCandidates].sort((left, right) =>
      Date.parse(right.receivedAt) - Date.parse(left.receivedAt),
    )[0];
    if (newestCode && !pendingWork && now() < deadline) {
      clearReadState();
      return { kind: "code", code: newestCode.code };
    }
    const exactLink = linkCandidates.find((candidate) =>
      hasExactSubject(candidate),
    );
    if (exactLink && !pendingWork && !pendingRetryWork && now() < deadline) {
      clearReadState();
      return { kind: "link", sender: exactLink.sender, subject: exactLink.subject.replace(/https?:\/\/\S+/gi, "[link]") };
    }
    if (linkCandidates.length > 0) {
      let candidate: MailMessage | undefined;
      for (let offset = 0; offset < linkCandidates.length; offset += 1) {
        const index = (linkCursor + offset) % linkCandidates.length;
        const possible = linkCandidates[index];
        if (possible?.ref.startsWith("gmail:msg:")) {
          candidate = possible;
          linkCursor = (index + 1) % linkCandidates.length;
          break;
        }
      }
      if (candidate) {
        const remainingMs = Math.min(deadline - now(), Math.max(1, Math.min(options.readTimeoutMs ?? MAX_READ_MS, MAX_READ_MS)));
        if (remainingMs <= 0) break;
        try {
          const exactMessages = await withDeadline(remainingMs, (signal) => client.read(
            candidate.ref, remainingMs, signal,
          ));
          if (now() >= deadline) break;
          const exact = exactMessages?.find((item) =>
            item.ref === candidate.ref &&
            item.sender.toLowerCase() === candidate.sender.toLowerCase() &&
            item.authenticatedSender?.toLowerCase() === item.sender.toLowerCase() &&
            isAfterTrigger(item, triggerMs) &&
            config.linkPattern !== undefined &&
            hasVerificationLink(item, new RegExp(config.linkPattern.source, config.linkPattern.flags.replace("g", "").replace("y", ""))),
          );
          if (exact && hasExactSubject(exact)) {
            candidate.subject = exact.subject;
            candidate.subjectIsExact = true;
            if (!pendingWork && !pendingRetryWork) {
              clearReadState();
              return { kind: "link", sender: candidate.sender, subject: exact.subject.replace(/https?:\/\/\S+/gi, "[link]") };
            }
          }
        } catch {
          // Try the next validated message when the provider cannot retrieve this subject.
        }
      }
    }
    if (pendingWork) continue;
    const remaining = deadline - now();
    if (remaining <= 0) break;
    if (finalPassStarted) {
      delay = Math.min(delay, FINAL_POLL_INTERVAL_MS);
      await sleep(Math.min(delay, remaining));
      continue;
    }
    const waitMs = Math.max(1, Math.min(delay, remaining - finalPassReserveMs));
    await sleep(waitMs);
    delay = Math.min(delay * 2, MAX_DELAY_MS);
  }
  const deadlineCode = [...codeCandidates].sort((left, right) =>
    Date.parse(right.receivedAt) - Date.parse(left.receivedAt),
  )[0];
  if (deadlineCode) {
    clearReadState();
    return { kind: "code", code: deadlineCode.code };
  }
  const deadlineLink = linkCandidates.find((candidate) =>
    hasExactSubject(candidate),
  );
  if (deadlineLink) {
    clearReadState();
    return {
      kind: "link",
      sender: deadlineLink.sender,
      subject: deadlineLink.subject.replace(/https?:\/\/\S+/gi, "[link]"),
    };
  }
  clearReadState();
  return { kind: "ask-candidate" };
}
