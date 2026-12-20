/**
 * The kit's account step (R20–R22), the Workday rule for every spec that names an account:
 *
 * - a guest way in (apply without an account) is taken first, in every mode;
 * - a dry run fills the form showing with the email and a placeholder password, then tries its button
 *   so the guard refuses it: the run stops at `blocked: account-required`, nothing sent;
 * - a live run signs in with the Keychain's password, or, only after the candidate's yes, creates the
 *   account with a generated password saved to the Keychain first, and enters the code the ATS mails
 *   (read through the candidate's mail provider; without one the candidate is asked).
 *
 * The Keychain entry is per tenant: one host (recruiting.ultipro.com) serves every employer, so the key
 * is the host and the tenant (`accountKey`).
 */
import type { Frame, Locator, Page } from 'playwright';
import { GuardStop } from '../../browser/guard.ts';
import { hasVisibleRecaptcha } from '../../browser/page-scripts/recaptcha.ts';
import { getProfileValue } from '../../fill/match/index.ts';
import { settles, type FillContext } from '../../fill/primitives/core.ts';
import { fillCheckbox, fillSelect, fillText } from '../../fill/primitives/index.ts';
import type { Profile } from '../../profile/schema.ts';
import { generateTenantPassword } from '../../secrets/index.ts';
import type { AccountServices, AtsTarget, FieldStatus, RunContext } from '../../types.ts';
import { markAll } from './page-scripts/rows.ts';
import type { AccountSpec } from './spec.ts';

export type AccountResult =
  | { fields: FieldStatus[]; advanced: true }
  | { fields: FieldStatus[]; blocked: string };

export interface AccountTiming {
  /** Each browser action, and a form showing after a click. */
  actionMs?: number;
  /** The ATS's answer to sign-in, create or verify. */
  answerMs?: number;
  /** How long the account step must stay gone to count as left (a sign-in page re-renders in place). */
  quietMs?: number;
}

/** A placeholder for a dry run, which fills the form but never sends it. It protects nothing. */
export const dryRunPassword = 'Dry-run-placeholder-1!';

/** Where a tenant's password is kept: its host, and its tenant when one host serves many. */
export function accountKey(target: Pick<AtsTarget, 'applyUrl' | 'tenant'>): string {
  const host = new URL(target.applyUrl).hostname;
  return target.tenant ? `${host}/${target.tenant.toLowerCase()}` : host;
}

// An email's sender and subject are the sender's text: no control characters reach the terminal.
const plain = (text: string): string => text.replace(/\p{Cc}/gu, ' ');

type Root = Page | Frame;
// The control on show: a single-page app can keep a hidden copy of a form (sign-in beside sign-up).
const control = (root: Root, selector: string): Locator => root.locator(selector).filter({ visible: true }).first();
const visible = async (root: Root, selector: string | undefined): Promise<boolean> =>
  selector !== undefined && await control(root, selector).isVisible();
const hostOf = (page: Page): string => new URL(page.url()).hostname;

/** Whether the account step shows on `root` (the page, or its application frame): the ATS's sign-in host, or a marker. */
export async function accountShowing(page: Page, account: AccountSpec, root: Root = page): Promise<boolean> {
  if (account.hosts?.includes(hostOf(page))) return true;
  for (const marker of account.markers) if (await visible(root, marker)) return true;
  return false;
}

const seenAttribute = 'data-sf-alert-seen';

/** Marks the alerts showing now, so only a new one counts as the answer to a click. */
const markAlertsSeen = (root: Root): Promise<void> => markAll(root.locator('[role="alert"]'), seenAttribute);

const freshAlert = async (root: Root): Promise<boolean> =>
  await root.locator(`[role="alert"]:not([${seenAttribute}]):visible`).filter({ hasText: /\S/ }).count() > 0;

type Answer = 'left' | 'code' | 'error' | 'none';

interface Step {
  ctx: RunContext;
  root: Root;
  account: AccountSpec;
  fill: FillContext;
  key: string;
  timing: Required<AccountTiming>;
}

