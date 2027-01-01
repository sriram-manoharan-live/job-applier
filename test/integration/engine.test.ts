import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, inject, it, vi } from 'vitest';
import { launchBrowser } from '../../src/browser/launcher.ts';
import { commandRegistry } from '../../src/cli/commands/index.ts';
import { createRunCommand } from '../../src/cli/commands/run.ts';
import { main } from '../../src/cli/main.ts';
import { loadDriver } from '../../src/drivers/registry.ts';
import { fillText } from '../../src/fill/primitives/index.ts';
import type { EngineDeps, Stage } from '../../src/engine/run.ts';
import { applicationId, ApplicationLockBusy, ApplicationStore } from '../../src/state/index.ts';
import { ensureHome } from '../../src/home/layout.ts';
import type { AtsDriver, AtsTarget, RunContext, StepResult } from '../../src/types.ts';
import { fakeDriver, type FakeBehavior } from '../fixtures/fake-driver/driver.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const fakeDriverDirectory = fileURLToPath(new URL('../fixtures/fake-driver/', import.meta.url));
const secrets = ['Zebulon', 'Quillfeather', 'zeb@quill.example', '555-0199'];
const url = () => `${inject('fixtureOrigin')}/generic/form.html`;
const target = (applyUrl = url()): AtsTarget => ({ ats: 'greenhouse', boardToken: 'acme', jobId: '1', applyUrl });
const appId = applicationId(target());

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'ja-engine-'));
  vi.stubEnv('JOB_APPLIER_HOME', home);
  await writeFile(path.join(home, 'profile.json'), JSON.stringify(syntheticProfile({
    dummy: true,
    person: { firstName: 'Zebulon', lastName: 'Quillfeather' },
    contact: { email: 'zeb@quill.example', phone: '+1 212 555-0199' },
  })), { mode: 0o600 });
  await writeFile(path.join(home, 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

function fakeDeps(overrides: Partial<EngineDeps> = {}) {
  const release = vi.fn(async () => undefined);
  const deps = {
    resolve: vi.fn<EngineDeps['resolve']>(async () => target()),
    getJobHints: vi.fn<EngineDeps['getJobHints']>(async () => ({ open: 'unknown' as const, expectedQuestions: [] })),
    detect: vi.fn<EngineDeps['detect']>(async (page) =>
      ({ kind: 'detected', ats: 'greenhouse', via: 'page', frame: page.mainFrame() })),
    loadDriver: vi.fn<EngineDeps['loadDriver']>((ats) => loadDriver(ats, fakeDriverDirectory)),
    acquireLock: vi.fn<EngineDeps['acquireLock']>(async () => release),
    launch: vi.fn<EngineDeps['launch']>(launchBrowser),
    ...overrides,
  };
  return { deps, release };
}

const using = (driver: AtsDriver): Partial<EngineDeps> =>
  ({ loadDriver: async () => driver });
const behaving = (behavior: FakeBehavior) => using(fakeDriver(behavior));
const scripted = (...results: StepResult[]) =>
  using({ ...fakeDriver('review'), steps: async function* () { yield* results; } });
const filled = (step: string, label = 'Field'): StepResult =>
  ({ kind: 'filled', step, fields: [{ key: step, step, label, status: 'filled' }] });
const done: StepResult = { kind: 'review', step: 'review' };

async function cli(deps: Partial<EngineDeps>, args: string[] = [url()]) {
  const out = { write: vi.fn<(text: string) => void>() };
  const err = { write: vi.fn<(text: string) => void>() };
  const registry = {
    ...commandRegistry,
    ...Object.fromEntries((['resolve', 'detect', 'fill', 'review'] as Stage[])
      .map((stage) => [stage, createRunCommand(stage, deps)])),
    apply: createRunCommand('review', deps),
  };
  const code = await main([...args, '--json', '--headless', '--profile', path.join(home, 'profile.json')], out, err, { registry });
  const stderr = err.write.mock.calls.map(([text]) => text).join('');
  const stdout = out.write.mock.calls.map(([text]) => text).join('');
  const result = JSON.parse(stdout || 'null') as Record<string, unknown>;
  return { code, result, stdout, stderr };
}

const appFile = (name: string) => path.join(home, 'applications', appId, name);
const state = async () => JSON.parse(await readFile(appFile('state.json'), 'utf8')) as Record<string, unknown>;
const screenshots = async () => (await readdir(appFile('screenshots'))).sort();
const log = () => readFile(appFile('steps.log'), 'utf8');

describe('apply with a fake driver', () => {
  it('reaches review with exit 0, writing state, numbered screenshots and the step log', async () => {
    const { deps, release } = fakeDeps();
    const run = await cli(deps);
    expect(run.code).toBe(0);
    expect(run.result).toEqual({
      appId, status: 'review', mode: 'dry-run', step: 'review', exitCode: 0, screenshotDir: appFile('screenshots'),
      fillSummary: { filled: 2, aiAnswered: 0, pending: 0, leftEmpty: 1, leftEmptyLabels: ['summary'] },
    });
    expect(await screenshots()).toEqual(['01-contact.png', '02-details.png', '03-review.png']);
    const stored = await state();
    expect(stored).toMatchObject({
      currentStep: 'review', completedSteps: ['contact', 'details'], lastResult: { status: 'review', step: 'review' },
      session: { pid: process.pid },
    });
    expect((stored['session'] as { reviewReachedAt: string }).reviewReachedAt).toMatch(/^\d{4}-/);
    expect(run.stderr).toBe([
      'Ready for review: filled 2, AI-answered 0, pending 0, left empty (optional) 1.',
      'Left empty (optional): summary',
      'Fields:', '  Full name: filled', '  Country: filled', '  summary: skipped', '',
    ].join('\n'));
    for (const step of ['start', 'contact', 'details', 'review']) expect(await log()).toContain(`"step":"${step}"`);
    expect(release).toHaveBeenCalledOnce();
    expect(deps.acquireLock).toHaveBeenCalledWith('127.0.0.1', 'dry-run');
  });

  it('keeps profile values out of the output, the run log and state', async () => {
    const label = 'Is Zebulon Quillfeather (zeb@quill.example, 212-555-0199) you?';
    const leaking = await cli(fakeDeps(scripted(filled('contact', label), done)).deps);
    const failing = await cli(fakeDeps(behaving('error')).deps);
    expect(failing.code).toBe(1);
    const everything = leaking.stdout + leaking.stderr + failing.stdout + failing.stderr +
      await log() + await readFile(appFile('state.json'), 'utf8');
    for (const secret of secrets) expect(everything).not.toContain(secret);
    expect(leaking.stderr).toContain('[REDACTED]');
  });

  it('keeps profile values out of field keys and pending questions a driver stores', async () => {
    const label = 'Is Zebulon Quillfeather you?';
    const run = await cli(fakeDeps(scripted(
      { kind: 'filled', step: 'contact', fields: [{ key: label, step: 'contact', label, status: 'filled' }] },
      { kind: 'needs-input', step: 'questions', questions: [{ key: 'who', label, type: 'text', required: true }] },
    )).deps);
    expect(run.code).toBe(10);
    const stored = await readFile(appFile('state.json'), 'utf8');
    for (const secret of secrets) expect(stored + run.stdout).not.toContain(secret);
    expect(await state()).toMatchObject({
      currentStep: 'questions', pendingQuestions: [{ key: 'who', label: expect.stringContaining('[REDACTED]') }],
    });
  });

  it('does not call a form ready for review when the guard stops on anything but submit', async () => {
    const driver: AtsDriver = {
      ...fakeDriver('review'),
      steps: async function* ({ page, guard }) {
        yield filled('contact');
        await page.evaluate(() => {
          const { document } = globalThis as unknown as { document: { body: { insertAdjacentHTML(at: string, html: string): void } } };
          document.body.insertAdjacentHTML('beforeend', '<button type="button">Sign up</button>');
        });
        await guard(page.getByRole('button', { name: 'Sign up' }), { kind: 'click' });
      },
    };
    const run = await cli(fakeDeps(using(driver)).deps);
    expect(run.code).toBe(1);
    expect(run.result).toMatchObject({ status: 'error', step: 'contact' });
    expect(await state()).toMatchObject({ session: { reviewReachedAt: null } });
  });

  it('treats a guard stop as review and never presses the dangerous control', async () => {
    const run = await cli(fakeDeps(behaving('guard')).deps);
    expect(run.code).toBe(0);
    expect(run.result).toMatchObject({ status: 'review', step: 'review' });
    expect(await log()).toContain('Dangerous action refused in dry-run');
  });

  it.each([
    ['blocked', 20, { status: 'blocked', step: 'contact', blocked: { reason: 'login-required', detail: 'Sign in to continue.' } }],
    ['needs-input', 10, {
      status: 'needs-input', step: 'questions',
      pendingQuestions: [{
        key: 'notice period', label: 'Notice period', type: 'select', options: ['Two weeks', 'One month'], required: true,
      }],
      fillSummary: { filled: 1, aiAnswered: 0, pending: 1, leftEmpty: 0, leftEmptyLabels: [] },
    }],
    ['error', 1, { status: 'error', step: 'contact' }],
    ['unfinished', 1, { status: 'error', step: 'contact' }],
  ] as const)('maps a %s driver to exit %i with the documented JSON', async (behavior, code, shape) => {
    const { deps, release } = fakeDeps(behaving(behavior));
    const run = await cli(deps);
    expect(run.code).toBe(code);
    expect(run.result).toEqual({
      appId, mode: 'dry-run', exitCode: code, screenshotDir: appFile('screenshots'), ...shape,
    });
    expect(await state()).toMatchObject({ lastResult: { status: shape.status, step: shape.step }, finished: false });
    expect(release).toHaveBeenCalledOnce();
  });

  it('reports a non-Error failure and keeps it if recording also fails', async () => {
    const driver: AtsDriver = {
      ...fakeDriver('review'),
      steps: async function* ({ page }) {
        // Neither the error screenshot nor the state write can succeed now.
        await page.close();
        await rm(appFile('state.json'));
        yield* [] as StepResult[];
        throw 'opaque';
      },
    };
    const run = await cli(fakeDeps(using(driver)).deps);
    expect(run.code).toBe(1);
    expect(run.stderr).toBe('unexpected pipeline error\nCleanup failed: Application state is missing\n');
  });

  it('exits 30 for an unsupported page, a missing driver or a driver that does not recognize it', async () => {
    const mismatch = await cli(fakeDeps({ detect: async () => ({ kind: 'unsupported', detail: 'No form here.' }) }).deps);
    expect(mismatch.code).toBe(30);
    expect(mismatch.result).toMatchObject({ status: 'unsupported', step: 'detect' });
    expect(mismatch.stderr).toBe('No form here.\n');
    // [R48] A contradiction between the link and the page is not an unknown portal: the generic driver is not tried.
    const contradiction = await cli(fakeDeps({
      detect: async () => ({ kind: 'mismatch', urlAts: 'greenhouse', domAts: ['workday'], detail: 'The link says Greenhouse, the page says Workday.' }),
    }).deps);
    expect(contradiction.code).toBe(30);
    expect(contradiction.result).toMatchObject({ status: 'unsupported', step: 'detect' });
    expect(contradiction.stderr).toBe('The link says Greenhouse, the page says Workday.\n');

    const missing = await cli(fakeDeps({ loadDriver: (ats) => loadDriver(ats, path.join(home, 'browser')) }).deps);
    expect(missing.code).toBe(30);
    expect(missing.stderr).toContain('no driver for greenhouse');

    const strange = await cli(fakeDeps(using({ ...fakeDriver('review'), confirm: async () => false })).deps);
    expect(strange.code).toBe(30);
    expect(strange.stderr).toContain('does not recognize');
  });

  it.each([
    'https://boards.greenhouse.io/acme/jobs/2',
    'https://boards.greenhouse.io/other/jobs/1',
    'https://jobs.ashbyhq.com/acme/1',
  ])('exits 30 without a driver when the link led to another posting: %s', async (landed) => {
    const { deps } = fakeDeps({
      detect: async () => ({
        kind: 'detected', ats: 'greenhouse', via: 'frame', frameUrl: landed, frame: { url: () => landed } as never,
      }),
    });
    const run = await cli(deps);
    expect(run.code).toBe(30);
    expect(run.stderr).toContain('different job posting');
    expect(deps.loadDriver).not.toHaveBeenCalled();
  });

  it.each([
    'https://boards.greenhouse.io/embed/job_app?for=acme&token=2',
    'https://job-boards.greenhouse.io/embed/job_app?for=other&token=1',
    'https://careers.example.com/apply?gh_jid=2',
    'https://careers.example.com/apply?p=job/abc/apply',
  ])('exits 30 for an embed of another posting: %s', async (shown) => {
    const { deps } = fakeDeps({
      detect: async () => ({
        kind: 'detected', ats: 'greenhouse', via: 'frame', frameUrl: shown, frame: { url: () => shown } as never,
      }),
    });
    expect((await cli(deps)).code).toBe(30);
    expect(deps.loadDriver).not.toHaveBeenCalled();
  });

  it.each([
    'https://boards.greenhouse.io/embed/job_app?for=Acme&token=1',
    '', // A frame that names nothing is left to the detector's markers.
    'https://boards.greenhouse.io/embed/job_app',
  ])('accepts an embed of the same posting and hands the job hints to the driver: %s', async (shown) => {
    const seen: unknown[] = [];
    const hints = { open: 'unknown' as const, expectedQuestions: [{ label: 'Why?', required: true, source: 'questions' as const }] };
    const run = await cli(fakeDeps({
      ...using({ ...fakeDriver('review'), steps: async function* (context) { seen.push(context.hints); yield done; } }),
      getJobHints: async () => hints,
      detect: async () => ({
        kind: 'detected', ats: 'greenhouse', via: 'frame', frameUrl: shown, frame: { url: () => shown } as never,
      }),
    }).deps);
    expect(run.code).toBe(0);
    expect(seen).toEqual([hints]);
  });

  it.each([
    ['blocked', 20], ['unsupported', 30],
  ] as const)('keeps a %s result when its screenshot cannot be taken', async (status, code) => {
    const closing: AtsDriver = {
      ...fakeDriver('review'),
      steps: async function* ({ page }) {
        await page.close();
        yield { kind: 'blocked', reason: 'login-required', detail: 'Sign in to continue.' };
      },
    };
    const run = await cli(fakeDeps(status === 'blocked' ? using(closing) : {
      detect: async (page) => { await page.close(); return { kind: 'unsupported', detail: 'No form here.' }; },
    }).deps);
    expect(run.code).toBe(code);
    expect(await state()).toMatchObject({ lastResult: { status } });
    expect(await log()).toContain('screenshot: ');
  });

  it('hands an embedded frame to the driver without confirming the outer page', async () => {
    const confirm = vi.fn(async () => false);
    const seen: unknown[] = [];
    const driver: AtsDriver = {
      ...fakeDriver('review'), confirm,
      steps: async function* ({ frame }) { seen.push(frame?.url()); yield done; },
    };
    const run = await cli(fakeDeps({
      ...using(driver),
      detect: async (page) => ({ kind: 'detected', ats: 'greenhouse', via: 'frame', frameUrl: page.url(), frame: page.mainFrame() }),
    }).deps);
    expect(run.code).toBe(0);
    expect(confirm).not.toHaveBeenCalled();
    expect(seen).toEqual([url()]);
  });

  it('stops on a challenge, both on opening and after a step', async () => {
    const opening = await cli(fakeDeps({
      resolve: async () => target(`${inject('fixtureOrigin')}/generic/challenge.html`),
    }).deps);
    expect(opening.code).toBe(20);
    expect(opening.result).toMatchObject({ step: 'open' });

    const driver: AtsDriver = {
      ...fakeDriver('review'),
      steps: async function* ({ page }) {
        await page.evaluate(() => {
          const { document } = globalThis as unknown as { document: { body: { insertAdjacentHTML(at: string, html: string): void } } };
          document.body.insertAdjacentHTML('beforeend', '<div class="g-recaptcha">x</div>');
        });
        yield filled('contact');
      },
    };
    const later = await cli(fakeDeps(using(driver)).deps);
    expect(later.code).toBe(20);
    expect(later.result).toMatchObject({ step: 'contact', blocked: { reason: 'captcha' } });
  });

  it('marks a field the page keeps rewriting as a mismatch, logging the key and never a value (SRI-124)', async () => {
    const driver: AtsDriver = {
      ...fakeDriver('review'),
      steps: async function* ({ page, guard }) {
        const status = await fillText({ guard, step: 'contact' }, { key: 'fullName', input: page.locator('#fullName'), value: 'Zebulon Quillfeather' });
        // From now on the page overwrites the field on every input, the way a stubborn autofill would.
        await page.locator('#fullName').evaluate((input: { value: string; addEventListener(type: string, listener: () => void): void }) => {
          input.value = 'Someone Else';
          input.addEventListener('input', () => { input.value = 'Someone Else'; });
        });
        yield { kind: 'filled', step: 'contact', fields: [{ ...status, label: 'Full name' }] };
        yield done;
      },
    };
    const run = await cli(fakeDeps(using(driver)).deps);
    expect(run.code).toBe(0);
    expect(run.stderr).toContain('Full name: mismatch');
    expect(await state()).toMatchObject({ fields: [{ key: 'fullName', status: 'mismatch' }] });
    const events = (await log()).split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(events).toContainEqual(expect.objectContaining({ fieldKey: 'fullName', status: 'mismatch', msg: 'changed by the page again after the refill' }));
    expect(await log() + run.stderr).not.toContain('Someone Else');
  });

  it('starts over on a rerun, repeats a step idempotently and continues screenshot numbering', async () => {
    const steps = [filled('My Step!'), filled('My Step!', 'Again'), filled('***'), done];
    await cli(fakeDeps(scripted(...steps)).deps);
    const rerun = await cli(fakeDeps(scripted(...steps)).deps);
    expect(rerun.code).toBe(0);
    expect(await state()).toMatchObject({ completedSteps: ['My Step!', '***'], fields: [{ label: 'Again' }, { label: 'Field' }] });
    expect(await screenshots()).toHaveLength(8);
    expect(await screenshots()).toEqual(expect.arrayContaining(['01-My-Step-.png', '03-step.png', '08-review.png']));
  });

  it('refuses to rerun a finished application and releases the lock', async () => {
    await cli(fakeDeps().deps);
    await new ApplicationStore(await ensureHome(home)).update(appId, { finished: true });
    const { deps, release } = fakeDeps();
    const run = await cli(deps);
    expect(run.code).toBe(1);
    expect(run.result).toMatchObject({ appId, status: 'error', step: 'start' });
    expect(run.stderr).toContain('Application is finished');
    expect(deps.launch).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  });
});

describe('before the browser opens', () => {
  it('asks for the employer URL when the resolver needs one', async () => {
    const { deps } = fakeDeps({
      resolve: async () => ({ kind: 'blocked', reason: 'needs-employer-link', detail: 'No public link.' }),
    });
    const run = await cli(deps);
    expect(run.code).toBe(20);
    expect(run.result).toMatchObject({ appId: null, status: 'blocked', blocked: { reason: 'needs-employer-link' } });
    expect(run.stderr).toContain("Rerun with the employer's application URL");
    expect(deps.launch).not.toHaveBeenCalled();
  });

  it('passes through other resolver blocks and unsupported URLs', async () => {
    const login = await cli(fakeDeps({ resolve: async () => ({ kind: 'blocked', reason: 'login-required', detail: 'Login.' }) }).deps);
    expect([login.code, login.stderr]).toEqual([20, 'Login.\n']);
    const other = await cli(fakeDeps({ resolve: async () => ({ kind: 'unsupported' }) }).deps);
    expect([other.code, other.result['step']]).toEqual([30, 'resolve']);
  });

  it('stops on a closed job without taking the lock or launching', async () => {
    const { deps } = fakeDeps({ getJobHints: async () => ({ open: false, expectedQuestions: [] }) });
    const run = await cli(deps);
    expect(run.code).toBe(30);
    expect(run.result).toMatchObject({ status: 'unsupported', step: 'job-closed' });
    expect(run.stderr).toContain('Job closed');
    expect(deps.acquireLock).not.toHaveBeenCalled();
    expect(deps.launch).not.toHaveBeenCalled();
  });

  it('reports a busy lock, and surfaces other lock failures', async () => {
    const busy = fakeDeps({ acquireLock: async () => { throw new ApplicationLockBusy('held'); } });
    const run = await cli(busy.deps);
    expect([run.code, run.result['step']]).toEqual([1, 'lock']);
    expect(busy.deps.launch).not.toHaveBeenCalled();
    const broken = await cli(fakeDeps({ acquireLock: async () => { throw new Error('disk gone'); } }).deps);
    expect(broken.stderr).toContain('disk gone');
  });

  it('opens a window when the browser starts without one', async () => {
    const { deps } = fakeDeps({
      launch: async (options) => {
        const browser = await launchBrowser(options);
        for (const page of browser.context.pages()) await page.close();
        return browser;
      },
    });
    expect((await cli(deps)).code).toBe(0);
  });

  it('releases the lock when the browser cannot launch', async () => {
    const { deps, release } = fakeDeps({ launch: async () => { throw new Error('no chromium'); } });
    const run = await cli(deps);
    expect(run.result).toMatchObject({ appId, status: 'error', step: 'start', exitCode: 1 });
    expect(run.stderr).toBe('no chromium\n');
    expect(release).toHaveBeenCalledOnce();
  });

  it('reports the original error first when cleanup also fails', async () => {
    const run = await cli(fakeDeps({
      launch: async () => { throw new Error('no chromium'); },
      acquireLock: async () => async () => { throw new Error('unlock failed'); },
    }).deps);
    expect(run.result).toMatchObject({ status: 'error', step: 'start', exitCode: 1 });
    expect(run.stderr).toBe('no chromium\nCleanup failed: unlock failed\n');
  });

  it('keeps an unexpected failure as the error when cleanup also fails', async () => {
    const run = await cli(fakeDeps({
      launch: async () => ({
        context: { pages: () => [], newPage: async () => { throw new Error('no window'); } },
        close: async () => undefined,
      }) as unknown as Awaited<ReturnType<EngineDeps['launch']>>,
      acquireLock: async () => async () => { throw new Error('unlock failed'); },
    }).deps);
    expect(run.result).toMatchObject({ status: 'error', step: 'cli', exitCode: 1 });
    expect(run.stderr).toContain('no window');
    expect(run.stderr).not.toContain('unlock failed');
  });

  it('reports an unreadable stored application as an error at resolve', async () => {
    await cli(fakeDeps().deps, ['fill', url()]);
    await writeFile(appFile('state.json'), '{}', { mode: 0o600 });
    const run = await cli(fakeDeps().deps, ['review', appId]);
    expect(run.result).toMatchObject({ status: 'error', step: 'resolve', exitCode: 1 });
    expect(run.stderr).toBe('Invalid stored application state\n');
  });

  it('keeps an empty field label out of state and the summary', async () => {
    const run = await cli(fakeDeps(scripted(filled('contact', ''), done)).deps);
    expect(run.stderr).toContain('  contact: filled');
    expect((await state())['fields']).toEqual([{ key: 'contact', step: 'contact', status: 'filled' }]);
  });

  it('reports a resolver failure at the resolve step', async () => {
    const run = await cli(fakeDeps({ resolve: async () => { throw new Error('resolver down'); } }).deps);
    expect(run.result).toMatchObject({ status: 'error', step: 'resolve', exitCode: 1 });
    expect(run.stderr).toContain('resolver down');
  });
});

describe('cleanup and interrupts', () => {
  const sigint = (on: { mock: { calls: unknown[][] } }) =>
    (on.mock.calls.findLast(([signal]) => signal === 'SIGINT')![1] as () => void)();
  afterEach(() => { vi.restoreAllMocks(); });

  it('keeps the result when closing the browser fails, and still releases the lock', async () => {
    const { deps, release } = fakeDeps({
      launch: async (options) => {
        const browser = await launchBrowser(options);
        return { context: browser.context, close: async () => { await browser.close(); throw new Error('trace lost'); } };
      },
    });
    const run = await cli(deps);
    expect(run.code).toBe(0);
    expect(run.result).toMatchObject({ appId, status: 'review' });
    expect(run.stderr).toContain('Cleanup failed: trace lost');
    expect(release).toHaveBeenCalledOnce();
  });

  it('closes the browser and ends the run on an interrupt during filling', async () => {
    const on = vi.spyOn(process, 'on');
    const listeners = process.listenerCount('SIGINT');
    let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
    const driver: AtsDriver = {
      ...fakeDriver('review'),
      steps: async function* ({ page }) {
        yield filled('contact');
        sigint(on);
        await page.locator('#fullName').fill('late');
        yield done;
      },
    };
    const { deps, release } = fakeDeps({ ...using(driver), launch: async (options) => (browser = await launchBrowser(options)) });
    const run = await cli(deps);
    expect(run.code).toBe(1);
    expect(run.result).toMatchObject({ status: 'error', step: 'contact' });
    expect(run.stderr).toContain('Interrupted');
    expect(browser!.context.pages()).toHaveLength(0);
    expect(release).toHaveBeenCalledOnce();
    expect(process.listenerCount('SIGINT')).toBe(listeners);
    expect(await state()).toMatchObject({
      lastResult: { status: 'error', step: 'contact' }, session: { endedAt: expect.any(String) },
    });
  });

  it('[SRI-126] brings the page it has to the front on SIGUSR2, and does nothing before there is one', async () => {
    let front: ReturnType<typeof vi.fn> | undefined;
    const { deps } = fakeDeps({
      launch: async (options) => { process.emit('SIGUSR2'); return launchBrowser(options); },
      detect: async (page) => {
        front = vi.fn(async () => undefined);
        page.bringToFront = front as unknown as typeof page.bringToFront;
        process.emit('SIGUSR2');
        return { kind: 'detected', ats: 'greenhouse', via: 'page', frame: page.mainFrame() };
      },
    });
    expect((await cli(deps)).result).toMatchObject({ status: 'review' });
    expect(front).toHaveBeenCalledOnce();
  });

  it('closes a browser that finishes launching after an interrupt', async () => {
    const on = vi.spyOn(process, 'on');
    const { deps, release } = fakeDeps({
      launch: async (options) => { sigint(on); return launchBrowser(options); },
    });
    const run = await cli(deps);
    expect(run.result).toMatchObject({ status: 'error', step: 'start' });
    expect(deps.detect).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  });
});

describe('stage commands', () => {
  it('resolve stops after resolving', async () => {
    const { deps } = fakeDeps();
    const run = await cli(deps, ['resolve', url()]);
    expect(run.result).toMatchObject({ appId, status: 'review', step: 'resolve' });
    expect(deps.getJobHints).not.toHaveBeenCalled();
    expect(deps.launch).not.toHaveBeenCalled();
  });

  it('detect records nothing', async () => {
    const run = await cli(fakeDeps().deps, ['detect', url()]);
    expect(run.result).toMatchObject({ status: 'review', step: 'detect', screenshotDir: null });
    await expect(state()).rejects.toThrow();
    const unsupported = await cli(fakeDeps({ detect: async () => ({ kind: 'unsupported', detail: 'None.' }) }).deps, ['detect', url()]);
    expect(unsupported.code).toBe(30);
  });

  it('detect reports a recognized ATS that has no driver yet', async () => {
    const run = await cli(fakeDeps({ loadDriver: async () => undefined }).deps, ['detect', url()]);
    expect(run.code).toBe(0);
    expect(run.result).toMatchObject({ status: 'review', step: 'detect' });
  });

  it('fill stops at the driver review without marking review reached', async () => {
    const run = await cli(fakeDeps().deps, ['fill', url()]);
    expect(run.result).toMatchObject({ status: 'review', step: 'fill' });
    expect(await state()).toMatchObject({ lastResult: { step: 'fill' }, session: { reviewReachedAt: null } });
  });

  it('review accepts a stored appId and reuses its target', async () => {
    await cli(fakeDeps().deps, ['fill', url()]);
    const { deps } = fakeDeps();
    const run = await cli(deps, ['review', appId]);
    expect(run.result).toMatchObject({ appId, status: 'review', step: 'review' });
    expect(deps.resolve).not.toHaveBeenCalled();
    const unknown = await cli(fakeDeps().deps, ['review', 'a'.repeat(64)]);
    expect([unknown.code, unknown.stderr]).toEqual([1, 'No stored application has that ID\n']);
  });
});

describe('headed keep-alive', () => {
  it('stays alive after the JSON result until the window closes, with the session recorded', async () => {
    let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
    const listeners = process.listenerCount('SIGINT');
    const focusListeners = process.listenerCount('SIGUSR2');
    const { deps, release } = fakeDeps({
      // A headed run, without needing a display.
      launch: async (options) => (browser = await launchBrowser({ ...options, headless: true })),
    });
    const out = { write: vi.fn<(text: string) => void>() };
    let finished = false;
    const running = main(
      [url(), '--json', '--profile', path.join(home, 'profile.json')],
      out, { write: vi.fn() }, { registry: { ...commandRegistry, apply: createRunCommand('review', deps) } },
    ).then((code) => { finished = true; return code; });
    await vi.waitFor(() => expect(out.write).toHaveBeenCalledOnce(), { timeout: 30_000 });
    expect(finished).toBe(false);
    expect(release).not.toHaveBeenCalled();
    // The run's interrupt listener stays on through the review, beside the hold's own.
    expect(process.listenerCount('SIGINT')).toBe(listeners + 2);
    const { session } = await state() as { session: Record<string, unknown> };
    expect(session).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/), pid: process.pid,
      startedAt: expect.any(String), reviewReachedAt: expect.any(String),
    });
    // SRI-126: the portal's Open window (SIGUSR2) brings the reviewed page to the front, and only that.
    expect(process.listenerCount('SIGUSR2')).toBe(focusListeners + 1);
    const front = vi.spyOn(browser!.context.pages()[0]!, 'bringToFront');
    process.emit('SIGUSR2');
    await vi.waitFor(() => expect(front).toHaveBeenCalledOnce());
    expect(finished).toBe(false);
    await browser!.context.pages()[0]!.close();
    expect(await running).toBe(0);
    expect(release).toHaveBeenCalledOnce();
    expect(process.listenerCount('SIGINT')).toBe(listeners);
    expect(process.listenerCount('SIGUSR2')).toBe(focusListeners);
    expect(await state()).toMatchObject({ session: { endedAt: expect.any(String) } });
  });

  it('exits immediately after review when headless', async () => {
    const waitForClose = vi.fn<EngineDeps['waitForClose']>();
    expect((await cli(fakeDeps({ waitForClose }).deps)).code).toBe(0);
    expect(waitForClose).not.toHaveBeenCalled();
  });
});

