// [R49] The kit's account step (the Workday rule for every account-based spec, R20–R22), live paths in a
// browser: sign in with the Keychain's password, create an account only after a yes, enter the mailed code,
// and every way it stops instead (no yes, a refused or unanswered click, a wrong code, a link to open).
import type { Page } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { createActionGuard } from '../../src/browser/guard.ts';
import { accountKey, accountShowing, accountStep, dryRunPassword } from '../../src/drivers/kit/account.ts';
import { defineDriver, specAccountWall } from '../../src/drivers/kit/define.ts';
import { defineSpec, type AccountSpec } from '../../src/drivers/kit/spec.ts';
import type { EmailCodeResult } from '../../src/email/index.ts';
import { ProfileSchema } from '../../src/profile/index.ts';
import { createMemoryKeychain } from '../../src/secrets/index.ts';
import type { AccountServices, RunContext, RunMode, StepResult } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { packProfile } from '../support/pack.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';

const server = useFixtureServer();
const { openFixture } = useFixtureBrowser(server);

const account: AccountSpec = {
  markers: ['#account'],
  guest: '#guest',
  toCreate: '#to-create',
  email: 'input[name="email"]',
  password: 'input[name="password"]',
  verifyPassword: '#confirm',
  fields: { '#first': 'person.firstName', '#missing': 'person.lastName', '#nickname': 'preferredName' },
  consent: '#terms',
  signIn: '#sign-in',
  create: '#create',
  code: '#code',
  verify: '#verify',
};
const spec = defineSpec({
  ats: 'acct-test', name: 'Account test', markers: { selectors: ['#app'] },
  urls: { hosts: ['jobs.acct.example'], path: /^\/(\d+)$/, target: (host, [id]) => ({ ats: 'greenhouse', jobId: id!, applyUrl: `https://${host}/${id!}` }) },
  buttons: { dangerous: [{ class: 'submit', selector: '#send' }] }, verificationSenders: [], account,
});
const driver = defineDriver(spec);
const timing = { actionMs: 1_000, answerMs: 1_500, quietMs: 200 };

/** The account step's page: a script decides what each button does. */
const pages = {
  signIn: (script = '') => `<main id="account"><h1>Sign in</h1>
    <label>Email <input name="email"></label><label>Password <input name="password" type="password"></label>
    <button type="button" id="sign-in">Sign In</button><a href="#c" id="to-create">Create an account</a></main>
    <section id="create-form" hidden><label>Email <input name="email"></label><label>Password <input name="password" type="password"></label>
    <label>Confirm <input id="confirm" type="password"></label><label>First <input id="first"></label>
    <label><input type="checkbox" id="terms"> I accept the terms</label><button type="button" id="create">Create Account</button></section>
    <div id="app" hidden>Application</div><script>${script}</script>`,
};
const shown = "document.querySelector('#account:not([hidden])')";
const leave = "document.querySelectorAll('#account, #create-form').forEach((node) => node.remove()); document.getElementById('app').hidden = false;";
const openCreate = "document.getElementById('to-create').onclick = () => { document.getElementById('account').hidden = true; document.getElementById('create-form').hidden = false; document.getElementById('create-form').id = 'account'; };";
const showCode = (verify: string) => `document.getElementById('create').onclick = () => { ${shown}.insertAdjacentHTML('beforeend', '<label>Code <input id="code"></label><button type="button" id="verify">Verify</button>'); document.getElementById('verify').onclick = () => { ${verify} }; };`;
const alertOn = (id: string) => `document.getElementById('${id}').onclick = () => ${shown}.insertAdjacentHTML('beforeend', '<p role="alert">That did not work</p>');`;

async function open(html: string): Promise<Page> {
  const { page } = await openFixture('/detect/plain.html');
  await page.setContent(html);
  return page;
}

function services(overrides: Partial<AccountServices> = {}, passwords = new Map<string, string>()): AccountServices & { passwords: Map<string, string> } {
  return {
    passwords,
    keychain: () => createMemoryKeychain(() => undefined, passwords),
    confirmCreate: vi.fn(async () => true),
    verificationEmail: vi.fn(async (): Promise<EmailCodeResult> => ({ kind: 'code', code: '424242' })),
    ...overrides,
  };
}

