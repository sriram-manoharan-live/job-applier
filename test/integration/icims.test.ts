// [R49] The iCIMS driver against its fixtures (Chromium, real guard): the dry run stops at the email
// step with the email filled and nothing pressed, also inside an employer's frame; signed in, the pages
// (profile, questions, EEO) are walked to the e-signature page, whose signature is left for the
// candidate; a server-side check after Next is refilled; and the live account paths (sign in with the
// Keychain password, create after a yes, the emailed code) work, with every refusal explained.
import type { Frame, Page } from 'playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createActionGuard } from '../../src/browser/guard.ts';
import { detect } from '../../src/detect/index.ts';
import { createIcimsDriver } from '../../src/drivers/icims/index.ts';
import { conservativeFill } from '../../src/drivers/kit/conservative.ts';
import { loadDriver } from '../../src/drivers/registry.ts';
import type { EmailCodeResult } from '../../src/email/index.ts';
import { normalizeQuestionKey, ProfileSchema } from '../../src/profile/index.ts';
import { createMemoryKeychain } from '../../src/secrets/index.ts';
import type { AccountServices, AtsDriver, FieldStatus, RunContext, RunMode, StepResult } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const server = useFixtureServer();
const { openFixture, newPage } = useFixtureBrowser(server);

const fast = { walk: { timeoutMs: 5_000, idleMs: 200, fillTimeoutMs: 3_000 }, answerMs: 3_000 };
const driver = createIcimsDriver(fast);
const salary = normalizeQuestionKey('Desired Salary');
const candidate = (answers: Record<string, unknown> = { [salary]: 'Synthetic range' }) =>
  ProfileSchema.parse(syntheticProfile({ dummy: true, answers }));

interface FakeAccount extends AccountServices {
  passwords: Map<string, string>;
  confirmCreate: ReturnType<typeof vi.fn<AccountServices['confirmCreate']>>;
}

function account(options: { saved?: string; confirm?: boolean; mail?: EmailCodeResult; keychainFails?: boolean } = {}): FakeAccount {
  const passwords = new Map<string, string>();
  const keychain = createMemoryKeychain(() => undefined, passwords);
  return {
    passwords,
    keychain: () => {
      if (options.keychainFails) throw new Error('no keychain');
      return keychain;
    },
    confirmCreate: vi.fn(async () => options.confirm ?? false),
    verificationEmail: vi.fn(async () => options.mail ?? { kind: 'ask-candidate' as const }),
  };
}

function context(page: Page, options: {
  frame?: Frame; mode?: RunMode; account?: AccountServices; profile?: ReturnType<typeof candidate>; applyUrl?: string;
} = {}): RunContext {
  const mode = options.mode ?? 'dry-run';
  return {
    page, ...(options.frame && { frame: options.frame }), mode, appId: 'app',
    guard: createActionGuard({
      mode, logger: { warn: vi.fn() }, dangerousActions: driver.dangerousActions, formNavigation: driver.formNavigation,
    }),
    target: { ats: 'icims', tenant: 'fixture', jobId: '1001', applyUrl: options.applyUrl ?? (options.frame ?? page).url() },
    profile: options.profile ?? candidate(),
    ...(options.account && { account: options.account }),
  };
}

async function drive(ctx: RunContext, using: AtsDriver = driver): Promise<StepResult[]> {
  const results: StepResult[] = [];
  for await (const result of using.steps(ctx)) results.push(result);
  return results;
}

const fields = (results: StepResult[]): FieldStatus[] => results.flatMap((result) => result.kind === 'filled' ? result.fields : []);
const byLabel = (results: StepResult[]) =>
  Object.fromEntries(fields(results).map(({ label, key, status, reason }) => [label ?? key, reason ? `${status}: ${reason}` : status]));
const log = (root: Page | Frame) => root.evaluate<string[]>('window.__fixture.log()');
const posts = () => server().requests.filter((request) => request.method === 'POST');
const kinds = (results: StepResult[]) => results.map((result) => `${result.kind}:${'step' in result ? result.step : result.reason}`);