describe('account tools for the driver (R20)', () => {
  const seen = async (args: string[], profile?: Record<string, unknown>) => {
    if (profile) await writeFile(path.join(home, 'profile.json'), JSON.stringify(syntheticProfile(profile)), { mode: 0o600 });
    const contexts: RunContext[] = [];
    const driver: AtsDriver = {
      ...fakeDriver('review'),
      steps: async function* (context) { contexts.push(context); yield done; },
    };
    const run = await cli(fakeDeps(using(driver)).deps, args);
    expect(run.code).toBe(0);
    return contexts[0]!;
  };

  it('are given to a live run with the real profile only', async () => {
    const context = await seen([url(), '--live'], { dummy: false });
    expect(context.account).toMatchObject({
      keychain: expect.any(Function), confirmCreate: expect.any(Function), verificationEmail: expect.any(Function),
    });
  });

  it.each([
    ['a dry run with the real profile', [url()], { dummy: false }],
    ['a live run with the dummy profile', [url(), '--live'], undefined],
  ])('are withheld from %s', async (_name, args, profile) => {
    expect((await seen(args, profile)).account).toBeUndefined();
  });
});

// [R49] An account-based ATS that opens on its own sign-in page (UKG): the driver's account step takes the page,
// not detection nor the generic login check. A dry run fills it and stops at account-required, nothing sent.
describe('[R49] an ATS\'s own sign-in page', () => {
  const ukgUrl = () => `${inject('fixtureOrigin')}/ukg/apply.html?screen=account`;
  const ukgTarget = (): AtsTarget => ({ ats: 'ukg', tenant: 'acme', jobId: '66666666-7777-8888-9999-000000000000', applyUrl: ukgUrl() });
  const realUkg = (): Partial<EngineDeps> => ({
    resolve: vi.fn<EngineDeps['resolve']>(async () => ukgTarget()), loadDriver: (ats) => loadDriver(ats),
  });

  it('goes to the driver, which stops a dry run at account-required with the form filled', async () => {
    const { deps } = fakeDeps(realUkg());
    const run = await cli(deps, [ukgUrl()]);
    expect(run.code).toBe(20);
    expect(run.result).toMatchObject({ status: 'blocked', step: 'account', blocked: { reason: 'account-required' } });
    expect(await readFile(path.join(home, 'applications', applicationId(ukgTarget()), 'steps.log'), 'utf8'))
      .toMatch(/"step":"account","fieldKey":"account.email","status":"filled"/);
  });

  it('is reported by detect as the ATS\'s sign-in page', async () => {
    const run = await cli(fakeDeps(realUkg()).deps, ['detect', ukgUrl()]);
    expect(run.result).toMatchObject({ status: 'review', step: 'detect' });
    expect(run.stdout + run.stderr).toContain('Detected ukg (its sign-in page)');
  });

  it('goes to the driver when detection knows no ATS on its sign-in page', async () => {
    const { deps } = fakeDeps({
      ...realUkg(),
      resolve: vi.fn<EngineDeps['resolve']>(async () => ({ ...ukgTarget(), applyUrl: `${ukgUrl()}&plain=1` })),
      detect: vi.fn<EngineDeps['detect']>(async () => ({ kind: 'unsupported', detail: 'None.' })),
    });
    // Without its sign-in button the page reads as no login wall: detection runs first, then the driver claims it.
    const run = await cli(deps, ['detect', `${ukgUrl()}&plain=1`]);
    expect(deps.detect).toHaveBeenCalled();
    expect(run.stdout + run.stderr).toContain('Detected ukg (its sign-in page)');
  });

  it('is not taken for the account step when the page shows the application', async () => {
    const { deps } = fakeDeps({
      ...realUkg(),
      resolve: vi.fn<EngineDeps['resolve']>(async () => ({ ...ukgTarget(), applyUrl: `${inject('fixtureOrigin')}/ukg/apply.html` })),
      detect: vi.fn<EngineDeps['detect']>(async () => ({ kind: 'unsupported', detail: 'None.' })),
    });
    const run = await cli(deps, ['detect', `${inject('fixtureOrigin')}/ukg/apply.html`]);
    // The application form is the generic driver's to fill, not an account step.
    expect(run.stdout + run.stderr).not.toContain('its sign-in page');
    expect(run.stdout + run.stderr).toContain('generic driver');
  });
});

