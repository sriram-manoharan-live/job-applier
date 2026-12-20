/**
 * The iCIMS candidate login (R20-R22), under the Workday account rule. iCIMS asks for an email first
 * (with its privacy consent), then a password for a known candidate, or a new account.
 *
 * - Dry run: the email is filled, the consent is left for the candidate, and pressing Next is refused
 *   by the guard: `blocked: account-required`, nothing sent.
 * - Live: a saved Keychain password signs in. Without one, an account is created only after the
 *   candidate says yes (which covers the portal's privacy consent); its password is stored in the
 *   Keychain before it is typed, and the emailed code comes from the candidate's mail (R21).
 */
import type { Frame, Locator, Page } from 'playwright';
import { GuardStop } from '../../browser/guard.ts';
import { settles } from '../../fill/primitives/core.ts';
import { fillCheckbox, fillText, type FillContext } from '../../fill/primitives/index.ts';
import type { Profile } from '../../profile/schema.ts';
import { generateTenantPassword } from '../../secrets/index.ts';
import type { AccountServices, FieldStatus, RunContext } from '../../types.ts';

type Root = Page | Frame;

export const accountSelectors = {
  emailForm: 'form#enterEmailForm',
  signInForm: 'form#loginForm',
  createForm: 'form#createAccountForm',
  email: '#email',
  consent: '#accept_gdpr',
  next: '#enterEmailSubmitButton',
  password: '#password',
  signIn: '#loginSubmitButton',
  toCreate: '#createAccountLink',
  firstName: '#firstName',
  lastName: '#lastName',
  newPassword: '#newPassword',
  confirmPassword: '#confirmPassword',
  create: '#createAccountSubmitButton',
  code: '#verificationCode',
  verify: '#verifyCodeButton',
  error: '.iCIMS_ErrorMessage:not(.NoDisplay), [role="alert"]',
} as const;

const anyStep = [accountSelectors.emailForm, accountSelectors.signInForm, accountSelectors.createForm, accountSelectors.code].join(', ');

export type AccountOutcome =
  | { kind: 'signed-in'; fields: FieldStatus[] }
  | { kind: 'blocked'; detail: string };

const blocked = (detail: string): AccountOutcome => ({ kind: 'blocked', detail });
// An email's sender and subject are the sender's text: no control characters reach the terminal.
const plain = (text: string): string => text.replace(/\p{Cc}/gu, ' ');

const visible = (root: Root, selector: string): Locator => root.locator(selector).filter({ visible: true }).first();
const showing = (root: Root, selector: string): Promise<boolean> => visible(root, selector).isVisible();

/** Whether the page is the portal's login: any of its account steps is showing. */
export const onLogin = (root: Root): Promise<boolean> => showing(root, anyStep);

interface Step {
  root: Root;
  fill: FillContext;
  host: string;
  /** How long the portal has to answer a click. */
  answerMs: number;
}

/** How long the login must stay gone to count as left (a re-render is not leaving). */
const leftQuietMs = 750;

/** The portal's messages showing now. */
const errors = (root: Root): Promise<number> => root.locator(accountSelectors.error).filter({ visible: true, hasText: /\S/ }).count();

type Answer = 'left' | 'sign-in' | 'create' | 'code' | 'error' | 'none';

/** Clicks a step's button through the guard, then reads what the portal shows next. */
async function press(step: Step, button: string): Promise<Answer> {
  const { root, fill, answerMs } = step;
  const errorsBefore = await errors(root);
  await fill.guard(visible(root, button), { kind: 'click' });
  let seen: Answer = 'none';
  let goneSince: number | undefined;
  await settles({ ...fill, timeoutMs: answerMs }, async () => {
    if (!await onLogin(root)) {
      goneSince ??= Date.now();
      seen = Date.now() - goneSince >= leftQuietMs ? 'left' : 'none';
      return seen === 'left';
    }
    goneSince = undefined;
    // What the click brought: a new error first (the step stays up with it), then the next step.
    seen = await errors(root) > errorsBefore ? 'error'
      // Verify lives inside the create form. Both stay visible until the server answers.
      : button === accountSelectors.verify ? 'none'
      : await showing(root, accountSelectors.code) ? 'code'
        : await showing(root, accountSelectors.createForm) && button !== accountSelectors.create ? 'create'
          : await showing(root, accountSelectors.signInForm) && button !== accountSelectors.signIn ? 'sign-in' : 'none';
    return seen !== 'none';
  });
  return seen;
}

