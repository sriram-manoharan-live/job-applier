import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createStatusCommand, statusCommand } from '../../../src/cli/commands/status.ts';
import type { CommandContext } from '../../../src/cli/commands/types.ts';
import { ensureHome } from '../../../src/home/layout.ts';
import { ApplicationStore } from '../../../src/state/index.ts';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'ja-status-'));
  vi.stubEnv('JOB_APPLIER_HOME', root);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

const context = (...args: string[]) => ({ args } as CommandContext);
const create = (store: ApplicationStore, jobId: string) => store.create({
  target: { ats: 'greenhouse', jobId, applyUrl: 'https://boards.greenhouse.io/acme/jobs/1' },
  mode: 'dry-run', profileFingerprint: `p2:${'1'.repeat(64)}`, currentStep: 'start',
});

describe('apply status', () => {
  it('says when there is nothing, and rejects an unknown appId', async () => {
    expect(await statusCommand(context())).toMatchObject({ kind: 'review', applications: [], message: 'No applications yet.' });
    expect(await statusCommand(context('a'.repeat(64)))).toMatchObject({ kind: 'error' });
  });

  it('lists newest first, marks unreadable state and skips pruned or foreign entries', async () => {
    const home = await ensureHome(root);
    const older = await create(new ApplicationStore(home, { now: () => new Date('2026-01-01') }), '1');
    const newer = await create(new ApplicationStore(home, { now: () => new Date('2026-02-01') }), '2');
    const broken = 'b'.repeat(64);
    for (const name of [broken, 'c'.repeat(64), 'other']) await mkdir(path.join(home.applications, name), { mode: 0o700 });
    await writeFile(path.join(home.applications, broken, 'state.json'), '{', { mode: 0o600 });
    const outcome = await createStatusCommand(async () => home)(context());
    expect(outcome.applications?.map((item) => item.appId)).toEqual([newer.appId, older.appId, broken]);
    expect(outcome.applications?.[2]).toEqual({ appId: broken, invalid: true });
    expect(outcome.message).toContain(`${broken}  unreadable state`);
    expect(outcome.message).toContain('greenhouse 2  step start  no result');
  });

  it('shows one application: steps, field statuses and pending keys', async () => {
    const store = new ApplicationStore(await ensureHome(root));
    const { appId } = await create(store, '1');
    const empty = await statusCommand(context(appId));
    expect(empty.message).toContain('Completed steps: none');
    await store.update(appId, {
      fields: [{ key: 'mail', step: 'start', status: 'skipped' }],
      pendingQuestions: [{ key: 'why', label: 'Why?', type: 'text', required: true }],
      lastResult: { status: 'needs-input', step: 'start' },
    });
    const outcome = await statusCommand(context(appId));
    expect(outcome.message).toContain('needs-input at start');
    expect(outcome.message).toContain('start / mail: skipped');
    expect(outcome.message).toContain('pending: why (text)');
    expect(outcome.application).toMatchObject({ appId, jobId: '1', mode: 'dry-run' });
  });
});
