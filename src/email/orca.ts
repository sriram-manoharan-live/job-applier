import { execFile as nodeExecFile } from "node:child_process";

export interface OrcaMessage {
  ref: string;
  sender: string;
  subject: string;
  receivedAt: string;
  body: string;
}

export interface OrcaGmailClient {
  search(query: string, timeoutMs?: number): Promise<readonly string[]>;
  read(ref: string, timeoutMs?: number): Promise<readonly OrcaMessage[]>;
}

type JsonObject = Record<string, unknown>;
type ExecFile = typeof nodeExecFile;
const COMMAND_TIMEOUT_MS = 15_000;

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
  const bracketed = value.match(/^[^<>]*<([^<>]+)>$/);
  return (bracketed?.[1] ?? value).trim();
};

const run = (
  execFile: ExecFile,
  executable: string,
  args: string[],
  timeoutMs = COMMAND_TIMEOUT_MS,
) =>
  new Promise<string>((resolve, reject) => {
    execFile(
      executable,
      args,
      {
        encoding: "utf8",
        timeout: Math.max(1, Math.min(timeoutMs, COMMAND_TIMEOUT_MS)),
        maxBuffer: 1_048_576,
      },
      (error, stdout) => {
        if (error) {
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

/** Orca Gmail adapter. Arguments are passed directly to execFile, without a shell. */
export function createOrcaGmailClient(
  executable = "orca",
  execFile: ExecFile = nodeExecFile,
): OrcaGmailClient {
  return {
    async search(query, timeoutMs) {
      const output = await run(execFile, executable, [
        "gmail",
        "search",
        query,
        "--json",
      ], timeoutMs);
      const result = parse(output);
      if (!result) return [];
      const rows = Array.isArray(result.threads)
        ? result.threads
        : Array.isArray(result.messages)
          ? result.messages
          : [];
      return rows.flatMap((row) => {
        const item = object(row);
        const ref = text(item?.ref) ?? text(item?.id);
        return ref ? [ref] : [];
      });
    },
    async read(ref, timeoutMs) {
      const output = await run(execFile, executable, [
        "gmail",
        "read",
        ref,
        "--json",
      ], timeoutMs);
      const result = parse(output);
      const rows = Array.isArray(result?.messages)
        ? result.messages
        : [result];
      return rows.flatMap((row) => {
        const item = object(row);
        if (!item) return [];
        const senderValue = text(item.sender) ?? text(item.from);
        const sender = senderValue ? emailAddress(senderValue) : undefined;
        const subject = text(item.subject) ?? text(result?.subject);
        const receivedAt =
          timestamp(item.receivedAt) ??
          timestamp(item.at) ??
          timestamp(item.date) ??
          timestamp(item.internalDate);
        const body = text(item.body) ?? text(item.text) ?? text(item.snippet);
        if (!sender || !subject || !receivedAt || !body) return [];
        return [{ ref, sender, subject, receivedAt, body }];
      });
    },
  };
}
