import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { Locator } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GuardStop } from '../../../src/browser/guard.ts';
import { createGmailProvider, createOrcaGmailClient } from '../../../src/email/index.ts';
import { ensureHome, type HomePaths } from '../../../src/home/layout.ts';
import { ApplicationStore } from '../../../src/state/index.ts';
import { attemptSubmit, promptSubmit, type LiveSession } from '../../../src/submission/session.ts';
import type { AtsDriver, RunContext, SubmitContext, SubmitResult } from '../../../src/types.ts';
import { appId, target } from './support.ts';
import { markAiAnswer, markReviewed, valueHash } from '../../../src/draft/provenance.ts';
import { fileSource } from '../../../src/profile/source.ts';
import { syntheticProfile } from '../profile/fixture.ts';

const sessionId = '33333333-3333-4333-8333-333333333333';
const right = { company: 'Acme-Corp', jobId: '4012' };
const noAnswer = async () => undefined;
const locator = {} as Locator;

let home: HomePaths;
let store: ApplicationStore;
beforeEach(async () => {
  home = await ensureHome(await mkdtemp(path.join(tmpdir(), 'ja-sess-')));
  store = new ApplicationStore(home);
  await store.create({ target, mode: 'live', profileFingerprint: `p2:${'b'.repeat(64)}`, currentStep: 'review' });
  await store.update(appId, {
    session: { id: sessionId, pid: process.pid, startedAt: '2026-12-09T11:00:00.000Z', reviewReachedAt: '2026-12-09T11:30:00.000Z' },
  });
});
afterEach(async () => {
  await rm(home.root, { recursive: true, force: true });
});

const emailFrom = (name: 'fake-orca' | 'fake-orca-link') =>
  createGmailProvider(createOrcaGmailClient(path.resolve('test/fixtures/orca', name)), () => Date.parse('2026-12-09T11:59:00.000Z'));
const verifying = (enter: Extract<SubmitResult, { kind: 'verification' }>['enter']): SubmitResult => ({ kind: 'verification', enter });
const codeEmail = {
  codePattern: /^Your verification code is: (\d{6})$/,
  linkPattern: /^Continue here: https:\/\/ats\.example\/verify\?token=[A-Za-z0-9]+$/,
};

function liveWith(submitApplication: AtsDriver['submitApplication'], extra: Partial<AtsDriver> = {}, overrides: Partial<LiveSession> = {}) {
  const issue = vi.fn(async () => Object.freeze({}) as never);
  const driver: AtsDriver = {
    ats: 'greenhouse', matches: () => true, confirm: async () => true, steps: async function* () { /* none */ },
    dangerousActions: [], verificationSenders: ['verify@ats.example'], verificationEmail: codeEmail,
    ...(submitApplication && { submitApplication }), ...extra,
  };
  const live: LiveSession = {
    sessionId, appId, target, mode: 'live', profile: {}, driver, context: { appId } as RunContext,
    authority: { issue, consume: vi.fn() } as never, store, home, emailClient: emailFrom('fake-orca'),
    now: () => new Date('2026-12-09T11:59:00.000Z'), isAlive: () => true, busy: false, spent: false, ...overrides,
  };
  return { live, issue };
}

const audit = async () => (await readFile(path.join(home.root, 'audit.log'), 'utf8').catch(() => ''))
  .split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
const outcomes = async () => (await audit()).map((entry) => entry['outcome']);

