import { execFile as nodeExecFile } from "node:child_process";
import { performance } from "node:perf_hooks";

export interface OrcaMessage {
  ref: string;
  sender: string;
  subject: string;
  receivedAt: string;
  body: string;
  complete?: boolean;
  subjectIsExact?: boolean;
  /** RFC5322 address Orca independently verifies for this message (DKIM/DMARC aligned). */
  authenticatedSender?: string;
  /** URLs extracted from this message's HTML link attributes by Orca. */
  links?: readonly OrcaLink[];
}

export interface OrcaLink {
  url: string;
  text?: string;
}

export interface OrcaGmailClient {
  createReadScope?(): OrcaGmailClient;
  search(query: string, timeoutMs?: number, signal?: AbortSignal): Promise<readonly string[]>;
  read(ref: string, timeoutMs?: number, signal?: AbortSignal): Promise<readonly OrcaMessage[]>;
  partialMessagesFor?(ref: string): readonly OrcaMessage[];
  clearReadState?(): void;
}

export class OrcaReadError extends Error {
  readonly ref: string;

  constructor(message: string, ref: string) {
    super(message);
    this.name = "OrcaReadError";
    this.ref = ref;
  }
}

type JsonObject = Record<string, unknown>;
type ExecFile = typeof nodeExecFile;
const COMMAND_TIMEOUT_MS = 15_000;
const MAX_OPERATION_TIMEOUT_MS = 14_000;
const SEARCH_READ_RESERVE_MS = 1_000;

const object = (value: unknown): JsonObject | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : undefined;

const envelope = (value: unknown): JsonObject | undefined => {
  const root = object(value);
  return object(root?.result) ?? root;
};

const text = (value: unknown): string | undefined =>
  typeof value === "string" ? value : undefined;

const coordinate = (value: unknown): number | undefined => {
  if (typeof value === "number") return value;
  if (typeof value !== "string" || !/^\d+$/.test(value)) return undefined;
  return Number(value);
};

const timestamp = (value: unknown): string | undefined => {
  const raw = text(value);
  const numeric =
    typeof value === "number"
      ? value
      : raw && /^\d{10,}$/.test(raw)
        ? Number(raw)
        : undefined;
  if (numeric !== undefined) {
    const milliseconds = Math.abs(numeric) < 100_000_000_000 ? numeric * 1000 : numeric;
    const date = new Date(milliseconds);
    return Number.isFinite(date.getTime()) ? date.toISOString() : undefined;
  }
  if (!raw) return undefined;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : undefined;
};

const emailAddress = (sender: string): string => {
  const value = sender.trim();
  const bracketed = value.match(/^[^<>@,]*<([^<>@,]+@[^<>@,]+)>$/);
  return (bracketed?.[1] ?? value).trim();
};

class InvalidOrcaPageTokenError extends Error {}

const run = (
  execFile: ExecFile,
  executable: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal,
) =>
  new Promise<string>((resolve, reject) => {
    execFile(
      executable,
      args,
      {
        encoding: "utf8",
        timeout: Math.ceil(Math.max(1, Math.min(timeoutMs, COMMAND_TIMEOUT_MS))),
        maxBuffer: 1_048_576,
        ...(signal ? { signal } : {}),
      },
      (error, stdout, stderr) => {
        if (error) {
          const diagnostic = `${error.message} ${typeof stderr === "string" ? stderr : ""}`;
          if (/(?:invalid|expired|unknown).{0,32}(?:page token|offset)|(?:page token|offset).{0,32}(?:invalid|expired|unknown)/i.test(diagnostic)) {
            reject(new InvalidOrcaPageTokenError("Orca Gmail page token rejected"));
            return;
          }
          reject(new Error("Orca Gmail command failed"));
          return;
        }
        resolve(stdout);
      },
    );
  });

const parse = (raw: string): JsonObject | undefined => {
  try {
    return envelope(JSON.parse(raw) as unknown);
  } catch {
    return undefined;
  }
};

const operationDeadline = (timeoutMs: number | undefined, now: () => number): number =>
  now() +
  Math.max(
    1,
    Math.min(timeoutMs ?? COMMAND_TIMEOUT_MS, MAX_OPERATION_TIMEOUT_MS),
  );

const remaining = (deadline: number, now: () => number): number => deadline - now();

