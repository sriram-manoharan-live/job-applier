import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createReportCommand, reportCommand } from '../../../src/cli/commands/report.ts';
import type { CommandContext } from '../../../src/cli/commands/types.ts';
import { ensureHome, type HomePaths } from '../../../src/home/layout.ts';
import { appendAudit, applicationId, ApplicationStore } from '../../../src/state/index.ts';
import type { AtsTarget } from '../../../src/types.ts';

/** Names a QA record must never carry. */
const target: AtsTarget = {
  ats: 'greenhouse', boardToken: 'secretco-confidential', jobId: '987654', applyUrl: 'https://boards.example/secretco-confidential/jobs/987654?gh_src=x',
};
const appId = applicationId(target);

let home: HomePaths;
let store: ApplicationStore;
beforeEach(async () => {
  home = await ensureHome(await mkdtemp(path.join(tmpdir(), 'ja-report-')));
  store = new ApplicationStore(home);
});
afterEach(async () => {
  await rm(home.root, { recursive: true, force: true });
});

const run = (id?: string) => createReportCommand({ home: async () => home })({ args: id === undefined ? [] : [id] } as unknown as CommandContext);

describe('apply report (R34)', () => {
  it('has statuses, audit outcomes and absolute screenshot paths only', async () => {
    await store.create({ target, mode: 'live', profileFingerprint: `p2:${'c'.repeat(64)}`, currentStep: 'contact' });
    await store.completeStep(appId, {
      step: 'contact', nextStep: 'review', fields: [
        { key: 'first_name', step: 'contact', label: 'First name', status: 'filled' },
        { key: 'last_name', step: 'contact', label: 'Last name', status: 'filled' },
        { key: 'linkedin', step: 'contact', label: 'LinkedIn', status: 'skipped' },
      ],
    });
    await store.update(appId, { lastResult: { status: 'submitted', step: 'submit' }, finished: true });
    await store.saveScreenshot(appId, '01-contact.png', Buffer.from('png'));
    await store.saveScreenshot(appId, '02-review.png', Buffer.from('png'));
    await writeFile(path.join(store.paths(appId).screenshots, 'notes.txt'), 'not a screenshot');
    const entry = { appId, ats: 'greenhouse', jobId: '987654', timestamp: '2026-12-14T15:00:00.000Z' } as const;
    await appendAudit(home, { ...entry, outcome: 'submitted', by: 'candidate' });
    await appendAudit(home, { ...entry, timestamp: '2026-12-14T15:05:00.000Z', outcome: 'declined' });
    await appendAudit(home, { ...entry, jobId: '1', appId: applicationId({ ...target, jobId: '1' }), outcome: 'blocked' });

    const outcome = await run(appId);
    expect(outcome).toMatchObject({ kind: 'review', appId, step: 'report' });
    const { report } = outcome;
    expect(report).toMatchObject({
      appId, ats: 'greenhouse', mode: 'live', status: 'submitted at submit', finished: true,
      audit: [{ outcome: 'submitted', by: 'candidate', at: entry.timestamp }, { outcome: 'declined', at: '2026-12-14T15:05:00.000Z' }],
    });
    expect(report!.steps).toContainEqual({ step: 'contact', completed: true, fields: { filled: 2, skipped: 1 } });
    expect(report!.screenshots).toEqual([
      path.join(store.paths(appId).screenshots, '01-contact.png'), path.join(store.paths(appId).screenshots, '02-review.png'),
    ]);
    expect(outcome.message).toContain('audit: declined at 2026-12-14T15:05:00.000Z');
    expect(outcome.message).toContain('audit: submitted by candidate at 2026-12-14T15:00:00.000Z');
    expect(outcome.message).toContain(`screenshot: ${report!.screenshots[0]}`);
    // Nothing that names the company, the posting or the person: no board, job ID, URL, field label or reason.
    const text = JSON.stringify(outcome);
    for (const secret of ['secretco', '987654', 'boards.example', 'First name']) expect(text).not.toContain(secret);
  });

  it('reports an application with no result, no audit entry and no screenshots', async () => {
    await store.create({ target, mode: 'dry-run', profileFingerprint: `p2:${'c'.repeat(64)}`, currentStep: 'start' });
    await rm(store.paths(appId).screenshots, { recursive: true, force: true });
    const { report, message } = await run(appId);
    expect(report).toMatchObject({ status: 'none', finished: false, audit: [], screenshots: [], steps: [{ step: 'start', completed: false, fields: {} }] });
    expect(message).toContain('greenhouse (dry-run): none\n  start: open');
  });

  it('rejects an unknown or malformed application ID', async () => {
    expect(await run('a'.repeat(64))).toMatchObject({ kind: 'error', step: 'report' });
    expect(await run('../escape')).toMatchObject({ kind: 'error' });
  });

  it('reads the home directory from the environment by default', async () => {
    vi.stubEnv('JOB_APPLIER_HOME', home.root);
    await store.create({ target, mode: 'dry-run', profileFingerprint: `p2:${'c'.repeat(64)}`, currentStep: 'start' });
    expect(await reportCommand({ args: [appId] } as unknown as CommandContext)).toMatchObject({ kind: 'review', appId });
    vi.unstubAllEnvs();
  });
});