/** The frame the embed made, once its portal page is up. */
async function portalFrame(page: Page): Promise<Frame> {
  await page.frameLocator('#icims_content_iframe').locator('.iCIMS_MainWrapper').waitFor();
  return page.frames().find((frame) => frame.name() === 'icims_content_iframe')!;
}

afterEach(() => vi.restoreAllMocks());

describe('[R49] the iCIMS driver', () => {
  it('[R49] is a registered driver with its URL rules, page steps and a submitter', async () => {
    const loaded = (await loadDriver('icims'))!;
    expect(loaded.ats).toBe('icims');
    expect(loaded.matches(new URL('https://careers-acme.icims.com/jobs/1001/robotics-technician/job'))).toBe(true);
    expect(loaded.matches(new URL('https://www.icims.com/jobs/1001/job'))).toBe(false);
    expect(loaded.formNavigation).toContain('#enterEmailSubmitButton');
    expect(loaded.submitApplication).toBeTypeOf('function');
  });

  it('[R49] dry run: stops at account-required on the email step with the email filled and nothing pressed', async () => {
    const { page } = await openFixture('/icims/apply.html');
    expect(await driver.confirm(page)).toBe(true);
    const results = await drive(context(page));
    expect(results).toEqual([{ kind: 'blocked', reason: 'account-required', detail: expect.stringContaining('dry run filled your email') }]);
    expect(await page.locator('#email').inputValue()).toBe('taylor@example.com');
    // The privacy consent is the candidate's; Next was refused before any click reached the page.
    expect(await page.locator('#accept_gdpr').isChecked()).toBe(false);
    expect(await log(page)).toEqual([]);
    expect(posts()).toEqual([]);
  });

  it('[R49] dry run: the same stop inside an employer page that frames the portal', async () => {
    const { page } = await openFixture('/icims/embed.html');
    const frame = await portalFrame(page);
    const found = await detect(page);
    expect(found).toMatchObject({ kind: 'detected', ats: 'icims', via: 'frame' });
    const results = await drive(context(page, { frame }));
    expect(results).toEqual([{ kind: 'blocked', reason: 'account-required', detail: expect.stringContaining('iCIMS needs a candidate account') }]);
    expect(await frame.locator('#email').inputValue()).toBe('taylor@example.com');
    expect(await log(frame)).toEqual([]);
  });

  it('[R49] dry run on the password step: the password is never typed and Log In is refused', async () => {
    const { page } = await openFixture('/icims/apply.html?page=signin');
    const results = await drive(context(page));
    expect(results).toMatchObject([{ kind: 'blocked', reason: 'account-required' }]);
    expect(await page.locator('#password').inputValue()).toBe('');
    expect(await log(page)).toEqual([]);
  });

  it('[R49] dry run on the create step: Create Account is refused', async () => {
    const { page } = await openFixture('/icims/apply.html?page=create');
    expect(await drive(context(page))).toMatchObject([{ kind: 'blocked', reason: 'account-required' }]);
    expect(await log(page)).toEqual([]);
  });

  it('[R49] signed in: walks profile, questions and EEO to the e-signature page and leaves the signature to the candidate', async () => {
    const { page } = await openFixture('/icims/apply.html?page=profile');
    const results = await drive(context(page));
    expect(kinds(results)).toEqual([
      'filled:1-candidate-profile', 'filled:2-job-questions',
      'filled:3-voluntary-self-identification', 'filled:4-electronic-signature',
      'review:4-electronic-signature',
    ]);
    expect(byLabel(results)).toMatchObject({
      'First Name': 'filled', 'Last Name': 'filled', Email: 'filled', Phone: 'filled',
      'Are you authorized to work in the United States?': 'filled', 'Desired Salary': 'filled',
      'Electronic Signature (type your full name)': 'mismatch: only you can sign or agree to this: do it yourself',
      'I certify that the information I gave is true': 'mismatch: only you can sign or agree to this: do it yourself',
    });
    expect(await page.locator('#esignature').inputValue()).toBe('');
    expect(await page.locator('#esign_agree').isChecked()).toBe(false);
    expect(await page.evaluate<Record<string, unknown>>('window.__fixture.values()')).toMatchObject({
      'profile.firstName': 'Taylor', 'questions.authorized': 'Yes', 'questions.salary': 'Synthetic range',
    });
    // Each Next posted its own page; Submit Application was never pressed.
    expect(await log(page)).toEqual([
      'click:nextButton', 'submit:profileForm', 'click:nextButton', 'submit:questionsForm', 'click:nextButton', 'submit:eeoForm',
    ]);
    expect(posts()).toEqual([]);
  });

  it('[R49] signed in: a required answer the profile lacks is asked', async () => {
    const { page } = await openFixture('/icims/apply.html?page=profile');
    const results = await drive(context(page, { profile: candidate({}) }));
    expect(results.at(-1)).toMatchObject({ kind: 'needs-input', questions: [{ key: 'Desired Salary', required: true }] });
  });

  it('[R49] validation after Next: the field the portal sent back is filled again and the walk reaches review', async () => {
    const { page } = await openFixture('/icims/apply.html?page=profile&validate=1');
    const results = await drive(context(page));
    expect(results.at(-1)).toEqual({ kind: 'review', step: '4-electronic-signature' });
    expect((await log(page)).filter((entry) => entry === 'submit:profileForm')).toHaveLength(2);
    expect(posts()).toEqual([]);
  });

  it('[R49] signed in inside the employer frame: walked to review there', async () => {
    const { page } = await openFixture('/icims/embed.html?page=profile');
    const frame = await portalFrame(page);
    const results = await drive(context(page, { frame }));
    expect(results.at(-1)).toEqual({ kind: 'review', step: '4-electronic-signature' });
    expect(await frame.locator('#esignature').inputValue()).toBe('');
  });

  it('[R49] the final submit is refused without the gate\'s token, also in a live run', async () => {
    const { page } = await openFixture('/icims/apply.html?page=signature');
    const ctx = context(page, { mode: 'live' });
    await expect(ctx.guard(page.locator('#iCIMS_SubmitApplication'), { kind: 'click' })).rejects.toThrow('Submit authorization required');
    expect(await log(page)).toEqual([]);
  });
});

