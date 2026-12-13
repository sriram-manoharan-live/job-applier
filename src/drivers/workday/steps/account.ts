import type { Locator } from 'playwright';
import { GuardStop } from '../../../browser/guard.ts';
import { settles } from '../../../fill/primitives/core.ts';
import { fillCheckbox, fillText } from '../../../fill/primitives/index.ts';
import { generateTenantPassword } from '../../../secrets/index.ts';
import type { AccountServices, FieldStatus } from '../../../types.ts';
import { freshErrorShown, markErrorsSeen } from '../navigator.ts';
import { byId, locate, type Root, type Selector } from '../selectors.ts';
import type { StepContext, StepFill, WorkdayStep } from './types.ts';

/** This step's own controls. Workday's ids are unverified (scope Q3): live QA confirms them. */
const selectors = {
  email: byId('email'),
  password: byId('password'),
  verifyPassword: byId('verifyPassword'),
  consent: byId('createAccountCheckbox'),
  signIn: { automationId: 'signInSubmitButton', role: 'button', name: /^\s*sign in\s*$/i },
  createSubmit: { automationId: 'createAccountSubmitButton', role: 'button', name: /^\s*create account\s*$/i },
  toCreate: byId('createAccountLink'),
  toSignIn: byId('signInLink'),
  guest: { automationId: 'guestApplyButton', role: 'button', name: /apply (manually|as a? ?guest)|continue as guest/i },
  verifyNotice: byId('verifyEmailMessage'),
  // A tenant that verifies by code shows it with the notice. Unverified ids (Q3), like the rest.
  verificationCode: byId('verificationCode'),
  verifyCode: { automationId: 'verifyCodeButton', role: 'button', name: /^\s*verify\s*$/i },
} as const satisfies Record<string, Selector>;

const marker = byId('signInContent');

/** A placeholder for a dry run, which fills the form but never submits it. It protects nothing. */
const dryRunPassword = 'Dry-run-placeholder-1!';

const blocked = (detail: string): StepFill => ({ blocked: { reason: 'account-required', detail } });
// An email's sender and subject are the sender's text: no control characters reach the terminal.
const plain = (text: string): string => text.replace(/\p{Cc}/gu, ' ');

/** A control of the form on show: both forms carry the same ids, and only one is visible. */
const shown = (root: Root, { automationId }: Selector): Locator =>
  root.locator(`[data-automation-id="${automationId}"]:visible`).first();

const isVisible = (context: StepContext, selector: Selector): Promise<boolean> =>
  locate(context.root, selector).isVisible();

async function fillForm(context: StepContext, creating: boolean, password: string): Promise<FieldStatus[]> {
  const { root, fill, profile } = context;
  const fields = [
    await fillText(fill, { key: 'account.email', input: shown(root, selectors.email), value: profile.contact.email }),
    await fillText(fill, { key: 'account.password', input: shown(root, selectors.password), value: password }),
  ];
  if (creating) {
    fields.push(await fillText(fill, {
      key: 'account.verifyPassword', input: shown(root, selectors.verifyPassword), value: password,
    }));
  }
  return fields;
}

/** Fields that did not take their value: a form like that is never submitted. */
const unfilled = (fields: readonly FieldStatus[]): boolean => fields.some((field) => field.status !== 'filled');

/** How long the step must stay gone to count as left: Workday re-renders the sign-in page in place. */
const leftQuietMs = 1_000;

type Answer = 'left' | 'notice' | 'error' | 'none';

/**
 * Clicks a sign-in or sign-up button, then reads the page's answer: the step gone (for a while,
 * not one re-render), a verification notice, an error that was not showing before, or nothing in time.
 */
async function submit(context: StepContext, button: Selector, noticeAnswers = true): Promise<Answer> {
  const { root, fill, answerTimeoutMs } = context;
  await markErrorsSeen(root);
  await fill.guard(locate(root, button), { kind: 'click' });
  let seen: Answer = 'none';
  let goneSince: number | undefined;
  await settles({ ...fill, timeoutMs: answerTimeoutMs }, async () => {
    seen = 'none';
    if (!await isVisible(context, marker)) {
      goneSince ??= Date.now();
      if (Date.now() - goneSince >= leftQuietMs) seen = 'left';
      return seen === 'left';
    }
    goneSince = undefined;
    if (noticeAnswers && await isVisible(context, selectors.verifyNotice)) seen = 'notice';
    else if (await freshErrorShown(root)) seen = 'error';
    return seen !== 'none';
  });
  return seen;
}

