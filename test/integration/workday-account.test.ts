import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActionGuard, GuardStop } from '../../src/browser/guard.ts';
import { createWorkdayDriver, dangerousActions } from '../../src/drivers/workday/index.ts';
import { createLogger, memorySink } from '../../src/log/index.ts';
import { normalizeQuestionKey, ProfileSchema } from '../../src/profile/index.ts';
import { createTenantKeychain } from '../../src/secrets/index.ts';
import type { AccountServices, AtsDriver, RunContext, RunMode, StepResult } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const server = useFixtureServer();
const { openFixture } = useFixtureBrowser(server);

let directory: string;
let resume: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'workday-account-'));
  resume = path.join(directory, 'resume.pdf');
  await writeFile(resume, '%PDF-1.4 synthetic');
});
afterEach(() => rm(directory, { recursive: true, force: true }));

const experience = [
  { title: 'Staff Engineer', company: 'Example Corp', location: 'Springfield', start: '2018-03', end: '2021-06', description: 'Led the platform team.' },
  { title: 'Engineer', company: 'Sample Inc', start: '2021-07', current: true },
];
const education = [
  { school: 'Example University', degree: 'Bachelor of Science', field: 'Computer Science', start: '2010', end: '2014', gpa: '3.9' },
  { school: 'Sample College' },
];
const answers = {
  [normalizeQuestionKey('How Did You Hear About Us?')]: 'Job board',
  [normalizeQuestionKey('Have you previously worked for this company?')]: false,
  [normalizeQuestionKey('Are you at least 18 years of age?')]: true,
  [normalizeQuestionKey('When could you start?')]: 'Immediately',
  [normalizeQuestionKey('I have read and agree to the terms and conditions')]: true,
};
const declined = { gender: 'Decline', race: 'Decline', hispanicLatino: 'Decline', veteran: 'Decline', disability: 'Decline' };
const profile = () => ProfileSchema.parse({
  ...syntheticProfile({
    answers, voluntary: declined, experience, education, phoneType: 'Mobile',
    address: { line1: 'Building 1', city: 'Springfield', state: 'NY', postalCode: '00000', country: 'United States' },
  }),
  resumePath: resume,
});

const warn = vi.fn();
const guardFor = (mode: RunMode) => createActionGuard({ mode, logger: { warn }, dangerousActions });
const driver: AtsDriver = createWorkdayDriver({ timeoutMs: 3_000 });

function runContext(page: Page, mode: RunMode, overrides: Partial<RunContext> = {}): RunContext {
  return {
    page, guard: guardFor(mode), mode, appId: 'app', profile: profile(),
    target: { ats: 'workday', tenant: 'acme', jobId: 'R1', applyUrl: page.url() }, ...overrides,
  };
}

async function drive(context: RunContext) {
  const results: StepResult[] = [];
  let error: unknown;
  try {
    for await (const result of driver.steps(context)) results.push(result);
  } catch (caught) {
    error = caught;
  }
  return { results, error };
}

const model = (page: Page) => page.evaluate<Record<string, unknown>>('window.__fixture.model');
// My Experience adds and deletes entries on its own; what matters here is how the walk moves on.
const clicks = async (page: Page) =>
  (await page.evaluate<string[]>('window.__fixture.clicks')).filter((click) => click !== 'add' && click !== 'delete');
const nexts = (count: number) => Array<string>(count).fill('next');
const open = async (query = '') => (await openFixture(`/workday/apply.html?step=account${query}`)).page;
const tenantService = 'job-applier:127.0.0.1';
const detailOf = (results: StepResult[]) => (results.at(-1) as Extract<StepResult, { kind: 'blocked' }>).detail;

/** A live guard that, on its `nth` click (1-based), throws `failure` instead of clicking. */
function failingGuard(nth: number, failure: Error): RunContext['guard'] {
  const original = guardFor('live');
  let count = 0;
  return (async (target, action, token) => {
    count += 1;
    if (count === nth) throw failure;
    return original(target, action, token);
  }) as RunContext['guard'];
}
/** A live guard that silently skips its `nth` click (1-based): the page never gets it. */
function skippingGuard(nth: number): RunContext['guard'] {
  const original = guardFor('live');
  let count = 0;
  return (async (target, action, token) => {
    count += 1;
    if (count !== nth) return original(target, action, token);
  }) as RunContext['guard'];
}
/** Removes a fixture field's widget, so the form has no such input. */
const removeField = (page: Page, input: string) =>
  page.locator(input).evaluate((element) => element.closest('[data-widget]')!.remove());