/** Fills one field; a field the portal does not show is not filled. */
const typed = async (step: Step, key: string, selector: string, value: string): Promise<FieldStatus> =>
  fillText(step.fill, { key, input: visible(step.root, selector), value });

const allFilled = (fields: readonly FieldStatus[]): boolean => fields.every((field) => field.status === 'filled');

const signInYourself = (host: string) => `Sign in to ${host} in the browser window, then run apply resume.`;

/** Dry run (R15, R20): the email is filled and Next is tried, so the guard refuses it. Nothing is sent. */
async function dryRun(step: Step, profile: Profile): Promise<AccountOutcome> {
  const { root, fill, host } = step;
  const button = await showing(root, accountSelectors.next) ? accountSelectors.next
    : await showing(root, accountSelectors.signIn) ? accountSelectors.signIn : accountSelectors.create;
  if (await showing(root, accountSelectors.email)) await typed(step, 'account.email', accountSelectors.email, profile.contact.email);
  try {
    await fill.guard(visible(root, button), { kind: 'click' });
  } catch (error) {
    if (!(error instanceof GuardStop)) throw error;
    return blocked(
      `iCIMS needs a candidate account for ${host}. The dry run filled your email and stopped: it never presses Next, ` +
      'signs in, creates an account or agrees to the portal\'s privacy notice. Sign in once in the browser window, then run it again.',
    );
  }
  throw new Error('The guard let an account action through in a dry run');
}

/** The email step: the email, the consent the candidate gave by saying yes, then Next. */
async function emailStep(step: Step, profile: Profile): Promise<{ fields: FieldStatus[]; answer: Answer }> {
  const { root, fill } = step;
  const fields = [await typed(step, 'account.email', accountSelectors.email, profile.contact.email)];
  if (await showing(root, accountSelectors.consent)) {
    fields.push(await fillCheckbox(fill, { key: 'account.consent', checkbox: visible(root, accountSelectors.consent), value: true }));
  }
  if (!allFilled(fields)) return { fields, answer: 'none' };
  return { fields, answer: await press(step, accountSelectors.next) };
}

async function signIn(step: Step, password: string): Promise<AccountOutcome> {
  const { host } = step;
  const field = await typed(step, 'account.password', accountSelectors.password, password);
  if (field.status !== 'filled') return blocked(`The ${host} sign-in form could not be filled. ${signInYourself(host)}`);
  const answer = await press(step, accountSelectors.signIn);
  if (answer === 'left') return { kind: 'signed-in', fields: [field] };
  if (answer === 'code') return blocked(`${host} asks for a code to sign in. Enter it in the browser window, then run apply resume.`);
  if (answer === 'error') {
    return blocked(
      `Signing in to ${host} with the saved password failed. If that password is stale, remove the Keychain item ` +
      `"job-applier:${host}" (security delete-generic-password -s 'job-applier:${host}'). ${signInYourself(host)}`,
    );
  }
  return blocked(`Signing in to ${host} got no answer in time. ${signInYourself(host)}`);
}

/** A code from the candidate's own mail (R21), typed and confirmed. */
async function enterCode(step: Step, fields: FieldStatus[], account: AccountServices, since: Date): Promise<AccountOutcome> {
  const { host } = step;
  const yourself = `The new account on ${host} needs its email verified. Enter the code or open the link from the email yourself, then run apply resume.`;
  const found = await account.verificationEmail(since);
  if (found.kind === 'link') {
    return blocked(`The account on ${host} needs its email verified. Open the email from ${plain(found.sender)} with the ` +
      `subject "${plain(found.subject)}" and click its link yourself, then run apply resume.`);
  }
  if (found.kind !== 'code') return blocked(yourself);
  const code = await typed(step, 'account.verificationCode', accountSelectors.code, found.code);
  if (code.status !== 'filled') return blocked(yourself);
  const answer = await press(step, accountSelectors.verify);
  if (answer === 'left') return { kind: 'signed-in', fields: [...fields, code] };
  return blocked(answer === 'error' ? `${host} did not accept the code from your email. Enter it in the browser window, then run apply resume.` : yourself);
}