describe('[R49] the iCIMS account in a live run', () => {
  const live = (page: Page, services?: AccountServices, extra: Parameters<typeof context>[1] = {}) =>
    context(page, { mode: 'live', ...(services && { account: services }), ...extra });

  it('[R49] signs in with the Keychain password and goes on to the application', async () => {
    const { page } = await openFixture('/icims/apply.html');
    const services = account();
    services.passwords.set('127.0.0.1', 'Saved-password-1!');
    const results = await drive(live(page, services));
    expect(results[0]).toEqual({ kind: 'filled', step: 'account', fields: [
      expect.objectContaining({ key: 'account.email', status: 'filled' }),
      expect.objectContaining({ key: 'account.consent', status: 'filled' }),
      expect.objectContaining({ key: 'account.password', status: 'filled' }),
    ] });
    expect(results.at(-1)).toEqual({ kind: 'review', step: '4-electronic-signature' });
    expect(services.confirmCreate).not.toHaveBeenCalled();
    expect(await log(page)).toEqual(expect.arrayContaining(['submit:enterEmailForm', 'submit:loginForm']));
  });

  it('[R49] creates an account only after the candidate said yes, with the password in the Keychain', async () => {
    const { page } = await openFixture('/icims/apply.html');
    const services = account({ confirm: true });
    const results = await drive(live(page, services));
    expect(services.confirmCreate).toHaveBeenCalledWith('127.0.0.1', 'taylor@example.com');
    expect(results[0]).toMatchObject({ kind: 'filled', step: 'account' });
    expect(services.passwords.get('127.0.0.1')).toMatch(/.{12,}/);
    expect(await log(page)).toEqual(expect.arrayContaining(['click:createAccountLink', 'account-created']));
  });

  it('[R49] a new candidate goes straight to the account form, and the emailed code finishes it', async () => {
    const { page } = await openFixture('/icims/apply.html?new=1&verify=1');
    const services = account({ confirm: true, mail: { kind: 'code', code: '123456' } });
    const results = await drive(live(page, services));
    expect(results[0]).toMatchObject({ kind: 'filled', step: 'account' });
    expect(fields(results).map(({ key }) => key)).toContain('account.verificationCode');
    expect(services.verificationEmail).toHaveBeenCalledOnce();
  });

  it('[R49] a code the portal rejects, a link, or no mail: the candidate verifies it', async () => {
    for (const [mail, text] of [
      [{ kind: 'code', code: '000000' }, 'did not accept the code'],
      [{ kind: 'link', sender: 'no-reply@icims.example', subject: 'Confirm\u0007 your email' }, 'subject "Confirm  your email"'],
      [{ kind: 'ask-candidate' }, 'needs its email verified'],
    ] as const) {
      const { page } = await openFixture('/icims/apply.html?new=1&verify=1');
      const results = await drive(live(page, account({ confirm: true, mail })));
      expect(results).toEqual([{ kind: 'blocked', reason: 'account-required', detail: expect.stringContaining(text) }]);
      await page.context().close();
    }
  });

  it('[R49] no yes, no account services, no Keychain or another host: nothing is pressed', async () => {
    const cases: [string, Parameters<typeof live>[1], Parameters<typeof context>[1], string][] = [
      ['/icims/apply.html', account({ confirm: false }), {}, 'creating one was not confirmed'],
      ['/icims/apply.html', undefined, {}, 'Sign in to 127.0.0.1'],
      ['/icims/apply.html', account({ keychainFails: true }), {}, 'Keychain could not be used'],
      ['/icims/apply.html', account(), { applyUrl: 'https://careers-acme.icims.com/jobs/1001/x/job' }, 'no longer on careers-acme.icims.com'],
    ];
    for (const [path, services, extra, text] of cases) {
      const { page } = await openFixture(path);
      expect(await drive(live(page, services, extra))).toEqual([{ kind: 'blocked', reason: 'account-required', detail: expect.stringContaining(text) }]);
      expect(await log(page)).toEqual([]);
      await page.context().close();
    }
  });

  it('[R49] a stale saved password: the portal\'s error is explained with the Keychain item to remove', async () => {
    const { page } = await openFixture('/icims/apply.html?badpass=1');
    const services = account();
    services.passwords.set('127.0.0.1', 'Stale-password-1!');
    expect(await drive(live(page, services))).toEqual([{ kind: 'blocked', reason: 'account-required',
      detail: expect.stringContaining('"job-applier:127.0.0.1"') }]);
  });

  it('[R49] a saved password but the portal offers only a new account: stopped', async () => {
    const { page } = await openFixture('/icims/apply.html?new=1');
    const services = account();
    services.passwords.set('127.0.0.1', 'Saved-password-1!');
    expect(await drive(live(page, services))).toEqual([{ kind: 'blocked', reason: 'account-required',
      detail: expect.stringContaining('sign-in form did not show') }]);
  });
});