/** Clicks `button`, then reads the ATS's answer: the step gone (for a while), the code field, a new error, or nothing in time. */
async function press(step: Step, button: string, expectCode: boolean): Promise<Answer> {
  const { root, account, fill, timing } = step;
  await markAlertsSeen(root);
  await fill.guard(control(root, button), { kind: 'click' });
  let seen: Answer = 'none';
  let goneSince: number | undefined;
  await settles({ ...fill, timeoutMs: timing.answerMs }, async () => {
    seen = 'none';
    if (!await accountShowing(step.ctx.page, account, root)) {
      goneSince ??= Date.now();
      if (Date.now() - goneSince >= timing.quietMs) seen = 'left';
      return seen === 'left';
    }
    goneSince = undefined;
    if (expectCode && await visible(root, account.code)) seen = 'code';
    else if (await freshAlert(root)) seen = 'error';
    return seen !== 'none';
  });
  return seen;
}

const filled = (fields: readonly FieldStatus[]): boolean => fields.every((field) => field.status === 'filled');

/** Types the form's own fields: email, password (and its repeat), and the names or phone it asks for. */
async function fillForm(step: Step, password: string | undefined, creating: boolean): Promise<FieldStatus[]> {
  const { root, account, fill, ctx } = step;
  const profile = ctx.profile as Profile;
  const fields = [await fillText(fill, { key: 'account.email', input: control(root, account.email), value: profile.contact.email })];
  if (password !== undefined && account.password) {
    fields.push(await fillText(fill, { key: 'account.password', input: control(root, account.password), value: password }));
  }
  if (creating && password !== undefined && await visible(root, account.verifyPassword)) {
    fields.push(await fillText(fill, { key: 'account.verifyPassword', input: control(root, account.verifyPassword!), value: password }));
  }
  if (creating) {
    for (const [selector, path] of Object.entries(account.fields ?? {})) {
      const value = getProfileValue(profile, path);
      if (typeof value !== 'string' || value === '' || !await visible(root, selector)) continue;
      const input = control(root, selector);
      // A country is often a select (SuccessFactors' Country/Region of Residence).
      const select = await input.locator('xpath=self::select').count() > 0;
      fields.push(select
        ? await fillSelect(fill, { key: `account.${path}`, select: input, value })
        : await fillText(fill, { key: `account.${path}`, input, value }));
    }
  }
  return fields;
}

const blocked = (fields: FieldStatus[], detail: string): AccountResult => ({ fields, blocked: detail });

/** `work`, or `refused()` when the guard stops one of its actions; any other failure is not the guard's and goes on up. */
async function guarded<T>(work: () => Promise<T>, refused: () => T | Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof GuardStop) return await refused();
    throw error;
  }
}

/** Dry run: fill what is shown with the email and a placeholder, try its button so the guard refuses it (R15, R20). */
async function dryRun(step: Step, signingIn: boolean): Promise<AccountResult> {
  const { root, account, fill, key } = step;
  // Within the ATS's longest password, so its own policy check has nothing to flag.
  const fields = await fillForm(step, account.password ? dryRunPassword.slice(0, account.passwordLength) : undefined, !signingIn);
  const stopped = await guarded(async () => {
    await fill.guard(control(root, signingIn ? account.signIn! : account.create), { kind: 'click' });
    return false;
  }, () => true);
  if (!stopped) throw new Error('The guard let an account action through in a dry run');
  return blocked(fields,
    `This application needs a candidate account on ${key}. The dry run filled the form and stopped; it never signs in, ` +
    'creates an account or asks for a code. Sign in once in the browser window, or run it live to create the account.');
}

const refused = (step: Step, fields: FieldStatus[]): AccountResult =>
  blocked(fields, `The account form on ${step.key} could not be used safely. Sign in in the browser window, then run it again.`);

const verifyYourself = (key: string): string =>
  `The account on ${key} needs its email verified. Enter the code or open the link from the email yourself, then run it again.`;

