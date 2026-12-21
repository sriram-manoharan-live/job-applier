/**
 * SRI-126 in a real Chromium: the portal runs several applications at once on the loopback mock ATS, each the real CLI
 * in its own process with its own (headless) browser and its own real run lock. "Running now" lists them; one is
 * cancelled from the panel and one from the busy message the portal shows when a resume is refused. Nothing reaches
 * the mock's submit endpoint, every lock is released, and the cancelled runs are recorded `cancelled`. The profile is
 * synthetic and every run is a dry run.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright';
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import { createLogger, memorySink } from '../../src/log/index.ts';
import { JobRunner, startPortal, type Portal } from '../../src/portal/index.ts';
import type { Spawner } from '../../src/portal/jobs.ts';
import { fileSource } from '../../src/profile/index.ts';
import { applicationId, hostLockHolder } from '../../src/state/index.ts';
import { Tracker } from '../../src/tracker/index.ts';
import { startMockAts, type MockAtsServer } from '../mock-ats/server.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { seedHome, type Seeded } from '../unit/portal/helpers.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const { newPage } = useFixtureBrowser();
const CHILD = fileURLToPath(new URL('../support/portal-mock-child.ts', import.meta.url));
const FAKE_ORCA = path.resolve('test/fixtures/orca/fake-orca-mail');
const JOBS = ['2001', '2002', '2003', '2004'];
const address = (job: string) => `https://job${job}.mock.test/apply`;
// The children run with a temp HOME (for the run locks): Playwright's browsers stay where they are.
const BROWSERS = process.env['PLAYWRIGHT_BROWSERS_PATH'] ??
  path.join(homedir(), process.platform === 'darwin' ? 'Library/Caches' : '.cache', 'ms-playwright');

let mock: MockAtsServer;
let mailDir: string;
let portal: Portal | undefined;
let seeded: Seeded;
let lockHome: string;
beforeAll(async () => {
  mailDir = await mkdtemp(path.join(tmpdir(), 'ja-mail-'));
  process.env['FAKE_ORCA_DIR'] = mailDir;
  mock = await startMockAts({ orca: FAKE_ORCA, mailbox: 'candidate@mock-mail.example' });
});
afterAll(async () => {
  await mock.close();
  delete process.env['FAKE_ORCA_DIR'];
  await rm(mailDir, { recursive: true, force: true });
});
afterEach(async () => {
  await portal?.close();
  portal = undefined;
  vi.unstubAllEnvs();
  await rm(seeded.home.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  await rm(lockHome, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const appIdOf = (job: string) => applicationId({ ats: 'greenhouse', jobId: job });

async function signedIn(): Promise<Page> {
  seeded = await seedHome();
  // The run locks live under the user's home directory: a temp tree the children inherit.
  lockHome = await mkdtemp(path.join(tmpdir(), 'ja-locks-'));
  vi.stubEnv('HOME', lockHome);
  vi.stubEnv('JOB_APPLIER_HOME', seeded.home.root);
  const resume = path.join(seeded.home.root, 'resume.pdf');
  await writeFile(resume, '%PDF-1.4 mock', { mode: 0o600 });
  await writeFile(seeded.profilePath, JSON.stringify(syntheticProfile({
    person: { firstName: 'Zebulon', lastName: 'Quillfeather' },
    contact: { email: 'zeb@quill.example', phone: '+1 212 555-0199' },
    links: { linkedin: 'https://linkedin.example/in/zeb' },
    location: 'Shelbyville, Exampleland',
    resume,
    answers: { 'why do you want to work here': 'Synthetic enthusiasm.' },
  })), { mode: 0o600 });
  const spawner: Spawner = (command, args) => spawn(command, args, {
    stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, JA_MOCK_ORIGIN: mock.origin, PLAYWRIGHT_BROWSERS_PATH: BROWSERS },
  });
  // Not headless: each run holds its window open at review, as for the candidate, until it is cancelled.
  portal = await startPortal({
    home: seeded.home, profileSource: fileSource(seeded.profilePath), mode: 'dry-run',
    runner: new JobRunner({ prefix: ['--disable-warning=ExperimentalWarning', CHILD], spawn: spawner }),
    logger: createLogger({ sink: memorySink() }),
  });
  const page = await newPage({ baseURL: portal.origin });
  await page.goto(portal.url);
  await page.getByText(/tracked application/).waitFor();
  return page;
}

it('[SRI-126] runs three at once and queues a fourth; cancels from Running now and from the busy message; nothing is sent, locks are released', async () => {
  const page = await signedIn();
  await page.getByRole('link', { name: 'Apply' }).click();
  await expect.poll(() => page.locator('#running-now').isVisible()).toBe(true);
  await expect.poll(() => page.locator('#running-list').textContent()).toBe('Nothing is running.');
  expect(await page.locator('#running-limit').textContent()).toBe('Up to 3 applications fill at once; one waiting at review does not count.');

  // Four runs, asked for in a row: three start at once, the fourth waits for a free slot.
  for (const job of JOBS) {
    await page.getByLabel('Job URL').fill(address(job));
    await page.getByRole('button', { name: 'Start dry run' }).click();
    await expect.poll(() => page.locator('#apply-status').textContent()).toMatch(job === '2004' ? /^Queued a dry run \(#1\)/ : /^Started a dry run/);
  }
  const listed = async () => (await page.request.get('/api/jobs')).json() as Promise<{ runs: { state: string; appId: string | null; id: string }[] }>;
  // While the first three fill, the fourth is queued in the panel with its place.
  expect((await listed()).runs.map(({ state }) => state)).toEqual(['running', 'running', 'running', 'queued']);
  await expect.poll(() => page.locator('#running-now .run[data-state="queued"] .run-state').textContent()).toBe('Queued #1: waits for a free slot');

  // A run at review takes no slot: all four end up waiting at review, each in its own window, each holding its lock.
  await expect.poll(async () => (await listed()).runs.map(({ state }) => state), { timeout: 240_000, interval: 1000 })
    .toEqual(['at-review', 'at-review', 'at-review', 'at-review']);
  for (const job of JOBS) expect((await hostLockHolder(`job${job}.mock.test`)).held).toBe(true);
  await expect.poll(() => page.locator('#running-now .run[data-state="at-review"]').count(), { timeout: 10_000 }).toBe(4);
  expect(await page.locator('#running-now .run').first().locator('.run-state').textContent()).toBe('Stopped at review: its window is open for you');
  expect(await page.locator('#running-now .run').first().locator('.run-elapsed').textContent()).toMatch(/^\d+(s|m \d\ds)$/);
  // Open window brings it to the front.
  await page.locator('#running-now .run').first().getByRole('button', { name: /^Open the window/ }).click();
  await expect.poll(() => page.locator('#running-now .run-result').first().textContent()).toBe('Window brought to the front.');

  // Cancel from the panel.
  const first = (await listed()).runs[0]!;
  await page.locator(`#run-${first.id}`).getByRole('button', { name: /^Cancel/ }).click();
  await expect.poll(async () => (await listed()).runs.length, { timeout: 60_000 }).toBe(3);
  const tracker = new Tracker(seeded.home);
  await expect.poll(async () => (await tracker.get(first.appId!)).status, { timeout: 30_000 }).toBe('cancelled');

  // Cancel from the busy message: resuming an application whose run is going is refused, naming that run with Cancel.
  const second = (await listed()).runs[0]!;
  await page.goto(`${portal!.origin}/#/applications/${second.appId!}`);
  await page.getByRole('button', { name: 'Resume application' }).click();
  await expect.poll(() => page.locator('#action-status').textContent()).toMatch(/^This application is already running or queued/);
  await page.locator('#action-status').getByRole('button', { name: /^Cancel/ }).click();
  await expect.poll(async () => (await listed()).runs.length, { timeout: 60_000 }).toBe(2);
  await expect.poll(async () => (await tracker.get(second.appId!)).status, { timeout: 30_000 }).toBe('cancelled');

  // The cancelled runs: recorded with their session closed, their windows gone and their locks released.
  for (const appId of [first.appId!, second.appId!]) {
    const state = JSON.parse(await readFile(path.join(seeded.home.applications, appId, 'state.json'), 'utf8')) as unknown;
    expect(state).toMatchObject({ finished: false, lastResult: { status: 'cancelled' }, session: { endedAt: expect.any(String) } });
  }
  const held = await Promise.all(JOBS.map(async (job) => (await hostLockHolder(`job${job}.mock.test`)).held));
  expect(held.filter(Boolean)).toHaveLength(2);

  // Closing the portal stops the rest; nothing was ever submitted, and every lock is free.
  await portal!.close();
  portal = undefined;
  for (const job of JOBS) expect((await hostLockHolder(`job${job}.mock.test`)).held).toBe(false);
  expect(mock.submissions).toEqual([]);
  expect(JOBS.map(appIdOf)).toEqual(expect.arrayContaining([first.appId, second.appId]));
}, 420_000);