const nativeSubmit = () => new GuardStop('submit', 'native form submit');

/** A live run's account tools over an in-memory keyring, with the real redacting logger. */
function liveAccount(seed?: string, overrides: Partial<AccountServices> = {}) {
  const saved = new Map<string, string>(seed ? [[tenantService, seed]] : []);
  const sink = memorySink();
  const logger = createLogger({ sink });
  const keychain = createTenantKeychain({
    logger,
    createEntry: (service) => ({
      getPassword: () => saved.get(service) ?? null,
      setPassword: (password) => { saved.set(service, password); },
      deletePassword: () => saved.delete(service),
    }),
  });
  const account: AccountServices = {
    keychain: () => keychain,
    confirmCreate: vi.fn(async () => true),
    verificationEmail: vi.fn(async () => ({ kind: 'ask-candidate' as const })),
    ...overrides,
  };
  return { account, saved, sink, logger };
}

describe('the signed-out account wall in a dry run', () => {
  it('fills the sign-in fields with dummy values, refuses the click and stops: blocked:account-required', async () => {
    warn.mockClear();
    const page = await open();
    const { results, error } = await drive(runContext(page, 'dry-run'));
    expect(error).toBeUndefined();
    expect(results).toEqual([{ kind: 'blocked', reason: 'account-required', detail: expect.stringContaining('127.0.0.1') }]);
    expect(await model(page)).toMatchObject({ signInEmail: 'taylor@example.com', signInPassword: expect.stringMatching(/.{8}/) });
    // Neither Sign In, Create Account nor Next was clicked.
    expect(await clicks(page)).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ msg: expect.stringContaining('sign-in') }));
  });

  it('fills the create-account fields too, and never creates the account', async () => {
    warn.mockClear();
    const page = await open('&create=1');
    const { results } = await drive(runContext(page, 'dry-run'));
    expect(results).toEqual([expect.objectContaining({ kind: 'blocked', reason: 'account-required' })]);
    const filled = await model(page);
    expect(filled).toMatchObject({ createEmail: 'taylor@example.com' });
    expect(filled['createPassword']).toBe(filled['createVerify']);
    expect(await clicks(page)).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.objectContaining({ msg: expect.stringContaining('create-account') }));
  });

  it('refuses a Sign In button found only by its name', async () => {
    const page = await open('&bare=1');
    expect(await page.locator('[data-automation-id="signInSubmitButton"]').count()).toBe(0);
    const { results, error } = await drive(runContext(page, 'dry-run'));
    expect(error).toBeUndefined();
    expect(results).toEqual([expect.objectContaining({ kind: 'blocked', reason: 'account-required' })]);
    expect(await clicks(page)).toEqual([]);
  });

  it('would fail loudly if a guard ever let the click through', async () => {
    const page = await open();
    const lax = createActionGuard({ mode: 'live', logger: { warn }, dangerousActions });
    const { error } = await drive(runContext(page, 'dry-run', { guard: lax }));
    expect(error).toMatchObject({ message: 'The guard let an account action through in a dry run' });
  });

  it('rethrows an error that is not a guard stop', async () => {
    const page = await open();
    const broken = vi.fn(async () => { throw new Error('page crashed'); }) as unknown as RunContext['guard'];
    const { error } = await drive(runContext(page, 'dry-run', { guard: broken }));
    expect(error).toMatchObject({ message: 'page crashed' });
  });
});