describe('attemptSubmit', () => {
  it('submits once, records one audit entry and finishes the application', async () => {
    const { live, issue } = liveWith(async (context: SubmitContext) => {
      await context.authorize(locator);
      return { kind: 'submitted' };
    });
    expect(await attemptSubmit(live, right, noAnswer)).toEqual({ kind: 'review', step: 'submitted', message: 'Submitted.' });
    expect(issue).toHaveBeenCalledWith(locator, 'click');
    expect(await audit()).toEqual([{
      appId, ats: 'greenhouse', jobId: '4012', timestamp: '2026-12-09T11:59:00.000Z', outcome: 'submitted', by: 'tool',
    }]);
    expect(await store.load(appId)).toMatchObject({ finished: true, lastResult: { status: 'submitted', step: 'submit' } });
    expect(live.busy).toBe(false);
    // A second attempt cannot click again.
    expect(await attemptSubmit(live, right, noAnswer)).toMatchObject({ kind: 'blocked', message: expect.stringContaining('already submitted') });
    expect(await outcomes()).toEqual(['submitted', 'blocked']);
  });

  it('hands out the token once, for the operation the driver names', async () => {
    const { live, issue } = liveWith(async ({ authorize }) => {
      await authorize(locator, 'press:Enter');
      await authorize(locator);
      return { kind: 'submitted' };
    });
    expect(await attemptSubmit(live, right, noAnswer)).toMatchObject({ kind: 'error', message: expect.stringContaining('only be requested once') });
    expect(issue).toHaveBeenCalledOnce();
    expect(issue).toHaveBeenCalledWith(locator, 'press:Enter');
    expect(await outcomes()).toEqual(['error']);
  });

  it('refuses and audits a wrong confirmation, a busy session and a driver that cannot submit', async () => {
    const submit = vi.fn(async (): Promise<SubmitResult> => ({ kind: 'submitted' }));
    const { live } = liveWith(submit);
    expect(await attemptSubmit(live, { company: 'other', jobId: '4012' }, noAnswer)).toMatchObject({ kind: 'blocked', message: expect.stringContaining('do not match') });
    expect(await attemptSubmit(live, { company: 'Acme-Corp', jobId: '1' }, noAnswer)).toMatchObject({ kind: 'blocked' });
    live.busy = true;
    expect(await attemptSubmit(live, right, noAnswer)).toMatchObject({ kind: 'blocked', message: expect.stringContaining('in progress') });
    expect(live.busy).toBe(true);
    const plain = liveWith(undefined);
    expect(await attemptSubmit(plain.live, right, noAnswer)).toMatchObject({ kind: 'blocked', message: expect.stringContaining('click Submit in the open window') });
    expect(submit).not.toHaveBeenCalled();
    expect(await outcomes()).toEqual(['blocked', 'blocked', 'blocked', 'blocked']);
  });

  it('refuses a dummy profile, a dry run and a stale session even when asked directly', async () => {
    const submit = vi.fn(async (): Promise<SubmitResult> => ({ kind: 'submitted' }));
    expect(await attemptSubmit(liveWith(submit, {}, { profile: { dummy: true } }).live, right, noAnswer)).toMatchObject({ kind: 'blocked' });
    expect(await attemptSubmit(liveWith(submit, {}, { mode: 'dry-run' }).live, right, noAnswer)).toMatchObject({ kind: 'blocked' });
    expect(await attemptSubmit(liveWith(submit, {}, { isAlive: () => false }).live, right, noAnswer)).toMatchObject({ kind: 'blocked' });
    expect(await attemptSubmit(liveWith(submit, {}, { sessionId: '44444444-4444-4444-8444-444444444444' }).live, right, noAnswer)).toMatchObject({ kind: 'blocked' });
    expect(submit).not.toHaveBeenCalled();
    expect(await outcomes()).toEqual(['blocked', 'blocked', 'blocked', 'blocked']);
  });

  it('refuses the test-owned profile on any other board, and lets it submit on its own (R33)', async () => {
    const submit = vi.fn(async (): Promise<SubmitResult> => ({ kind: 'submitted' }));
    const binding = { ats: 'greenhouse', board: 'someone-else', jobUrl: 'https://boards.greenhouse.io/someone-else/jobs/1', confirmedAt: '2026-12-14T10:00:00.000Z' } as const;
    const refused = await attemptSubmit(liveWith(submit, {}, { owned: { binding } }).live, right, noAnswer);
    expect(refused).toMatchObject({ kind: 'blocked', message: expect.stringContaining('only acts on the board you bound') });
    expect(await attemptSubmit(liveWith(submit, {}, { owned: { binding: undefined } }).live, right, noAnswer)).toMatchObject({ kind: 'blocked' });
    expect(submit).not.toHaveBeenCalled();
    const own = { ...binding, board: 'acme-corp' };
    expect(await attemptSubmit(liveWith(submit, {}, { owned: { binding: own } }).live, right, noAnswer)).toMatchObject({ kind: 'review' });
    expect(submit).toHaveBeenCalledOnce();
  });

  it('audits a driver failure as an error and a guard stop as blocked, and can be tried again', async () => {
    for (const [thrown, expected] of [
      [new Error('The ATS closed the page'), 'error'], ['plain string', 'error'], [new GuardStop('submit', 'Submit authorization required'), 'blocked'],
    ] as const) {
      const { live } = liveWith(async () => { throw thrown; });
      const outcome = await attemptSubmit(live, right, noAnswer);
      expect(outcome.kind).toBe('error');
      expect(outcome.message).toBe(thrown instanceof Error ? thrown.message : 'Submitting failed.');
      expect(live.busy).toBe(false);
      expect((await outcomes()).at(-1)).toBe(expected);
    }
    expect(await store.load(appId)).toMatchObject({ finished: false });
    const rejected = liveWith(async () => ({ kind: 'failed', detail: 'The form has errors.' }));
    expect(await attemptSubmit(rejected.live, right, noAnswer)).toEqual({ kind: 'error', step: 'submit', message: 'The form has errors.' });
    expect((await outcomes()).at(-1)).toBe('error');
  });

  it('never clicks twice once the token was handed out, whatever the first attempt ended in', async () => {
    for (const ending of ['throws', 'failed'] as const) {
      const submit = vi.fn(async ({ authorize }: SubmitContext): Promise<SubmitResult> => {
        await authorize(locator);
        if (ending === 'throws') throw new Error('Timed out waiting for the confirmation page');
        return { kind: 'failed', detail: 'No confirmation shown.' };
      });
      const { live, issue } = liveWith(submit);
      expect(await attemptSubmit(live, right, noAnswer)).toMatchObject({ kind: 'error' });
      expect(live.spent).toBe(true);
      expect(await attemptSubmit(live, right, noAnswer)).toMatchObject({ kind: 'blocked', message: expect.stringContaining('already attempted') });
      expect(submit).toHaveBeenCalledOnce();
      expect(issue).toHaveBeenCalledOnce();
    }
    expect(await outcomes()).toEqual(['error', 'blocked', 'error', 'blocked']);
  });

  it('reports a failure to record the submission, after the audit entry is written', async () => {
    const { live } = liveWith(async ({ authorize }) => { await authorize(locator); return { kind: 'submitted' }; });
    vi.spyOn(store, 'update').mockRejectedValueOnce(new Error('disk full'));
    expect(await attemptSubmit(live, right, noAnswer)).toEqual({ kind: 'error', step: 'submit', message: 'disk full' });
    expect(await outcomes()).toEqual(['submitted']);
    // The state still says unfinished, but this window will not click again.
    expect(await store.load(appId)).toMatchObject({ finished: false });
    expect(await attemptSubmit(live, right, noAnswer)).toMatchObject({ kind: 'blocked', message: expect.stringContaining('already attempted') });
    const other = liveWith(async () => ({ kind: 'submitted' }));
    vi.spyOn(store, 'load').mockRejectedValueOnce('not an error');
    expect(await attemptSubmit(other.live, right, noAnswer)).toMatchObject({ message: 'Submitting failed.' });
  });
});

