import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActionGuard } from '../../src/browser/guard.ts';
import { createWorkdayDriver, dangerousActions } from '../../src/drivers/workday/index.ts';
import { ProfileSchema } from '../../src/profile/index.ts';
import type { RunContext, RunMode, StepResult } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const server = useFixtureServer();
const { openFixture } = useFixtureBrowser(server);

let directory: string;
let resume: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'workday-start-'));
  resume = path.join(directory, 'resume.pdf');
  await writeFile(resume, '%PDF-1.4 synthetic');
});
afterEach(() => rm(directory, { recursive: true, force: true }));

const warn = vi.fn();
const driver = createWorkdayDriver({ timeoutMs: 3_000 });
const open = async (query = '') => (await openFixture(`/workday/apply.html?step=start${query}`)).page;
const clicks = (page: Page) => page.evaluate<string[]>('window.__fixture.clicks');

function runContext(page: Page, mode: RunMode): RunContext {
  return {
    page, guard: createActionGuard({ mode, logger: { warn }, dangerousActions }), mode, appId: 'app',
    profile: ProfileSchema.parse({ ...syntheticProfile(), resumePath: resume }),
    target: { ats: 'workday', tenant: 'acme', jobId: 'R1', applyUrl: page.url() },
  };
}

async function drive(context: RunContext) {
  const results: StepResult[] = [];
  let error: unknown;
  try {
    for await (const result of driver.steps(context)) results.push(result);
  } catch (caught) {
    error = caught;
  }
  return { results, error };
}

describe('the Workday "Start Your Application" page (SRI-96)', () => {
  it('clicks only Apply Manually, then carries on to the account wall: blocked:account-required in a dry run', async () => {
    const page = await open();
    const { results, error } = await drive(runContext(page, 'dry-run'));
    expect(error).toBeUndefined();
    expect(results).toEqual([
      expect.objectContaining({ kind: 'filled', step: 'start', fields: [expect.objectContaining({ key: 'start', status: 'skipped' })] }),
      expect.objectContaining({ kind: 'blocked', reason: 'account-required' }),
    ]);
    // Never Autofill with Resume (it uploads the resume) and never Use My Last Application.
    expect(await clicks(page)).toEqual(['apply-manually']);
  });

  it('goes on from the start page to Review without an account wall when the session is signed in', async () => {
    const page = await open('&signedin=1');
    const { results, error } = await drive(runContext(page, 'dry-run'));
    expect(error).toBeUndefined();
    expect(results[0]).toMatchObject({ kind: 'filled', step: 'start' });
    expect(results.map((result) => ('step' in result ? result.step : ''))).toContain('my-information');
    expect(await clicks(page)).toEqual(expect.arrayContaining(['apply-manually']));
    expect(await clicks(page)).not.toContain('autofillWithResume');
    expect(await clicks(page)).not.toContain('submit');
  });

  it('blocks, naming the tenant, when Apply Manually does not leave the start page', async () => {
    const page = await open('&stuck=1');
    const { results } = await drive(runContext(page, 'dry-run'));
    expect(results).toEqual([
      { kind: 'blocked', reason: 'login-required', detail: expect.stringContaining('did not leave the start page') },
    ]);
  });
});
