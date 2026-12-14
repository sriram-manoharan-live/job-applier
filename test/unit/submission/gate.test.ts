import { describe, expect, it, vi } from 'vitest';
import {
  confirms, createSubmissionAuthority, expectedCompany, pidAlive, refusal, type Submission,
} from '../../../src/submission/gate.ts';
import { createMockAtsGrant, type MockAtsGrant } from '../../../src/browser/mock-ats.ts';
import { stored, target } from './support.ts';

const alive = () => true;
const base = (overrides: Partial<Submission> = {}): Submission => ({
  profile: {}, mode: 'live', state: stored(), isAlive: alive,
  confirmation: { company: 'Acme-Corp', jobId: '4012' }, ...overrides,
});

describe('company and job ID confirmation', () => {
  it('names the employer from the board token, the tenant or the link host', () => {
    expect(expectedCompany(target)).toBe('Acme-Corp');
    expect(expectedCompany({ ...target, boardToken: undefined, tenant: 'bigco' })).toBe('bigco');
    expect(expectedCompany({ ...target, boardToken: undefined })).toBe('boards');
  });

  it('compares both exactly: no case, spacing, punctuation or surrounding whitespace is forgiven', () => {
    expect(confirms(target, { company: 'Acme-Corp', jobId: '4012' })).toBe(true);
    for (const company of ['acme-corp', 'ACME_corp', 'acmecorp', ' Acme-Corp', 'Acme-Corp ', 'Acme Corp']) {
      expect(confirms(target, { company, jobId: '4012' })).toBe(false);
    }
    for (const jobId of [' 4012', '4012 ', '4013', '']) {
      expect(confirms(target, { company: 'Acme-Corp', jobId })).toBe(false);
    }
  });
});

describe('refusal, review time and session', () => {
  const session = stored().session!;
  const withReview = (reviewReachedAt: string | null) => base({ state: stored({ session: { ...session, reviewReachedAt } }) });

  it('counts review only when it happened inside this session, and not in the future', () => {
    const notReached = /not been reached/;
    expect(refusal(withReview('2026-11-30T10:00:00.000Z'))).toMatch(notReached);
    expect(refusal(withReview('2999-01-01T00:00:00.000Z'))).toMatch(notReached);
    expect(refusal(withReview('not a date'))).toMatch(notReached);
    expect(refusal(withReview(null))).toMatch(notReached);
  });

  it('refuses a confirmation that was shown for a different session', () => {
    const confirmation = { company: 'Acme-Corp', jobId: '4012' };
    expect(refusal(base({ confirmation: { ...confirmation, sessionId: session.id } }))).toBeUndefined();
    expect(refusal(base({ confirmation: { ...confirmation, sessionId: 'another' } }))).toMatch(/No review session is open/);
  });
});

describe('refusal', () => {
  it('allows a real profile, live mode, an open session that reached review and the right confirmation', () => {
    expect(refusal(base())).toBeUndefined();
    expect(refusal(base({ current: { id: stored().session!.id, pid: process.pid } }))).toBeUndefined();
  });

  it('refuses a dummy profile before anything else', () => {
    expect(refusal(base({ profile: { dummy: true }, mode: 'dry-run', state: undefined }))).toMatch(/dummy profile never submits/);
  });

  it('refuses outside live mode, without an application, and once submitted', () => {
    expect(refusal(base({ mode: 'dry-run' }))).toMatch(/--live/);
    expect(refusal(base({ state: undefined }))).toMatch(/No stored application/);
    expect(refusal(base({ state: stored({ finished: true, lastResult: { status: 'submitted', step: 'submit' } }) })))
      .toMatch(/already submitted/);
  });

  it('refuses a session that is missing, ended, dead or not the current one', () => {
    const session = stored().session!;
    const stale = /No review session is open/;
    expect(refusal(base({ state: stored({ session: undefined }) }))).toMatch(stale);
    expect(refusal(base({ state: stored({ session: { ...session, endedAt: '2026-12-01T11:00:00.000Z' } }) }))).toMatch(stale);
    expect(refusal(base({ isAlive: () => false }))).toMatch(stale);
    expect(refusal(base({ current: { id: '22222222-2222-4222-8222-222222222222', pid: process.pid } }))).toMatch(stale);
    expect(refusal(base({ current: { id: session.id, pid: process.pid + 1 } }))).toMatch(stale);
  });

  it('refuses when review was not reached in the session, and when the confirmation differs', () => {
    const session = stored().session!;
    expect(refusal(base({ state: stored({ session: { ...session, reviewReachedAt: null } }) }))).toMatch(/Review has not been reached/);
    expect(refusal(base({ confirmation: { company: 'other', jobId: '4012' } }))).toMatch(/do not match/);
    expect(refusal(base({ confirmation: { company: 'Acme-Corp', jobId: '1' } }))).toMatch(/do not match/);
  });

  it('skips the confirmation while only deciding whether to ask for one', () => {
    expect(refusal(base({ confirmation: undefined }))).toBeUndefined();
  });
});