describe('[R49] candidate-only fields in the driver kit', () => {
  it('[R49] leaves a field in a candidate-only region alone, stopping only for a required one', async () => {
    const page = await newPage();
    await page.setContent(`
      <label for="name">First name</label><input id="name">
      <div class="sign"><label for="sig">Your mark</label><input id="sig" required></div>
      <div class="sign"><label for="note">Witness</label><input id="note"></div>`);
    const guard = createActionGuard({ mode: 'dry-run', logger: { warn: vi.fn() } });
    const filled = await conservativeFill(page, guard, candidate(), 'page', { candidateOnly: { selectors: ['.sign'] } });
    expect(filled).toMatchObject({ kind: 'stop', result: { kind: 'review', step: 'page' } });
    const statuses = (filled as { steps: { fields: FieldStatus[] }[] }).steps[0]!.fields;
    expect(statuses.map(({ label, status }) => `${label}:${status}`)).toEqual(['First name:filled', 'Your mark:mismatch', 'Witness:skipped']);
    expect(await page.locator('#sig').inputValue()).toBe('');
    // A rule with labels only, and no rule at all, change nothing for an ordinary field.
    const byLabel = await conservativeFill(page, guard, candidate(), 'page', { candidateOnly: { labels: /nothing here/ } });
    expect(byLabel.kind).toBe('stop');
  });
});