describe('the mail trigger time', () => {
  it('is read again when the token is handed out, not only when the driver starts', async () => {
    const now = vi.fn(() => new Date('2026-12-09T11:59:00.000Z'));
    const reads: number[] = [];
    const { live } = liveWith(async ({ authorize }) => {
      reads.push(now.mock.calls.length);
      await authorize(locator);
      reads.push(now.mock.calls.length);
      return { kind: 'submitted' };
    }, {}, { now });
    await attemptSubmit(live, right, noAnswer);
    expect(reads[1]).toBeGreaterThan(reads[0]!);
  });
});

describe('the verification step', () => {
  it('types the code the candidate\'s mail carries, without asking', async () => {
    const enter = vi.fn(async () => ({ kind: 'submitted' as const }));
    const ask = vi.fn(noAnswer);
    const { live } = liveWith(async () => verifying(enter));
    expect(await attemptSubmit(live, right, ask)).toEqual({ kind: 'review', step: 'submitted', message: 'Submitted.' });
    expect(enter).toHaveBeenCalledWith('482691', expect.any(Function));
    expect(ask).not.toHaveBeenCalled();
    expect(await outcomes()).toEqual(['submitted']);
  });

  it('shows only the sender of a link-only mail, and does not enter anything', async () => {
    const enter = vi.fn();
    const { live } = liveWith(async () => verifying(enter), {}, { emailClient: emailFrom('fake-orca-link') });
    const outcome = await attemptSubmit(live, right, noAnswer);
    expect(outcome).toMatchObject({ kind: 'needs-input', step: 'verification' });
    expect(outcome.message).toContain('verify@ats.example');
    expect(outcome.message).not.toContain('Message-specific subject');
    expect(outcome.message).not.toMatch(/https?:|token/);
    expect(enter).not.toHaveBeenCalled();
    // The application was sent: it is recorded as submitted, and cannot be sent again.
    expect(await outcomes()).toEqual(['submitted']);
    expect(await store.load(appId)).toMatchObject({ finished: true });
  });

  it('asks the candidate for the code when no mail policy is configured', async () => {
    const enter = vi.fn(async () => ({ kind: 'submitted' as const }));
    const ask = vi.fn(async () => ' 135790 ');
    const { live } = liveWith(async () => verifying(enter), { verificationEmail: undefined });
    expect(await attemptSubmit(live, right, ask)).toMatchObject({ kind: 'review' });
    expect(ask).toHaveBeenCalledWith('Verification code from your email: ');
    expect(enter).toHaveBeenCalledWith('135790', expect.any(Function));
  });

  it('gives the verification step one more token of its own, for a button the guard counts as a submit', async () => {
    const { live, issue } = liveWith(async ({ authorize }) => {
      await authorize(locator);
      return verifying(async (_code, again) => {
        await again(locator);
        await expect(again(locator)).rejects.toThrow('only be requested once');
        return { kind: 'submitted' };
      });
    });
    expect(await attemptSubmit(live, right, noAnswer)).toMatchObject({ kind: 'review', step: 'submitted' });
    expect(issue).toHaveBeenCalledTimes(2);
  });

  it('leaves the step to the candidate when no code is given', async () => {
    for (const answer of [undefined, '   ']) {
      const enter = vi.fn();
      const { live } = liveWith(async () => verifying(enter), { verificationEmail: undefined });
      live.busy = false;
      const outcome = await attemptSubmit(
        { ...live, store: { load: async () => ({ ...(await store.load(appId))!, finished: false }), update: async () => undefined } as never },
        right, async () => answer,
      );
      expect(outcome).toMatchObject({ kind: 'needs-input', step: 'verification' });
      expect(enter).not.toHaveBeenCalled();
    }
  });

  it('writes a failed tracker update to the step log and still reports the submission', async () => {
    const warn = vi.fn();
    const { live } = liveWith(async () => ({ kind: 'submitted' }));
    // The store's own update works; the tracker then cannot be recorded because the result is unusable.
    const update = async () => undefined as never;
    const outcome = await attemptSubmit(
      { ...live, store: { load: (id: string) => store.load(id), update, stepLogger: async () => ({ warn }) } as never },
      right, noAnswer,
    );
    expect(outcome).toMatchObject({ kind: 'review', step: 'submitted' });
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ step: 'tracker', status: 'failed' }));
  });

  it('says the application was sent when the ATS does not accept the code, and leaves the step to the candidate', async () => {
    const { live } = liveWith(async () => verifying(async () => ({ kind: 'failed', detail: 'The code was not accepted.' })));
    expect(await attemptSubmit(live, right, noAnswer)).toEqual({
      kind: 'needs-input', step: 'verification',
      message: 'Submitted, but the verification step did not finish (The code was not accepted.). Enter the code from your email in the open window.',
    });
    expect(await outcomes()).toEqual(['submitted']);
  });

  it('says the application was sent when the verification step throws', async () => {
    const { live } = liveWith(async () => verifying(async () => { throw new GuardStop('safe', 'Submit authorization required'); }));
    expect(await attemptSubmit(live, right, noAnswer)).toMatchObject({
      kind: 'needs-input', step: 'verification', message: expect.stringContaining('Submitted, but the verification step did not finish'),
    });
    expect(await store.load(appId)).toMatchObject({ finished: true });
  });
});

