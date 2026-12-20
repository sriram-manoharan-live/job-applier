import { spawnSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { launchBrowser } from '../../src/browser/launcher.ts';
import { commandRegistry } from '../../src/cli/commands/index.ts';
import { createRunCommand } from '../../src/cli/commands/run.ts';
import { main } from '../../src/cli/main.ts';
import { createGmailProvider, createOrcaGmailClient } from '../../src/email/index.ts';
import type { EngineDeps } from '../../src/engine/run.ts';
import { applicationId } from '../../src/state/index.ts';
import { socketPath } from '../../src/submission/channel.ts';
import type { AtsDriver, AtsTarget } from '../../src/types.ts';
import { submittingDriver, type SubmitBehavior } from '../fixtures/fake-driver/driver.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';

const server = useFixtureServer();
/** The Gmail provider over a fake Orca, its wall clock at the synthetic trigger. */
const orca = (name: string) => async () =>
  createGmailProvider(createOrcaGmailClient(path.resolve('test/fixtures/orca', name)), () => Date.parse('2026-12-09T11:59:00.000Z'));
const target = (): AtsTarget => ({
  ats: 'greenhouse', boardToken: 'acme', jobId: '1', applyUrl: `${server().origin}/generic/submit.html`,
});
const appId = applicationId({ ats: 'greenhouse', jobId: '1' });

let home: string;
let codes: string[];
beforeEach(async () => {
  // Short: a socket path may not pass about 100 bytes.
  home = await mkdtemp(path.join(tmpdir(), 'ja-s-'));
  vi.stubEnv('JOB_APPLIER_HOME', home);
  codes = [];
  await writeFile(path.join(home, 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
  server().route('POST', '/verify', (_req, res, { body }) => { codes.push(body.toString()); res.writeHead(204).end(); });
  server().route('POST', '/submit-click', (_req, res) => { res.writeHead(204).end(); });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

const profilePath = () => path.join(home, 'profile.json');
// Names that are not words of the messages under test: the output redactor hides profile values.
const writeProfile = (overrides: Record<string, unknown> = {}) => writeFile(profilePath(), JSON.stringify(syntheticProfile({
  person: { firstName: 'Zebulon', lastName: 'Quillfeather' }, contact: { email: 'zeb@quill.test', phone: '+1 212 555-0199' },
  ...overrides,
})), { mode: 0o600 });
const submitClicks = () => server().requests.filter((request) => request.path === '/submit-click').length;
const audit = async () => (await readFile(path.join(home, 'audit.log'), 'utf8').catch(() => ''))
  .split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
const stateFile = () => path.join(home, 'applications', appId, 'state.json');
type Json = Record<string, unknown> & { session: Record<string, unknown> };
const state = async () => JSON.parse(await readFile(stateFile(), 'utf8')) as Json;

type Terminal = { input: PassThrough; isTTY: boolean };

/** Starts a headed run (no display needed) that stops at review and holds the window open. */
async function holding(options: {
  driver?: AtsDriver; behavior?: SubmitBehavior; live?: boolean; headless?: boolean; terminal?: Terminal; engine?: Partial<EngineDeps>; realClock?: boolean;
} = {}) {
  const { driver = submittingDriver(options.behavior ?? 'done'), live = true, headless = false } = options;
  let browser: Awaited<ReturnType<typeof launchBrowser>> | undefined;
  const deps: Partial<EngineDeps> = {
    resolve: async () => target(),
    getJobHints: async () => ({ open: 'unknown', expectedQuestions: [] }),
    detect: async (page) => ({ kind: 'detected', ats: 'greenhouse', via: 'page', frame: page.mainFrame() }),
    loadDriver: async () => driver,
    acquireLock: async () => async () => undefined,
    launch: async (launchOptions) => (browser = await launchBrowser({ ...launchOptions, headless: true })),
    emailClient: orca('fake-orca'),
    now: () => new Date('2026-12-09T11:59:00.000Z'),
    ...options.engine,
  };
  if (options.realClock) delete deps.now;
  const out = { write: vi.fn<(text: string) => void>() };
  const err = { write: vi.fn<(text: string) => void>() };
  const argv = [target().applyUrl, '--json', '--profile', profilePath(), ...(live ? ['--live'] : []), ...(headless ? ['--headless'] : [])];
  const running = main(argv, out, err, {
    registry: { ...commandRegistry, apply: createRunCommand('review', deps) },
    io: options.terminal ?? { input: new PassThrough(), isTTY: false },
  });
  if (!headless) await vi.waitFor(() => expect(out.write).toHaveBeenCalled(), { timeout: 30_000 });
  const stderr = () => err.write.mock.calls.map(([text]) => text).join('');
  return {
    running, out, err, stderr,
    /** The review window's page. */
    page: () => browser!.context.pages()[0]!,
    /** Closes the review window, which ends the held run. */
    close: async () => { await browser!.context.pages()[0]!.close(); return running; },
  };
}

/** `apply submit` as the candidate runs it from a second terminal. */
async function applySubmit(...args: string[]) {
  const out = { write: vi.fn<(text: string) => void>() };
  const err = { write: vi.fn<(text: string) => void>() };
  const code = await main(['submit', appId, '--json', '--profile', profilePath(), ...args], out, err, {
    io: { input: new PassThrough(), isTTY: false },
  });
  return { code, result: JSON.parse(out.write.mock.calls[0]![0]) as Record<string, unknown>, stderr: err.write.mock.calls.map(([t]) => t).join('') };
}

const confirm = (company = 'acme', jobId = '1') => ['--live', '--company', company, '--job-id', jobId];

describe('a dummy profile never submits', () => {
  it('refuses `apply submit` and offers no prompt, so the fixture sees no click', async () => {
    await writeProfile({ dummy: true });
    const input = new PassThrough();
    const held = await holding({ terminal: { input, isTTY: true } });
    // Typing the confirmation into the review window's terminal does nothing either.
    input.write('acme\n1\n');
    const refused = await applySubmit(...confirm());
    expect(refused.code).toBe(20);
    expect(refused.result).toMatchObject({ status: 'blocked', step: 'submit', appId });
    expect(refused.stderr).toContain('dummy profile never submits');
    expect(held.stderr()).not.toContain('retype');
    expect(submitClicks()).toBe(0);
    expect(await audit()).toEqual([expect.objectContaining({ appId, outcome: 'blocked' })]);
    expect(await held.close()).toBe(0);
    expect(submitClicks()).toBe(0);
  });
});

describe('a real profile', () => {
  beforeEach(() => writeProfile());

  it('submits only with the exact company name and job ID, once, and writes one audit entry', async () => {
    const held = await holding({ behavior: 'done' });
    for (const [company, jobId] of [['other', '1'], ['acme', '2'], ['', ''], [' ACME ', '1'], ['Acme', '1'], ['acme', ' 1 ']] as const) {
      const wrong = await applySubmit(...confirm(company, jobId));
      expect(wrong.code).toBe(20);
      expect(wrong.stderr).toContain('do not match');
    }
    expect(submitClicks()).toBe(0);
    expect((await audit()).map((entry) => entry['outcome'])).toEqual(Array(6).fill('blocked'));

    const submitted = await applySubmit(...confirm('acme', '1'));
    expect(submitted.code).toBe(0);
    expect(submitted.result).toMatchObject({ status: 'review', step: 'submitted', appId });
    expect(submitClicks()).toBe(1);
    const entries = await audit();
    expect(entries.filter((entry) => entry['outcome'] === 'submitted')).toEqual([{
      appId, ats: 'greenhouse', jobId: '1', timestamp: '2026-12-09T11:59:00.000Z', outcome: 'submitted', by: 'tool',
    }]);
    expect(await state()).toMatchObject({ finished: true, lastResult: { status: 'submitted', step: 'submit' } });
    // The tracker agrees: submitted, with the event that says how.
    const tracker = JSON.parse(await readFile(path.join(home, 'tracker.json'), 'utf8')) as { applications: { events: Record<string, unknown>[] }[] };
    expect(tracker.applications).toMatchObject([{ appId, status: 'submitted', company: 'acme' }]);
    expect(tracker.applications[0]!.events.at(-1)).toMatchObject({ type: 'submitted', status: 'submitted', ref: 'submit', source: 'cli' });

    // A second request cannot click again.
    expect((await applySubmit(...confirm())).code).toBe(20);
    expect(submitClicks()).toBe(1);
    expect((await audit()).filter((entry) => entry['outcome'] === 'submitted')).toHaveLength(1);
    expect(await held.close()).toBe(0);
  });

  it('records the candidate\'s own click on Submit in the open window, and then never clicks itself (R34)', async () => {
    const held = await holding({ behavior: 'done' });
    expect(await audit()).toEqual([]);
    // The window is listening once it takes `apply submit` requests; the candidate needs longer than this to click.
    await vi.waitFor(() => access(socketPath(home, appId)), { timeout: 15_000, interval: 50 });
    await new Promise((resolve) => setTimeout(resolve, 500));
    // The ATS answers the candidate's click with its confirmation.
    await held.page().evaluate("document.body.insertAdjacentHTML('beforeend', '<p>Your application has been submitted.</p>')");
    // The audit entry comes first, then the state and the tracker.
    await vi.waitFor(async () => expect((await state()).finished).toBe(true), { timeout: 15_000 });
    await vi.waitFor(() => expect(held.stderr()).toContain('you submitted'), { timeout: 15_000 });
    expect(await audit()).toEqual([expect.objectContaining({ appId, outcome: 'submitted', by: 'candidate' })]);
    expect(await state()).toMatchObject({ finished: true, lastResult: { status: 'submitted', step: 'submit' } });
    expect(held.stderr()).toContain('you submitted this application in the open window');
    const tracker = JSON.parse(await readFile(path.join(home, 'tracker.json'), 'utf8')) as { applications: { status: string }[] };
    expect(tracker.applications).toMatchObject([{ appId, status: 'submitted' }]);
    // `apply submit` after the candidate's click is refused, and the tool never clicks.
    expect((await applySubmit(...confirm())).stderr).toContain('already submitted');
    expect(submitClicks()).toBe(0);
    expect(await held.close()).toBe(0);
    expect((await audit()).map((entry) => entry['outcome'])).toEqual(['submitted', 'blocked']);
  });

  it('records a declined application when the window closes with nothing sent (R34)', async () => {
    const held = await holding({ behavior: 'done' });
    expect(await held.close()).toBe(0);
    expect(await audit()).toEqual([expect.objectContaining({ appId, outcome: 'declined' })]);
    expect(await audit()).toEqual([expect.not.objectContaining({ by: expect.anything() })]);
    expect(submitClicks()).toBe(0);
  });

  it('does not record a decline after the tool submitted', async () => {
    const held = await holding({ behavior: 'done' });
    expect((await applySubmit(...confirm())).code).toBe(0);
    expect(await held.close()).toBe(0);
    expect((await audit()).map((entry) => entry['outcome'])).toEqual(['submitted']);
  });

  it('still submits when the tracker refuses the update, and says why in the step log', async () => {
    const held = await holding({ behavior: 'done' });
    // A tracker file from a newer version is refused, never rebuilt over.
    await writeFile(path.join(home, 'tracker.json'), JSON.stringify({ schemaVersion: 2, applications: [] }), { mode: 0o600 });
    const submitted = await applySubmit(...confirm());
    expect(submitted.code).toBe(0);
    expect(submitClicks()).toBe(1);
    expect(await state()).toMatchObject({ finished: true });
    const log = await readFile(path.join(home, 'applications', appId, 'steps.log'), 'utf8');
    expect(log.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>).at(-1))
      .toMatchObject({ step: 'tracker', status: 'failed', level: 'warn' });
    expect(await held.close()).toBe(0);
  });

  it('stamps the audit entry with the real clock by default', async () => {
    const held = await holding({ behavior: 'done', realClock: true });
    const before = Date.now();
    expect((await applySubmit(...confirm())).code).toBe(0);
    const [entry] = await audit();
    expect(Date.parse(entry!['timestamp'] as string)).toBeGreaterThanOrEqual(before - 1000);
    expect(await held.close()).toBe(0);
  });

  it('accepts the confirmation typed in the review window itself', async () => {
    const input = new PassThrough();
    const held = await holding({ behavior: 'done', terminal: { input, isTTY: true } });
    await vi.waitFor(() => expect(held.stderr()).toContain('Company name: '));
    input.write('nope\n1\n');
    await vi.waitFor(() => expect(held.stderr()).toContain('do not match'));
    expect(submitClicks()).toBe(0);
    input.write('acme\n1\n');
    // Wait for the asynchronous submit to finish before the next fixture counts clicks.
    await vi.waitFor(() => expect(held.stderr()).toContain('Submitted.'), { timeout: 15_000 });
    expect(submitClicks()).toBe(1);
    expect((await audit()).map((entry) => entry['outcome'])).toEqual(['blocked', 'submitted']);
    expect(await held.close()).toBe(0);
  });

  it('types the code from the fake Orca mailbox into the verification step', async () => {
    const held = await holding({ behavior: 'verification' });
    const submitted = await applySubmit(...confirm());
    expect(submitted.result).toMatchObject({ status: 'review', step: 'submitted' });
    expect(codes).toEqual(['482691']);
    expect(submitClicks()).toBe(1);
    expect(await audit()).toHaveLength(1);
    // The code is never written to the log, the state or the output.
    expect(JSON.stringify(submitted.result) + submitted.stderr + await readFile(path.join(home, 'applications', appId, 'steps.log'), 'utf8') + JSON.stringify(await state()))
      .not.toContain('482691');
    expect(await held.close()).toBe(0);
  });

  it('asks the candidate when the mail is link-only, showing only the sender', async () => {
    const held = await holding({ behavior: 'verification', engine: { emailClient: orca('fake-orca-link') } });
    const asked = await applySubmit(...confirm());
    expect(asked.code).toBe(10);
    expect(asked.result).toMatchObject({ status: 'needs-input', step: 'verification' });
    // The sender is named, but the CLI's output redaction (R24) hides email addresses.
    expect(asked.stderr).toContain('Open the verification email from [REDACTED] and click');
    // The subject can carry the candidate's name, so it is not printed.
    expect(asked.stderr).not.toContain('Message-specific subject');
    expect(asked.stderr).not.toMatch(/https?:|token=/);
    expect(codes).toEqual([]);
    expect(submitClicks()).toBe(1);
    expect(await held.close()).toBe(0);
  });

  it('does not enter a code that was never given when no mail policy exists and no terminal answers', async () => {
    const held = await holding({ behavior: 'no-code-config' });
    const asked = await applySubmit(...confirm());
    expect(asked.code).toBe(10);
    expect(codes).toEqual([]);
    expect(await held.close()).toBe(0);
  });

  it('asks the candidate for the code, without polling, when the mail provider cannot be set up', async () => {
    const emailClient = vi.fn(async () => { throw new Error('config.json is invalid at mail.provider'); });
    const held = await holding({ behavior: 'verification', engine: { emailClient } });
    const asked = await applySubmit(...confirm());
    expect(emailClient).toHaveBeenCalledOnce();
    expect(asked.code).toBe(10);
    expect(asked.result).toMatchObject({ status: 'needs-input', step: 'verification' });
    expect(codes).toEqual([]);
    expect(await held.close()).toBe(0);
  });

  it('refuses the click when the driver tries without the gate\'s token', async () => {
    const held = await holding({ behavior: 'rejected' });
    const refused = await applySubmit(...confirm());
    expect(refused.code).toBe(1);
    expect(submitClicks()).toBe(0);
    expect((await audit()).map((entry) => entry['outcome'])).toEqual(['blocked']);
    expect(await held.close()).toBe(0);
  });

  it('does nothing without --live: no session listens', async () => {
    const held = await holding({ live: false });
    const refused = await applySubmit('--company', 'acme', '--job-id', '1');
    expect(refused.code).toBe(20);
    expect(refused.stderr).toContain('--live');
    expect(submitClicks()).toBe(0);
    expect(await held.close()).toBe(0);
  });

  it('refuses a stale session: the window is closed, the process is dead, or review was never reached', async () => {
    const held = await holding({ headless: true });
    expect(await held.running).toBe(0);
    // The run ended, and recorded it.
    const ended = await applySubmit(...confirm());
    expect(ended).toMatchObject({ code: 20 });
    expect(ended.stderr).toContain('No review session is open');

    const dead = spawnSync(process.execPath, ['-e', '0']).pid!;
    const edit = async (change: (session: Record<string, unknown>) => void) => {
      const stored = await state();
      change(stored.session);
      await writeFile(stateFile(), JSON.stringify(stored));
    };
    await edit((session) => { delete session['endedAt']; session['pid'] = dead; });
    expect((await applySubmit(...confirm())).stderr).toContain('No review session is open');
    await edit((session) => { session['pid'] = process.pid; session['reviewReachedAt'] = null; });
    expect((await applySubmit(...confirm())).stderr).toContain('Review has not been reached');
    // Alive and reached review, but nothing listens: the session that owned the window is gone.
    await edit((session) => { session['reviewReachedAt'] = session['startedAt']; });
    expect((await applySubmit(...confirm())).stderr).toContain('No review session is open');

    expect(submitClicks()).toBe(0);
    expect((await audit()).map((entry) => entry['outcome'])).toEqual(['blocked', 'blocked', 'blocked', 'blocked']);
  });

  it('keeps going when the control socket cannot be opened, and says so in the step log', async () => {
    await mkdir(path.join(home, 'run'), { recursive: true, mode: 0o700 });
    const squatter = net.createServer();
    await new Promise<void>((resolve) => squatter.listen(socketPath(home, appId), resolve));
    try {
      const held = await holding();
      await vi.waitFor(async () =>
        expect(await readFile(path.join(home, 'applications', appId, 'steps.log'), 'utf8')).toContain('control channel'));
      expect(held.stderr()).toContain('apply submit cannot reach this window (Another session already controls this application)');
      expect(await held.close()).toBe(0);
    } finally {
      await new Promise<void>((resolve) => squatter.close(() => resolve()));
    }
  });

  it('keeps the window open when the home folder is too deep for a socket', async () => {
    const deep = path.join(home, 'd'.repeat(80));
    await mkdir(deep, { recursive: true, mode: 0o700 });
    vi.stubEnv('JOB_APPLIER_HOME', deep);
    await writeFile(path.join(deep, 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
    const held = await holding();
    await vi.waitFor(() => expect(held.stderr()).toContain('apply submit cannot reach this window (The home folder path is too long'));
    expect(held.stderr()).not.toContain('Cleanup failed');
    expect(await held.close()).toBe(0);
  });
});