function context(page: Page, { mode = 'live', account: services_, dangerous = driver.dangerousActions }: {
  mode?: RunMode; account?: AccountServices; dangerous?: typeof driver.dangerousActions;
} = {}): RunContext {
  return {
    page, mode, appId: 'app',
    guard: createActionGuard({ mode, logger: { warn: vi.fn() }, dangerousActions: dangerous }),
    target: { ats: 'greenhouse', jobId: '1', tenant: 'Acme', applyUrl: page.url() },
    profile: ProfileSchema.parse(packProfile()),
    ...(services_ && { account: services_ }),
  };
}

const key = (page: Page) => `${new URL(page.url()).hostname}/acme`;

describe('[R49] account step, live', () => {
  it('keys the Keychain by host and tenant, or by host alone', () => {
    expect(accountKey({ applyUrl: 'https://recruiting.ultipro.com/X/JobBoard', tenant: 'HEL1006HELI' })).toBe('recruiting.ultipro.com/hel1006heli');
    expect(accountKey({ applyUrl: 'https://recruiting.paylocity.com/Recruiting/Jobs/Apply/1' })).toBe('recruiting.paylocity.com');
  });

  it('signs in with the saved password and goes on', async () => {
    const page = await open(pages.signIn(`document.getElementById('sign-in').onclick = () => { ${leave} };`));
    const saved = services({}, new Map([[key(await page), 'Saved-pass-1!']]));
    const result = await accountStep(context(page, { account: saved }), account, timing);
    expect(result).toEqual({ advanced: true, fields: [
      { key: 'account.email', step: 'account', status: 'filled' }, { key: 'account.password', step: 'account', status: 'filled' },
    ] });
    expect(saved.confirmCreate).not.toHaveBeenCalled();
  });

  it.each([
    ['an error', alertOn('sign-in'), /with the saved password failed.*security delete-generic-password/],
    ['no answer', '', /got no answer in time/],
  ])('stops when signing in shows %s', async (_what, script, detail) => {
    const page = await open(pages.signIn(script));
    const result = await accountStep(context(page, { account: services({}, new Map([[key(page), 'Saved-pass-1!']])) }), account, timing);
    expect(result).toMatchObject({ blocked: expect.stringMatching(detail) });
  });

  it('stops when the saved password cannot be typed, or the sign-in form is not showing', async () => {
    const page = await open(pages.signIn("document.querySelector('#account input[name=password]').disabled = true;"));
    const saved = services({}, new Map([[key(page), 'Saved-pass-1!']]));
    expect(await accountStep(context(page, { account: saved }), account, timing)).toMatchObject({ blocked: expect.stringContaining('could not be filled') });
    await page.setContent(pages.signIn("document.getElementById('sign-in').remove();"));
    expect(await accountStep(context(page, { account: saved }), account, timing)).toMatchObject({ blocked: expect.stringContaining('with your saved account') });
  });

  it('refuses a sign-in that would submit a form natively', async () => {
    const page = await open(pages.signIn().replace('<main id="account">', '<form id="account" onsubmit="return false">')
      .replace('Create an account</a></main>', 'Create an account</a></form>').replace('type="button" id="sign-in"', 'type="submit" id="sign-in"'));
    const result = await accountStep(context(page, { account: services({}, new Map([[key(page), 'Saved-pass-1!']])) }), account, timing);
    expect(result).toMatchObject({ blocked: expect.stringContaining('could not be used safely') });
  });

  it('creates the account only after a yes: password saved first, code from the mail, verified', async () => {
    const page = await open(pages.signIn(openCreate + showCode(leave)));
    const yes = services();
    const result = await accountStep(context(page, { account: yes }), account, timing);
    expect(yes.confirmCreate).toHaveBeenCalledWith(key(page), 'taylor@example.com');
    expect(result).toMatchObject({ advanced: true });
    expect('fields' in result && result.fields.map((field) => `${field.key}:${field.status}`)).toEqual([
      'account.email:filled', 'account.password:filled', 'account.verifyPassword:filled', 'account.person.firstName:filled',
      'account.consent:filled', 'account.verificationCode:filled',
    ]);
    // The generated password is the one saved, and never the dry run's placeholder.
    const saved = yes.passwords.get(key(page));
    expect(saved).toMatch(/^.{20}$/);
    expect(saved).not.toBe(dryRunPassword);
    expect(yes.verificationEmail).toHaveBeenCalledWith(expect.any(Date));
  });

  it('goes no further without a yes, and forgets nothing it never saved', async () => {
    const page = await open(pages.signIn(openCreate));
    const no = services({ confirmCreate: vi.fn(async () => false) });
    expect(await accountStep(context(page, { account: no }), account, timing)).toMatchObject({ blocked: expect.stringContaining('was not confirmed') });
    expect(no.passwords.size).toBe(0);
  });

  it('forgets the password when the create form never opens or cannot be filled', async () => {
    const page = await open(pages.signIn());
    const yes = services();
    expect(await accountStep(context(page, { account: yes }), account, timing)).toMatchObject({ blocked: expect.stringContaining('did not open') });
    expect(yes.passwords.size).toBe(0);
    await page.setContent(pages.signIn(`${openCreate} document.getElementById('confirm').disabled = true;`));
    expect(await accountStep(context(page, { account: yes }), account, timing)).toMatchObject({ blocked: expect.stringContaining('could not be filled') });
    expect(yes.passwords.size).toBe(0);
  });

  it('forgets the password when the guard refuses opening the create form', async () => {
    const page = await open(pages.signIn(openCreate));
    const yes = services();
    const refusing = [...driver.dangerousActions, { class: 'submit' as const, selector: '#to-create' }];
    expect(await accountStep(context(page, { account: yes, dangerous: refusing }), account, timing))
      .toMatchObject({ blocked: expect.stringContaining('could not be used safely') });
    expect(yes.passwords.size).toBe(0);
  });

  it.each([
    ['an error', alertOn('create'), /showed an error after creating the account.*stays in the Keychain/],
    ['no answer', '', /got no answer in time.*stays in the Keychain/],
  ])('keeps the password when creating shows %s (the account may exist)', async (_what, script, detail) => {
    const page = await open(pages.signIn(openCreate + script));
    const yes = services();
    expect(await accountStep(context(page, { account: yes }), account, timing)).toMatchObject({ blocked: expect.stringMatching(detail) });
    expect(yes.passwords.size).toBe(1);
  });

  it('goes on when creating leaves the account step at once, and stops when the guard refuses it', async () => {
    const page = await open(pages.signIn(`${openCreate} document.getElementById('create').onclick = () => { ${leave} };`));
    expect(await accountStep(context(page, { account: services() }), account, timing)).toMatchObject({ advanced: true });
    await page.setContent(pages.signIn(openCreate));
    const refusing = [...driver.dangerousActions, { class: 'submit' as const, selector: '#create' }];
    const yes = services();
    expect(await accountStep(context(page, { account: yes, dangerous: refusing }), account, timing))
      .toMatchObject({ blocked: expect.stringContaining('could not be used safely') });
    expect(yes.passwords.size).toBe(1);
  });

  it.each([
    ['a link to open', { kind: 'link', sender: 'no-reply@acct.example', subject: 'Verify\u0007 your email' } as const, /Open the email from no-reply@acct\.example with the subject "Verify {2}your email"/],
    ['no code', { kind: 'ask-candidate' } as const, /Enter the code or open the link/],
  ])('leaves the verification to the candidate when the mail holds %s', async (_what, mail, detail) => {
    const page = await open(pages.signIn(openCreate + showCode(leave)));
    const result = await accountStep(context(page, { account: services({ verificationEmail: async () => mail }) }), account, timing);
    expect(result).toMatchObject({ blocked: expect.stringMatching(detail) });
  });

  it.each([
    ['rejects the code', `${shown}.insertAdjacentHTML('beforeend', '<p role=alert>Wrong code</p>');`, /did not accept the verification code/],
    ['does not answer', '', /needs its email verified/],
  ])('stops when the ATS %s', async (_what, verify, detail) => {
    const page = await open(pages.signIn(openCreate + showCode(verify)));
    expect(await accountStep(context(page, { account: services() }), account, timing)).toMatchObject({ blocked: expect.stringMatching(detail) });
  });

  it('stops when the code cannot be typed', async () => {
    const page = await open(pages.signIn(openCreate + showCode(leave).replace('<input id="code">', '<input id="code" disabled>')));
    expect(await accountStep(context(page, { account: services() }), account, timing)).toMatchObject({ blocked: expect.stringContaining('needs its email verified') });
  });

  it('creates a code-only account without a password or a Keychain', async () => {
    const page = await open(pages.signIn(openCreate + showCode(leave)));
    const codeOnly: AccountSpec = { ...account, password: undefined, verifyPassword: undefined, signIn: undefined };
    const yes = services({ keychain: () => { throw new Error('no Keychain here'); } });
    const result = await accountStep(context(page, { account: yes }), codeOnly, timing);
    expect(result).toMatchObject({ advanced: true });
    expect('fields' in result && result.fields.map(({ key: name }) => name)).toEqual(['account.email', 'account.person.firstName', 'account.consent', 'account.verificationCode']);
  });

  it('stops without account services, on another host, or when the Keychain fails', async () => {
    const page = await open(pages.signIn());
    expect(await accountStep(context(page), account, timing)).toMatchObject({ blocked: expect.stringContaining('Sign in to') });
    const elsewhere = { ...context(page, { account: services() }), target: { ats: 'greenhouse' as const, jobId: '1', applyUrl: 'https://jobs.acct.example/1' } };
    expect(await accountStep(elsewhere, account, timing)).toMatchObject({ blocked: expect.stringContaining('no longer on jobs.acct.example') });
    const broken = services({ keychain: () => ({ getPassword: async () => { throw new Error('locked'); }, setPassword: vi.fn(), deletePassword: vi.fn() }) });
    expect(await accountStep(context(page, { account: broken }), account, timing)).toMatchObject({ blocked: expect.stringContaining('Keychain could not be used') });
  });

  it('takes the guest way, and stops when it goes nowhere or the guard refuses it', async () => {
    const page = await open(pages.signIn(`document.getElementById('guest').onclick = () => { ${leave} };`).replace('<h1>Sign in</h1>', '<h1>Sign in</h1><button type="button" id="guest">Apply as guest</button>'));
    expect(await accountStep(context(page, { mode: 'dry-run' }), account, timing))
      .toEqual({ advanced: true, fields: [{ key: 'account', step: 'account', status: 'skipped', reason: 'applied without an account' }] });
    await page.setContent(pages.signIn().replace('<h1>Sign in</h1>', '<h1>Sign in</h1><button type="button" id="guest">Apply as guest</button>'));
    expect(await accountStep(context(page, { mode: 'dry-run' }), account, timing)).toMatchObject({ blocked: expect.stringContaining('did not get past') });
    const refusing = [...driver.dangerousActions, { class: 'submit' as const, selector: '#guest' }];
    expect(await accountStep(context(page, { mode: 'dry-run', dangerous: refusing }), account, timing))
      .toMatchObject({ blocked: expect.stringContaining('could not be used safely') });
  });

  it('a dry run fills the create form and stops; a guard that let it through is a bug', async () => {
    const page = await open(pages.signIn(openCreate));
    await page.click('#to-create');
    expect(await accountStep(context(page, { mode: 'dry-run' }), account, timing)).toMatchObject({ blocked: expect.stringContaining('dry run filled the form') });
    expect(await page.locator('#confirm').inputValue()).toBe(dryRunPassword);
    // "Sign In" is refused only by the spec's own matcher: without it the guard would let it through.
    await page.setContent(pages.signIn());
    await expect(accountStep(context(page, { mode: 'dry-run', dangerous: [] }), account, timing)).rejects.toThrow('The guard let an account action through');
  });

  it('knows its own account wall: its sign-in host, or its markers on its own host or the target\'s', async () => {
    const page = await open(pages.signIn());
    const target = { ats: 'greenhouse' as const, jobId: '1', applyUrl: page.url() };
    expect(await accountShowing(page, account)).toBe(true);
    expect(await specAccountWall(spec, page, target)).toBe(true);
    expect(await specAccountWall(spec, page, { ...target, applyUrl: 'https://elsewhere.example/1' })).toBe(false);
    expect(await specAccountWall({ ...spec, account: { ...account, hosts: [new URL(page.url()).hostname] } }, page, { ...target, applyUrl: 'https://elsewhere.example/1' })).toBe(true);
    expect(await specAccountWall({ ...spec, account: undefined }, page, target)).toBe(false);
    await page.setContent('<main id="app">Application</main>');
    expect(await specAccountWall(spec, page, target)).toBe(false);
  });

  it('knows its sign-in host on its own', async () => {
    const page = await open('<main>Elsewhere</main>');
    expect(await accountShowing(page, { ...account, hosts: [new URL(page.url()).hostname] })).toBe(true);
  });

  /** A guard that fails, not refuses, on `selector`: that is not the guard's verdict, so it goes on up. */
  const failing = (ctx: RunContext, selector: string): RunContext => ({
    ...ctx, guard: (async (target, action, token) => {
      if (await target.evaluate((node, wanted) => node.matches(wanted), selector)) throw new Error('browser gone');
      return ctx.guard(target, action, token);
    }) as RunContext['guard'],
  });

  it('lets a failure that is not the guard\'s go on up, from every account action', async () => {
    const guest = await open(pages.signIn().replace('<h1>Sign in</h1>', '<h1>Sign in</h1><button type="button" id="guest">Apply as guest</button>'));
    await expect(accountStep(failing(context(guest, { mode: 'dry-run' }), '#guest'), account, timing)).rejects.toThrow('browser gone');
    const page = await open(pages.signIn(openCreate));
    await expect(accountStep(failing(context(page, { mode: 'dry-run' }), '#sign-in'), account, timing)).rejects.toThrow('browser gone');
    const saved = services({}, new Map([[key(page), 'Saved-pass-1!']]));
    await expect(accountStep(failing(context(page, { account: saved }), '#sign-in'), account, timing)).rejects.toThrow('browser gone');
    // Before Create nothing was sent: the password goes even when the failure is not the guard's.
    const yes = services();
    await expect(accountStep(failing(context(page, { account: yes }), '#to-create'), account, timing)).rejects.toThrow('browser gone');
    expect(yes.passwords.size).toBe(0);
    await page.setContent(pages.signIn(openCreate));
    await expect(accountStep(failing(context(page, { account: yes }), '#create'), account, timing)).rejects.toThrow('browser gone');
    expect(yes.passwords.size).toBe(1);
  });

  it('creates a code-only account from a form already showing, with nothing else to fill or tick', async () => {
    const page = await open(pages.signIn(`${openCreate} document.getElementById('to-create').click();`));
    const bare: AccountSpec = { markers: ['#account'], email: 'input[name="email"]', create: '#create', code: '#code', verify: '#verify' };
    const result = await accountStep(context(page, { account: services() }), bare, timing);
    // No code field ever shows and nothing answers: a code-only account keeps no password to mention.
    expect(result).toMatchObject({ blocked: expect.not.stringContaining('Keychain') });
    expect(result).toMatchObject({ blocked: expect.stringContaining('got no answer in time') });
  });

  it('forgets nothing when a code-only create form never opens', async () => {
    const page = await open(pages.signIn());
    const codeOnly: AccountSpec = { ...account, password: undefined, verifyPassword: undefined, signIn: undefined };
    const yes = services({ keychain: () => { throw new Error('no Keychain here'); } });
    expect(await accountStep(context(page, { account: yes }), codeOnly, timing)).toMatchObject({ blocked: expect.stringContaining('did not open') });
  });
});