/** Dry run (R15, R20): fill what is shown with dummy values, try the submit so the guard refuses it. */
async function dryRun(context: StepContext, creating: boolean): Promise<StepFill> {
  await fillForm(context, creating, dryRunPassword);
  try {
    await context.fill.guard(locate(context.root, creating ? selectors.createSubmit : selectors.signIn), { kind: 'click' });
  } catch (error) {
    if (!(error instanceof GuardStop)) throw error;
    return blocked(
      `Workday needs a candidate account for ${context.tenantHost}. The dry run filled the form and stopped; ` +
      'it never signs in or creates an account. Sign in once in the browser window, then run it again.',
    );
  }
  throw new Error('The guard let an account action through in a dry run');
}

/** A click the guard refused in a live run (a native form submit, an unverifiable control) blocks the step. */
const refused = (context: StepContext): StepFill =>
  blocked(`The ${context.tenantHost} account form could not be used safely. Sign in in the browser window, then run it again.`);

const verifyYourself = (tenantHost: string): string =>
  `The account on ${tenantHost} needs its email verified. Click the link in the email yourself, then run it again.`;

const unfillable = (tenantHost: string): StepFill =>
  blocked(`The ${tenantHost} account form could not be filled. Sign in in the browser window, then run it again.`);

async function signIn(context: StepContext, creating: boolean, password: string): Promise<StepFill> {
  const { root, fill, tenantHost } = context;
  try {
    if (creating) {
      await fill.guard(locate(root, selectors.toSignIn), { kind: 'click' });
      if (!await settles(fill, async () => !await shown(root, selectors.verifyPassword).isVisible())) return unfillable(tenantHost);
    }
    const fields = await fillForm(context, false, password);
    // A password that never reached its field must not be blamed for the failed sign-in that follows.
    if (unfilled(fields)) return unfillable(tenantHost);
    const answer = await submit(context, selectors.signIn);
    if (answer === 'left') return { fields, advanced: true };
    if (answer === 'notice') return blocked(verifyYourself(tenantHost));
    if (answer === 'none') {
      return blocked(`Signing in to ${tenantHost} got no answer in time. Check the browser window, sign in there if needed, then run it again.`);
    }
    return blocked(
      `Signing in to ${tenantHost} with the saved password failed. If that password is stale, remove the Keychain ` +
      `item "job-applier:${tenantHost}" (Keychain Access, or: security delete-generic-password -s ` +
      `'job-applier:${tenantHost}'). Sign in in the browser window, then run it again.`,
    );
  } catch (error) {
    if (error instanceof GuardStop) return refused(context);
    throw error;
  }
}

/** Opens and fills the create-account form; undefined when it never showed or did not take every value. */
async function createForm(context: StepContext, creating: boolean, password: string): Promise<FieldStatus[] | undefined> {
  const { root, fill } = context;
  if (!creating) {
    await fill.guard(locate(root, selectors.toCreate), { kind: 'click' });
    // The sign-in form's inputs carry the same ids: fill nothing until the create form is up.
    if (!await settles(fill, () => shown(root, selectors.verifyPassword).isVisible())) return undefined;
  }
  const fields = await fillForm(context, true, password);
  const consent = locate(root, selectors.consent);
  if (await consent.count() > 0) {
    fields.push(await fillCheckbox(fill, { key: 'account.consent', checkbox: consent, value: true }));
  }
  return unfilled(fields) ? undefined : fields;
}

/**
 * A code the candidate's own mail delivered (R21): typed into the verification field and confirmed. The
 * Verify button counts as account creation, so a dry run never presses it.
 */
async function enterCode(context: StepContext, fields: FieldStatus[], code: string): Promise<StepFill> {
  const { root, fill, tenantHost } = context;
  const typed = await fillText(fill, { key: 'account.verificationCode', input: shown(root, selectors.verificationCode), value: code });
  if (typed.status !== 'filled') return blocked(verifyYourself(tenantHost));
  let answer: Answer;
  try {
    answer = await submit(context, selectors.verifyCode, false);
  } catch (error) {
    if (error instanceof GuardStop) return refused(context);
    throw error;
  }
  if (answer === 'left') return { fields: [...fields, typed], advanced: true };
  return blocked(answer === 'error'
    ? `${tenantHost} did not accept the verification code from your email. Enter it in the browser window, then run it again.`
    : verifyYourself(tenantHost));
}

