import type { Locator } from 'playwright';
import type { SubmitAuthorization } from '../browser/authorization.ts';
import { GuardStop } from '../browser/guard.ts';
import type { CommandIo } from '../cli/commands/types.ts';
import { createLineAsker, plain, type LineAsker } from '../cli/prompt.ts';
import { readVerificationCode, type MailProvider } from '../email/index.ts';
import type { HomePaths } from '../home/layout.ts';
import { verificationPolicy, type MockAtsGrant } from '../browser/mock-ats.ts';
import { Tracker } from '../tracker/index.ts';
import { appendAudit, type ApplicationState, type ApplicationStore } from '../state/index.ts';
import { stringLeaves } from '../log/index.ts';
import type { AtsDriver, AtsTarget, RunContext, RunMode, SubmitContext, SubmitResult } from '../types.ts';
import { failed, type Ask, type Reported } from './channel.ts';
import { expectedCompany, refusal, type Confirmation, type SubmissionAuthority } from './gate.ts';
import type { OwnedLimit } from './owned.ts';
import { aiReview, usedAiAnswers } from '../ai/gate.ts';
import { listAiAnswers } from '../ai/review.ts';
import { reviewOnTerminal } from '../ai/terminal.ts';
import type { ProfileSource } from '../profile/source.ts';

/** Everything the review window's process holds that a submission needs. */
export interface LiveSession {
  sessionId: string;
  appId: string;
  target: AtsTarget;
  mode: RunMode;
  profile: { dummy?: boolean };
  driver: AtsDriver;
  /** Built with the authority's `consume`; the authority itself never leaves this session. */
  context: RunContext;
  authority: SubmissionAuthority;
  store: ApplicationStore;
  home: HomePaths;
  /** The bank the application was filled from, so AI answers can be reviewed in this window (R56). */
  source?: ProfileSource;
  /** Absent when the configured provider could not be set up: the candidate types the code. */
  emailClient: MailProvider | undefined;
  now: () => Date;
  isAlive: (pid: number) => boolean;
  /** R33: the board the test-owned profile is bound to; absent for any other profile. */
  owned?: OwnedLimit | undefined;
  /** One submission at a time. */
  busy: boolean;
  /**
   * Set once a driver has asked for the submit token, so the click may have happened. From then on this
   * window never clicks again, even when the outcome was an error or could not be recorded.
   */
  spent: boolean;
  /** R32: the loopback mock ATS this dummy-profile session runs against. */
  mock?: MockAtsGrant;
}

type AuditOutcome = 'submitted' | 'blocked' | 'error' | 'declined';

async function audit(live: LiveSession, outcome: AuditOutcome, by?: 'tool' | 'candidate'): Promise<void> {
  const { appId, target } = live;
  await appendAudit(live.home, { appId, ats: target.ats, jobId: target.jobId, timestamp: live.now().toISOString(), outcome, ...(by && { by }) });
}

/**
 * The tracker can be rebuilt from the state and the audit entry, so a failure never changes what the candidate is
 * told; it goes to the step log, as the pipeline's own tracker failures do. Even that log failing is ignored.
 */
async function trackSubmit(live: LiveSession, sent: ApplicationState): Promise<void> {
  const failure = await new Tracker(live.home).quietly((tracker) => tracker.recordOutcome(sent));
  if (!failure) return;
  try {
    const logger = await live.store.stepLogger(live.appId, { sensitiveValues: stringLeaves(live.profile) });
    logger.warn({ step: 'tracker', status: 'failed', msg: `tracker: ${failure}` });
  } catch {
    // Nowhere left to say so: the submission itself already happened and was audited.
  }
}

const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Submitting failed.';

/** A refusal is an attempt too: it is recorded, and the candidate is told why. */
async function refuse(live: LiveSession, message: string): Promise<Reported> {
  await audit(live, 'blocked');
  return { kind: 'blocked', step: 'submit', message };
}

/** A token that can be asked for once. */
function singleUse(live: LiveSession, onIssue?: () => void): SubmitContext['authorize'] {
  let used = false;
  return async (target: Locator, operation = 'click'): Promise<SubmitAuthorization> => {
    if (used) throw new Error('A submission authorization can only be requested once');
    used = true;
    live.spent = true;
    onIssue?.();
    return live.authority.issue(target, operation);
  };
}

/**
 * R17. Checks every condition again inside the session that holds the browser, then lets the driver
 * click submit with the one token only this function can mint. Every attempt ends in one audit entry.
 */
export async function attemptSubmit(live: LiveSession, confirmation: Confirmation, ask: Ask): Promise<Reported> {
  if (live.busy) return refuse(live, 'A submission is already in progress.');
  live.busy = true;
  try {
    const state = await live.store.load(live.appId);
    const why = refusal({
      profile: live.profile, mode: live.mode, state, confirmation, isAlive: live.isAlive,
      current: { id: live.sessionId, pid: process.pid }, ...(live.mock && { mock: live.mock }), ...(live.owned && { owned: live.owned }),
      ...(state && { ai: await aiReview(live.home, state) }),
    });
    if (why) return await refuse(live, why);
    // Even when the state could not say so: the click may have happened.
    if (live.spent) {
      return await refuse(live, 'A submission was already attempted in this window: check the page, and start a new run if it was not sent.');
    }
    const { driver } = live;
    if (!driver.submitApplication) return await refuse(live, 'This application system has no automatic submit: click Submit in the open window.');
    // Mail only counts if it arrived after the click: the clock is read when the token is handed out, the
    // last moment before it, not when the driver starts looking for the button.
    let trigger = live.now();
    let result: SubmitResult;
    try {
      result = await driver.submitApplication({ ...live.context, authorize: singleUse(live, () => { trigger = live.now(); }) });
    } catch (error) {
      await audit(live, error instanceof GuardStop ? 'blocked' : 'error');
      return failed(errorMessage(error));
    }
    if (result.kind === 'failed') {
      await audit(live, 'error');
      return failed(result.detail);
    }
    // The click cannot be undone, so it is recorded before anything that can still go wrong.
    await audit(live, 'submitted', 'tool');
    const sent = await live.store.update(live.appId, { finished: true, lastResult: { status: 'submitted', step: 'submit' } });
    await trackSubmit(live, sent);
    if (result.kind === 'submitted') return submitted;
    // The application is sent whatever happens next, so the candidate is told so and can finish by hand.
    return await verify(live, result, trigger, ask).catch((error: unknown) => unverified(errorMessage(error)));
  } catch (error) {
    return failed(errorMessage(error));
  } finally {
    live.busy = false;
  }
}