const messageFrom = (
  threadRef: string,
  row: unknown,
  threadSubject: string | undefined,
): OrcaMessage | undefined => {
  const item = object(row);
  if (!item) return undefined;
  const senderValue = text(item.sender) ?? text(item.from);
  const sender = senderValue ? emailAddress(senderValue) : undefined;
  const messageSubject = text(item.subject)?.trim();
  const subject = messageSubject ?? threadSubject ?? "";
  // Gmail's Date header is sender-controlled; use only receipt-time fields.
  const receivedAt = timestamp(item.receivedAt) ?? timestamp(item.at) ?? timestamp(item.internalDate);
  const links = Array.isArray(item.links)
    ? item.links.flatMap((link): OrcaLink[] => {
      if (typeof link === "string") return [{ url: link }];
      const value = object(link);
      const url = text(value?.url) ?? text(value?.href);
      return url ? [{ url, ...(text(value?.text) ? { text: text(value?.text) } : {}) }] : [];
    })
    : undefined;
  const body = text(item.body) ?? text(item.text) ?? text(item.snippet) ?? (links && links.length > 0 ? "" : undefined);
  if (!sender || !receivedAt || body === undefined) return undefined;
  const messageRef = text(item.ref) ?? threadRef;
  const complete = item.part === undefined && item.snippet === undefined && (
    typeof item.body === "string" ||
    ((links?.length ?? 0) > 0 && item.text === undefined)
  );
  return {
    ref: messageRef,
    sender,
    subject,
    receivedAt,
    body,
    ...(complete ? {} : { complete: false }),
    ...(text(item.authenticatedSender) ? { authenticatedSender: emailAddress(text(item.authenticatedSender) as string) } : {}),
    ...(links ? { links } : {}),
    ...(messageSubject !== undefined || threadRef.startsWith("gmail:msg:")
      ? { subjectIsExact: true }
      : { subjectIsExact: false }),
  };
};

