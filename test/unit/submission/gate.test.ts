import { describe, expect, it, vi } from 'vitest';
import {
  confirms, createSubmissionAuthority, expectedCompany, pidAlive, refusal, type Submission,
} from '../../../src/submission/gate.ts';
import { stored, target } from './support.ts';

const alive = () => true;
const base = (overrides: Partial<Submission> = {}): Submission => ({
  profile: {}, mode: 'live', state: stored(), isAlive: alive,
  confirmation: { company: 'acme corp', jobId: '4012' }, ...overrides,
});

describe('company and job ID confirmation', () => {
  it('names the employer from the board token, the tenant or the link host', () => {
    expect(expectedCompany(target)).toBe('Acme-Corp');
    expect(expectedCompany({ ...target, boardToken: undefined, tenant: 'bigco' })).toBe('bigco');
    expect(expectedCompany({ ...target, boardToken: undefined })).toBe('boards');
  });

  it('ignores case, spacing, dashes and underscores in the name, but not the job ID', () => {
    expect(confirms(target, { company: ' ACME_corp ', jobId: ' 4012 ' })).toBe(true);
    expect(confirms(target, { company: 'acme', jobId: '4012' })).toBe(false);
    expect(confirms(target, { company: 'acmecorp', jobId: '4013' })).toBe(false);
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
    expect(refusal(base({ confirmation: { company: 'acme corp', jobId: '1' } }))).toMatch(/do not match/);
  });

  it('skips the confirmation while only deciding whether to ask for one', () => {
    expect(refusal(base({ confirmation: undefined }))).toBeUndefined();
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