/**
 * R34: the candidate clicked Submit in the open window themselves. Recorded like a submission by this tool, and
 * this window never clicks afterwards. Returns false when a submission is already under way or recorded.
 */
export async function recordCandidateSubmit(live: LiveSession): Promise<boolean> {
  if (live.busy || live.spent) return false;
  live.busy = true;
  live.spent = true;
  try {
    await audit(live, 'submitted', 'candidate');
    await trackSubmit(live, await live.store.update(live.appId, { finished: true, lastResult: { status: 'submitted', step: 'submit' } }));
    return true;
  } finally {
    live.busy = false;
  }
}

/** R34: the window closed with nothing sent: recorded, so the outcome of a declined application is in the log. */
export async function recordDeclined(live: LiveSession): Promise<boolean> {
  if (live.busy || live.spent || (await live.store.load(live.appId))?.finished) return false;
  await audit(live, 'declined');
  return true;
}

const submitted: Reported = { kind: 'review', step: 'submitted', message: 'Submitted.' };

const unverified = (detail: string): Reported => ({
  kind: 'needs-input', step: 'verification',
  message: `Submitted, but the verification step did not finish (${detail}). Enter the code from your email in the open window.`,
});

/** R21: the code from the candidate's mail, or the candidate's own, for the ATS's verification step. */
async function verify(
  live: LiveSession, step: Extract<SubmitResult, { kind: 'verification' }>, trigger: Date, ask: Ask,
): Promise<Reported> {
  const { driver } = live;
  // The mock's own allowlist entry replaces the driver's only on the loopback mock.
  const policy = verificationPolicy(driver, live.mock);
  const found = policy && live.emailClient
    ? await readVerificationCode(policy, trigger, { client: live.emailClient })
    : { kind: 'ask-candidate' as const };
  if (found.kind === 'link') {
    // Only who sent it (a subject can carry the candidate's name); the link is the candidate's to open.
    return {
      kind: 'needs-input', step: 'verification',
      message: `Submitted. The site sent a verification link instead of a code. Open the verification email from ` +
        `${plain(found.sender)} and click its link yourself.`,
    };
  }
  const code = found.kind === 'code' ? found.code : (await ask('Verification code from your email: '))?.trim();
  if (!code) {
    return {
      kind: 'needs-input', step: 'verification',
      message: 'Submitted. Enter the verification code from your email in the open window to finish.',
    };
  }
  const entered = await step.enter(code, singleUse(live));
  return entered.kind === 'submitted' ? submitted : unverified(entered.detail);
}

/**
 * R56: the application's unreviewed AI answers, listed for the candidate to accept or edit before the confirmation.
 * Rejecting is not offered here: the form already holds the answer (edit it instead, then refill).
 */
async function reviewAiFirst(live: LiveSession, io: CommandIo, asker: LineAsker): Promise<void> {
  const state = await live.store.load(live.appId);
  if (!state || !live.source) return;
  const used = (await usedAiAnswers(live.home, state)).filter(({ record }) => !record.reviewed);
  if (!used.length) return;
  const items = (await listAiAnswers(live.home, live.source, { unreviewedOnly: true }))
    .filter((item) => used.some(({ scope, key }) => scope === item.scope && key === item.key));
  io.output.write(`This application uses ${used.length} AI answer(s) you have not reviewed. Accept or edit each before submitting:\n`);
  const tally = await reviewOnTerminal(items, { home: live.home, source: live.source, io, asker, allowReject: false, now: live.now });
  if (tally.edited) io.output.write('Edited answers are saved; the form still shows the old text. Close this window and run `apply resume <appId>` to refill.\n');
}

/**
 * The prompt in the review session itself (R17): retype the company name and job ID. It ends when the
 * window closes, which also ends the input, or after a submission.
 */
export async function promptSubmit(live: LiveSession, io: CommandIo, closed: Promise<void>): Promise<void> {
  const asker = createLineAsker(io);
  void closed.then(asker.close);
  // The review summary is printed first.
  await new Promise((resolve) => setTimeout(resolve, 0));
  try {
    await reviewAiFirst(live, io, asker);
    for (;;) {
      io.output.write(`To submit, retype the company name (${expectedCompany(live.target)}) and job ID ` +
        `(${live.target.jobId}). Close the window to finish without submitting.\n`);
      const company = await asker.ask('Company name: ');
      if (company === undefined) return;
      const jobId = await asker.ask('Job ID: ');
      if (jobId === undefined) return;
      const outcome = await attemptSubmit(live, { company, jobId }, asker.ask);
      io.output.write(`${outcome.message}\n`);
      // Only a refusal the candidate can correct by retyping asks again; after a click there is nothing to retry.
      if (outcome.kind !== 'blocked' || live.spent || (await live.store.load(live.appId))?.finished) return;
    }
  } finally {
    asker.close();
  }
}
