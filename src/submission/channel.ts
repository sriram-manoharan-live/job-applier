import { chmod, lstat, mkdir, unlink } from 'node:fs/promises';
import net, { type Socket } from 'node:net';
import path from 'node:path';
import type { Outcome } from '../types.ts';
import type { Confirmation } from './gate.ts';

/**
 * The control channel between `apply submit` and the process holding the review window: a second
 * process cannot open the locked browser profile, so it asks the first one over a Unix socket in the
 * home folder (0700 directory, 0600 socket). Messages are one JSON object per line:
 * client `{type:'submit',company,jobId}`, server `{type:'ask',prompt}` / client `{type:'answer',value}`,
 * then server `{type:'result',outcome}`.
 */
export interface ChannelOutcome {
  kind: Outcome;
  step: string;
  message?: string;
}

/** An outcome that always says something to the candidate. */
export type Reported = ChannelOutcome & { message: string };

export type Ask = (prompt: string) => Promise<string | undefined>;
export type ChannelHandler = (request: Confirmation, ask: Ask) => Promise<ChannelOutcome>;

const MAX_LINE = 64 * 1024;
/** macOS allows 104 bytes for a socket path, Linux 108. */
const MAX_PATH = 100;
const REQUEST_TIMEOUT_MS = 5_000;
const ANSWER_TIMEOUT_MS = 10 * 60_000;

export const failed = (message: string): Reported => ({ kind: 'error', step: 'submit', message });

/** The socket of one application's review session. A prefix of the ID keeps the path short. */
export function socketPath(root: string, appId: string): string {
  const file = path.join(root, 'run', `${appId.slice(0, 24)}.sock`);
  if (Buffer.byteLength(file) > MAX_PATH) throw new Error('The home folder path is too long for the control socket');
  return file;
}

/** Reads JSON lines; `next` gives `undefined` when the peer ends, is too slow, or sends junk. */
function lineReader(socket: Socket) {
  const lines: string[] = [];
  let buffer = '';
  let ended = false;
  let wake: (() => void) | undefined;
  socket.setEncoding('utf8');
  socket.on('data', (chunk: string) => {
    buffer += chunk;
    for (let end = buffer.indexOf('\n'); end !== -1; end = buffer.indexOf('\n')) {
      lines.push(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
    }
    if (buffer.length > MAX_LINE || lines.some((line) => line.length > MAX_LINE)) socket.destroy();
    wake?.();
  });
  const end = () => { ended = true; wake?.(); };
  socket.on('close', end);
  socket.on('error', end);
  return {
    async next(timeoutMs: number): Promise<Record<string, unknown> | undefined> {
      const deadline = Date.now() + timeoutMs;
      while (!lines.length && !ended) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) return undefined;
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, remaining);
          wake = () => { clearTimeout(timer); resolve(); };
        });
      }
      const line = lines.shift();
      if (line === undefined) return undefined;
      try {
        const parsed: unknown = JSON.parse(line);
        return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
          ? parsed as Record<string, unknown> : undefined;
      } catch {
        return undefined;
      }
    },
  };
}

const send = (socket: Socket, message: object) => { socket.write(`${JSON.stringify(message)}\n`); };
const text = (value: unknown) => typeof value === 'string' ? value : undefined;

async function serve(socket: Socket, handler: ChannelHandler, requestTimeoutMs: number): Promise<void> {
  const lines = lineReader(socket);
  try {
    const request = await lines.next(requestTimeoutMs);
    const company = text(request?.['company']);
    const jobId = text(request?.['jobId']);
    if (request?.['type'] !== 'submit' || company === undefined || jobId === undefined) return;
    const ask: Ask = async (prompt) => {
      send(socket, { type: 'ask', prompt });
      const reply = await lines.next(ANSWER_TIMEOUT_MS);
      return reply?.['type'] === 'answer' ? text(reply['value']) : undefined;
    };
    const sessionId = text(request?.['sessionId']);
    send(socket, { type: 'result', outcome: await handler({ company, jobId, ...(sessionId !== undefined && { sessionId }) }, ask).catch(() => failed('The review session failed.')) });
  } finally {
    socket.end();
  }
}

/** Whether something is listening on the socket. */
function listening(file: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = net.connect(file);
    probe.once('connect', () => { probe.destroy(); resolve(true); });
    probe.once('error', () => resolve(false));
  });
}

/**
 * The socket's folder must be a real directory of this user that nobody else can enter: that is what
 * keeps the socket private between `listen` and `chmod`. `mkdir` leaves an existing folder as it is.
 */
async function ownPrivateDirectory(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const stats = await lstat(dir);
  if (!stats.isDirectory() || stats.uid !== process.getuid!()) {
    throw new Error(`${dir} is not a folder of this user`);
  }
  await chmod(dir, 0o700);
}

export interface Channel {
  close(): Promise<void>;
}

/** Serves `handler` on the application's socket until closed. A leftover socket file is replaced. */
export async function openChannel(
  file: string, handler: ChannelHandler, requestTimeoutMs = REQUEST_TIMEOUT_MS,
): Promise<Channel> {
  await ownPrivateDirectory(path.dirname(file));
  if (await listening(file)) throw new Error('Another session already controls this application');
  await unlink(file).catch(() => undefined);
  const open = new Set<Socket>();
  const serving = new Set<Promise<void>>();
  const server = net.createServer((socket) => {
    open.add(socket);
    socket.once('close', () => open.delete(socket));
    const served = serve(socket, handler, requestTimeoutMs).finally(() => serving.delete(served));
    serving.add(served);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(file, resolve);
  });
  await chmod(file, 0o600);
  return {
    // A submission still running finishes, and records what it did, before the caller ends the session.
    async close() {
      const stopped = new Promise<void>((resolve) => { server.close(() => resolve()); });
      for (const socket of open) socket.destroy();
      await Promise.allSettled([stopped, ...serving]);
      await unlink(file).catch(() => undefined);
    },
  };
}

/**
 * Asks the review session behind `file` to submit. `undefined` when no session is listening.
 * The session's questions (a verification code) are put to `ask`.
 */
export async function requestSubmit(file: string, request: Confirmation, ask: Ask): Promise<ChannelOutcome | undefined> {
  const socket = await new Promise<Socket | undefined>((resolve) => {
    const connection = net.connect(file);
    connection.once('connect', () => resolve(connection));
    connection.once('error', () => resolve(undefined));
  });
  if (!socket) return undefined;
  const lines = lineReader(socket);
  try {
    send(socket, { type: 'submit', company: request.company, jobId: request.jobId, sessionId: request.sessionId });
    for (;;) {
      const message = await lines.next(ANSWER_TIMEOUT_MS);
      if (message?.['type'] === 'result') {
        const outcome = message['outcome'] as Partial<ChannelOutcome> | undefined;
        return typeof outcome?.kind === 'string' && typeof outcome.step === 'string'
          ? { kind: outcome.kind, step: outcome.step, ...(typeof outcome.message === 'string' && { message: outcome.message }) }
          : failed('The review session sent an unreadable reply.');
      }
      if (message?.['type'] !== 'ask') return failed('The review session closed before replying.');
      send(socket, { type: 'answer', value: (await ask(text(message['prompt']) ?? '')) ?? null });
    }
  } finally {
    socket.destroy();
  }
}