async function signIn(step: Step, password: string): Promise<AccountResult> {
  const { key } = step;
  const fields = await fillForm(step, password, false);
  // A password that never reached its field must not be blamed for the failed sign-in that follows.
  if (!filled(fields)) return blocked(fields, `The ${key} sign-in form could not be filled. Sign in in the browser window, then run it again.`);
  const answer = await press(step, step.account.signIn!, false);
  if (answer === 'left') return { fields, advanced: true };
  if (answer === 'none') return blocked(fields, `Signing in to ${key} got no answer in time. Check the browser window, then run it again.`);
  return blocked(fields,
    `Signing in to ${key} with the saved password failed. If that password is stale, remove the Keychain item ` +
    `"job-applier:${key}" (Keychain Access, or: security delete-generic-password -s 'job-applier:${key}'). ` +
    'Sign in in the browser window, then run it again.');
}

/** A code from the candidate's own mail (R21), typed and confirmed. Verify counts as creating the account. */
async function enterCode(step: Step, fields: FieldStatus[], services: AccountServices, since: Date): Promise<AccountResult> {
  const { root, account, fill, key } = step;
  const found = await services.verificationEmail(since);
  if (found.kind === 'link') {
    return blocked(fields, `The account on ${key} needs its email verified. Open the email from ${plain(found.sender)} with the ` +
      `subject "${plain(found.subject)}" and click its link yourself, then run it again.`);
  }
  if (found.kind !== 'code') return blocked(fields, verifyYourself(key));
  const typed = await fillText(fill, { key: 'account.verificationCode', input: control(root, account.code!), value: found.code });
  if (typed.status !== 'filled') return blocked(fields, verifyYourself(key));
  const answer = await press(step, account.verify!, false);
  if (answer === 'left') return { fields: [...fields, typed], advanced: true };
  return blocked(fields, answer === 'error'
    ? `${key} did not accept the verification code from your email. Enter it in the browser window, then run it again.`
    : verifyYourself(key));
}

/** Opens the terms and presses their Accept, after the candidate's yes to them (`confirmCreate`). */
async function acceptTerms(step: Step, open: string, accept: string): Promise<FieldStatus> {
  const { root, fill } = step;
  const status = (ok: boolean): FieldStatus => ok
    ? { key: 'account.consent', step: 'account', status: 'filled' }
    : { key: 'account.consent', step: 'account', status: 'mismatch', reason: 'the terms did not open or close' };
  await fill.guard(control(root, open), { kind: 'click' });
  if (!await settles(fill, () => visible(root, accept))) return status(false);
  await fill.guard(control(root, accept), { kind: 'click' });
  return status(await settles(fill, async () => !await visible(root, accept)));
}

/**
 * Only after the candidate's yes. A password is saved before it is typed, so it is never lost, and removed
 * again wherever the account was surely not created (nothing was sent).
 */
async function create(step: Step, services: AccountServices): Promise<AccountResult> {
  const { root, account, fill, key } = step;
  const keychain = account.password ? services.keychain() : undefined;
  const password = keychain ? generateTenantPassword(account.passwordLength) : undefined;
  if (keychain) await keychain.setPassword(key, password!);
  const forget = async () => { if (keychain) await keychain.deletePassword(key); };
  const opened = async (): Promise<FieldStatus[] | AccountResult> => {
    if (account.toCreate && !await visible(root, account.create)) {
      await fill.guard(control(root, account.toCreate), { kind: 'click' });
      if (!await settles(fill, () => visible(root, account.create))) {
        return blocked([], `The ${key} create-account form did not open. Create the account in the browser window, then run it again.`);
      }
    }
    const typed = await fillForm(step, password, true);
    if (account.consent && await visible(root, account.consent)) {
      typed.push(account.consentAccept
        ? await acceptTerms(step, account.consent, account.consentAccept)
        : await fillCheckbox(fill, { key: 'account.consent', checkbox: control(root, account.consent), value: true }));
    }
    return typed;
  };
  // Until Create is pressed nothing was sent, so the password goes on every way out, a thrown error included.
  const form = await guarded(opened, () => refused(step, [])).catch(async (error: unknown) => { await forget(); throw error; });
  if (!Array.isArray(form)) {
    await forget();
    return form;
  }
  const fields = form;
  if (!filled(fields)) {
    await forget();
    return blocked(fields, `The ${key} create-account form could not be filled. Create the account in the browser window, then run it again.`);
  }
  const since = new Date();
  // A refused click may still have reached the ATS (a native submit runs the page's handlers): the password stays.
  const answer = await guarded(() => press(step, account.create, account.code !== undefined), () => 'refused' as const);
  if (answer === 'refused') return refused(step, fields);
  if (answer === 'left') return { fields, advanced: true };
  if (answer === 'code') return await enterCode(step, fields, services, since);
  const kept = keychain ? ` The generated password stays in the Keychain item "job-applier:${key}".` : '';
  return blocked(fields, answer === 'error'
    ? `${key} showed an error after creating the account. Check the browser window: if the account exists, sign in there and run again.${kept}`
    : `Creating the account on ${key} got no answer in time. Check the browser window, then run it again.${kept}`);
}

