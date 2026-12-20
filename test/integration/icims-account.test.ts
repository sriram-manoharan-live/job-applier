// [R49] The iCIMS login's uncommon answers, each on a small page: a portal that asks for a code to sign in,
// one that never answers, a field that will not take its value, an error after Create Account, a code step
// that will not finish, an email step that signs in at once, and a guard that refuses or fails. Every stop
// says what the candidate does next; a password is removed only where the account was surely not created.
import type { Page } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { createActionGuard, GuardStop } from '../../src/browser/guard.ts';
import { signInToPortal } from '../../src/drivers/icims/account.ts';
import { pageSteps } from '../../src/drivers/icims/spec.ts';
import type { EmailCodeResult } from '../../src/email/index.ts';
import { ProfileSchema } from '../../src/profile/index.ts';
import { createMemoryKeychain } from '../../src/secrets/index.ts';
import type { AccountServices, RunContext, RunMode } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const { openFixture } = useFixtureBrowser();

/** Helpers the pages use: show or hide a step, show an error, leave the login. */
const helpers = `
  const $ = (id) => document.getElementById(id);
  const show = (id) => { $(id).hidden = false; };
  const hide = (id) => { $(id).hidden = true; };
  const fail = (text) => { $('err').textContent = text; $('err').classList.remove('NoDisplay'); };
  const leave = () => { document.querySelector('.iCIMS_MainWrapper').innerHTML = '<h1>Candidate Profile</h1>'; };
  const on = (id, handler) => $(id)?.addEventListener('click', handler);`;
/** A field that drops whatever is typed into it. */
const stubborn = 'oninput="this.value = \'\'"';

const emailForm = (extra = '') => `<form id="enterEmailForm"><label for="email">Email</label><input id="email" ${extra}>
  <button type="button" id="enterEmailSubmitButton">Next</button></form>`;
const signInForm = (extra = '') => `<form id="loginForm"><label for="password">Password</label><input type="password" id="password" ${extra}>
  <button type="button" id="loginSubmitButton">Log In</button><button type="button" id="createAccountLink">Create an account</button></form>`;
const createForm = (first = '') => `<form id="createAccountForm">
  <label for="firstName">First Name</label><input id="firstName" ${first}>
  <label for="lastName">Last Name</label><input id="lastName">
  <label for="newPassword">Create Password</label><input type="password" id="newPassword">
  <label for="confirmPassword">Re-enter Password</label><input type="password" id="confirmPassword">
  <button type="button" id="createAccountSubmitButton">Create Account</button></form>`;
const codeStep = (extra = '') => `<div id="codeStep" hidden><label for="verificationCode">Verification Code</label>
  <input id="verificationCode" ${extra}><button type="button" id="verifyCodeButton">Verify</button></div>`;

async function portal(html: string, script = ''): Promise<Page> {
  const { page } = await openFixture('/detect/plain.html');
  await page.setContent(`<div class="iCIMS_MainWrapper">${html}</div>
    <div id="err" class="iCIMS_ErrorMessage NoDisplay" role="alert"></div><script>${helpers}${script}</script>`);
  return page;
}

function services(options: { saved?: string; mail?: EmailCodeResult } = {}) {
  const passwords = new Map<string, string>();
  const keychain = createMemoryKeychain(() => undefined, passwords);
  const services: AccountServices = {
    keychain: () => keychain,
    confirmCreate: vi.fn(async () => true),
    verificationEmail: vi.fn(async () => options.mail ?? { kind: 'code' as const, code: '424242' }),
  };
  return { services, passwords, saved: (host: string) => options.saved !== undefined && passwords.set(host, options.saved) };
}

function context(page: Page, mode: RunMode, account?: AccountServices, guard?: RunContext['guard']): RunContext {
  return {
    page, mode, appId: 'app', profile: ProfileSchema.parse(syntheticProfile({ dummy: true })),
    guard: guard ?? createActionGuard({ mode, logger: { warn: vi.fn() }, formNavigation: pageSteps }),
    target: { ats: 'icims', jobId: '1', applyUrl: page.url() },
    ...(account && { account }),
  };
}

// Longer than the 750 ms a login must stay gone to count as left; fills get room on a loaded machine.
const fast = { answerMs: 2_000, timeoutMs: 3_000 };
const detail = async (page: Page, account: ReturnType<typeof services>, saved = false) => {
  if (saved) account.saved(new URL(page.url()).hostname);
  return signInToPortal(context(page, 'live', account.services), fast);
};