describe('guest apply', () => {
  it.each(['dry-run', 'live'] as const)('goes on without an account in %s mode', async (mode) => {
    const page = await open('&guest=1');
    const { results } = await drive(runContext(page, mode, mode === 'live' ? { account: liveAccount().account } : {}));
    expect(results[0]).toEqual({
      kind: 'filled', step: 'account', fields: [{ key: 'account', step: 'account', status: 'skipped', reason: 'guest apply' }],
      page: { index: 1, pages: ['account'] },
    });
    expect(results[1]).toMatchObject({ step: 'my-information' });
    expect(await clicks(page)).toEqual(['guest', ...nexts(5)]);
  });

  it('stops when guest apply does not leave the sign-in page', async () => {
    const page = await open('&guest=1');
    const idle = vi.fn(async () => undefined) as unknown as RunContext['guard'];
    const { results } = await drive(runContext(page, 'dry-run', { guard: idle }));
    expect(results).toEqual([{ kind: 'blocked', reason: 'account-required', detail: expect.stringContaining('as a guest') }]);
  });
});

describe('a live run', () => {
  it('stops without account tools, touching nothing', async () => {
    const page = await open();
    const { results } = await drive(runContext(page, 'live'));
    expect(results).toEqual([{ kind: 'blocked', reason: 'account-required', detail: expect.stringContaining('Sign in to 127.0.0.1') }]);
    expect(await model(page)).toMatchObject({ signInEmail: '', signInPassword: '' });
    expect(await clicks(page)).toEqual([]);
  });

  it('signs in with the saved password and walks every step to review, with no duplicate entries', async () => {
    const { account, saved, sink } = liveAccount('Saved-Pass-1!');
    const page = await open('&parsed=1');
    const { results, error } = await drive(runContext(page, 'live', { account }));
    expect(error).toBeUndefined();
    expect(results.map((result) => [result.kind, 'step' in result ? result.step : ''])).toEqual([
      ['filled', 'account'], ['filled', 'my-information'], ['filled', 'my-experience'], ['filled', 'application-questions'],
      ['filled', 'voluntary-disclosures'], ['filled', 'self-identify'], ['review', 'review'],
    ]);
    const fields = (results[0] as Extract<StepResult, { kind: 'filled' }>).fields;
    expect(fields.map(({ key, status }) => [key, status])).toEqual([['account.email', 'filled'], ['account.password', 'filled']]);
    expect(await clicks(page)).toEqual(['sign-in', ...nexts(5)]);
    expect(await model(page)).toMatchObject({ signInEmail: 'taylor@example.com', signInPassword: 'Saved-Pass-1!' });
    expect(account.confirmCreate).not.toHaveBeenCalled();
    const found = await page.evaluate<{ experience: unknown[]; education: unknown[]; websites: unknown[] }>('window.__fixture.experience()');
    expect(found.experience).toHaveLength(2);
    expect(found.education).toHaveLength(2);
    expect(JSON.stringify(found.experience)).not.toContain('Stale');
    expect(saved.get(tenantService)).toBe('Saved-Pass-1!');
    // The password is in neither the results nor the logger's output.
    expect(JSON.stringify(results)).not.toContain('Saved-Pass-1!');
    expect(sink.lines.join('')).not.toContain('Saved-Pass-1!');
  });

  it('signs in from the create-account form by going back to sign-in first', async () => {
    const page = await open('&create=1');
    const { results } = await drive(runContext(page, 'live', { account: liveAccount('Saved-Pass-1!').account }));
    expect(results[0]).toMatchObject({ kind: 'filled', step: 'account' });
    expect(await clicks(page)).toEqual(['sign-in', ...nexts(5)]);
  });

  it('stops after one failed sign-in and never retries', async () => {
    const page = await open('&password=Another-Pass-2!');
    const { results } = await drive(runContext(page, 'live', { account: liveAccount('Saved-Pass-1!').account }));
    expect(results).toEqual([{ kind: 'blocked', reason: 'account-required', detail: expect.stringContaining('failed') }]);
    expect(detailOf(results)).not.toContain('Saved-Pass-1!');
    expect(await clicks(page)).toEqual(['sign-in']);
    expect(detailOf(results)).toContain("security delete-generic-password -s 'job-applier:127.0.0.1'");
  });

  it('asks the candidate to verify when signing in shows a verification notice', async () => {
    const page = await open('&notice=1');
    const { results } = await drive(runContext(page, 'live', { account: liveAccount('Saved-Pass-1!').account }));
    expect(detailOf(results)).toContain('Click the link in the email yourself');
    expect(await clicks(page)).toEqual(['sign-in']);
  });

  it('blocks, never reporting review, when the guard refuses the sign-in click', async () => {
    const page = await open();
    const guard = failingGuard(1, nativeSubmit());
    const { results, error } = await drive(runContext(page, 'live', { account: liveAccount('Saved-Pass-1!').account, guard }));
    expect(error).toBeUndefined();
    expect(results).toEqual([{ kind: 'blocked', reason: 'account-required', detail: expect.stringContaining('could not be used safely') }]);
    expect(await clicks(page)).toEqual([]);
  });

  it('rethrows a sign-in error that is not a guard stop', async () => {
    const page = await open();
    const guard = failingGuard(1, new Error('page crashed'));
    const { error } = await drive(runContext(page, 'live', { account: liveAccount('Saved-Pass-1!').account, guard }));
    expect(error).toMatchObject({ message: 'page crashed' });
  });

  it('stops when the Keychain cannot be used', async () => {
    const account: AccountServices = { ...liveAccount().account, keychain: () => { throw new Error('no Keychain here'); } };
    const page = await open();
    const { results, error } = await drive(runContext(page, 'live', { account }));
    expect(error).toBeUndefined();
    expect(results).toEqual([{ kind: 'blocked', reason: 'account-required', detail: expect.stringContaining('Keychain could not be used') }]);
    expect(await clicks(page)).toEqual([]);
  });

  it('creates no account unless the candidate confirms', async () => {
    const { account, saved } = liveAccount(undefined, { confirmCreate: vi.fn(async () => false) });
    const page = await open();
    const { results } = await drive(runContext(page, 'live', { account }));
    expect(account.confirmCreate).toHaveBeenCalledWith('127.0.0.1', 'taylor@example.com');
    expect(results).toEqual([{ kind: 'blocked', reason: 'account-required', detail: expect.stringContaining('not confirmed') }]);
    expect(saved.size).toBe(0);
    expect(await clicks(page)).toEqual([]);
  });

  it('creates the confirmed account with a generated password kept only in the keyring, then reaches review', async () => {
    const { account, saved, sink } = liveAccount();
    const page = await open('&parsed=1');
    const { results, error } = await drive(runContext(page, 'live', { account }));
    expect(error).toBeUndefined();
    const password = saved.get(tenantService)!;
    expect(password).toHaveLength(20);
    expect(results.at(-1)).toEqual({ kind: 'review', step: 'review' });
    const fields = (results[0] as Extract<StepResult, { kind: 'filled' }>).fields;
    expect(fields.map(({ key, status }) => [key, status])).toEqual([
      ['account.email', 'filled'], ['account.password', 'filled'], ['account.verifyPassword', 'filled'], ['account.consent', 'filled'],
    ]);
    expect(await clicks(page)).toEqual(['create-account', ...nexts(5)]);
    expect(await page.evaluate('window.__fixture.accountCreated')).toEqual({ password });
    // Never in state, the results or the logs.
    for (const output of [JSON.stringify(results), sink.lines.join(''), JSON.stringify(fields)]) expect(output).not.toContain(password);
  });

  it('creates the account without a consent box when the tenant has none', async () => {
    const { account } = liveAccount();
    const page = await open();
    await page.locator('[data-automation-id="createAccountCheckbox"]').evaluate((box) => box.closest('[data-widget]')!.remove());
    const { results } = await drive(runContext(page, 'live', { account }));
    expect(await clicks(page)).toContain('create-account');
    expect(results[0]).toMatchObject({ kind: 'filled', step: 'account' });
    const fields = (results[0] as Extract<StepResult, { kind: 'filled' }>).fields;
    expect(fields.map(({ key }) => key)).toEqual(['account.email', 'account.password', 'account.verifyPassword']);
  });

  it('shows a verification link email\'s sender and subject, never opening it', async () => {
    const verificationEmail = vi.fn<AccountServices['verificationEmail']>(async () => ({ kind: 'link' as const, sender: 'no-reply@tenant.test', subject: 'Verify\u0007 your account' }));
    const { account, saved } = liveAccount(undefined, { verificationEmail });
    const page = await open('&verify=1');
    const before = new Date();
    const { results } = await drive(runContext(page, 'live', { account }));
    expect(results).toHaveLength(1);
    expect(detailOf(results)).toContain('Open the email from no-reply@tenant.test with the subject "Verify  your account"');
    expect(verificationEmail.mock.calls[0]![0].getTime()).toBeGreaterThanOrEqual(before.getTime());
    expect(detailOf(results)).not.toContain(saved.get(tenantService)!);
    expect(await clicks(page)).toEqual(['create-account']);
    // A later run signs in with the saved password, since the account is verified by then.
    expect(saved.size).toBe(1);
  });

  it('asks the candidate to verify when no link was found', async () => {
    const { account } = liveAccount();
    const page = await open('&verify=1');
    const { results } = await drive(runContext(page, 'live', { account }));
    expect(detailOf(results)).toContain('Click the link in the email yourself');
  });

  describe('a tenant that verifies by a code (R21, R32)', () => {
    const code = (value: string) => vi.fn<AccountServices['verificationEmail']>(async () => ({ kind: 'code' as const, code: value }));

    it('types the code from the candidate\'s mail, presses Verify and goes on', async () => {
      const { account } = liveAccount(undefined, { verificationEmail: code('AB12CD') });
      const page = await open('&verify=1&code=AB12CD');
      const { results } = await drive(runContext(page, 'live', { account }));
      expect(results[0]).toMatchObject({ kind: 'filled', step: 'account' });
      const fields = (results[0] as Extract<StepResult, { kind: 'filled' }>).fields;
      expect(fields.map(({ key }) => key)).toContain('account.verificationCode');
      expect(JSON.stringify(fields)).not.toContain('AB12CD');
      expect((await clicks(page)).slice(0, 2)).toEqual(['create-account', 'verify-code']);
      expect(results.length).toBeGreaterThan(1);
    });

    it('stops when the tenant refuses the code', async () => {
      const { account } = liveAccount(undefined, { verificationEmail: code('ZZZZZZ') });
      const page = await open('&verify=1&code=AB12CD');
      const { results } = await drive(runContext(page, 'live', { account }));
      expect(results).toHaveLength(1);
      expect(detailOf(results)).toContain('did not accept the verification code');
      expect(detailOf(results)).not.toContain('ZZZZZZ');
    });

    it('stops when Verify gets no answer', async () => {
      const { account } = liveAccount(undefined, { verificationEmail: code('AB12CD') });
      const page = await open('&verify=1&code=silent');
      const { results } = await drive(runContext(page, 'live', { account }));
      expect(detailOf(results)).toContain('Click the link in the email yourself');
      expect(await clicks(page)).toEqual(['create-account', 'verify-code']);
    });

    it('asks the candidate to verify when the page has no code field, or the code does not stay typed', async () => {
      const { account } = liveAccount(undefined, { verificationEmail: code('AB12CD') });
      const bare = await open('&verify=1');
      expect(detailOf((await drive(runContext(bare, 'live', { account }))).results)).toContain('Click the link in the email yourself');

      const second = liveAccount(undefined, { verificationEmail: code('AB12CD') });
      const page = await open('&verify=1&code=AB12CD');
      // A page that clears what is typed into the code field.
      await page.evaluate(`document.addEventListener('input', (event) => {
        if (event.target.id === 'verification-code') event.target.value = '';
      }, true)`);
      expect(detailOf((await drive(runContext(page, 'live', { account: second.account }))).results)).toContain('Click the link in the email yourself');
      expect(await clicks(page)).toEqual(['create-account']);
    });

    it('stops safely when the guard refuses Verify', async () => {
      const { account } = liveAccount(undefined, { verificationEmail: code('AB12CD') });
      const page = await open('&verify=1&code=AB12CD');
      const live = guardFor('live');
      const guard = (async (target, action, token) => {
        if (await target.getAttribute('data-automation-id') === 'verifyCodeButton') throw new GuardStop('create-account', 'refused');
        return live(target, action, token);
      }) as RunContext['guard'];
      const { results } = await drive(runContext(page, 'live', { account, guard }));
      expect(detailOf(results)).toContain('could not be used safely');
    });

    it('lets errors other than a refusal through', async () => {
      const { account } = liveAccount(undefined, { verificationEmail: code('AB12CD') });
      const page = await open('&verify=1&code=AB12CD');
      const live = guardFor('live');
      const guard = (async (target, action, token) => {
        if (await target.getAttribute('data-automation-id') === 'verifyCodeButton') throw new Error('browser gone');
        return live(target, action, token);
      }) as RunContext['guard'];
      expect((await drive(runContext(page, 'live', { account, guard }))).error).toMatchObject({ message: 'browser gone' });
    });

    it('never presses Verify in a dry run: the guard counts it as account creation', async () => {
      const page = await open('&verify=1&code=AB12CD');
      await page.locator('[data-automation-id="createAccountLink"]').click();
      await page.locator('#create-password').fill('Same-1!');
      await page.locator('#create-verify').fill('Same-1!');
      await page.locator('[data-automation-id="createAccountSubmitButton"]').click();
      const verify = page.locator('[data-automation-id="verifyCodeButton"]');
      await verify.waitFor();
      await expect(guardFor('dry-run')(verify, { kind: 'click' })).rejects.toMatchObject({ actionClass: 'create-account' });
    });
  });

  it('reports a refused account without reading mail', async () => {
    // The fixture refuses a new account when the two passwords differ.
    const { account, saved } = liveAccount();
    const page = await open();
    await page.locator('[data-automation-id="createAccountLink"]').click();
    await page.locator('[data-automation-id="verifyPassword"]:visible').waitFor();
    const original = createActionGuard({ mode: 'live', logger: { warn }, dangerousActions });
    const guard = (async (target, action, token) => {
      await page.locator('#create-verify').fill('different');
      return original(target, action, token);
    }) as RunContext['guard'];
    const { results } = await drive(runContext(page, 'live', { account, guard }));
    expect(detailOf(results)).toContain('showed an error after Create Account');
    expect(account.verificationEmail).not.toHaveBeenCalled();
    // An error does not prove the tenant refused the account, so its password is kept.
    expect(saved.size).toBe(1);
  });

  it('claims no verification when Create Account gets no answer in time', async () => {
    const { account, saved } = liveAccount();
    const page = await open();
    const { results } = await drive(runContext(page, 'live', { account, guard: skippingGuard(3) }));
    expect(detailOf(results)).toContain('got no answer in time');
    expect(account.verificationEmail).not.toHaveBeenCalled();
    expect(saved.size).toBe(1);
  });

  it('gives the saved password to no page that left the tenant', async () => {
    const page = await open();
    const { account, saved } = liveAccount('Saved-Pass-1!');
    const elsewhere = { ...runContext(page, 'live', { account }), target: { ats: 'workday' as const, tenant: 'acme', jobId: 'R1', applyUrl: 'https://other.example/apply' } };
    const { results } = await drive(elsewhere);
    expect(detailOf(results)).toContain('no longer on other.example');
    expect(await model(page)).toMatchObject({ signInPassword: '' });
    expect(saved.size).toBe(1);
  });

  it('forgets the password and blocks when the guard refuses a click before Create Account', async () => {
    const { account, saved } = liveAccount();
    const page = await open();
    const { results, error } = await drive(runContext(page, 'live', { account, guard: failingGuard(1, nativeSubmit()) }));
    expect(error).toBeUndefined();
    expect(detailOf(results)).toContain('could not be used safely');
    expect(saved.size).toBe(0);
    expect(await clicks(page)).toEqual([]);
  });

  it('forgets the password and rethrows any other error before Create Account', async () => {
    const { account, saved } = liveAccount();
    const page = await open();
    const { error } = await drive(runContext(page, 'live', { account, guard: failingGuard(1, new Error('page crashed')) }));
    expect(error).toMatchObject({ message: 'page crashed' });
    expect(saved.size).toBe(0);
  });

  it('keeps the password and rethrows when the Create Account click itself fails', async () => {
    const { account, saved } = liveAccount();
    const page = await open();
    const { error } = await drive(runContext(page, 'live', { account, guard: failingGuard(3, new Error('page crashed')) }));
    expect(error).toMatchObject({ message: 'page crashed' });
    expect(saved.size).toBe(1);
  });

  it('keeps the password when the Create Account click itself is refused, since the page may have sent it', async () => {
    const { account, saved } = liveAccount();
    const page = await open();
    const { results } = await drive(runContext(page, 'live', { account, guard: failingGuard(3, nativeSubmit()) }));
    expect(detailOf(results)).toContain('could not be used safely');
    expect(saved.size).toBe(1);
  });

  it('does not blame the saved password when the sign-in gets no answer in time', async () => {
    const page = await open();
    const { results, error } = await drive(runContext(page, 'live', { account: liveAccount('Saved-Pass-1!').account, guard: skippingGuard(1) }));
    expect(error).toBeUndefined();
    expect(detailOf(results)).toContain('got no answer in time');
    expect(detailOf(results)).not.toContain('delete-generic-password');
  });

  it('takes no error shown before the click as the answer to the sign-in', async () => {
    const page = await open();
    await page.locator('[data-automation-id="signInContent"]').evaluate((content) => {
      const message = content.ownerDocument.createElement('div');
      message.setAttribute('data-automation-id', 'errorMessage');
      message.textContent = 'Error: Your session has expired';
      content.append(message);
    });
    const { results, error } = await drive(runContext(page, 'live', { account: liveAccount('Saved-Pass-1!').account }));
    expect(error).toBeUndefined();
    expect(results[0]).toMatchObject({ kind: 'filled', step: 'account' });
    expect(results.at(-1)).toEqual({ kind: 'review', step: 'review' });
  });

  it('does not take a sign-in page that re-renders for one that was left', async () => {
    const page = await open('&flicker=1');
    const { results, error } = await drive(runContext(page, 'live', { account: liveAccount('Saved-Pass-1!').account }));
    expect(error).toBeUndefined();
    expect(detailOf(results)).toContain('with the saved password failed');
    expect(await clicks(page)).toEqual(['sign-in']);
  });

  it('never clicks Sign In when the password did not reach its field', async () => {
    const page = await open();
    await removeField(page, '#sign-in-password');
    const { results } = await drive(runContext(page, 'live', { account: liveAccount('Saved-Pass-1!').account }));
    expect(results).toEqual([{ kind: 'blocked', reason: 'account-required', detail: expect.stringContaining('could not be filled') }]);
    expect(await clicks(page)).toEqual([]);
  });

  it('stops when the form does not go back to sign-in', async () => {
    const page = await open('&create=1');
    const { results } = await drive(runContext(page, 'live', { account: liveAccount('Saved-Pass-1!').account, guard: skippingGuard(1) }));
    expect(detailOf(results)).toContain('could not be filled');
    expect(await model(page)).toMatchObject({ createPassword: '' });
    expect(await clicks(page)).toEqual([]);
  });

  it('forgets the password and creates nothing when the create form never shows', async () => {
    const { account, saved } = liveAccount();
    const page = await open();
    await removeField(page, '#create-verify');
    const { results } = await drive(runContext(page, 'live', { account }));
    expect(detailOf(results)).toContain('could not be filled');
    // Nothing was typed into the sign-in form standing in for it.
    expect(await model(page)).toMatchObject({ signInPassword: '' });
    expect(saved.size).toBe(0);
    expect(await clicks(page)).toEqual([]);
  });

  it('forgets the password and creates nothing when a create field does not take its value', async () => {
    const { account, saved } = liveAccount();
    const page = await open();
    await removeField(page, '#create-password');
    const { results } = await drive(runContext(page, 'live', { account }));
    expect(detailOf(results)).toContain('could not be filled');
    expect(saved.size).toBe(0);
    expect(await clicks(page)).toEqual([]);
  });

  it('refuses to create an account when the password cannot be saved first', async () => {
    const keychain = {
      getPassword: async () => null, setPassword: async () => { throw new Error('Keychain locked'); }, deletePassword: vi.fn(),
    };
    const account: AccountServices = { ...liveAccount().account, keychain: () => keychain };
    const page = await open();
    const { results, error } = await drive(runContext(page, 'live', { account }));
    expect(results).toEqual([]);
    expect(error).toMatchObject({ message: 'Keychain locked' });
    expect(await clicks(page)).toEqual([]);
  });
});