describe('[R49] a kit driver with an account', () => {
  const walkPages = (wall: string) => `<main id="app"><h1>Apply</h1><p>Step <span id="n">1</span> of 2</p>
    <section id="one"><label for="first">First name</label><input id="first"></section>
    <section id="two" hidden>${wall}</section>
    <button type="button" id="next">Next</button></main>
    <script>document.getElementById('next').onclick = () => { document.getElementById('one').hidden = true;
      document.getElementById('two').hidden = false; document.getElementById('n').textContent = '2'; };</script>`;
  const guestWall = `<div id="account"><h2>Sign in to continue</h2><label>Password <input type="password" name="password"></label>
    <button type="button" id="guest" onclick="document.getElementById('account').remove(); document.getElementById('two').insertAdjacentHTML('beforeend', '<div id=done>Review your application</div>')">Apply as guest</button></div>`;
  const kit = (hooks = {}) => defineDriver({ ...spec, pages: { review: ['#done'] } }, { walk: { timeoutMs: 3_000, idleMs: 150, fillTimeoutMs: 1_000 }, ...hooks });
  const run = async (driver: ReturnType<typeof kit>, ctx: RunContext) => {
    const results: StepResult[] = [];
    for await (const result of driver.steps(ctx)) results.push(result);
    return results;
  };

  it('takes the account step met mid-flow: the guest way goes on to review', async () => {
    const page = await open(walkPages(guestWall));
    const results = await run(kit({ account: timing }), context(page, { mode: 'dry-run' }));
    expect(results).toContainEqual(expect.objectContaining({ kind: 'filled', step: expect.stringContaining('account'),
      fields: [{ key: 'account', step: expect.stringContaining('account'), status: 'skipped', reason: 'applied without an account' }] }));
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
  });

  it('stops a dry run at a mid-flow sign-in, with the form filled', async () => {
    const page = await open(walkPages(`<div id="account"><h2>Sign in to continue</h2><label>Email <input name="email"></label>
      <label>Password <input type="password" name="password"></label><button type="button" id="sign-in">Sign In</button></div>`));
    const results = await run(kit({ account: timing }), context(page, { mode: 'dry-run' }));
    expect(results.at(-1)).toEqual({ kind: 'blocked', reason: 'account-required', detail: expect.stringContaining('dry run filled the form') });
  });

  it('opens the application from its posting page with default timing, past a banner it refuses', async () => {
    const page = await open(`<div id="banner"><button type="button" id="reject" onclick="this.parentElement.remove()">Reject</button></div>
      <main id="posting"><button type="button" id="open" onclick="document.getElementById('posting').remove(); document.getElementById('flow').hidden = false">Open application</button></main>
      <div id="flow" hidden>${pages.signIn().replace('<h1>Sign in</h1>', `<h1>Sign in</h1><button type="button" id="guest" onclick="${"document.getElementById('account').remove(); document.getElementById('app').hidden = false; document.getElementById('app').insertAdjacentHTML('beforeend', '<div id=done>Review</div>')"}">Apply as guest</button>`)}</div>`);
    const driver = defineDriver({ ...spec, start: ['#open'], dismiss: ['#reject'], pages: { review: ['#done'] } });
    const results = await run(driver, context(page, { mode: 'dry-run' }));
    expect(results[0]).toMatchObject({ kind: 'filled', step: 'account' });
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(await page.locator('#banner').count()).toBe(0);
  });

  it('goes on when a banner cannot be refused or the posting page stays, and fails on a guard failure', async () => {
    const page = await open(`<div id="banner"><button type="button" id="reject">Submit</button></div>
      <button type="button" id="open">Open application</button><main id="app"><div id="done">Review</div></main>`);
    const driver = defineDriver({ ...spec, start: ['#open'], dismiss: ['#reject'], pages: { review: ['#done'] } }, { account: { actionMs: 300 } });
    // "Submit" is refused by the guard: the banner stays; the start control never goes away: the walk goes on regardless.
    expect((await run(driver, context(page, { mode: 'dry-run' }))).at(-1)).toMatchObject({ kind: 'review' });
    const broken = { ...context(page, { mode: 'dry-run' }), guard: (async () => { throw new Error('browser gone'); }) as RunContext['guard'] };
    await expect(run(driver, broken)).rejects.toThrow('browser gone');
  });
});

