import type { Locator } from 'playwright';
import { GuardStop } from '../../../browser/guard.ts';
import { settles } from '../../../fill/primitives/core.ts';
import { fillCheckbox, fillText } from '../../../fill/primitives/index.ts';
import { generateTenantPassword } from '../../../secrets/index.ts';
import type { FieldStatus } from '../../../types.ts';
import { byId, common, locate, type Root, type Selector } from '../selectors.ts';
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

/** The page's answer to a sign-in or sign-up: the step gone, a verification notice, an error, or nothing yet. */
async function answerOf(context: StepContext): Promise<'left' | 'notice' | 'error' | 'none'> {
  let seen: 'left' | 'notice' | 'error' | 'none' = 'none';
  await settles(context.fill, async () => {
    if (!await isVisible(context, marker)) seen = 'left';
    else if (await isVisible(context, selectors.verifyNotice)) seen = 'notice';
    else if (await isVisible(context, common.errorMessage)) seen = 'error';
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

async function signIn(context: StepContext, creating: boolean, password: string): Promise<StepFill> {
  const { root, fill, tenantHost } = context;
  try {
    if (creating) {
      await fill.guard(locate(root, selectors.toSignIn), { kind: 'click' });
      await settles(fill, async () => !await shown(root, selectors.verifyPassword).isVisible());
    }
    const fields = await fillForm(context, false, password);
    await fill.guard(locate(root, selectors.signIn), { kind: 'click' });
    const answer = await answerOf(context);
    if (answer === 'left') return { fields, advanced: true };
    if (answer === 'notice') return blocked(verifyYourself(tenantHost));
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

/**
 * Only after the candidate said yes. The password is saved before it is typed, so it is never lost;
 * it is removed again wherever the account was surely not created.
 */
async function createAccount(context: StepContext, creating: boolean): Promise<StepFill> {
  const { root, fill, account, tenantHost } = context;
  const keychain = account!.keychain();
  const password = generateTenantPassword();
  await keychain.setPassword(tenantHost, password);
  const forget = () => keychain.deletePassword(tenantHost);
  let fields: FieldStatus[];
  let since: Date;
  let clicked = false;
  try {
    if (!creating) await fill.guard(locate(root, selectors.toCreate), { kind: 'click' });
    fields = await fillForm(context, true, password);
    if (await locate(root, selectors.consent).count() > 0) {
      fields.push(await fillCheckbox(fill, { key: 'account.consent', checkbox: locate(root, selectors.consent), value: true }));
    }
    since = new Date();
    clicked = true;
    await fill.guard(locate(root, selectors.createSubmit), { kind: 'click' });
  } catch (error) {
    // Before Create Account nothing was sent, so the password goes. A failed click itself may still
    // have reached the tenant (a refused native submit runs the page's click handlers), so it stays.
    if (!clicked) await forget();
    if (error instanceof GuardStop) return refused(context);
    throw error;
  }
  const answer = await answerOf(context);
  if (answer === 'left') return { fields, advanced: true };
  if (answer === 'error') {
    await forget();
    return blocked(`${tenantHost} did not accept the new account. Create it in the browser window.`);
  }
  // Q5: a verification link is the candidate's to open; only who sent it and what it is about is shown.
  const found = await account!.verificationEmail(since);
  return blocked(found.kind === 'link'
    ? `The account on ${tenantHost} needs its email verified. Open the email from ${plain(found.sender)} with the ` +
      `subject "${plain(found.subject)}" and click its link yourself, then run it again.`
    : verifyYourself(tenantHost));
}

/** The Keychain's password for the tenant, or why there is none to use. */
async function savedPassword(context: StepContext): Promise<{ password: string | null } | { unavailable: true }> {
  try {
    return { password: await context.account!.keychain().getPassword(context.tenantHost) };
  } catch {
    return { unavailable: true };
  }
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
    if (!account) return blocked(`Sign in to ${tenantHost} in the browser window, then run it again.`);
    const saved = await savedPassword(context);
    if ('unavailable' in saved) {
      return blocked(`The Keychain could not be used for ${tenantHost}. Sign in in the browser window, then run it again.`);
    }
    if (saved.password !== null) return signIn(context, creating, saved.password);
    if (!await account.confirmCreate(tenantHost, profile.contact.email)) {
      return blocked(`There is no saved account for ${tenantHost} and creating one was not confirmed.`);
    }
    return createAccount(context, creating);
  },
};

export default step;