/** Only after the candidate said yes. The password is saved before it is typed, and removed where surely not sent. */
async function createAccount(step: Step, profile: Profile, account: AccountServices): Promise<AccountOutcome> {
  const { host } = step;
  const keychain = account.keychain();
  const password = generateTenantPassword();
  await keychain.setPassword(host, password);
  const fields = [
    await typed(step, 'account.firstName', accountSelectors.firstName, profile.person.firstName),
    await typed(step, 'account.lastName', accountSelectors.lastName, profile.person.lastName),
    await typed(step, 'account.password', accountSelectors.newPassword, password),
    await typed(step, 'account.confirmPassword', accountSelectors.confirmPassword, password),
  ];
  if (!allFilled(fields)) {
    // Nothing was sent: the password goes.
    await keychain.deletePassword(host);
    return blocked(`The ${host} account form could not be filled. Create the account yourself in the browser window, then run apply resume.`);
  }
  const since = new Date();
  const answer = await press(step, accountSelectors.create);
  if (answer === 'left') return { kind: 'signed-in', fields };
  if (answer === 'code') return enterCode(step, fields, account, since);
  // Not proof the account was refused: the password stays, and the message says where it is.
  return blocked(
    `Create Account on ${host} ${answer === 'error' ? 'showed an error' : 'got no answer in time'}. Check the browser window: ` +
    `if the account exists, sign in there and run apply resume; the generated password is in the Keychain item "job-applier:${host}".`,
  );
}

async function live(step: Step, profile: Profile, account: AccountServices | undefined): Promise<AccountOutcome> {
  const { root, host } = step;
  // Credentials belong to the portal the candidate applied to: a redirect elsewhere gets nothing.
  if (new URL(root.url()).hostname !== host) return blocked(`The page is no longer on ${host}. Check the browser window, then run it again.`);
  if (!account) return blocked(signInYourself(host));
  let saved: string | null;
  try {
    saved = await account.keychain().getPassword(host);
  } catch {
    return blocked(`The Keychain could not be used for ${host}. ${signInYourself(host)}`);
  }
  if (saved === null && !await account.confirmCreate(host, profile.contact.email)) {
    return blocked(`There is no saved account for ${host} and creating one was not confirmed. ${signInYourself(host)}`);
  }
  const fields: FieldStatus[] = [];
  let answer: Answer = await showing(root, accountSelectors.createForm) ? 'create'
    : await showing(root, accountSelectors.signInForm) ? 'sign-in' : 'none';
  if (await showing(root, accountSelectors.emailForm)) {
    const email = await emailStep(step, profile);
    fields.push(...email.fields);
    answer = email.answer;
    if (answer === 'left') return { kind: 'signed-in', fields };
  }
  if (saved !== null) {
    if (answer !== 'sign-in') return blocked(`The ${host} sign-in form did not show. ${signInYourself(host)}`);
    const outcome = await signIn(step, saved);
    return outcome.kind === 'signed-in' ? { kind: 'signed-in', fields: [...fields, ...outcome.fields] } : outcome;
  }
  if (answer === 'sign-in') answer = await press(step, accountSelectors.toCreate);
  if (answer !== 'create') return blocked(`The ${host} account form did not show. Create the account yourself in the browser window, then run apply resume.`);
  const outcome = await createAccount(step, profile, account);
  return outcome.kind === 'signed-in' ? { kind: 'signed-in', fields: [...fields, ...outcome.fields] } : outcome;
}

/** Gets past the portal's login, or says why not. Each refused click is the candidate's to make. */
export async function signInToPortal(ctx: RunContext, options: { answerMs?: number; timeoutMs?: number } = {}): Promise<AccountOutcome> {
  const root = ctx.frame ?? ctx.page;
  const step: Step = {
    root, host: new URL(ctx.target.applyUrl).hostname, answerMs: options.answerMs ?? 15_000,
    fill: { guard: ctx.guard, step: 'account', ...(options.timeoutMs !== undefined && { timeoutMs: options.timeoutMs }) },
  };
  const profile = ctx.profile as Profile;
  if (ctx.mode === 'dry-run') return dryRun(step, profile);
  try {
    return await live(step, profile, ctx.account);
  } catch (error) {
    // A click the guard refused in a live run (an unverifiable control) is the candidate's to make.
    if (error instanceof GuardStop) return blocked(`The ${step.host} sign-in could not be done safely. ${signInYourself(step.host)}`);
    throw error;
  }
}