/**
 * Only after the candidate said yes. The password is saved before it is typed, so it is never lost;
 * it is removed again wherever the account was surely not created.
 */
async function createAccount(context: StepContext, creating: boolean, account: AccountServices): Promise<StepFill> {
  const { tenantHost } = context;
  const keychain = account.keychain();
  const password = generateTenantPassword();
  await keychain.setPassword(tenantHost, password);
  let fields: FieldStatus[] | undefined;
  try {
    fields = await createForm(context, creating, password);
  } catch (error) {
    // Before Create Account nothing was sent, so the password goes.
    await keychain.deletePassword(tenantHost);
    if (error instanceof GuardStop) return refused(context);
    throw error;
  }
  if (!fields) {
    await keychain.deletePassword(tenantHost);
    return unfillable(tenantHost);
  }
  const since = new Date();
  let answer: Answer;
  try {
    answer = await submit(context, selectors.createSubmit);
  } catch (error) {
    // A failed click itself may still have reached the tenant (a refused native submit runs the
    // page's click handlers), so that password stays.
    if (error instanceof GuardStop) return refused(context);
    throw error;
  }
  if (answer === 'left') return { fields, advanced: true };
  if (answer === 'error') {
    // An error is not proof the account was refused (a server hiccup can follow a created account),
    // so the password stays: a stale one is the lesser harm, and sign-in explains how to clear it.
    return blocked(
      `${tenantHost} showed an error after Create Account. Check the browser window: if the account exists, ` +
      'sign in there and run again; if not, remove the Keychain item ' +
      `"job-applier:${tenantHost}" and create it yourself.`,
    );
  }
  if (answer === 'none') {
    return blocked(
      `Create Account on ${tenantHost} got no answer in time. Check the browser window: if the account exists, ` +
      `sign in there and run again. The generated password stays in the Keychain item "job-applier:${tenantHost}".`,
    );
  }
  // Q5: a verification link is the candidate's to open; only who sent it and what it is about is shown.
  const found = await account.verificationEmail(since);
  if (found.kind === 'code' && await isVisible(context, selectors.verificationCode)) return enterCode(context, fields, found.code);
  return blocked(found.kind === 'link'
    ? `The account on ${tenantHost} needs its email verified. Open the email from ${plain(found.sender)} with the ` +
      `subject "${plain(found.subject)}" and click its link yourself, then run it again.`
    : verifyYourself(tenantHost));
}

// Sign-in, create-account and guest apply have buttons of their own, so `fill` reports `advanced`
// and the navigator never clicks the footer Next here.
const step: WorkdayStep = {
  name: 'account',
  order: 0,
  marker,
  selectors,
  async fill(context): Promise<StepFill> {
    const { root, fill, mode, account, tenantHost, profile } = context;
    if (await isVisible(context, selectors.guest)) {
      await fill.guard(locate(root, selectors.guest), { kind: 'click' });
      if (!await settles(fill, async () => !await isVisible(context, marker))) {
        return blocked(`Applying as a guest on ${tenantHost} did not get past the sign-in page. Go on in the browser window.`);
      }
      return { fields: [{ key: 'account', step: fill.step, status: 'skipped', reason: 'guest apply' }], advanced: true };
    }
    const creating = await shown(root, selectors.verifyPassword).isVisible();
    if (mode === 'dry-run') return dryRun(context, creating);
    // Credentials belong to the tenant the candidate applied to: a redirect elsewhere gets nothing.
    if (new URL(root.url()).hostname !== tenantHost) {
      return blocked(`The page is no longer on ${tenantHost}. Check the browser window, then run it again.`);
    }
    if (!account) return blocked(`Sign in to ${tenantHost} in the browser window, then run it again.`);
    let saved: string | null;
    try {
      saved = await account.keychain().getPassword(tenantHost);
    } catch {
      return blocked(`The Keychain could not be used for ${tenantHost}. Sign in in the browser window, then run it again.`);
    }
    if (saved !== null) return signIn(context, creating, saved);
    if (!await account.confirmCreate(tenantHost, profile.contact.email)) {
      return blocked(`There is no saved account for ${tenantHost} and creating one was not confirmed.`);
    }
    return createAccount(context, creating, account);
  },
};

export default step;
