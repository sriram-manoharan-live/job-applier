import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createOwnedCommand, ownedCommand, validOwnedArgs } from '../../../src/cli/commands/owned.ts';
import type { CommandContext } from '../../../src/cli/commands/types.ts';
import { loadConfig } from '../../../src/config/index.ts';

let home: string;
beforeEach(async () => { home = await mkdtemp(path.join(tmpdir(), 'ja-owned-cmd-')); });
afterEach(async () => { await rm(home, { recursive: true, force: true }); });

const command = createOwnedCommand({ home: async () => home, now: () => new Date('2026-12-14T10:00:00.000Z') });
function context(args: string[], typed?: string) {
  const input = new PassThrough();
  input.end(typed ?? '');
  const output = { write: vi.fn() };
  return { output, context: { args, io: { input, output, isTTY: typed !== undefined } } as unknown as CommandContext };
}
const said = (output: { write: ReturnType<typeof vi.fn> }) => output.write.mock.calls.map(([text]) => text as string).join('');

describe('apply owned', () => {
  it('accepts only bind <url> and status', () => {
    expect(validOwnedArgs(['bind', 'https://x'])).toBe(true);
    expect(validOwnedArgs(['status'])).toBe(true);
    for (const args of [[], ['bind'], ['bind', 'a', 'b'], ['status', 'x'], ['unbind'], ['Bind', 'x']]) expect(validOwnedArgs(args)).toBe(false);
  });

  it('binds after the candidate types yes, storing the board lower-cased and the URL without query or fragment', async () => {
    const { context: ctx, output } = context(['bind', 'https://jobs.ashbyhq.com/My-Test-Board/abc-123/application?utm=1#x'], 'yes\n');
    const outcome = await command(ctx);
    expect(outcome).toMatchObject({ kind: 'review', step: 'owned' });
    expect(said(output)).toContain('ashby board "My-Test-Board"');
    expect((await loadConfig(home)).ownedBoard).toEqual({
      ats: 'ashby', board: 'my-test-board', jobUrl: 'https://jobs.ashbyhq.com/My-Test-Board/abc-123/application', confirmedAt: '2026-12-14T10:00:00.000Z',
    });
  });

  it('binds a Greenhouse board', async () => {
    const outcome = await command(context(['bind', 'https://boards.greenhouse.io/mytest/jobs/42'], 'yes\n').context);
    expect(outcome.kind).toBe('review');
    expect((await loadConfig(home)).ownedBoard).toMatchObject({ ats: 'greenhouse', board: 'mytest' });
  });

  it('stores nothing unless the answer is exactly yes', async () => {
    for (const typed of ['no\n', 'y\n', 'YES\n', '\n', '']) {
      const outcome = await command(context(['bind', 'https://boards.greenhouse.io/mytest/jobs/42'], typed).context);
      expect(outcome).toMatchObject({ kind: 'blocked', message: expect.stringContaining('not confirmed') });
    }
    expect((await loadConfig(home)).ownedBoard).toBeUndefined();
  });

  it('needs a terminal: no flag confirms for the candidate', async () => {
    const outcome = await command(context(['bind', 'https://boards.greenhouse.io/mytest/jobs/42']).context);
    expect(outcome).toMatchObject({ kind: 'blocked', message: expect.stringContaining('on a terminal') });
    expect((await loadConfig(home)).ownedBoard).toBeUndefined();
  });

  it('refuses anything that is not a Greenhouse or Ashby job', async () => {
    for (const url of [
      'https://acme.wd1.myworkdayjobs.com/en-US/ext/job/NY/Engineer_R1/apply', 'https://jobs.jobvite.com/acme/job/oX1/apply',
      'https://careers.other.test/jobs/1', 'https://boards.greenhouse.io/acme', 'http://localhost/acme/jobs/1', 'not a url',
    ]) {
      const outcome = await command(context(['bind', url], 'yes\n').context);
      expect(outcome, url).toMatchObject({ kind: 'blocked', message: expect.stringContaining('Greenhouse or Ashby') });
    }
    expect((await loadConfig(home)).ownedBoard).toBeUndefined();
  });

  it('reports the binding with the board and ATS only', async () => {
    expect((await command(context(['status']).context)).message).toContain('No test-owned board is bound');
    await command(context(['bind', 'https://boards.greenhouse.io/mytest/jobs/42'], 'yes\n').context);
    const { message } = await command(context(['status']).context);
    expect(message).toBe('Test-owned board: greenhouse mytest (bound 2026-12-14T10:00:00.000Z).');
  });

  it('uses the real home by default', async () => {
    vi.stubEnv('JOB_APPLIER_HOME', home);
    try {
      expect((await ownedCommand(context(['status']).context)).message).toContain('No test-owned board');
      expect((await ownedCommand(context(['bind', 'https://boards.greenhouse.io/mytest/jobs/42'], 'yes\n').context)).kind).toBe('review');
      expect((await loadConfig(home)).ownedBoard?.confirmedAt).toMatch(/^20\d\d-/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
