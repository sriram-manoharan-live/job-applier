/**
 * First-run onboarding end to end (SRI-122, R39/R45/R55/R56): from an empty JOB_APPLIER_HOME, `apply portal` starts,
 * the first role is created in the portal, the dummy resume is imported (fake model), the sections an import never
 * fills (work authorization, voluntary answers) are answered on the Profile page, and only then does the Apply page
 * start a dry run, here on the mock ATS (Greenhouse flow). Nothing is ever submitted.
 */
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { launchBrowser } from '../../src/browser/launcher.ts';
import { markers } from '../../src/detect/index.ts';
import { commandRegistry } from '../../src/cli/commands/index.ts';
import { createPortalCommand } from '../../src/cli/commands/portal.ts';
import { createRunCommand } from '../../src/cli/commands/run.ts';
import { main } from '../../src/cli/main.ts';
import { loadDriver } from '../../src/drivers/registry.ts';
import type { EngineDeps } from '../../src/engine/run.ts';
import { ensureHome, type HomePaths } from '../../src/home/layout.ts';
import type { LlmProvider } from '../../src/llm/provider.ts';
import { JobRunner, startPortal, type Portal } from '../../src/portal/index.ts';
import type { Spawner } from '../../src/portal/jobs.ts';
import { profilesRoot } from '../../src/profile/index.ts';
import { defaultResumePath } from '../../src/resume/index.ts';
import type { AtsTarget } from '../../src/types.ts';
import { flows } from '../mock-ats/harness.ts';
import { startMockAts, type MockAtsServer } from '../mock-ats/server.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { resumeOnly } from '../support/llm.ts';
import { syntheticResume } from '../support/pdf.ts';
import { fakeExtraction } from '../unit/resume/extraction.ts';

const { newPage } = useFixtureBrowser();
const FAKE_ORCA = path.resolve('test/fixtures/orca/fake-orca-mail');

let mock: MockAtsServer;
let mailDir: string;
beforeAll(async () => {
  mailDir = await mkdtemp(path.join(tmpdir(), 'ja-onboard-mail-'));
  vi.stubEnv('FAKE_ORCA_DIR', mailDir);
  mock = await startMockAts({ orca: FAKE_ORCA, mailbox: 'candidate@mock-mail.example' });
});
afterAll(async () => {
  await mock.close();
  vi.unstubAllEnvs();
  await rm(mailDir, { recursive: true, force: true });
});

