import { randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import type { BrowserContext, Frame, Page } from 'playwright';
import { detectChallenge } from '../browser/challenge.ts';
import { createActionGuard, GuardStop } from '../browser/guard.ts';
import { launchBrowser, type BrowserOptions } from '../browser/launcher.ts';
import { captureScreenshot } from '../browser/screenshots.ts';
import type { CommandOutcome } from '../cli/commands/types.ts';
import { detect } from '../detect/index.ts';
import { loadDriver } from '../drivers/registry.ts';
import { ensureHome, resolveHomeRoot, type HomePaths } from '../home/layout.ts';
import { createRedactor, stringLeaves, type Logger } from '../log/index.ts';
import { getJobHints } from '../metadata/index.ts';
import { applicationProfileFingerprint, type LoadedProfile } from '../profile/index.ts';
import { resolve } from '../resolve/index.ts';
import { appIdSchema } from '../state/schema.ts';
import {
  acquireApplicationLock, applicationId, ApplicationLockBusy, ApplicationStore,
  type ApplicationState, type ReleaseLock,
} from '../state/index.ts';
import type { AtsDriver, AtsName, AtsTarget, BlockedReason, FieldStatus, RunMode, StepResult } from '../types.ts';
import { signals, waitForClose } from './hold.ts';

export type Stage = 'resolve' | 'detect' | 'fill' | 'review';

export interface RunOptions {
  /** The last stage to run. `review` is the whole pipeline. */
  until: Stage;
  mode: RunMode;
  headless: boolean;
  profile: LoadedProfile;
}

export interface EngineDeps {
  resolve: typeof resolve;
  getJobHints: typeof getJobHints;
  detect: typeof detect;
  loadDriver: (ats: AtsName) => Promise<AtsDriver | undefined>;
  acquireLock: (hostname: string, mode: RunMode) => Promise<ReleaseLock>;
  launch: (options: BrowserOptions) => Promise<{ context: BrowserContext; close: () => Promise<void> }>;
  home: () => Promise<HomePaths>;
  fingerprint: (profile: LoadedProfile) => Promise<string>;
  waitForClose: typeof waitForClose;
  /** Keep the browser open after review. Defaults to headed runs. */
  keepAlive?: boolean;
}

const defaults: EngineDeps = {
  resolve, getJobHints, detect, loadDriver, waitForClose,
  acquireLock: acquireApplicationLock,
  launch: launchBrowser,
  home: () => ensureHome(resolveHomeRoot()),
  fingerprint: applicationProfileFingerprint,
};

const needsEmployerLink = "The employer's application link is not public. " +
  "Rerun with the employer's application URL: apply <employer-url>";
const jobClosed = 'Job closed: the application system reports it is no longer accepting applications.';

/** The persisted record of one application, and the writers that go with it. */
interface Application {
  store: ApplicationStore;
  state: ApplicationState;
  logger: Logger;
  directory: string;
  screenshots: string;
  sequence: number;
  /** Hides profile values in text a driver supplies before it is stored. */
  redact: (text: string) => string;
}

interface Run {
  options: RunOptions;
  deps: EngineDeps;
  target: AtsTarget;
  appId: string;
  app?: Application;
  /** Where the run is, for the result and the log. */
  step: string;
}

/** For best-effort work whose failure another path already reports. */
const ignore = () => undefined;
const messageOf = (error: unknown) => error instanceof Error ? error.message : 'unexpected pipeline error';

function blocked(step: string, reason: BlockedReason, detail: string): CommandOutcome {
  const message = reason === 'needs-employer-link' ? needsEmployerLink : detail;
  return { kind: 'blocked', step, blocked: { reason, detail }, message };
}

export async function run(input: string, options: RunOptions, overrides: Partial<EngineDeps> = {}): Promise<CommandOutcome> {
  const deps = { ...defaults, ...overrides };
  let target: AtsTarget;
  if (appIdSchema.safeParse(input).success) {
    const state = await new ApplicationStore(await deps.home()).load(input);
    if (!state) return { kind: 'error', step: 'resolve', message: 'No stored application has that ID' };
    target = state.target;
  } else {
    let resolved: Awaited<ReturnType<typeof resolve>>;
    try {
      resolved = await deps.resolve(input);
    } catch (error) {
      return { kind: 'error', step: 'resolve', message: messageOf(error) };
    }
    if ('kind' in resolved) {
      return resolved.kind === 'blocked'
        ? blocked('resolve', resolved.reason, resolved.detail)
        : { kind: 'unsupported', step: 'resolve', message: 'This URL is not a supported job application.' };
    }
    target = resolved;
  }
  const appId = applicationId(target);
  if (options.until === 'resolve') {
    return { kind: 'review', appId, step: 'resolve', message: `Resolved ${target.ats} job ${target.jobId}` };
  }
  // Metadata is a hint: only an explicit "closed" stops the run, before any browser opens.
  const hints = await deps.getJobHints(target);
  if (hints.open === false) return { kind: 'unsupported', appId, step: 'job-closed', message: jobClosed };

  let release: ReleaseLock;
  try {
    release = await deps.acquireLock(new URL(target.applyUrl).hostname, options.mode);
  } catch (error) {
    if (!(error instanceof ApplicationLockBusy)) throw error;
    return { kind: 'error', appId, step: 'lock', message: 'Another run is already using this host or a live run is active.' };
  }
  return drive({ options, deps, target, appId, step: 'start' }, release);
}

async function drive(current: Run, release: ReleaseLock): Promise<CommandOutcome> {
  const { options, deps } = current;
  let browser: Awaited<ReturnType<EngineDeps['launch']>> | undefined;
  const close = async () => {
    try {
      await browser?.close();
    } finally {
      try {
        await endSession(current);
      } finally {
        await release();
      }
    }
  };
  // Playwright's signal handlers are off so the review window can outlive the run's own code; until
  // the hold takes over, an interrupt closes the browser, which ends the pending driver call.
  let interrupted = false;
  const interrupt = () => {
    interrupted = true;
    void browser?.close().catch(ignore);
  };
  const stopListening = () => { for (const signal of signals) process.removeListener(signal, interrupt); };
  for (const signal of signals) process.on(signal, interrupt);
  let held = false;
  let outcome: CommandOutcome | undefined;
  try {
    // Detection alone records nothing.
    if (options.until !== 'detect') {
      try {
        current.app = await openApplication(current);
      } catch (error) {
        return outcome = { kind: 'error', appId: current.appId, step: 'start', message: messageOf(error) };
      }
    }
    browser = await deps.launch({ headless: options.headless, handleSignals: false });
    const page = browser.context.pages()[0] ?? await browser.context.newPage();
    const stopped = (): CommandOutcome => ({ kind: 'error', step: current.step, message: 'Interrupted: the browser was closed.' });
    outcome = interrupted ? stopped() : await visit(current, page).catch((error: unknown) => failed(current, page, error));
    // The driver may still have finished its step: an interrupt wins.
    if (interrupted) outcome = stopped();
    if (current.app) outcome.screenshotDir = current.app.screenshots;
    outcome.appId = current.appId;
    if (outcome.kind === 'review' && options.until === 'review' && (deps.keepAlive ?? !options.headless)) {
      held = true;
      stopListening();
      outcome.hold = deps.waitForClose(browser.context).finally(close);
    }
    return outcome;
  } finally {
    if (!held) {
      stopListening();
      // A failure while closing must not replace the result already reached; without one, the
      // original error is the one to report.
      await close().catch((error: unknown) => {
        if (outcome) outcome.message = [outcome.message, `Cleanup failed: ${messageOf(error)}`].filter(Boolean).join('\n');
      });
    }
  }
}

/** Marks the session over, so the submission gate never trusts a closed review window. */
async function endSession(current: Run): Promise<void> {
  const session = current.app?.state.session;
  if (session) await record(current, { session: { ...session, endedAt: new Date().toISOString() } });
}

async function openApplication({ options, deps, target, appId }: Run): Promise<Application> {
  const store = new ApplicationStore(await deps.home());
  const input = {
    target, mode: options.mode, currentStep: 'start',
    profileFingerprint: await deps.fingerprint(options.profile),
  };
  if (await store.load(appId)) await store.restart(appId, input);
  else await store.create(input);
  const state = await store.update(appId, {
    session: { id: randomUUID(), pid: process.pid, startedAt: new Date().toISOString(), reviewReachedAt: null },
  });
  const logger = await store.stepLogger(appId, { sensitiveValues: stringLeaves(options.profile) });
  const { directory, screenshots } = store.paths(appId);
  // Earlier runs keep their screenshots, so numbering carries on after them.
  const numbers = (await readdir(screenshots)).map((name) => Number.parseInt(name, 10)).filter(Number.isInteger);
  logger.info({ step: 'start', status: 'started', url: target.applyUrl });
  const { text: redact } = createRedactor(stringLeaves(options.profile));
  return { store, state, logger, directory, screenshots, sequence: Math.max(0, ...numbers), redact };
}

async function visit(current: Run, page: Page): Promise<CommandOutcome> {
  const { deps, target, options } = current;
  current.step = 'open';
  const response = await page.goto(target.applyUrl);
  const challenge = await detectChallenge(page, response);
  if (challenge) return stopBlocked(current, page, challenge, 'The site asked for something only you can do.');
  current.step = 'detect';
  const found = await deps.detect(page, { expected: target });
  if (found.kind !== 'detected') return stopUnsupported(current, page, found.detail);
  const driver = await deps.loadDriver(found.ats);
  if (!driver) return stopUnsupported(current, page, `There is no driver for ${found.ats} yet.`);
  // Detection already confirmed an embedded application's own frame.
  if (found.via === 'page' && !await driver.confirm(page)) {
    return stopUnsupported(current, page, `The ${found.ats} driver does not recognize this page.`);
  }
  if (options.until === 'detect') return { kind: 'review', step: 'detect', message: `Detected ${found.ats}` };
  return fill(current, page, driver, found.via === 'frame' ? found.frame : undefined);
}

async function fill(current: Run, page: Page, driver: AtsDriver, frame?: Frame): Promise<CommandOutcome> {
  const { options, target, appId } = current;
  // Filling always has an application record; only detection runs without one.
  const { logger } = current.app!;
  const guard = createActionGuard({ mode: options.mode, logger, dangerousActions: driver.dangerousActions });
  current.step = 'fill';
  const context = { page, frame, guard, target, mode: options.mode, appId, profile: options.profile };
  for await (const result of driver.steps(context)) {
    if (result.kind === 'blocked') return stopBlocked(current, page, result.reason, result.detail);
    current.step = result.step;
    if (result.kind === 'review') return reachReview(current, page);
    if (result.kind === 'needs-input') return needsInput(current, page, result);
    await saveStep(current, page, result);
    const challenge = await detectChallenge(page);
    if (challenge) return stopBlocked(current, page, challenge, 'The site asked for something only you can do.');
  }
  throw new Error('The driver stopped before reaching review');
}

async function screenshot(current: Run, page: Page, name: string, fullPage = false): Promise<void> {
  const { app } = current;
  if (!app) return;
  const safe = app.redact(name).replace(/[^a-z\d_-]+/gi, '-').replace(/^[-_]+/, '').slice(0, 100) || 'step';
  await captureScreenshot(page, app.directory, ++app.sequence, safe, fullPage);
}

async function record(current: Run, progress: Parameters<ApplicationStore['update']>[1]): Promise<void> {
  const { app } = current;
  if (app) app.state = await app.store.update(current.appId, progress);
}

async function saveStep(current: Run, page: Page, result: Extract<StepResult, { kind: 'filled' }>): Promise<void> {
  const { appId, step } = current;
  const app = current.app!;
  const { redact } = app;
  await screenshot(current, page, step);
  // Only these keys are kept: a driver cannot smuggle a value into state through an extra one.
  const fields: FieldStatus[] = result.fields.map(({ key, label, status }) =>
    ({ key: redact(key), step, status, ...(label !== undefined && { label: redact(label) }) }));
  if (!app.state.completedSteps.includes(step)) {
    await record(current, { currentStep: step });
    app.state = await app.store.completeStep(appId, { step, nextStep: `after:${step}`, fields });
  }
  await record(current, { fields: [...app.state.fields.filter((field) => field.step !== step), ...fields] });
  for (const field of fields) app.logger.info({ step, fieldKey: field.key, status: field.status });
  app.logger.info({ step, status: 'done' });
}

async function needsInput(
  current: Run, page: Page, result: Extract<StepResult, { kind: 'needs-input' }>,
): Promise<CommandOutcome> {
  const { step } = current;
  // Filling always has an application record.
  const { redact } = current.app!;
  const questions = result.questions.map((question) => ({ ...question, label: redact(question.label) }));
  await screenshot(current, page, step);
  await record(current, { pendingQuestions: questions, lastResult: { status: 'needs-input', step } });
  current.app?.logger.warn({ step, status: 'blocked', msg: 'needs input' });
  return { kind: 'needs-input', step, pendingQuestions: questions };
}

async function stopBlocked(current: Run, page: Page, reason: BlockedReason, detail: string): Promise<CommandOutcome> {
  const { step } = current;
  await screenshot(current, page, `${step}-blocked`);
  await record(current, { lastResult: { status: 'blocked', step } });
  current.app?.logger.warn({ step, status: 'blocked', msg: `${reason}: ${detail}` });
  return blocked(step, reason, detail);
}

async function stopUnsupported(current: Run, page: Page, detail: string): Promise<CommandOutcome> {
  const { step } = current;
  await screenshot(current, page, `${step}-unsupported`);
  await record(current, { lastResult: { status: 'unsupported', step } });
  current.app?.logger.warn({ step, status: 'failed', msg: detail });
  return { kind: 'unsupported', step, message: detail };
}

/** R16: a full-page screenshot and a summary of labels and statuses, never values. */
async function reachReview(current: Run, page: Page): Promise<CommandOutcome> {
  const { options } = current;
  // Reached only from filling, which always has an application record.
  const app = current.app!;
  const step = options.until === 'fill' ? 'fill' : 'review';
  await screenshot(current, page, step, true);
  await record(current, {
    // A driver step may share the name; a completed step cannot be current again.
    ...(!app.state.completedSteps.includes(step) && { currentStep: step }),
    lastResult: { status: 'review', step },
    ...(step === 'review' && app.state.session && {
      session: { ...app.state.session, reviewReachedAt: new Date().toISOString() },
    }),
  });
  app.logger.info({ step, status: 'done' });
  const summary = app.state.fields.map((field) => `  ${field.label ?? field.key}: ${field.status}`);
  return { kind: 'review', step, message: ['Ready for review. Fields:', ...summary].join('\n') };
}

/** A guard stop means the driver reached a control only the candidate may use: that is review. */
async function failed(current: Run, page: Page, error: unknown): Promise<CommandOutcome> {
  const { app, step } = current;
  if (error instanceof GuardStop) return reachReview(current, page);
  const message = messageOf(error);
  app?.logger.error({ step, status: 'failed', msg: message });
  // Recording the failure is best effort: the original error is the one to report.
  await screenshot(current, page, `${step}-error`).catch(ignore);
  await record(current, { lastResult: { status: 'error', step } }).catch(ignore);
  return { kind: 'error', step, message };
}
