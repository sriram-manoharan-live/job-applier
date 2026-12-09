import { execFile as nodeExecFile } from "node:child_process";

export interface OrcaMessage {
  ref: string;
  sender: string;
  subject: string;
  receivedAt: string;
  body: string;
}

export interface OrcaGmailClient {
  search(query: string): Promise<readonly string[]>;
  read(ref: string): Promise<OrcaMessage | undefined>;
}

type JsonObject = Record<string, unknown>;
type ExecFile = typeof nodeExecFile;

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

const run = (execFile: ExecFile, executable: string, args: string[]) =>
  new Promise<string>((resolve, reject) => {
    execFile(
      executable,
      args,
      { encoding: "utf8", timeout: 15_000, maxBuffer: 1_048_576 },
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
    async search(query) {
      const output = await run(execFile, executable, [
        "gmail",
        "search",
        query,
        "--json",
      ]);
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
    async read(ref) {
      const output = await run(execFile, executable, [
        "gmail",
        "read",
        ref,
        "--json",
      ]);
      const result = parse(output);
      const messages = Array.isArray(result?.messages)
        ? result.messages
        : [result];
      const item = object(messages[0]);
      if (!item) return undefined;
      const sender = text(item.sender) ?? text(item.from);
      const subject = text(item.subject);
      const receivedAt =
        text(item.receivedAt) ?? text(item.date) ?? text(item.internalDate);
      const body = text(item.body) ?? text(item.text) ?? text(item.snippet);
      if (!sender || !subject || !receivedAt || !body) return undefined;
      return { ref, sender, subject, receivedAt, body };
    },
  };
}
