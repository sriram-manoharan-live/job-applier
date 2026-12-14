import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { offerAssistedMode } from '../../../src/cli/commands/assist.ts';
import type { CommandContext } from '../../../src/cli/commands/types.ts';
import { homePaths } from '../../../src/home/layout.ts';
import { Tracker } from '../../../src/tracker/index.ts';

// [R52] With no dependencies given, assisted mode uses the candidate's home and the operating system's opener (mocked
// here: nothing is opened during tests).
const opener = vi.hoisted(() => ({ openUrl: vi.fn(async () => undefined) }));
vi.mock('../../../src/cli/commands/portal.ts', () => opener);

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'ja-assist-defaults-'));
  vi.stubEnv('JOB_APPLIER_HOME', root);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe('[R52] assisted mode defaults', () => {
  it('tracks in the configured home and opens the posting with the system opener', async () => {
    const context = {
      command: 'apply', options: { assisted: true }, role: null,
      io: { input: new PassThrough(), output: { write: () => true }, isTTY: false },
    } as unknown as CommandContext;
    const jobUrl = 'https://www.dice.com/job-detail/1';
    const outcome = await offerAssistedMode(context, {
      kind: 'blocked', step: 'resolve', blocked: { reason: 'in-board-apply', detail: 'x' }, assist: { board: 'dice', jobUrl },
    });
    expect(outcome).toMatchObject({ kind: 'review', step: 'assisted' });
    expect(opener.openUrl).toHaveBeenCalledWith(jobUrl);
    expect(await new Tracker(homePaths(root)).get(outcome.appId!)).toMatchObject({ ats: 'dice', company: 'Dice', status: 'at-review' });
  });
});
