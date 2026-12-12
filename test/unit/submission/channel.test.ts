import { chmod, mkdir, mkdtemp, rm, stat, symlink, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openChannel, requestSubmit, socketPath, type Channel, type ChannelHandler } from '../../../src/submission/channel.ts';

let root: string;
let file: string;
const channels: Channel[] = [];
const request = { company: 'acme', jobId: '1' };

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'ja-ch-'));
  file = socketPath(root, 'ab'.repeat(32));
});
afterEach(async () => {
  await Promise.all(channels.splice(0).map((channel) => channel.close()));
  await rm(root, { recursive: true, force: true });
});

async function serving(handler: ChannelHandler, timeout?: number) {
  const channel = await openChannel(file, handler, timeout);
  channels.push(channel);
  return channel;
}

/** A raw server that sends fixed lines to whoever connects, for a client that must not trust it. */
async function scripted(replies: string[]) {
  await mkdir(path.dirname(file), { recursive: true });
  const server = net.createServer((socket) => {
    socket.once('data', () => { for (const reply of replies) socket.write(`${reply}\n`); socket.end(); });
  });
  await new Promise<void>((resolve) => server.listen(file, resolve));
  channels.push({ close: () => new Promise((resolve) => server.close(() => resolve())) });
}

/** A raw client: sends `chunks` to the server and resolves with what it said back. */
function rawClient(chunks: string[]): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect(file, () => { for (const chunk of chunks) socket.write(chunk); });
    let received = '';
    socket.setEncoding('utf8');
    socket.on('data', (data: string) => { received += data; });
    socket.on('close', () => resolve(received));
    socket.on('error', () => resolve(received));
  });
}

describe('socketPath', () => {
  it('keeps the name short, under a run directory', () => {
    expect(file).toBe(path.join(root, 'run', `${'ab'.repeat(12)}.sock`));
  });

  it('refuses a home folder whose socket path could not be bound', () => {
    expect(() => socketPath(`/${'x'.repeat(90)}`, 'a'.repeat(64))).toThrow(/too long/);
  });
});

