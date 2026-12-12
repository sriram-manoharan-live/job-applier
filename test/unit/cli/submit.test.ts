import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSubmitCommand, submitCommand } from '../../../src/cli/commands/submit.ts';
import type { CommandContext } from '../../../src/cli/commands/types.ts';
import { ensureHome, type HomePaths } from '../../../src/home/layout.ts';
import { ApplicationStore } from '../../../src/state/index.ts';
import { openChannel, socketPath, type Channel, type ChannelHandler } from '../../../src/submission/channel.ts';
import { appId, target } from '../submission/support.ts';

let home: HomePaths;
let channel: Channel | undefined;
beforeEach(async () => {
  home = await ensureHome(await mkdtemp(path.join(tmpdir(), 'ja-submit-')));
  const store = new ApplicationStore(home);
  await store.create({ target, mode: 'live', profileFingerprint: `p2:${'b'.repeat(64)}`, currentStep: 'review' });
  await store.update(appId, {
    session: {
      id: '33333333-3333-4333-8333-333333333333', pid: process.pid,
      startedAt: '2026-12-09T11:00:00.000Z', reviewReachedAt: '2026-12-09T11:30:00.000Z',
    },
  });
});
afterEach(async () => {
  await channel?.close();
  channel = undefined;
  await rm(home.root, { recursive: true, force: true });
});

const command = createSubmitCommand({ home: async () => home, now: () => new Date('2026-12-09T12:00:00.000Z') });

function context(overrides: Partial<CommandContext> & { typed?: string } = {}) {
  const input = new PassThrough();
  input.end(overrides.typed ?? '');
  const output = { write: vi.fn() };
  const { typed, ...rest } = overrides;
  void typed;
  return {
    output,
    context: {
      command: 'submit', args: [appId], options: {}, mode: 'live', profilePath: '/p', profile: {} as never,
      io: { input, output, isTTY: false }, protect: vi.fn(), ...rest,
    } as CommandContext,
  };
}
const confirmed = { company: 'Acme-Corp', 'job-id': '4012' };
const audit = async () => (await readFile(path.join(home.root, 'audit.log'), 'utf8').catch(() => ''))
  .split('\n').filter(Boolean).map((line) => (JSON.parse(line) as { outcome: string }).outcome);
const serve = async (handler: ChannelHandler) => { channel = await openChannel(socketPath(home.root, appId), handler); };

describe('apply submit', () => {
  it('rejects an application that is not stored', async () => {
    expect(await command(context({ args: ['a'.repeat(64)] }).context)).toMatchObject({ kind: 'error', message: 'No stored application has that ID' });
    expect(await command(context({ args: ['nope'] }).context)).toMatchObject({ kind: 'error' });
    expect(await audit()).toEqual([]);
  });

  it('refuses a dummy profile and a dry run without contacting the session, and audits both', async () => {
    const handler = vi.fn<ChannelHandler>(async () => ({ kind: 'review', step: 'submitted' }));
    await serve(handler);
    const dummy = await command(context({ profile: { dummy: true } as never, options: confirmed }).context);
    expect(dummy).toMatchObject({ kind: 'blocked', appId, message: expect.stringContaining('dummy profile never submits') });
    expect(await command(context({ mode: 'dry-run', options: confirmed }).context)).toMatchObject({ kind: 'blocked' });
    expect(handler).not.toHaveBeenCalled();
    expect(await audit()).toEqual(['blocked', 'blocked']);
  });

  it('refuses a session whose process is gone, before connecting', async () => {
    const handler = vi.fn<ChannelHandler>(async () => ({ kind: 'review', step: 'submitted' }));
    await serve(handler);
    const stale = createSubmitCommand({ home: async () => home, isAlive: () => false });
    expect(await stale(context({ options: confirmed }).context)).toMatchObject({
      kind: 'blocked', message: expect.stringContaining('No review session is open'),
    });
    expect(handler).not.toHaveBeenCalled();
    expect(await audit()).toEqual(['blocked']);
  });

  it('refuses when nothing is listening for the application', async () => {
    expect(await command(context({ options: confirmed }).context)).toMatchObject({
      kind: 'blocked', appId, message: expect.stringContaining('No review session is open'),
    });
    expect(await audit()).toEqual(['blocked']);
  });

  it('asks the session to submit with the options, and returns its outcome', async () => {
    const handler = vi.fn<ChannelHandler>(async () => ({ kind: 'review', step: 'submitted', message: 'Submitted.' }));
    await serve(handler);
    expect(await command(context({ options: confirmed }).context)).toEqual({ kind: 'review', appId, step: 'submitted', message: 'Submitted.' });
    expect(handler).toHaveBeenCalledWith(
      { company: 'Acme-Corp', jobId: '4012', sessionId: '33333333-3333-4333-8333-333333333333' }, expect.any(Function),
    );
  });

  it('needs the confirmation as options or on a terminal', async () => {
    await serve(async () => ({ kind: 'review', step: 'submitted' }));
    for (const options of [{}, { company: 'Acme-Corp' }, { 'job-id': '4012' }]) {
      expect(await command(context({ options }).context)).toMatchObject({ kind: 'blocked', message: expect.stringContaining('--company and --job-id') });
    }
    expect(await audit()).toEqual(['blocked', 'blocked', 'blocked']);
  });

  it('types the confirmation on a terminal, and answers the session\'s questions there', async () => {
    const handler: ChannelHandler = async (request, ask) => ({
      kind: 'needs-input', step: 'verification', message: `${request.company}|${request.jobId}|${await ask('Code: ')}`,
    });
    await serve(handler);
    const terminal = context({ typed: 'Acme-Corp\n4012\n482691\n' });
    terminal.context.io.isTTY = true;
    expect(await command(terminal.context)).toMatchObject({ kind: 'needs-input', message: 'Acme-Corp|4012|482691' });
    const shown = terminal.output.write.mock.calls.map(([text]) => text as string).join('');
    expect(shown).toContain('retype the company name (Acme-Corp) and job ID (4012)');
    expect(shown).toContain('Code: ');
  });

  it('stops when the terminal input ends before the confirmation is complete', async () => {
    for (const typed of ['', 'Acme-Corp\n']) {
      const terminal = context({ typed });
      terminal.context.io.isTTY = true;
      expect(await command(terminal.context)).toMatchObject({ kind: 'blocked', message: expect.stringContaining('Input ended') });
    }
  });

  it('gives a session\'s question no answer without a terminal', async () => {
    let asked: string | undefined = 'unset';
    await serve(async (_request, ask) => { asked = await ask('Code: '); return { kind: 'review', step: 'submitted' }; });
    await command(context({ options: confirmed }).context);
    expect(asked).toBeUndefined();
  });

  it('is registered with the real home and clock', () => {
    expect(submitCommand).toBeTypeOf('function');
  });
});
