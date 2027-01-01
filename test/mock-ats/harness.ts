/**
 * Drives one mock ATS flow end to end through the real CLI (R32): `apply <url>` → needs-input →
 * `apply resume --answers` → review hold → `apply submit` (R17) → verification code → confirmation.
 * The browser and the mail are real (headless Chromium; Orca's Gmail or a fake of it); everything the
 * dummy profile sends goes to the loopback mock. The report holds statuses and screenshot paths only.
 */
import { access, copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import type { Page } from 'playwright';
import { vi } from 'vitest';
import { launchBrowser } from '../../src/browser/launcher.ts';
import { captureScreenshot } from '../../src/browser/screenshots.ts';
import { commandRegistry } from '../../src/cli/commands/index.ts';
import { createResumeCommand } from '../../src/cli/commands/resume.ts';
import { createRunCommand } from '../../src/cli/commands/run.ts';
import { createSubmitCommand } from '../../src/cli/commands/submit.ts';
import { main } from '../../src/cli/main.ts';
import { markers } from '../../src/detect/index.ts';
import { loadDriver } from '../../src/drivers/registry.ts';
import { createGmailProvider, createOrcaGmailClient } from '../../src/email/index.ts';
import type { EngineDeps } from '../../src/engine/run.ts';
import { normalizeQuestionKey } from '../../src/profile/index.ts';
import { applicationId } from '../../src/state/index.ts';
import { socketPath } from '../../src/submission/channel.ts';
import type { AtsTarget, PendingQuestion } from '../../src/types.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';
import type { MockAts, MockAtsServer } from './server.ts';

/** Where each flow starts on the mock, and the posting it stands for. */
export const flows: Record<MockAts, {
  path: string; target: Omit<AtsTarget, 'applyUrl'>; profile?: Record<string, unknown>;
  /** The candidate's own steps in the review window before `apply submit` (an e-signature). */
  candidate?: (page: Page) => Promise<void>;
}> = {
  greenhouse: { path: '/job/1001/greenhouse/hosted.html', target: { ats: 'greenhouse', boardToken: 'mockco', jobId: '1001' } },
  ashby: { path: '/job/a1b2c3/ashby/application.html', target: { ats: 'ashby', boardToken: 'mockco', jobId: 'a1b2c3' } },
  jobvite: {
    path: '/job/oMock01/jobvite/apply.html', target: { ats: 'jobvite', tenant: 'mockco', jobId: 'oMock01' },
    // Sponsorship reveals the visa question, which the profile cannot answer.
    profile: { workAuthorization: { authorizedUS: true, requiresSponsorship: true } },
  },
  workable: {
    path: '/job/ABC1234567/workable/apply.html?account=1',
    target: { ats: 'workable', boardToken: 'mockco', jobId: 'ABC1234567' },
  },
  bamboohr: { path: '/job/101/bamboohr/apply.html?ask=1', target: { ats: 'bamboohr', boardToken: 'mockco', jobId: '101' } },
  rippling: { path: '/job/102/rippling/apply.html?ask=1', target: { ats: 'rippling', boardToken: 'mockco', jobId: '102' } },
  recruitee: { path: '/job/103/recruitee/apply.html?ask=1', target: { ats: 'recruitee', boardToken: 'mockco', jobId: '103' } },
  teamtailor: { path: '/job/104/teamtailor/apply.html?ask=1', target: { ats: 'teamtailor', boardToken: 'mockco', jobId: '104' } },
  lever: {
    // `?ask=1` shows a required question the profile cannot answer, so the first run stops for it (the stored
    // application drops the query, as with Workday). Lever has no candidate accounts: no account step.
    path: '/job/11111111-2222-4333-8444-555555555555/lever/apply.html?ask=1',
    target: { ats: 'lever', boardToken: 'mockco', jobId: '11111111-2222-4333-8444-555555555555' },
  },
  // The consent box is the candidate's call, so the first run stops to ask it (R49).
  smartrecruiters: {
    path: '/job/743999900001/smartrecruiters/oneclick-ui/multi.html',
    target: { ats: 'smartrecruiters', boardToken: 'mockco', jobId: '743999900001' },
  },
  workday: {
    // The stored application drops the query, so only the first run meets the account wall.
    path: '/job/R1001/workday/apply.html?step=account&verify=1',
    target: { ats: 'workday', tenant: 'mockco', jobId: 'R1001' },
  },
  // R49. The account-based ones meet their account step on the first run only (the stored URL drops the query).
  // Their tenants differ: on the one loopback host, the tenant is what keeps their saved passwords apart.
  ukg: {
    path: '/job/66666666-7777-8888-9999-000000000000/ukg/apply.html?screen=account',
    target: { ats: 'ukg', tenant: 'mockukg', jobId: '66666666-7777-8888-9999-000000000000' },
  },
  adp: { path: '/job/9201150089656_1/adp/apply.html?login=1', target: { ats: 'adp', tenant: 'mockadp', jobId: '9201150089656_1' } },
  paylocity: { path: '/job/4732101/paylocity/apply.html', target: { ats: 'paylocity', tenant: 'mockco', jobId: '4732101' } },
  dayforce: {
    path: '/job/239470/dayforce/apply.html?guest=0', target: { ats: 'dayforce', tenant: 'mockdayforce', boardToken: 'CANDIDATEPORTAL', jobId: '239470' },
  },
  // R49: the first run creates the account (the data privacy statement accepted in its dialog, a code by mail) and
  // stops to ask the application's statement; the resumed run signs in with the saved password and accepts it.
  successfactors: {
    path: '/job/108309/successfactors/apply.html', target: { ats: 'successfactors', tenant: 'mocksf', jobId: '108309' },
  },
  // R54. Each asks which shift the candidate can work, which the dummy profile cannot answer. Paycom and ApplicantPro
  // create their account (with a mailed code) on the first run; the others need none. The candidate settles what only
  // they may (a terms box, a signature, a captcha) in the review window.
  zohorecruit: { path: '/job/662807000012591151/zohorecruit/apply.html', target: { ats: 'zohorecruit', tenant: 'mockco', boardToken: 'Careers', jobId: '662807000012591151' } },
  manatal: {
    path: '/job/4R8X58YV/manatal/apply.html?one=1', target: { ats: 'manatal', boardToken: 'mockco', jobId: '4R8X58YV' },
    async candidate(page) { await page.locator('#terms').check(); },
  },
  comeet: { path: '/job/D0F6C/comeet/apply.html?one=1', target: { ats: 'comeet', tenant: 'mockco', jobId: 'D0F6C' } },
  freshteam: { path: '/job/pkEPsllNKrO8/freshteam/apply.html', target: { ats: 'freshteam', tenant: 'mockco', jobId: 'pkEPsllNKrO8' } },
  paycom: { path: '/job/598660/paycom/apply.html?screen=posting', target: { ats: 'paycom', tenant: 'mockpaycom', jobId: '598660' } },
  paycor: {
    path: '/job/8a7883a888e0b74c018907abb1c87729/paycor/apply.html?one=1',
    target: { ats: 'paycor', tenant: 'mockco', jobId: '8a7883a888e0b74c018907abb1c87729' },
    // The privacy acknowledgement is the candidate's.
    async candidate(page) { await page.locator('#ccpa').check(); },
  },
  clearcompany: {
    path: '/job/bce8bbee-d453-2d23-facf-9cb53a2f9538/clearcompany/apply.html',
    target: { ats: 'clearcompany', tenant: 'mockco', jobId: 'bce8bbee-d453-2d23-facf-9cb53a2f9538' },
  },
  applicantpro: {
    path: '/job/4226269/applicantpro/apply.html?screen=posting', target: { ats: 'applicantpro', tenant: 'mockapplicantpro', jobId: '4226269' },
    async candidate(page) { await page.locator('#ap-signature').fill('Mockingbird Quillfeather'); },
  },
  bullhorn: {
    path: '/job/1234/bullhorn/apply.html', target: { ats: 'bullhorn', tenant: 'mockco', jobId: '1234' },
    async candidate(page) { await page.locator('#bh-privacy').check(); },
  },
  ceipal: {
    // The guest form open, as the candidate leaves it (the guard never presses "Apply Now").
    path: '/job/J1001/ceipal/apply.html', target: { ats: 'ceipal', tenant: 'mockco', jobId: 'J1001' },
    async candidate(page) {
      await page.locator('#captcha-code-2').fill('MOCK42');
      await page.locator('#terms_conditions').check();
    },
  },
  icims: {
    // A new candidate: the first run creates the account (code by mail); the resumed run signs in with it.
    path: '/job/I1001/icims/apply.html?new=1',
    target: { ats: 'icims', tenant: 'mockco', jobId: 'I1001' },
    // R49: the e-signature is the candidate's, typed by them in the window.
    async candidate(page) {
      await page.locator('#esignature').fill('Mockingbird Quillfeather');
      await page.locator('#esign_agree').check();
    },
  },
};

/** The flows that meet an account wall first: the candidate says yes to creating the account. */
export const accountFlows: readonly MockAts[] = ['workday', 'icims', 'ukg', 'adp', 'dayforce', 'workable', 'successfactors', 'paycom', 'applicantpro'];

export interface StepReport { step: string; status: string; exitCode?: number }
export interface FlowReport {
  ats: MockAts;
  appId: string;
  steps: StepReport[];
  screenshots: string[];
  submissions: number;
  audit: string[];
  /** Whether any CLI output or the audit log carried a verification code or the code email's text. */
  leaked: boolean;
}

interface CliRun { code: number; result: Record<string, unknown>; stderr: string }

/** A dummy answer every pending question accepts. */
export function dummyAnswers(questions: readonly PendingQuestion[], resume: string): Record<string, unknown> {
  return Object.fromEntries(questions.map((question) => {
    const key = normalizeQuestionKey(question.key);
    if (question.type === 'file') return [key, resume];
    if (question.type === 'date') return [key, '2026-01-15'];
    // A lone checkbox (a consent) takes yes.
    if (question.type === 'checkbox' && !question.options?.length) return [key, true];
    if (question.options?.length) return [key, question.type === 'multiselect' || question.type === 'checkbox' ? [question.options[0]] : question.options[0]];
    return [key, 'Mock answer'];
  }));
}

export async function runFlow(mock: MockAtsServer, ats: MockAts, options: {
  emailClient: EngineDeps['emailClient'];
  /** Where screenshots are copied and the report is written. */
  reportDir: string;
  /** The submit is expected to be refused (exit 20) rather than sent. */
  expectRefusal?: boolean;
}): Promise<FlowReport> {
  const flow = flows[ats];
  const target: AtsTarget = { ...flow.target, applyUrl: mock.url(flow.path) };
  const appId = applicationId(target);
  // Short: the review window's control socket lives under it.
  const home = await mkdtemp(path.join(tmpdir(), 'ja-m-'));
  vi.stubEnv('JOB_APPLIER_HOME', home);
  const profilePath = path.join(home, 'profile.json');
  const resume = path.join(home, 'resume.pdf');
  await writeFile(resume, '%PDF-1.4 mock', { mode: 0o600 });
  await writeFile(profilePath, JSON.stringify(syntheticProfile({
    dummy: true,
    person: { firstName: 'Mockingbird', lastName: 'Quillfeather' },
    contact: { email: 'candidate@mock-ats.example', phone: '+1 212 555-0123' },
    address: { line1: 'Building 1', city: 'Springfield', state: 'NY', postalCode: '00000', country: 'United States' },
    phoneType: 'Mobile',
    resume,
    ...flow.profile,
  })), { mode: 0o600 });

  let page: Page | undefined;
  const deps: Partial<EngineDeps> = {
    resolve: async () => target,
    getJobHints: async () => ({ open: 'unknown', expectedQuestions: [] }),
    // The fixtures render their forms after load: detection waits for the ATS's own marker.
    detect: async (opened) => {
      // Attached, not visible: some markers are page metadata (Manatal's) or a closed dialog's. SuccessFactors' first one is
      // a hidden field of its form, so its wait is for a marker on show.
      const marker = opened.locator(markers[ats].selectors.join(', '));
      await (ats === 'successfactors' ? marker.filter({ visible: true }) : marker).first()
        .waitFor({ state: ats === 'successfactors' ? 'visible' : 'attached', timeout: 15_000 });
      return { kind: 'detected', ats, via: 'page', frame: opened.mainFrame() };
    },
    loadDriver,
    acquireLock: async () => async () => undefined,
    launch: async (launchOptions) => {
      const browser = await launchBrowser({ ...launchOptions, headless: true });
      page = browser.context.pages()[0];
      browser.context.on('page', (opened) => { page = opened; });
      return browser;
    },
    emailClient: options.emailClient,
    mockAts: mock.grant,
  };
  const registry = {
    ...commandRegistry,
    apply: createRunCommand('review', deps),
    resume: createResumeCommand(deps),
    submit: createSubmitCommand({ mockAts: mock.grant }),
  };
  const steps: StepReport[] = [];
  const printed: Array<{ write: { mock: { calls: Array<[string]> } } }> = [];

  /** Runs the CLI; a run that holds the review window resolves once it printed its result. */
  async function cli(argv: string[], terminal?: string): Promise<CliRun & { held: Promise<number> }> {
    const out = { write: vi.fn<(text: string) => void>() };
    const err = { write: vi.fn<(text: string) => void>() };
    printed.push(out, err);
    const input = new PassThrough();
    if (terminal) input.write(terminal);
    const held = main([...argv, '--json', '--profile', profilePath], out, err, {
      registry, io: { input, isTTY: terminal !== undefined },
    });
    await vi.waitFor(() => { if (out.write.mock.calls.length === 0) throw new Error('no result yet'); }, { timeout: 170_000, interval: 100 });
    const result = JSON.parse(out.write.mock.calls[0]![0]) as Record<string, unknown>;
    const stderr = err.write.mock.calls.map(([text]) => text).join('');
    const code = result['exitCode'] as number;
    steps.push({ step: String(result['step']), status: String(result['status']), exitCode: code });
    return { code, result, stderr, held };
  }

  try {
    // 1. The first run stops for the questions the dummy profile cannot answer (account-based ATSes make their account first).
    const first = await cli([target.applyUrl], accountFlows.includes(ats) ? 'yes\n' : undefined);
    if (first.code !== 10) throw new Error(`${ats}: the first run ended ${first.result['status']}: ${first.stderr} ${JSON.stringify(first.result)}`);
    await first.held;
    const answers = path.join(home, 'answers.json');

    // 2. Resumed with dummy answers until the run reaches review and holds the window open. An answer can
    // reveal a follow-up question, which the next round answers.
    let asked = first;
    let resumed: Awaited<ReturnType<typeof cli>>;
    for (let round = 1; ; round += 1) {
      await writeFile(answers, JSON.stringify(dummyAnswers(asked.result['pendingQuestions'] as PendingQuestion[], resume)), { mode: 0o600 });
      resumed = await cli(['resume', appId, '--answers', answers]);
      if (resumed.code === 0) break;
      if (resumed.code !== 10 || round === 3) {
        throw new Error(`${ats}: the resumed run ended ${resumed.result['status']}: ${resumed.stderr} ${JSON.stringify(resumed.result)}`);
      }
      await resumed.held;
      asked = resumed;
    }

    // The review window starts listening for `apply submit` just after it prints its result, as a
    // candidate's second terminal would find it. (A dry run that is not on the mock never listens.)
    if (!options.expectRefusal) {
      await vi.waitFor(() => access(socketPath(home, appId)), { timeout: 30_000, interval: 50 });
    }

    await flow.candidate?.(page!);

    // 3. R17: the company name and job ID, retyped; the code comes from the mailbox.
    const company = flow.target.boardToken ?? flow.target.tenant!;
    const submitted = await cli(['submit', appId, '--company', company, '--job-id', target.jobId]);
    if (submitted.code !== (options.expectRefusal ? 20 : 0)) throw new Error(`${ats}: submit ended ${submitted.result['status']}: ${submitted.stderr}`);
    await submitted.held;

    const screenshots = path.join(home, 'applications', appId, 'screenshots');
    const numbers = (await readdir(screenshots)).map((name) => Number.parseInt(name, 10)).filter(Number.isInteger);
    await captureScreenshot(page!, path.join(home, 'applications', appId), Math.max(0, ...numbers) + 1, options.expectRefusal ? 'refused' : 'submitted', true);
    await page!.close();
    if (await resumed.held !== 0) throw new Error(`${ats}: the review window did not close cleanly`);

    const auditLog = await readFile(path.join(home, 'audit.log'), 'utf8');
    const output = printed.flatMap(({ write }) => write.mock.calls.map(([text]) => text)).join('');
    const audit = auditLog.split('\n').filter(Boolean)
      .map((line) => (JSON.parse(line) as { appId: string; outcome: string }))
      .filter((entry) => entry.appId === appId).map(({ outcome }) => outcome);
    const kept = path.join(options.reportDir, ats);
    await rm(kept, { recursive: true, force: true });
    await mkdir(kept, { recursive: true });
    const files = (await readdir(screenshots)).sort();
    for (const file of files) await copyFile(path.join(screenshots, file), path.join(kept, file));
    return {
      ats, appId, steps,
      screenshots: files.map((file) => path.join(kept, file)),
      submissions: mock.submissions.filter((entry) => entry.ats === ats && entry.jobId === target.jobId).length,
      audit,
      leaked: mock.leaks(output) || mock.leaks(auditLog),
    };
  } finally {
    await page?.context().close().catch(() => undefined);
    await rm(home, { recursive: true, force: true });
  }
}

/** The fake Orca's mail, read through the real Gmail adapter. */
export const fakeMail = (orca: string): EngineDeps['emailClient'] => async () => createGmailProvider(createOrcaGmailClient(orca));