describe('promptSubmit', () => {
  const setup = (submit: AtsDriver['submitApplication']) => {
    const input = new PassThrough();
    const output = { write: vi.fn() };
    let close!: () => void;
    const closed = new Promise<void>((resolve) => { close = resolve; });
    return { input, output, io: { input, output, isTTY: true }, closed, close, ...liveWith(submit) };
  };

  it('asks again after a mismatch and ends after a submission', async () => {
    const t = setup(async () => ({ kind: 'submitted' }));
    const done = promptSubmit(t.live, t.io, t.closed);
    t.input.write('wrong name\n4012\n');
    t.input.write('Acme-Corp\n4012\n');
    await done;
    const shown = t.output.write.mock.calls.map(([text]) => text as string).join('');
    expect(shown).toContain('(Acme-Corp)');
    expect(shown).toContain('do not match');
    expect(shown).toContain('Submitted.');
    expect(await outcomes()).toEqual(['blocked', 'submitted']);
  });

  it('does not ask again once the window has clicked, whatever came of it', async () => {
    const t = setup(async ({ authorize }) => {
      await authorize(locator);
      return { kind: 'failed', detail: 'The ATS showed an error.' };
    });
    const done = promptSubmit(t.live, t.io, t.closed);
    t.input.write('Acme-Corp\n4012\n');
    await done;
    expect(await outcomes()).toEqual(['error']);
  });

  it('does not ask again when a refusal is not one retyping can fix', async () => {
    const t = setup(async () => ({ kind: 'submitted' }));
    await store.update(appId, { finished: true });
    const done = promptSubmit(t.live, t.io, t.closed);
    t.input.write('Acme-Corp\n4012\n');
    await done;
    expect(await outcomes()).toEqual(['blocked']);
  });

  it('ends after an error before any click', async () => {
    const t = setup(async () => { throw new Error('The ATS closed the page'); });
    const done = promptSubmit(t.live, t.io, t.closed);
    t.input.write('Acme-Corp\n4012\n');
    await done;
    expect(await outcomes()).toEqual(['error']);
  });

  it('ends when the input ends, in either question', async () => {
    const first = setup(async () => ({ kind: 'submitted' }));
    const done = promptSubmit(first.live, first.io, first.closed);
    first.input.end();
    await done;
    const second = setup(async () => ({ kind: 'submitted' }));
    const again = promptSubmit(second.live, second.io, second.closed);
    second.input.write('Acme-Corp\n');
    second.input.end();
    await again;
    expect(await audit()).toEqual([]);
  });

  it('ends when the window closes', async () => {
    const t = setup(async () => ({ kind: 'submitted' }));
    const done = promptSubmit(t.live, t.io, t.closed);
    await vi.waitFor(() => expect(t.output.write).toHaveBeenCalled());
    t.close();
    await done;
    expect(await audit()).toEqual([]);
  });
});

