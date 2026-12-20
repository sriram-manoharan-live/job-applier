/**
 * [R49] [R32] The iCIMS flow on the local mock ATS, end to end through the CLI: the first run creates the
 * candidate's account after their yes (password in the in-memory Keychain, code from the mailbox), fills
 * the pages and asks what the dummy profile cannot answer; the resumed run signs in with the saved password
 * and stops at the e-signature page; the candidate signs in the window; `apply submit` sends it after the
 * R17 confirmation and the mailed code, and the mock records exactly one submission.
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

it('[R49] icims: account created with a mailed code, questions, review at the e-signature, signed by the candidate, one submission', async () => {
  const report = await runFlow(mock, 'icims', { emailClient: fakeMail(FAKE_ORCA), reportDir });
  expect(report.steps.map(({ status }) => status)).toEqual(['needs-input', 'review', 'review']);
  expect(report.steps.at(-1)?.step).toBe('submitted');
  // One account made (and its code mailed), one sign-in with the saved password, one application.
  expect(mock.accounts.filter(({ ats }) => ats === 'icims').map(({ kind }) => kind)).toEqual(['created', 'sign-in']);
  expect(mock.codesSent).toBe(2);
  expect(report.submissions).toBe(1);
  expect(mock.submissions.find(({ ats }) => ats === 'icims')?.fields).toEqual(expect.arrayContaining(['esignature', 'esign_agree']));
  expect(report.audit).toEqual(['submitted']);
  expect(report.screenshots.at(-1)).toMatch(/-submitted\.png$/);
  expect(report.leaked).toBe(false);
  expect(mock.leaks(JSON.stringify(report))).toBe(false);
}, 240_000);
