/* eslint-disable @typescript-eslint/no-explicit-any -- JSON files are asserted on loosely */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { launchBrowser } from '../../src/browser/launcher.ts';
import { commandRegistry } from '../../src/cli/commands/index.ts';
import { createDraftCommand } from '../../src/cli/commands/draft.ts';
import { createResumeCommand } from '../../src/cli/commands/resume.ts';
import { createRunCommand } from '../../src/cli/commands/run.ts';
import { main } from '../../src/cli/main.ts';
import { detect } from '../../src/detect/index.ts';
import { approvedKeys } from '../../src/draft/provenance.ts';
import { readDrafts } from '../../src/draft/store.ts';
import { loadDriver } from '../../src/drivers/registry.ts';
import type { EngineDeps } from '../../src/engine/run.ts';
import { ensureHome, type HomePaths } from '../../src/home/layout.ts';
import type { LlmProvider } from '../../src/llm/provider.ts';
import { createLogger, memorySink } from '../../src/log/index.ts';
import { JobRunner, startPortal, type Portal } from '../../src/portal/index.ts';
import { fileSource } from '../../src/profile/index.ts';
import { applicationId, ApplicationStore } from '../../src/state/index.ts';
import { Tracker } from '../../src/tracker/index.ts';
import type { AtsDriver, AtsTarget } from '../../src/types.ts';
import { fakeDriver } from '../fixtures/fake-driver/driver.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { fakeDrafter, grounded } from '../support/llm.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

// AI-drafted answers end to end (R46), with a fake model and the fixture ATS: draft, approve, and resume to review.
// No live model call, and nothing reaches a real employer.

const { newPage } = useFixtureBrowser();
const CHILD = fileURLToPath(new URL('../support/portal-resume-child.ts', import.meta.url));
const SECRETS = ['Zebulon', 'Quillfeather', 'zeb@quill.example', '555-0199'];

let home: HomePaths;
let portal: Portal | undefined;
const profilePath = () => path.join(home.root, 'profile.json');
const bank = async () => (JSON.parse(await readFile(profilePath(), 'utf8')) as { answers: Record<string, unknown> }).answers;