describe('[R56] refusal while AI answers wait for review', () => {
  it('refuses until every AI answer the application uses is accepted or edited, listing them', () => {
    const many = Array.from({ length: 12 }, (_, index) => `Question ${index}`);
    expect(refusal(base({ ai: { unreviewed: ['Why Acme?'], stale: [] } }))).toBe(
      '1 AI answer(s) in this application are not reviewed yet. Accept or edit them first (in this window\'s prompt, `apply answers review`, or the portal):\n  - Why Acme?');
    expect(refusal(base({ ai: { unreviewed: many, stale: [] } }))).toContain('… and 2 more');
    expect(refusal(base({ ai: { unreviewed: [], stale: ['Why Acme?'] } }))).toMatch(/edited after this form was filled[\s\S]*apply resume/);
    expect(refusal(base({ ai: { unreviewed: [], stale: [] } }))).toBeUndefined();
    // The session checks still come first.
    expect(refusal(base({ mode: 'dry-run', ai: { unreviewed: ['x'], stale: [] } }))).toMatch(/--live/);
  });
});

describe('pidAlive', () => {
  it('is true for this process, false for one that does not exist, true when not permitted to signal it', () => {
    expect(pidAlive(process.pid)).toBe(true);
    const kill = vi.spyOn(process, 'kill');
    kill.mockImplementationOnce(() => { throw Object.assign(new Error('gone'), { code: 'ESRCH' }); });
    expect(pidAlive(999_999)).toBe(false);
    kill.mockImplementationOnce(() => { throw Object.assign(new Error('no'), { code: 'EPERM' }); });
    expect(pidAlive(1)).toBe(true);
    kill.mockRestore();
  });
});

describe('createSubmissionAuthority', () => {
  it('gives each run its own authority', () => {
    const [first, second] = [createSubmissionAuthority(), createSubmissionAuthority()];
    expect(first.consume).not.toBe(second.consume);
  });
});

describe('refusal on the loopback mock ATS (R32)', () => {
  const grant = createMockAtsGrant(43_210, 'me@mail.example');
  const onMock = stored({ target: { ...target, applyUrl: 'http://127.0.0.1:43210/job/4012/greenhouse/hosted.html' } });
  const dummy = { profile: { dummy: true }, mode: 'dry-run' as const };

  it('lets the dummy profile through the dummy and --live checks only for the mock\'s own application', () => {
    expect(refusal(base({ ...dummy, state: onMock, mock: grant }))).toBeUndefined();
    // Every other condition still holds.
    expect(refusal(base({ ...dummy, state: onMock, mock: grant, confirmation: { company: 'x', jobId: '4012' } }))).toMatch(/do not match/);
    expect(refusal(base({ ...dummy, state: onMock, mock: grant, isAlive: () => false }))).toMatch(/No review session is open/);
  });

  it.each([
    ['a real posting', () => base({ ...dummy, mock: grant })],
    ['another port', () => base({ ...dummy, mock: grant, state: stored({ target: { ...target, applyUrl: 'http://127.0.0.1:43211/x' } }) })],
    ['a loopback name', () => base({ ...dummy, mock: grant, state: stored({ target: { ...target, applyUrl: 'http://localhost:43210/x' } }) })],
    ['no grant', () => base({ ...dummy, state: onMock })],
    ['a forged grant', () => base({ ...dummy, state: onMock, mock: Object.freeze({ port: 43_210, mailbox: 'me@mail.example' }) as MockAtsGrant })],
    ['no stored application', () => base({ ...dummy, mock: grant, state: undefined })],
  ])('still says a dummy profile never submits for %s', (_name, submission) => {
    expect(refusal(submission())).toMatch(/dummy profile never submits/);
  });

  it('never lifts --live for a real profile, even on the mock', () => {
    expect(refusal(base({ mode: 'dry-run', state: onMock, mock: grant }))).toMatch(/needs --live/);
  });
});