/** Orca Gmail adapter. Arguments are passed directly to execFile, without a shell. */
export function createOrcaGmailClient(
  executable = "orca",
  execFile: ExecFile = nodeExecFile,
  now: () => number = () => performance.now(),
): OrcaGmailClient {
  type FragmentState = { message: OrcaMessage; total: number; chunks: Map<number, { end: number; body: string }> };
  type ReadState = {
    messages: Map<string, OrcaMessage>;
    fragments: Map<string, FragmentState>;
    seenOffsets: Set<string>;
    subject?: string;
    offset?: string;
  };
  let readStates = new Map<string, ReadState>();
  const searchPageByQuery = new Map<string, string>();
  return {
    createReadScope() {
      return createOrcaGmailClient(executable, execFile, now);
    },
    clearReadState() {
      readStates = new Map<string, ReadState>();
      searchPageByQuery.clear();
    },
    partialMessagesFor(ref) {
      return [...(readStates.get(ref)?.messages.values() ?? [])];
    },
    async search(query, timeoutMs, signal) {
      const deadline = operationDeadline(timeoutMs, now);
      const refs = new Set<string>();
      const seenTokens = new Set<string>();
      let pageToken: string | undefined;
      let resumeToken = searchPageByQuery.get(query);
      let firstPageRead = false;
      const reserveMs = Math.min(SEARCH_READ_RESERVE_MS, Math.max(1, (timeoutMs ?? COMMAND_TIMEOUT_MS) / 4));
      while (remaining(deadline, now) > 0) {
        const args = ["gmail", "search", query, "--limit", "50"];
        if (pageToken) args.push("--page", pageToken);
        args.push("--json");
        const remainingMs = remaining(deadline, now);
        const commandBudget = pageToken ? remainingMs - reserveMs : remainingMs;
        if (commandBudget <= 0) return [...refs];
        let output: string;
        try {
          output = await run(execFile, executable, args, commandBudget, signal);
        } catch (error) {
          if (error instanceof InvalidOrcaPageTokenError) searchPageByQuery.delete(query);
          else if (pageToken) searchPageByQuery.set(query, pageToken);
          if (refs.size > 0) return [...refs];
          throw error;
        }
        const result = parse(output);
        if (!result) return [...refs];
        const rows = Array.isArray(result.threads)
          ? result.threads
          : Array.isArray(result.messages)
            ? result.messages
            : [];
        for (const row of rows) {
          const item = object(row);
          const ref = text(item?.ref) ?? text(item?.id);
          if (ref) refs.add(ref);
        }
        const next = text(result.nextPageToken);
        if (!firstPageRead) {
          firstPageRead = true;
          pageToken = resumeToken ?? next;
          resumeToken = undefined;
        } else {
          pageToken = next;
        }
        if (!pageToken || seenTokens.has(pageToken)) {
          searchPageByQuery.delete(query);
          return [...refs];
        }
        searchPageByQuery.set(query, pageToken);
        seenTokens.add(pageToken);
      }
      return [...refs];
    },
    async read(ref, timeoutMs, signal) {
      const stateStore = readStates;
      const deadline = operationDeadline(timeoutMs, now);
      const state = stateStore.get(ref) ?? {
        messages: new Map<string, OrcaMessage>(),
        fragments: new Map<string, FragmentState>(),
        seenOffsets: new Set<string>(),
      };
      const { messages, fragments, seenOffsets } = state;
      let subject = state.subject;
      let offset = state.offset;
      while (remaining(deadline, now) > 0) {
        const args = ["gmail", "read", ref];
        if (offset) args.push("--offset", offset);
        args.push("--json");
        let output: string;
        try {
          output = await run(execFile, executable, args, remaining(deadline, now), signal);
        } catch (error) {
          const rejectedOffset = error instanceof InvalidOrcaPageTokenError && offset !== undefined;
          if (rejectedOffset) {
            offset = undefined;
            seenOffsets.clear();
            state.subject = subject;
            state.offset = undefined;
            stateStore.set(ref, state);
          }
          if (messages.size > 0 || offset !== undefined || rejectedOffset) {
            state.subject = subject;
            state.offset = offset;
            stateStore.set(ref, state);
            throw new OrcaReadError("Orca Gmail read was incomplete", ref);
          }
          throw error;
        }
        const result = parse(output);
        if (!result) {
          if (offset !== undefined) {
            state.subject = subject;
            state.offset = offset;
            stateStore.set(ref, state);
            throw new OrcaReadError("Orca Gmail read was incomplete", ref);
          }
          break;
        }
        subject ??= text(result.subject);
        const rows = Array.isArray(result.messages) ? result.messages : [result];
        rows.forEach((row, index) => {
          const message = messageFrom(ref, row, subject);
          if (!message) return;
          const item = object(row);
          const part = object(item?.part);
          if (part) {
            const from = coordinate(part.from);
            const to = coordinate(part.to);
            const total = coordinate(part.of);
            if (
              from === undefined || to === undefined || total === undefined ||
              !Number.isInteger(from) || !Number.isInteger(to) || !Number.isInteger(total) ||
              from < 0 || to <= from || total < to || message.body.length !== to - from
            ) return;
            const identity = text(item?.ref);
            if (!identity) return;
            const partial = fragments.get(identity) ?? { message, total, chunks: new Map() };
            if (partial.total !== total) return;
            partial.chunks.set(from, { end: to, body: message.body });
            fragments.set(identity, partial);
            const chunks = [...partial.chunks.entries()].sort(([a], [b]) => a - b);
            let cursor = 0;
            let assembled = "";
            for (const [start, chunk] of chunks) {
              if (start !== cursor) break;
              assembled += chunk.body;
              cursor = chunk.end;
            }
            if (cursor === total && assembled.length === total) {
              messages.set(identity, { ...message, body: assembled, complete: true });
            }
            return;
          }
          const key = text(item?.ref) ?? `${offset ?? "first"}:${index}`;
          const prior = messages.get(key);
          if (!prior || prior.complete === false || message.complete === true) messages.set(key, message);
        });
        const nextOffset = result.nextOffset;
        if (typeof nextOffset !== "string" && typeof nextOffset !== "number") {
          offset = undefined;
          break;
        }
        const next = String(nextOffset);
        if (!next || seenOffsets.has(next)) {
          offset = undefined;
          break;
        }
        seenOffsets.add(next);
        offset = next;
        state.subject = subject;
        state.offset = offset;
      }
      if (offset) {
        state.subject = subject;
        state.offset = offset;
        stateStore.set(ref, state);
        throw new OrcaReadError("Orca Gmail read was incomplete", ref);
      }
      stateStore.delete(ref);
      return [...messages.values()];
    },
  };
}
