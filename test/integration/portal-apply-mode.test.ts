/**
 * The Apply page's Dry run / Real application choice in a real Chromium (SRI-127). The portal's runs are the real CLI
 * in a child process (real Greenhouse driver, real Chromium) with only the URL resolved to the loopback fixture page,
 * so nothing reaches a real ATS: a dry run and a real application each fill the form and stop at review, the board
 * and the application page badge them, and the real one sends nothing. The profile is synthetic.
 */
import { spawn } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright';
import { afterEach, describe, expect, inject, it, vi } from 'vitest';
import { createLogger, memorySink } from '../../src/log/index.ts';
import { JobRunner, startPortal, type Portal } from '../../src/portal/index.ts';
import type { Spawner } from '../../src/portal/jobs.ts';
import { fileSource } from '../../src/profile/index.ts';
import { Tracker } from '../../src/tracker/index.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { fakeChild, seedHome, type Seeded } from '../unit/portal/helpers.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const { newPage } = useFixtureBrowser();
const CHILD = fileURLToPath(new URL('../support/portal-resume-child.ts', import.meta.url));

let portal: Portal | undefined;
let seeded: Seeded;
afterEach(async () => {
  await portal?.close();
  portal = undefined;
  vi.unstubAllEnvs();
  await rm(seeded.home.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const JOB = (id: number) => `https://boards.jobhost.test/acme/jobs/${id}`;

async function signedIn(spawner: Spawner | undefined, profile: Record<string, unknown>) {
  seeded = await seedHome();
  vi.stubEnv('JOB_APPLIER_HOME', seeded.home.root);
  await writeFile(path.join(seeded.home.root, 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
  await writeFile(seeded.profilePath, JSON.stringify(profile), { mode: 0o600 });
  const runner = spawner ? new JobRunner({ prefix: ['--disable-warning=ExperimentalWarning', CHILD], spawn: spawner }) : new JobRunner();
  portal = await startPortal({
    home: seeded.home, profileSource: fileSource(seeded.profilePath), mode: 'dry-run', headless: true,
    runner, logger: createLogger({ sink: memorySink() }),
  });
  const page = await newPage({ baseURL: portal.origin });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(portal.url);
  await page.getByText(/tracked application/).waitFor();
  return { page, errors };
}

/** The real CLI against the fixture page; the job's number in the URL becomes the posting's ID, so each run is its own application. */
const realCli = (): Spawner => (command, args) => {
  const url = args.find((arg) => arg.startsWith('https://boards.jobhost.test/'))!;
  return spawn(command, args, {
    stdio: ['ignore', 'pipe', 'ignore'],
    env: {
      ...process.env, JA_TEST_APPLY_URL: `${inject('fixtureOrigin')}/greenhouse/hosted.html`, JA_TEST_JOB_ID: url.split('/').at(-1)!,
    },
  });
};

const realProfile = () => syntheticProfile({
  person: { firstName: 'Zebulon', lastName: 'Quillfeather' },
  contact: { email: 'zeb@quill.example', phone: '+1 212 555-0199' },
  links: { linkedin: 'https://linkedin.example/in/zeb' },
  location: 'Shelbyville, Exampleland',
  resume: 'resume.pdf',
  answers: { 'why do you want to work here': 'Synthetic enthusiasm.' },
});

const stateOf = async (appId: string) =>
  JSON.parse(await readFile(path.join(seeded.home.applications, appId, 'state.json'), 'utf8')) as Record<string, unknown>;

async function startFromApplyPage(page: Page, url: string, mode: 'Dry run' | 'Real application') {
  await page.getByRole('link', { name: 'Apply' }).click();
  await page.getByLabel('Job URL').fill(url);
  await page.getByLabel(mode, { exact: true }).check();
  await page.getByRole('button', { name: mode === 'Dry run' ? 'Start dry run' : 'Start real application' }).click();
}

describe('the Apply page with a real profile [SRI-127]', () => {
  it('offers Dry run (default) and Real application with a line each, and the header follows the run, not one global line', async () => {
    const { page, errors } = await signedIn(undefined, realProfile());
    expect(await page.locator('#mode').textContent()).toBe('Choose Dry run or Real application on the Apply page.');
    expect(await page.locator('#dry-run').isHidden()).toBe(true);
    await page.getByRole('link', { name: 'Apply' }).click();
    await expect.poll(() => page.locator('#apply-mode-reason').textContent()).toBe('');
    expect(await page.getByLabel('Dry run', { exact: true }).isChecked()).toBe(true);
    expect(await page.getByLabel('Real application', { exact: true }).isEnabled()).toBe(true);
    expect(await page.locator('#apply-mode-dry-detail').textContent()).toBe('Fills the application and stops at review. Never submits and never creates accounts.');
    expect(await page.locator('#apply-mode-real-detail').textContent()).toContain('Nothing is sent until you confirm that application');
    expect(await page.locator('#apply-start').textContent()).toBe('Start dry run');
    await page.getByLabel('Real application', { exact: true }).check();
    expect(await page.locator('#apply-start').textContent()).toBe('Start real application');
    expect(errors).toEqual([]);
  });

  it('starts one dry run and one real run: badges on the board and the application, state, timeline, and the real run stops at review unsent', async () => {
    const { page, errors } = await signedIn(realCli(), realProfile());

    await startFromApplyPage(page, JOB(1), 'Dry run');
    await expect.poll(() => page.locator('#apply-status').textContent()).toBe('Started a dry run. Follow it in Running now; it stops at review.');
    expect(await page.locator('#mode').textContent()).toBe('This run: Dry run. Nothing will be submitted.');
    expect(await page.locator('#dry-run').isVisible()).toBe(true);
    await expect.poll(() => page.locator('#job-status').textContent(), { timeout: 150_000 }).toMatch(/^Application run finished for \w+: review$/);

    await startFromApplyPage(page, JOB(2), 'Real application');
    await expect.poll(() => page.locator('#apply-status').textContent()).toBe('Started a real application. Follow it in Running now; it stops at review.');
    expect(await page.locator('#mode').textContent()).toBe('This run: Real application. It stops at review; nothing is sent until you confirm.');
    expect(await page.locator('#dry-run').isHidden()).toBe(true);
    await expect.poll(() => page.locator('#job-status').textContent(), { timeout: 150_000 }).toMatch(/^Application run finished for \w+: review$/);

    const tracker = new Tracker(seeded.home);
    const entries = (await tracker.list()).filter(({ appId }) => appId !== seeded.appId);
    expect(entries.map(({ mode }) => mode).sort()).toEqual(['dry-run', 'live']);
    const dry = entries.find(({ mode }) => mode === 'dry-run')!;
    const real = entries.find(({ mode }) => mode === 'live')!;
    expect(dry.status).toBe('at-review');
    expect(real.status).toBe('at-review');
    expect(dry.events.map(({ note }) => note)).toContain('Dry run');
    expect(real.events.map(({ note }) => note)).toContain('Real application');

    // The recorded state: the real run is `live`, filled and parked at review with nothing sent.
    expect(await stateOf(dry.appId)).toMatchObject({ mode: 'dry-run', finished: false, lastResult: { status: 'review' } });
    expect(await stateOf(real.appId)).toMatchObject({ mode: 'live', finished: false, lastResult: { status: 'review', step: 'review' } });
    const audit = await readFile(path.join(seeded.home.applications, real.appId, 'audit.jsonl'), 'utf8').catch(() => '');
    expect(audit).not.toContain('submitted');
    expect(real.events.map(({ type }) => type)).not.toContain('submitted');

    // The board shows each one's badge.
    await page.getByRole('link', { name: 'Applications' }).click();
    await page.locator(`#board [href$="${dry.appId}"]`).waitFor();
    // The seeded application is a dry run too: two Dry run badges (it and this run), one Real.
    await expect.poll(() => page.locator('#board .badge-dry-run').count()).toBe(2);
    expect(await page.locator('#board .badge-dry-run').first().textContent()).toBe('Dry run');
    expect(await page.locator('#board .badge-real').count()).toBe(1);
    expect(await page.locator('#board .badge-real').textContent()).toBe('Real');

    // So does the application's page, with the mode on its timeline.
    await page.evaluate(`location.hash = '#/applications/${real.appId}'`);
    await page.locator('#detail-heading').waitFor();
    expect(await page.locator('#detail .badge-real').textContent()).toBe('Real');
    expect(await page.locator('#detail').textContent()).toContain('Real application');
    expect(errors).toEqual([]);
  }, 400_000);
});

describe('the Apply page with the dummy profile [SRI-127]', () => {
  it('disables Real application with the reason, and a forged real request still runs as a dry run', async () => {
    const child = fakeChild();
    const spawner = vi.fn<Spawner>(() => child.child);
    const { page, errors } = await signedIn(spawner, syntheticProfile({ dummy: true }));
    expect(await page.locator('#mode').textContent()).toBe('DRY RUN: nothing will be submitted');
    await page.getByRole('link', { name: 'Apply' }).click();
    const realOption = page.getByLabel('Real application', { exact: true });
    await expect.poll(() => realOption.isDisabled()).toBe(true);
    expect(await page.locator('#apply-mode-reason').textContent()).toBe('The dummy profile is loaded: only a dry run is possible.');
    expect(await page.getByLabel('Dry run', { exact: true }).isChecked()).toBe(true);

    // A request that asks for a real application anyway is a dry run: the server decides, not the page.
    const started = await page.evaluate(async () => {
      const { csrf } = await (await fetch('/api/session')).json() as { csrf: string };
      const reply = await fetch('/api/apply', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-csrf-token': csrf },
        body: JSON.stringify({ url: 'https://boards.jobhost.test/acme/jobs/5', mode: 'live' }),
      });
      return await reply.json() as { job: { mode: string } };
    });
    expect(started.job.mode).toBe('dry-run');
    expect(spawner.mock.calls[0]![1]).not.toContain('--live');
    child.finish(0, '{"status":"review"}\n');
    expect(errors).toEqual([]);
  });
});
