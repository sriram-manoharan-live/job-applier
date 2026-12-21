/**
 * R32 in the regular suite: one mock ATS flow (Greenhouse) end to end through the CLI, so the engine's mock
 * path is always tested; `npm run e2e:mock` runs all four. With the grant but a target that is not the mock,
 * the dummy profile stays a dry run.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { fakeMail, runFlow } from '../mock-ats/harness.ts';
import { startMockAts, type MockAtsServer } from '../mock-ats/server.ts';

const FAKE_ORCA = path.resolve('test/fixtures/orca/fake-orca-mail');
let mock: MockAtsServer;
let mailDir: string;
let reportDir: string;
beforeAll(async () => {
  mailDir = await mkdtemp(path.join(tmpdir(), 'ja-mail-'));
  reportDir = await mkdtemp(path.join(tmpdir(), 'ja-report-'));
  process.env['FAKE_ORCA_DIR'] = mailDir;
  mock = await startMockAts({ orca: FAKE_ORCA, mailbox: 'candidate@mock-mail.example' });
});
afterAll(async () => {
  await mock.close();
  delete process.env['FAKE_ORCA_DIR'];
  await rm(mailDir, { recursive: true, force: true });
  await rm(reportDir, { recursive: true, force: true });
});

it('greenhouse: questions, dummy answers, review, R17 confirmation, mailed code, one recorded submission', async () => {
  const report = await runFlow(mock, 'greenhouse', { emailClient: fakeMail(FAKE_ORCA), reportDir });
  expect(report.steps.map(({ status }) => status)).toEqual(['needs-input', 'review', 'review']);
  expect(report.steps.at(-1)?.step).toBe('submitted');
  expect(report.submissions).toBe(1);
  expect(report.audit).toEqual(['submitted']);
  expect(report.screenshots.at(-1)).toMatch(/-submitted\.png$/);
  expect(mock.codesSent).toBe(1);
  // R32: neither the report nor anything the CLI printed carries the code or the email's text.
  expect(report.leaked).toBe(false);
  expect(mock.leaks(JSON.stringify(report))).toBe(false);
}, 240_000);

// [R49] An account-based payroll suite end to end: UKG's sign-up, the mailed account code, then the application,
// R17's confirmation and the submission code. Its sign-in screen goes to the driver, not the engine's login check.
it('[R49] ukg: account created with a mailed code, then questions, review, confirmation and one recorded submission', async () => {
  const report = await runFlow(mock, 'ukg', { emailClient: fakeMail(FAKE_ORCA), reportDir });
  expect(report.steps.map(({ status }) => status)).toEqual(['needs-input', 'review', 'review']);
  expect(report.steps.at(-1)?.step).toBe('submitted');
  expect(report.submissions).toBe(1);
  expect(mock.accounts.filter(({ ats }) => ats === 'ukg').map(({ kind }) => kind)).toEqual(['created']);
  expect(report.audit).toEqual(['submitted']);
  expect(report.leaked).toBe(false);
  expect(mock.leaks(JSON.stringify(report))).toBe(false);
}, 240_000);

// [R49] SuccessFactors end to end: the account created after the candidate's yes (its data privacy statement accepted
// in the dialog, a mailed code), the application's statement asked once and accepted on the saved answer when the
// resumed run signs in, then R17's confirmation and the submission code on the application's Apply.
it('[R49] successfactors: account created with a mailed code, consent asked once, review, confirmation and one recorded submission', async () => {
  const report = await runFlow(mock, 'successfactors', { emailClient: fakeMail(FAKE_ORCA), reportDir });
  expect(report.steps.map(({ status }) => status)).toEqual(['needs-input', 'review', 'review']);
  expect(report.steps.at(-1)?.step).toBe('submitted');
  expect(report.submissions).toBe(1);
  expect(mock.accounts.filter(({ ats }) => ats === 'successfactors').map(({ kind }) => kind)).toEqual(['created', 'sign-in']);
  expect(report.audit).toEqual(['submitted']);
  expect(report.leaked).toBe(false);
  expect(mock.leaks(JSON.stringify(report))).toBe(false);
}, 240_000);

// [R54] A code-only account from the SMB and staffing pack (ApplicantPro): Continue with email mails a code, Verify
// makes the account, then the application, the candidate's own signature, R17's confirmation and the submission code.
it('[R54] applicantpro: account created with a mailed code, then questions, review, confirmation and one recorded submission', async () => {
  const report = await runFlow(mock, 'applicantpro', { emailClient: fakeMail(FAKE_ORCA), reportDir });
  expect(report.steps.map(({ status }) => status)).toEqual(['needs-input', 'review', 'review']);
  expect(report.steps.at(-1)?.step).toBe('submitted');
  expect(report.submissions).toBe(1);
  expect(mock.accounts.filter(({ ats }) => ats === 'applicantpro').map(({ kind }) => kind)).toEqual(['created']);
  expect(report.audit).toEqual(['submitted']);
  expect(report.leaked).toBe(false);
  expect(mock.leaks(JSON.stringify(report))).toBe(false);
}, 240_000);

it('[R49] lever: question, dummy answers, review, R17 confirmation, mailed code, one recorded submission', async () => {
  const report = await runFlow(mock, 'lever', { emailClient: fakeMail(FAKE_ORCA), reportDir });
  expect(report.steps.map(({ status }) => status)).toEqual(['needs-input', 'review', 'review']);
  expect(report.steps.at(-1)?.step).toBe('submitted');
  expect(report.submissions).toBe(1);
  expect(report.audit).toEqual(['submitted']);
  expect(mock.codesSent).toBeGreaterThanOrEqual(1);
  // Lever has no candidate accounts: no account was created or signed into, only the submission's code.
  expect(mock.accounts.filter(({ ats }) => ats === 'lever')).toEqual([]);
  expect(report.leaked).toBe(false);
  expect(mock.leaks(JSON.stringify(report))).toBe(false);
}, 240_000);

it.each(['bamboohr', 'teamtailor', 'recruitee', 'rippling'] as const)('[R49] %s guest submission verifies by email locally', async (ats) => {
  const report = await runFlow(mock, ats, { emailClient: fakeMail(FAKE_ORCA), reportDir });
  expect(report.steps.map(({ status }) => status)).toEqual(['needs-input', 'review', 'review']);
  expect(report.submissions).toBe(1);
  expect(report.audit).toEqual(['submitted']);
  expect(report.leaked).toBe(false);
}, 240_000);

it('stays a dry run when the target is not the mock, even with the grant: review is reached, nothing is submitted', async () => {
  const other = await startMockAts({ orca: FAKE_ORCA, mailbox: 'candidate@mock-mail.example' });
  try {
    // The page is served by another mock, whose origin this grant does not cover.
    const report = await runFlow({ ...other, grant: mock.grant }, 'greenhouse', {
      emailClient: fakeMail(FAKE_ORCA), reportDir, expectRefusal: true,
    });
    expect(report.steps.at(-1)).toMatchObject({ status: 'blocked', step: 'submit' });
    expect(report.submissions).toBe(0);
    expect(other.submissions).toEqual([]);
    expect(report.audit).toEqual(['blocked']);
  } finally {
    await other.close();
  }
}, 240_000);