describe('[R56] AI answers in the review window', () => {
  const LABEL = 'Which languages do you use?';
  async function withAiAnswer() {
    const file = path.join(home.root, 'profile.json');
    await writeFile(file, JSON.stringify(syntheticProfile({ answers: { 'which languages do you use': 'Go' } })), { mode: 0o600 });
    await markAiAnswer(home, 'profile', 'which languages do you use', {
      at: '2026-12-09T10:00:00.000Z', model: 'claude-opus-5-5', via: 'live', sources: [{ kind: 'profile', quote: 'skills: Go' }],
      question: { label: LABEL, type: 'text' }, valueHash: valueHash('Go'),
    });
    await store.update(appId, { aiAnswers: [{ key: 'which languages do you use', scope: 'profile', recordKey: 'which languages do you use' }] });
    return fileSource(file);
  }

  it('refuses a submit while an AI answer it used is unreviewed, then allows it once accepted', async () => {
    const source = await withAiAnswer();
    const { live } = liveWith(async () => ({ kind: 'submitted' }), {}, { source });
    expect(await attemptSubmit(live, right, noAnswer)).toMatchObject({ kind: 'blocked', message: expect.stringContaining(`not reviewed yet`) });
    await markReviewed(home, 'profile', 'which languages do you use', new Date('2026-12-09T11:40:00.000Z'));
    expect(await attemptSubmit(live, right, noAnswer)).toMatchObject({ kind: 'review', step: 'submitted' });
  });

  it('lists the unreviewed answers first, for accept or edit, then asks for the confirmation', async () => {
    const source = await withAiAnswer();
    const input = new PassThrough();
    const output = { write: vi.fn() };
    const { live } = liveWith(async () => ({ kind: 'submitted' }), {}, { source });
    const done = promptSubmit(live, { input, output, isTTY: true }, new Promise(() => undefined));
    input.write('a\nAcme-Corp\n4012\n');
    await done;
    const shown = output.write.mock.calls.map(([text]) => text as string).join('');
    expect(shown).toContain('1 AI answer(s) you have not reviewed');
    expect(shown).toContain(LABEL);
    expect(shown).not.toContain('[r]eject');
    expect(shown).toContain('Submitted.');
  });

  it('says to refill after an edit, and the gate then waits for the refill', async () => {
    const source = await withAiAnswer();
    const input = new PassThrough();
    const output = { write: vi.fn() };
    const { live } = liveWith(async () => ({ kind: 'submitted' }), {}, { source, now: () => new Date('2026-12-09T11:59:00.000Z') });
    const done = promptSubmit(live, { input, output, isTTY: true }, new Promise(() => undefined));
    input.write('e\nGo and TypeScript\nAcme-Corp\n4012\n');
    input.end();
    await done;
    const shown = output.write.mock.calls.map(([text]) => text as string).join('');
    expect(shown).toContain('apply resume <appId>` to refill');
    expect(shown).toContain('edited after this form was filled');
  });

  it('asks nothing extra without a source or without AI answers', async () => {
    await withAiAnswer();
    const input = new PassThrough();
    const output = { write: vi.fn() };
    const { live } = liveWith(async () => ({ kind: 'submitted' }));
    const done = promptSubmit(live, { input, output, isTTY: true }, new Promise(() => undefined));
    input.end();
    await done;
    expect(output.write.mock.calls.map(([text]) => text as string).join('')).not.toContain('AI answer(s) you have not reviewed');
    await store.update(appId, { aiAnswers: [] });
    const { live: plain } = liveWith(async () => ({ kind: 'submitted' }), {}, { source: fileSource(path.join(home.root, 'profile.json')) });
    const quiet = new PassThrough();
    const done2 = promptSubmit(plain, { input: quiet, output, isTTY: true }, new Promise(() => undefined));
    quiet.end();
    await done2;
  });
});

