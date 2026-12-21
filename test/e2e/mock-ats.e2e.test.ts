/**
 * `npm run e2e:mock` (R32): every mock ATS flow, end to end through the CLI, reaches a recorded submission
 * after dummy answers and a verification code. `npm run e2e:mock:gmail` runs the Greenhouse flow with the
 * code mailed through the candidate's real Gmail (opt-in: E2E_MOCK_GMAIL=1 and E2E_GMAIL_ADDRESS).
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createGmailProvider, createOrcaGmailClient } from '../../src/email/index.ts';
import { accountFlows, fakeMail, runFlow, type FlowReport } from '../mock-ats/harness.ts';
import { MOCK_ATSES, startMockAts, type MockAtsServer } from '../mock-ats/server.ts';

const FAKE_ORCA = path.resolve('test/fixtures/orca/fake-orca-mail');
const REPORT_DIR = path.resolve(process.env['E2E_REPORT_DIR'] ?? 'test-results/e2e-mock');
const gmail = process.env['E2E_MOCK_GMAIL'] === '1';

async function writeReport(name: string, reports: FlowReport[]): Promise<void> {
  await mkdir(REPORT_DIR, { recursive: true });
  const file = path.join(REPORT_DIR, `${name}.json`);
  await writeFile(file, `${JSON.stringify(reports, null, 2)}\n`);
  process.stdout.write(`mock ATS report: ${file}\n`);
}

const expectSubmitted = (mock: MockAtsServer, report: FlowReport) => {
  // R32: the report and everything the CLI printed carry step statuses and screenshot paths, never a code or
  // the code email's text.
  expect(report.leaked).toBe(false);
  expect(mock.leaks(JSON.stringify(report))).toBe(false);
  expect(mock.codesSent).toBeGreaterThan(0);
  const statuses = report.steps.map(({ status }) => status);
  // Questions first (follow-ups may take another round), then review and the submission.
  expect(statuses.slice(-2)).toEqual(['review', 'review']);
  expect(statuses.slice(0, -2).every((status) => status === 'needs-input') && statuses.length > 2).toBe(true);
  expect(report.steps.at(-1)?.step).toBe('submitted');
  expect(report.submissions).toBe(1);
  expect(report.audit).toEqual(['submitted']);
  expect(report.screenshots.length).toBeGreaterThan(2);
  expect(report.screenshots.at(-1)).toMatch(/-submitted\.png$/);
};

describe.skipIf(gmail)('the mock ATS, offline (fake orca mail)', () => {
  let mock: MockAtsServer;
  let mailDir: string;
  const reports: FlowReport[] = [];
  beforeAll(async () => {
    mailDir = await mkdtemp(path.join(tmpdir(), 'ja-mail-'));
    process.env['FAKE_ORCA_DIR'] = mailDir;
  });
  // A mock of its own per flow: the loopback host keeps every account's password in one place, and Workday's and
  // iCIMS's keys are that host alone, so one flow's account would be the next one's saved sign-in.
  beforeEach(async () => {
    mock = await startMockAts({ orca: FAKE_ORCA, mailbox: 'candidate@mock-mail.example' });
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await mock.close();
  });
  afterAll(async () => {
    delete process.env['FAKE_ORCA_DIR'];
    await rm(mailDir, { recursive: true, force: true });
    await writeReport('offline', reports);
  });

  it.each(MOCK_ATSES)('%s: needs-input → resume → review → submit → code → recorded submission', async (ats) => {
    const report = await runFlow(mock, ats, { emailClient: fakeMail(FAKE_ORCA), reportDir: REPORT_DIR });
    reports.push(report);
    expectSubmitted(mock, report);
    // Account-based ATSes (Workday, iCIMS, R49's UKG, ADP and Dayforce, R54's Paycom and ApplicantPro) create the account
    // once, with its own code.
    if (accountFlows.includes(ats)) {
      expect(mock.accounts.filter((entry) => entry.ats === ats && entry.kind === 'created')).toHaveLength(1);
    }
  });
});

describe.runIf(gmail)('the mock ATS with a real self-sent Gmail code', () => {
  it('greenhouse: the code arrives in the candidate\'s own Gmail and the reader extracts it', async () => {
    const mailbox = process.env['E2E_GMAIL_ADDRESS'];
    if (!mailbox) throw new Error('Set E2E_GMAIL_ADDRESS to the Gmail address connected to Orca');
    const mock = await startMockAts({ orca: 'orca', mailbox });
    try {
      const report = await runFlow(mock, 'greenhouse', {
        emailClient: async () => createGmailProvider(createOrcaGmailClient('orca')),
        reportDir: path.join(REPORT_DIR, 'gmail'),
      });
      await writeReport('gmail', [report]);
      expectSubmitted(mock, report);
      expect(mock.codesSent).toBe(1);
    } finally {
      vi.unstubAllEnvs();
      await mock.close();
    }
  });
});
