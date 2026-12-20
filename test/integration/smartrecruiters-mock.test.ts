/**
 * [R49] The SmartRecruiters flows on the local mock ATS (R32): the oneclick apply flow end to end through
 * the CLI (questions, the consent, review, R17 confirmation, mailed code, one recorded submission), and the
 * SmartProfile wall's account creation with its mailed code. Nothing leaves this computer.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { fakeMail, runFlow } from '../mock-ats/harness.ts';
import { startMockAts, type MockAtsServer } from '../mock-ats/server.ts';
import { useFixtureBrowser } from '../support/browser.ts';

const FAKE_ORCA = path.resolve('test/fixtures/orca/fake-orca-mail');
const { newPage } = useFixtureBrowser();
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

it('smartrecruiters: consent question, review, R17 confirmation, mailed code, one recorded submission', async () => {
  const report = await runFlow(mock, 'smartrecruiters', { emailClient: fakeMail(FAKE_ORCA), reportDir });
  expect(report.steps.map(({ status }) => status)).toEqual(['needs-input', 'review', 'review']);
  expect(report.steps.at(-1)?.step).toBe('submitted');
  expect(report.submissions).toBe(1);
  expect(report.audit).toEqual(['submitted']);
  expect(mock.codesSent).toBe(1);
  expect(report.leaked).toBe(false);
}, 240_000);

it('smartrecruiters: the SmartProfile wall creates an account only with the mailed code', async () => {
  const page = await newPage();
  await page.goto(mock.url('/job/743999900002/smartrecruiters/oneclick-ui/account-wall.html'));
  await page.fill('#user', 'candidate@mock-mail.example');
  await page.fill('#pass', 'not-a-real-password');
  const before = mock.codesSent;
  await page.click('[data-test="create-account"]');
  await page.locator('#sr-code').waitFor();
  expect(mock.codesSent).toBe(before + 1);
  // A wrong code creates nothing.
  await page.fill('#sr-code', 'ZZZZZZ');
  await page.click('#sr-verify');
  await page.getByRole('alert').waitFor();
  expect(mock.accounts.filter(({ ats }) => ats === 'smartrecruiters')).toEqual([]);

  const mail = JSON.parse(await readFile(path.join(mailDir, 'mail.json'), 'utf8')) as { sent: { body: string }[] };
  const code = /: ([A-Z0-9]{6})$/.exec(mail.sent.at(-1)!.body)![1]!;
  await page.fill('#sr-code', code);
  await page.click('#sr-verify');
  await page.locator('#mock-account-created').waitFor();
  expect(mock.accounts.filter(({ ats }) => ats === 'smartrecruiters')).toEqual([{ ats: 'smartrecruiters', kind: 'created', at: expect.any(String) }]);
});

it('smartrecruiters: a failed account request is reported on the wall, not created', async () => {
  const page = await newPage();
  await page.goto(mock.url('/job/743999900003/smartrecruiters/oneclick-ui/account-wall.html'));
  // The mock cannot mail: the wall says so.
  await page.route('**/__mock/flow', (route) => route.fulfill({ status: 502, contentType: 'application/json', body: '{}' }));
  await page.click('[data-test="create-account"]');
  await page.getByRole('alert').waitFor();
  expect(await page.getByRole('alert').textContent()).toContain('could not be created');
});