beforeEach(async () => {
  home = await ensureHome(await mkdtemp(path.join(tmpdir(), 'ja-draft-')));
  vi.stubEnv('JOB_APPLIER_HOME', home.root);
  await writeFile(profilePath(), JSON.stringify(syntheticProfile({
    dummy: true,
    person: { firstName: 'Zebulon', lastName: 'Quillfeather' },
    contact: { email: 'zeb@quill.example', phone: '+1 212 555-0199' },
    description: 'Referred by a former colleague. Can start after one month notice; prefers hybrid work.',
    links: { linkedin: 'https://linkedin.example/in/zebulon' }, location: 'Shelbyville, Exampleland',
    answers: {},
  })), { mode: 0o600 });
  await writeFile(path.join(home.root, 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
});
afterEach(async () => {
  await portal?.close();
  portal = undefined;
  vi.unstubAllEnvs();
  await rm(home.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe('[R46] the CLI: apply --draft against the fixture ATS', () => {
  const url = () => `${inject('fixtureOrigin')}/generic/form.html`;
  const target = (jobId: string): AtsTarget => ({ ats: 'greenhouse', boardToken: 'acme', jobId, applyUrl: url() });
  const NOTICE = { 'Notice period': grounded('One month', 'profile', 'Can start after one month notice', { option: 'One month' }) };

  /** The fake driver, noting what it typed into the page's notice field before review. */
  function recording(filled: string[]): AtsDriver {
    const driver = fakeDriver('needs-input');
    return {
      ...driver,
      async *steps(context) {
        for await (const step of driver.steps(context)) {
          if (step.kind === 'review') filled.push(await context.page.locator('#summary').inputValue());
          yield step;
        }
      },
    };
  }

  async function cli(args: string[], { typed, model, driver = fakeDriver('needs-input'), jobId = '1' }: { typed?: string; model: LlmProvider; driver?: AtsDriver; jobId?: string }) {
    const fixtures = fileURLToPath(new URL('../fixtures/fake-driver/', import.meta.url));
    const engine: Partial<EngineDeps> = {
      resolve: async () => target(jobId),
      getJobHints: async () => ({ open: 'unknown', expectedQuestions: [] }),
      detect: async (page) => ({ kind: 'detected', ats: 'greenhouse', via: 'page', frame: page.mainFrame() }),
      loadDriver: async (ats) => await loadDriver(ats, fixtures) && driver,
      acquireLock: async () => async () => undefined,
      launch: launchBrowser,
    };
    const draftDeps = { home: async () => home, provider: () => model };
    const out = { write: vi.fn<(text: string) => void>() };
    const err = { write: vi.fn<(text: string) => void>() };
    const input = new PassThrough();
    input.end(typed ?? '');
    const registry = {
      ...commandRegistry,
      apply: createRunCommand('review', engine, draftDeps),
      resume: createResumeCommand(engine, draftDeps),
      draft: createDraftCommand(draftDeps),
    };
    const code = await main([...args, '--json', '--headless', '--profile', profilePath()], out, err, { registry, io: { input, isTTY: typed !== undefined } });
    const stdout = out.write.mock.calls.map(([text]) => text).join('');
    return { code, stdout, stderr: err.write.mock.calls.map(([text]) => text).join(''), result: JSON.parse(stdout) as Record<string, any> };
  }

  it('drafts the pending answer, the candidate accepts it, the run resumes to review, and the next application reuses it', async () => {
    const model = fakeDrafter(NOTICE);
    const filled: string[] = [];
    const run = await cli([url(), '--draft'], { typed: 'y\na\n', model, driver: recording(filled) });
    expect(run.code).toBe(0);
    expect(run.result).toMatchObject({ status: 'review', step: 'review' });
    expect(run.stderr).toContain('Draft (high confidence): One month');
    expect(run.stderr).toContain('from your profile: "Can start after one month notice"');
    expect(filled).toEqual(['One month']);
    expect(await bank()).toEqual({ 'notice period': 'One month' });
    expect(await approvedKeys(home, 'profile')).toEqual(['notice period']);
    // Only counts reach stdout; no profile value is printed.
    for (const secret of SECRETS) expect(run.stdout).not.toContain(secret);

    // A second application asks the same question: the approved answer fills it, with no model call and no question.
    const second = await cli([url(), '--draft'], { typed: '', model, jobId: '2' });
    expect(second.code).toBe(0);
    expect(second.result).not.toHaveProperty('pendingQuestions');
    expect(model.calls).toHaveLength(1);
  }, 120_000);

  it('never fills a rejected draft: the candidate\'s own answer is the one typed into the form', async () => {
    const filled: string[] = [];
    const run = await cli([url(), '--draft'], { typed: 'y\nr\n1\n', model: fakeDrafter(NOTICE), driver: recording(filled) });
    expect(run.code).toBe(0);
    expect(filled).toEqual(['Two weeks']);
    expect(await bank()).toEqual({ 'notice period': 'Two weeks' });
    expect(await approvedKeys(home, 'profile')).toEqual([]);
    const appId = applicationId(target('1'));
    expect((await readDrafts(new ApplicationStore(home), appId))?.drafts[0]).toMatchObject({ status: 'rejected' });
  }, 120_000);

  it('without approval nothing is filled: `apply draft --yes` only drafts, and `resume` without an answer stays at needs-input', async () => {
    const stopped = await cli([url()], { model: fakeDrafter(NOTICE) });
    expect(stopped.code).toBe(10);
    const appId = applicationId(target('1'));
    const drafted = await cli(['draft', appId, '--yes'], { model: fakeDrafter(NOTICE) });
    expect(drafted.result['drafts']).toEqual([{ key: 'notice period', status: 'drafted', confidence: 'high', sources: 1 }]);
    expect(await bank()).toEqual({});
    const resumed = await cli(['resume', appId, '--draft'], { model: fakeDrafter(NOTICE) });
    expect(resumed.code).toBe(10);
    expect(resumed.stderr).toContain('Some answers still need you');
    // Approved afterwards, the same resume reaches review.
    await cli(['draft', appId, '--accept', 'all'], { model: fakeDrafter(NOTICE) });
    const done = await cli(['resume', appId, '--draft'], { model: fakeDrafter(NOTICE) });
    expect(done.code).toBe(0);
    expect(done.result).toMatchObject({ status: 'review' });
  }, 120_000);
});

describe('[R46] the portal: Draft answers, approve, Resume', () => {
  const applyUrl = () => `${inject('fixtureOrigin')}/greenhouse/extra.html`;
  const target = (): AtsTarget => ({ ats: 'greenhouse', boardToken: 'acme', jobId: '1', applyUrl: applyUrl() });

  it('drafts the fixture\'s questions on confirmation, the candidate accepts one and edits one, and Resume reaches review', async () => {
    const engine: Partial<EngineDeps> = {
      resolve: async () => target(), getJobHints: async () => ({ open: 'unknown', expectedQuestions: [] }),
      detect, loadDriver: (ats) => loadDriver(ats), acquireLock: async () => async () => undefined, launch: launchBrowser,
    };
    const input = new PassThrough();
    input.end();
    const out = { write: vi.fn() };
    expect(await main([applyUrl(), '--json', '--headless', '--profile', profilePath()], out, { write: vi.fn() },
      { registry: { ...commandRegistry, apply: createRunCommand('review', engine) }, io: { input, isTTY: false } })).toBe(10);
    const appId = applicationId(target());

    const model = fakeDrafter((request) => {
      if (request.question.includes('How did you hear')) return grounded('Referral', 'profile', 'Referred by a former colleague', { option: 'Referral' });
      if (request.question.includes('work arrangement')) return grounded('Hybrid', 'profile', 'prefers hybrid work', { option: 'Hybrid', confidence: 'medium' });
      return { answer: '', option: null, confidence: 'low', sources: [], needsCandidate: true, reason: 'Not in your sources' };
    });
    const runner = new JobRunner({
      prefix: ['--disable-warning=ExperimentalWarning', CHILD],
      spawn: (command, args) => spawn(command, args, { stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, JA_TEST_APPLY_URL: applyUrl() } }),
    });
    const log = memorySink();
    portal = await startPortal({ home, profileSource: fileSource(profilePath()), mode: 'dry-run', headless: true, runner, logger: createLogger({ sink: log }), llm: () => model });
    const page = await newPage({ baseURL: portal.origin });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(portal.url);
    await page.getByText(/tracked application/).waitFor();
    await page.evaluate(`location.hash = '#/applications/${appId}'`);
    const form = page.locator('#pending-questions');
    await form.waitFor();

    await page.locator('#draft-answers').click();
    await expect.poll(() => page.locator('#draft-estimate-text').textContent()).toMatch(/^\d question\(s\) and your profile go to Fake model \(test\): [\d,]+ input/);
    expect(model.calls).toHaveLength(0);
    await page.locator('#draft-send').click();
    await expect.poll(() => page.locator('#drafts-result').textContent()).toMatch(/^Drafted 2;/);

    const hear = page.locator('.draft[data-status="drafted"]', { hasText: 'Referral' });
    await expect.poll(() => hear.textContent()).toContain('From your profile: “Referred by a former colleague”');
    // Nothing is in the form until the candidate decides.
    expect(await form.getByLabel('How did you hear about us? *').inputValue()).toBe('');
    await hear.locator('.draft-accept').click();
    await page.locator('.draft[data-status="accepted"]').waitFor();
    expect(await form.getByLabel('How did you hear about us? *').inputValue()).toBe('Referral');

    const arrangement = page.locator('.draft[data-status="drafted"]', { hasText: 'Hybrid' });
    await arrangement.locator('.draft-edit').click();
    await form.getByLabel('Preferred work arrangement *').selectOption('Remote');
    await arrangement.locator('.draft-save-edit').click();
    await page.locator('.draft[data-status="edited"]').waitFor();

    expect(await bank()).toMatchObject({ 'how did you hear about us': 'Referral', 'preferred work arrangement': 'Remote' });
    expect(await approvedKeys(home, 'profile')).toEqual(['how did you hear about us', 'preferred work arrangement']);

    await page.locator('#answers-resume').click();
    await expect.poll(async () => `${await page.locator('#answers-result').textContent()}|${await page.locator('#job-status').textContent()}`, { timeout: 30_000 }).toMatch(/Resume (running|finished) for/);
    await expect.poll(() => page.locator('#job-status').textContent(), { timeout: 150_000 }).toBe(`Resume finished for ${appId.slice(0, 8)}: review`);
    expect((await new Tracker(home).get(appId)).status).toBe('at-review');
    expect(errors).toEqual([]);
    const lines = log.lines.join('\n');
    for (const value of ['Referral', 'Remote', 'Referred by a former colleague', ...SECRETS]) expect(lines).not.toContain(value);
  }, 240_000);
});