describe('the channel', () => {
  it('serves the request to the handler and returns its outcome', async () => {
    const handler = vi.fn<ChannelHandler>(async () => ({ kind: 'review', step: 'submitted', message: 'Submitted.' }));
    await serving(handler);
    expect(await requestSubmit(file, request, async () => undefined)).toEqual({ kind: 'review', step: 'submitted', message: 'Submitted.' });
    expect(handler).toHaveBeenCalledWith(request, expect.any(Function));
  });

  it('keeps the socket private to the owner', async () => {
    await serving(async () => ({ kind: 'review', step: 's' }));
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(path.dirname(file))).mode & 0o777).toBe(0o700);
  });

  it('tightens a run folder that is open to others, and refuses one that is not a real folder', async () => {
    await mkdir(path.dirname(file), { recursive: true });
    await chmod(path.dirname(file), 0o777);
    await serving(async () => ({ kind: 'review', step: 's' }));
    expect((await stat(path.dirname(file))).mode & 0o777).toBe(0o700);
    await Promise.all(channels.splice(0).map((channel) => channel.close()));
    await rm(path.dirname(file), { recursive: true });
    const elsewhere = await mkdtemp(path.join(tmpdir(), 'ja-el-'));
    await symlink(elsewhere, path.dirname(file));
    await expect(openChannel(file, async () => ({ kind: 'review', step: 's' }))).rejects.toThrow('is not a folder of this user');
    await rm(elsewhere, { recursive: true, force: true });
  });

  it('relays the session\'s questions to the client, and its answers back', async () => {
    const handler: ChannelHandler = async (_request, ask) => {
      const first = await ask('Code: ');
      const second = await ask('Again: ');
      return { kind: 'review', step: 'submitted', message: `${first}/${second}` };
    };
    await serving(handler);
    const answers = new Map([['Code: ', '482691']]);
    const ask = vi.fn(async (prompt: string) => answers.get(prompt));
    expect(await requestSubmit(file, request, ask)).toMatchObject({ message: '482691/undefined' });
    expect(ask.mock.calls).toEqual([['Code: '], ['Again: ']]);
  });

  it('answers a handler that fails with an error, not a crash', async () => {
    await serving(async () => { throw new Error('boom'); });
    expect(await requestSubmit(file, request, async () => undefined)).toEqual({
      kind: 'error', step: 'submit', message: 'The review session failed.',
    });
  });

  it('replaces a socket file left by a dead session, and removes it on close', async () => {
    // A killed process leaves its socket file behind with nothing listening on it.
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, '');
    const channel = await openChannel(file, async () => ({ kind: 'review', step: 's' }));
    expect(await requestSubmit(file, request, async () => undefined)).toMatchObject({ kind: 'review' });
    await channel.close();
    await expect(stat(file)).rejects.toThrow();
  });

  it('lets a running submission finish before close returns', async () => {
    let finish!: () => void;
    const finished = vi.fn();
    const channel = await openChannel(file, async () => {
      await new Promise<void>((resolve) => { finish = resolve; });
      finished();
      return { kind: 'review', step: 's' };
    });
    const client = requestSubmit(file, request, async () => undefined);
    await vi.waitFor(() => expect(finish).toBeDefined());
    let closed = false;
    const closing = channel.close().then(() => { closed = true; });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closed).toBe(false);
    finish();
    await closing;
    expect(finished).toHaveBeenCalled();
    await client;
  });

  it('refuses to take over a socket that something is listening on', async () => {
    await serving(async () => ({ kind: 'review', step: 's' }));
    await expect(openChannel(file, async () => ({ kind: 'review', step: 's' }))).rejects.toThrow(/already controls/);
  });

  it('ignores anything that is not a well-formed submit request', async () => {
    const handler = vi.fn<ChannelHandler>(async () => ({ kind: 'review', step: 's' }));
    await serving(handler);
    for (const line of ['not json\n', '[1]\n', '5\n', '{"type":"other","company":"a","jobId":"b"}\n', '{"type":"submit","company":1,"jobId":"b"}\n', '{"type":"submit","company":"a"}\n']) {
      expect(await rawClient([line])).toBe('');
    }
    expect(handler).not.toHaveBeenCalled();
  });

  it('reads a request that arrives in pieces', async () => {
    await serving(async () => ({ kind: 'review', step: 's' }));
    expect(await rawClient(['{"type":"sub', 'mit","company":"a",', '"jobId":"b"}\n'])).toContain('"type":"result"');
  });

  it('drops a client that sends too much, or too slowly', async () => {
    const handler = vi.fn<ChannelHandler>(async () => ({ kind: 'review', step: 's' }));
    await serving(handler, 100);
    expect(await rawClient(['x'.repeat(70_000)])).toBe('');
    expect(await rawClient([`${'x'.repeat(70_000)}\n`])).toBe('');
    expect(await rawClient([])).toBe('');
    expect(handler).not.toHaveBeenCalled();
  });

  it('treats an answer that is not an answer as no answer', async () => {
    let answered: string | undefined = 'unset';
    await serving(async (_request, ask) => {
      answered = await ask('Q: ');
      return { kind: 'review', step: 's' };
    });
    await rawClient(['{"type":"submit","company":"a","jobId":"b"}\n', '{"type":"nonsense"}\n']);
    expect(answered).toBeUndefined();
  });
});

describe('requestSubmit', () => {
  it('reports no session when nothing listens', async () => {
    expect(await requestSubmit(file, request, async () => undefined)).toBeUndefined();
  });

  it('does not trust what a server sends back', async () => {
    await scripted(['{"type":"result","outcome":5}']);
    expect(await requestSubmit(file, request, async () => undefined)).toEqual({
      kind: 'error', step: 'submit', message: 'The review session sent an unreadable reply.',
    });
  });

  it('keeps an outcome without a message as it is', async () => {
    await scripted(['{"type":"result","outcome":{"kind":"blocked","step":"submit"}}']);
    expect(await requestSubmit(file, request, async () => undefined)).toEqual({ kind: 'blocked', step: 'submit' });
  });

  it('reports a session that closes without replying, or says something else', async () => {
    await scripted([]);
    expect(await requestSubmit(file, request, async () => undefined)).toMatchObject({ message: 'The review session closed before replying.' });
    await channels.pop()!.close();
    await scripted(['{"type":"hello"}']);
    expect(await requestSubmit(file, request, async () => undefined)).toMatchObject({ kind: 'error' });
  });

  it('asks without a prompt when the server sends none', async () => {
    await scripted(['{"type":"ask"}', '{"type":"result","outcome":{"kind":"review","step":"s"}}']);
    const ask = vi.fn(async () => undefined);
    await requestSubmit(file, request, ask);
    expect(ask).toHaveBeenCalledWith('');
  });
});