/** The account step showing on `root` now: guest, dry run, sign-in or create, as the rule says. */
export async function accountStep(ctx: RunContext, account: AccountSpec, timing: AccountTiming = {}): Promise<AccountResult> {
  const root = ctx.frame ?? ctx.page;
  const { actionMs = 5_000, answerMs = 15_000, quietMs = 1_000 } = timing;
  const fill: FillContext = { guard: ctx.guard, step: 'account', timeoutMs: actionMs };
  const step: Step = { ctx, root, account, fill, key: accountKey(ctx.target), timing: { actionMs, answerMs, quietMs } };
  if (await visible(root, account.guest)) {
    return await guarded(async () => {
      await fill.guard(control(root, account.guest!), { kind: 'click' });
      if (!await settles(fill, async () => !await accountShowing(ctx.page, account, root))) {
        return blocked([], `Applying without an account on ${step.key} did not get past the account page. Go on in the browser window.`);
      }
      return { fields: [{ key: 'account', step: 'account', status: 'skipped', reason: 'applied without an account' }], advanced: true };
    }, () => refused(step, []));
  }
  const signingIn = await visible(root, account.signIn);
  // The mock runs live paths under its own guard; anywhere else a dry run never reaches an account.
  if (ctx.mode === 'dry-run' || !ctx.account) {
    if (ctx.mode === 'dry-run') return await dryRun(step, signingIn);
    return blocked([], `Sign in to ${step.key} in the browser window, then run it again.`);
  }
  // A captcha on the account form is the candidate's to solve: pressing on would only fail (SuccessFactors' sign-in).
  if (await hasVisibleRecaptcha(ctx.page)) {
    return blocked([], `The account form on ${step.key} asks you to prove you are not a robot. Sign in in the browser window, then run it again.`);
  }
  const host = hostOf(ctx.page);
  const own = new URL(ctx.target.applyUrl).hostname;
  // Credentials belong to the ATS the candidate applied through: a redirect elsewhere gets nothing.
  if (host !== own && !account.hosts?.includes(host)) {
    return blocked([], `The page is no longer on ${own}. Check the browser window, then run it again.`);
  }
  if (account.password) {
    let saved: string | null;
    try {
      saved = await ctx.account.keychain().getPassword(step.key);
    } catch {
      return blocked([], `The Keychain could not be used for ${step.key}. Sign in in the browser window, then run it again.`);
    }
    if (saved !== null) {
      if (!signingIn) return blocked([], `Sign in to ${step.key} in the browser window with your saved account, then run it again.`);
      return await guarded(() => signIn(step, saved), () => refused(step, []));
    }
  }
  const email = (ctx.profile as Profile).contact.email;
  if (!await ctx.account.confirmCreate(step.key, email)) {
    return blocked([], `There is no saved account for ${step.key} and creating one was not confirmed.`);
  }
  return await create(step, ctx.account);
}
