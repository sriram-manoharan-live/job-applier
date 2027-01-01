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

it('[R49] Workable creates the confirmed mock account, verifies codes and submits once', async () => {
  const report = await runFlow(mock, 'workable', { emailClient: fakeMail(FAKE_ORCA), reportDir });
  expect(report.steps.map(({ status }) => status)).toEqual(['needs-input', 'review', 'review']);
  expect(report.steps.at(-1)?.step).toBe('submitted');
  expect(report.submissions).toBe(1);
  expect(mock.accounts).toContainEqual({ ats: 'workable', kind: 'created', at: expect.any(String) });
  expect(mock.codesSent).toBe(2);
  expect(report.leaked).toBe(false);
}, 240_000);