// [R49] SuccessFactors: the posting's Apply opens a sign-in that some tenants guard with a reCAPTCHA. That captcha is
// part of the driver's own account step, which never solves it: the dry run stops at account-required with the form
// filled, not at captcha, and nothing is sent.
describe('[R49] a captcha on the ATS\'s own sign-in form', () => {
  const sfUrl = () => `${inject('fixtureOrigin')}/successfactors/apply.html?captcha=1`;
  const sfTarget = (): AtsTarget => ({ ats: 'successfactors', tenant: 'quillfeatherP', jobId: '108309', applyUrl: sfUrl() });

  it('is the account step\'s: the dry run stops at account-required, nothing sent', async () => {
    const { deps } = fakeDeps({
      resolve: vi.fn<EngineDeps['resolve']>(async () => sfTarget()), loadDriver: (ats) => loadDriver(ats),
      detect: vi.fn<EngineDeps['detect']>(async (page) => ({ kind: 'detected', ats: 'successfactors', via: 'page', frame: page.mainFrame() })),
    });
    const run = await cli(deps, [sfUrl()]);
    expect(run.code).toBe(20);
    expect(run.result).toMatchObject({ status: 'blocked', step: 'account', blocked: { reason: 'account-required' } });
    const log = await readFile(path.join(home, 'applications', applicationId(sfTarget()), 'steps.log'), 'utf8');
    expect(log).toMatch(/"step":"account","fieldKey":"account.email","status":"filled"/);
    expect(log).toContain('sign-in: Dangerous action refused in dry-run');
  });
});