let home: HomePaths;
let stop: () => void;
let held: Promise<number> | undefined;
beforeEach(async () => {
  // Short: a review window's control socket would live under it.
  home = await ensureHome(await mkdtemp(path.join(tmpdir(), 'ja-o-')));
  vi.stubEnv('JOB_APPLIER_HOME', home.root);
});
afterEach(async () => {
  stop?.();
  await held;
  held = undefined;
  await rm(home.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

/** The fake model reads the dummy resume: no network. */
const model = (): LlmProvider => ({ label: 'Fake model (test)', ...resumeOnly, extractResume: async () => fakeExtraction() });

/** The Greenhouse flow of the mock ATS, driven by the real engine in a real (headless) Chromium. */
function engine(target: AtsTarget): Partial<EngineDeps> {
  return {
    resolve: async () => target,
    getJobHints: async () => ({ open: 'unknown', expectedQuestions: [] }),
    detect: async (opened) => {
      await opened.locator(markers.greenhouse.selectors.join(', ')).first().waitFor({ timeout: 15_000 });
      return { kind: 'detected', ats: 'greenhouse', via: 'page', frame: opened.mainFrame() };
    },
    loadDriver,
    acquireLock: async () => async () => undefined,
    launch: (options) => launchBrowser({ ...options, headless: true }),
  };
}

/** Runs the portal's `apply …` jobs in this process, through the real CLI, with the mock ATS engine. */
function inProcess(target: AtsTarget): ReturnType<typeof vi.fn<Spawner>> {
  return vi.fn<Spawner>((_command, args) => {
    const stdout = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stdout, kill: vi.fn() });
    void main(args, { write: (text: string) => stdout.write(text) }, { write: () => true }, {
      registry: { ...commandRegistry, apply: createRunCommand('review', engine(target)) },
      io: { input: new PassThrough(), isTTY: false },
    }).then((code) => {
      stdout.end();
      child.emit('close', code);
    });
    return child;
  });
}

it('starts on an empty home, onboards the first role from the resume and the Profile page, then dry-runs on the mock ATS', async () => {
  await writeFile(defaultResumePath(home), syntheticResume(), { mode: 0o600 });
  const flow = flows.greenhouse;
  const target: AtsTarget = { ...flow.target, applyUrl: mock.url(flow.path) };
  const spawn = inProcess(target);
  const runner = new JobRunner({ command: 'apply', prefix: [], spawn });

  // `apply portal` on a home with no profile at all: it starts and says where to begin.
  let portal: Portal | undefined;
  const err: string[] = [];
  const stopped = new Promise<void>((resolve) => { stop = resolve; });
  held = main(['portal', '--no-open', '--headless'], { write: () => true }, { write: (text: string) => err.push(text) }, {
    registry: {
      ...commandRegistry,
      portal: createPortalCommand({
        start: async (options) => (portal = await startPortal({ ...options, runner, llm: model })),
        open: async () => undefined,
        stopped: () => stopped,
      }),
    },
  });
  await vi.waitFor(() => expect(portal).toBeDefined(), { timeout: 20_000 });
  const printed = err.join('');
  expect(printed).toContain('No role profile yet: create your first role on the Profile page.');
  expect(printed).not.toContain('Usage:');

  const page = await newPage({ baseURL: portal!.origin });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(portal!.url);

  // The Profile page opens first, offering the first role.
  await page.getByRole('heading', { name: 'Create your first role' }).waitFor();
  expect(page.url()).toMatch(/#profile$/);
  await page.locator('#new-role-name').fill('Software Engineer');
  await page.getByRole('button', { name: 'Create role' }).click();
  const notice = page.locator('#onboarding');
  await notice.getByText(/Still missing: Person \(first and last name\), Contact \(email and phone\), Work authorization, Voluntary self-identification\./).waitFor();
  expect(await page.locator('#new-role').isHidden()).toBe(true);

  // The resume fills what it knows; name and contact start unticked, so the candidate ticks them.
  await page.getByRole('button', { name: 'Import resume' }).click();
  await page.locator('#resume-import').getByRole('heading', { name: 'Proposed from your resume' }).waitFor();
  for (const box of await page.locator('#resume-import input[type=checkbox]').all()) await box.check();
  await page.locator('#accept-resume').click();
  await page.locator('#resume-result').getByText(/Applied \d+ change\(s\)\./).waitFor();
  await notice.getByText('Still missing: Work authorization, Voluntary self-identification.').waitFor();
  // The import notice updates before the asynchronous profile reload renders the fields.
  await vi.waitFor(async () => expect(await page.locator('#field-person-firstName').inputValue()).toBe('Avery'), { timeout: 15_000 });
  expect(await page.locator('#field-contact-email').inputValue()).toBe('avery.example@example.test');
  // Never guessed: work authorization waits for the candidate's own Yes or No.
  expect(await page.locator('#field-workAuthorization-authorizedUS').inputValue()).toBe('');
  const base = JSON.parse(await readFile(path.join(profilesRoot(home.root), 'base', 'profile.json'), 'utf8')) as Record<string, unknown>;
  expect(base).not.toHaveProperty('workAuthorization');
  expect(base).not.toHaveProperty('voluntary');

  // Apply waits, with its reason, until the profile is complete.
  await page.locator('#nav-apply').click();
  await page.locator('#apply-blocked').getByText('Finish your profile before applying. Still missing: Work authorization, Voluntary self-identification.').waitFor();
  expect(await page.locator('#apply-start').isDisabled()).toBe(true);

  // The candidate answers the rest on the Profile page.
  // The page reloads the stored profile into the form: answer only once that reload has rendered.
  const reloaded = page.waitForResponse((response) => response.url().includes('/api/profile?') && response.request().method() === 'GET');
  await page.locator('#nav-profile').click();
  await reloaded;
  await page.waitForLoadState('networkidle');
  await vi.waitFor(async () => expect(await page.locator('#field-person-firstName').inputValue()).toBe('Avery'), { timeout: 15_000 });
  await page.locator('#field-workAuthorization-authorizedUS').selectOption('yes');
  await page.locator('#field-workAuthorization-requiresSponsorship').selectOption('no');
  for (const field of ['gender', 'race', 'hispanicLatino', 'veteran', 'disability']) {
    await page.locator(`#field-voluntary-${field}`).fill('Decline to self-identify');
  }
  await page.getByRole('button', { name: 'Save profile' }).click();
  // SRI-124: every change is confirmed before it is written.
  await page.getByRole('button', { name: 'Save these changes' }).click();
  await vi.waitFor(async () => expect(await page.locator('#profile-status').textContent()).toBe('Profile saved. The previous version was kept as a backup.'), { timeout: 15_000 });
  expect(await notice.isHidden()).toBe(true);

  // Now Apply starts a dry run of the mock ATS posting with the new role; it stops before any submit.
  await page.locator('#nav-apply').click();
  await vi.waitFor(async () => expect(await page.locator('#apply-start').isEnabled()).toBe(true));
  expect(await page.locator('#apply-blocked').isHidden()).toBe(true);
  expect(await page.locator('#apply-role').inputValue()).toBe('software-engineer');
  await page.locator('#apply-url').fill(target.applyUrl);
  await page.locator('#apply-start').click();
  await page.locator('#apply-status').getByText(/Started a dry run with the software-engineer role profile/).waitFor();
  await vi.waitFor(() => expect(runner.current?.state).toBe('finished'), { timeout: 120_000, interval: 250 });
  expect(spawn.mock.calls[0]![1]).toEqual(expect.arrayContaining([target.applyUrl, '--json', '--role', 'software-engineer', '--headless']));
  expect(spawn.mock.calls[0]![1]).not.toContain('--live');
  // The run filled the form from the onboarded profile and stopped for what it cannot answer, or at review.
  expect(['needs-input', 'review']).toContain(runner.current!.status);
  expect(runner.current!.appId).toMatch(/^[a-f0-9]{64}$/);
  expect(mock.submissions).toHaveLength(0);
  expect(errors).toEqual([]);

  stop();
  expect(await held).toBe(0);
}, 240_000);