describe('[R49] the iCIMS login\'s uncommon answers', () => {
  it('[R49] a sign-in that asks for a code, that gets no answer, or whose password will not stay', async () => {
    const coded = await portal(`${signInForm()}${codeStep()}`, "on('loginSubmitButton', () => show('codeStep'));");
    expect(await detail(coded, services({ saved: 'Saved-1!' }), true)).toEqual({ kind: 'blocked', detail: expect.stringContaining('asks for a code to sign in') });

    const silent = await portal(signInForm());
    expect(await detail(silent, services({ saved: 'Saved-1!' }), true)).toEqual({ kind: 'blocked', detail: expect.stringContaining('got no answer in time') });

    const refusing = await portal(signInForm(stubborn));
    expect(await detail(refusing, services({ saved: 'Saved-1!' }), true)).toEqual({ kind: 'blocked', detail: expect.stringContaining('sign-in form could not be filled') });
  });

  it('[R49] an account form that will not take a value: nothing is sent and the password goes', async () => {
    const page = await portal(createForm(stubborn), "on('createAccountSubmitButton', () => window.sent = true);");
    const account = services();
    expect(await detail(page, account)).toEqual({ kind: 'blocked', detail: expect.stringContaining('account form could not be filled') });
    expect(account.passwords.size).toBe(0);
    expect(await page.evaluate('window.sent ?? false')).toBe(false);
  });

  it('[R49] Create Account answered with an error or with nothing: the password stays, and the message says where', async () => {
    const erred = await portal(createForm(), "on('createAccountSubmitButton', () => fail('Something went wrong.'));");
    const account = services();
    expect(await detail(erred, account)).toEqual({ kind: 'blocked', detail: expect.stringMatching(/showed an error.*"job-applier:127\.0\.0\.1"/) });
    expect(account.passwords.size).toBe(1);

    const silent = await portal(createForm());
    expect(await detail(silent, services())).toEqual({ kind: 'blocked', detail: expect.stringContaining('got no answer in time') });
  });

  it('[R49] waits for Verify while the account form remains visible', async () => {
    const page = await portal(createForm().replace('</form>', codeStep() + '</form>'), `
      on('createAccountSubmitButton', () => show('codeStep'));
      on('verifyCodeButton', () => setTimeout(leave, 500));
    `);
    expect((await signInToPortal(context(page, 'live', services().services))).kind).toBe('signed-in');
  });

  it('[R49] a code step whose field will not take the code, or whose Verify gets no answer', async () => {
    const stuck = await portal(`${createForm()}${codeStep(stubborn)}`, "on('createAccountSubmitButton', () => show('codeStep'));");
    expect(await detail(stuck, services())).toEqual({ kind: 'blocked', detail: expect.stringContaining('needs its email verified') });

    const silent = await portal(`${createForm()}${codeStep()}`, "on('createAccountSubmitButton', () => show('codeStep'));");
    expect(await detail(silent, services())).toEqual({ kind: 'blocked', detail: expect.stringContaining('needs its email verified') });
  });

  it('[R49] an email step that signs in at once, one whose email will not stay, and one with no way to an account', async () => {
    const quick = await portal(emailForm(), "on('enterEmailSubmitButton', leave);");
    expect(await detail(quick, services({ saved: 'Saved-1!' }), true)).toEqual({
      kind: 'signed-in', fields: [expect.objectContaining({ key: 'account.email', status: 'filled' })],
    });

    const refusing = await portal(emailForm(stubborn), "on('enterEmailSubmitButton', () => window.sent = true);");
    expect(await detail(refusing, services())).toEqual({ kind: 'blocked', detail: expect.stringContaining('account form did not show') });
    expect(await refusing.evaluate('window.sent ?? false')).toBe(false);

    const noCreate = await portal(`${emailForm()}${signInForm()}`, "hide('loginForm'); on('enterEmailSubmitButton', () => { hide('enterEmailForm'); show('loginForm'); });");
    expect(await detail(noCreate, services())).toEqual({ kind: 'blocked', detail: expect.stringContaining('account form did not show') });
  });

  it('[R49] a dry run whose guard fails or lets the click through is an error, never a sign-in', async () => {
    const page = await portal(emailForm());
    const broken = vi.fn(async () => { throw new Error('browser gone'); });
    await expect(signInToPortal(context(page, 'dry-run', undefined, broken), fast)).rejects.toThrow('browser gone');
    const open = vi.fn(async () => undefined);
    await expect(signInToPortal(context(page, 'dry-run', undefined, open), fast)).rejects.toThrow('The guard let an account action through');
  });

  it('[R49] a live click the guard refuses is the candidate\'s; any other failure is an error', async () => {
    const page = await portal(signInForm());
    const account = services({ saved: 'Saved-1!' });
    account.saved(new URL(page.url()).hostname);
    const refusing = vi.fn(async () => { throw new GuardStop('safe', 'Action target could not be verified'); });
    expect(await signInToPortal(context(page, 'live', account.services, refusing), fast)).toEqual({
      kind: 'blocked', detail: expect.stringContaining('could not be done safely'),
    });
    const broken = vi.fn(async () => { throw new Error('browser gone'); });
    await expect(signInToPortal(context(page, 'live', account.services, broken), fast)).rejects.toThrow('browser gone');
  });
});
