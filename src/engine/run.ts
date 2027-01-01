import { createHash, randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import type { BrowserContext, Frame, Page, Response } from 'playwright';
import { detectChallenge } from '../browser/challenge.ts';
import { createActionGuard, GuardStop } from '../browser/guard.ts';
import { launchBrowser } from '../browser/launcher.ts';
import { confineToMockOrigin, mockAtsAllows, type MockAtsGrant } from '../browser/mock-ats.ts';
import { captureScreenshot } from '../browser/screenshots.ts';
import type { CommandIo, CommandOutcome } from '../cli/commands/types.ts';
import { redactText } from '../cli/result.ts';
import { detect } from '../detect/index.ts';
import { findApplicationFrame } from '../drivers/generic/index.ts';
import { loadDriver } from '../drivers/registry.ts';
import { configuredMailProvider, type MailProvider } from '../email/index.ts';
import { ensureHome, resolveHomeRoot, type HomePaths } from '../home/layout.ts';
import { createRedactor, stringLeaves, type Logger } from '../log/index.ts';
import { sanitizeUrl } from '../log/url.ts';
import { getJobHints } from '../metadata/index.ts';
import { applicationProfileFingerprint, isDryRun, normalizeQuestionKey, type LoadedProfile } from '../profile/index.ts';
import { resolve } from '../resolve/index.ts';
import { boardOf, canonicalJobUrl } from '../boards/index.ts';
import { parseAtsUrl, publicUrl } from '../resolve/ats-url.ts';
import { appIdSchema } from '../state/schema.ts';
import {
  acquireApplicationLock, applicationId, ApplicationLockBusy, ApplicationStore, resumePoint,
  type ApplicationState, type ReleaseLock,
} from '../state/index.ts';
import type { AtsDriver, AtsName, AtsTarget, BlockedReason, FieldStatus, FillSummary, JobHints, RunContext, RunMode, StepResult, PendingQuestion } from '../types.ts';
import { openChannel, socketPath } from '../submission/channel.ts';
import { createSubmissionAuthority, expectedCompany, pidAlive, type SubmissionAuthority } from '../submission/gate.ts';
import type { LiveAnswerer } from '../ai/live.ts';
import { stateScope } from '../ai/gate.ts';
import { outlineField } from './page-scripts/highlight.ts';
import { attachLedger, ledgerOf, prefilledBySite, verifyFilled, type Verification } from '../fill/ledger.ts';
import { aiRecords } from '../draft/provenance.ts';
import type { ProfileSource } from '../profile/source.ts';
import { confirmationWatch } from '../drivers/submit.ts';
import { watchManualSubmit } from '../submission/manual.ts';
import { attemptSubmit, promptSubmit, type LiveSession } from '../submission/session.ts';
import { Tracker } from '../tracker/index.ts';
import { createAccountServices } from './account.ts';
import { signals, waitForClose } from './hold.ts';
import { ownedLimitFor, ownedTargetRefusal, type OwnedLimit } from '../submission/owned.ts';

export type Stage = 'resolve' | 'detect' | 'fill' | 'review';

export interface RunOptions {
  /** The last stage to run. `review` is the whole pipeline. */
  until: Stage;
  mode: RunMode;
  headless: boolean;
  profile: LoadedProfile;
  /** Continue the stored application, keeping its progress, instead of starting over. */
  resume?: boolean;
  /** The role profile `profile` was built from (R55), recorded with the application; absent for a single file. */
  role?: string | null;
  /** The terminal, for the submission prompt in the review window's own process. */
  io?: CommandIo;
  /** Where `profile` comes from: answers reviewed in the review window are saved there (R56). */
  source?: ProfileSource;
  /** R56: answers questions the profile cannot, with the model, and saves them to the role. Absent: they are asked. */
  live?: LiveAnswerer;
}

/** Live answering re-enters the form at most this many times per run: what is still missing after that is asked. */
export const MAX_LIVE_ROUNDS = 2;

export interface EngineDeps {
  resolve: typeof resolve;
  getJobHints: typeof getJobHints;
  detect: typeof detect;
  loadDriver: (ats: AtsName) => Promise<AtsDriver | undefined>;
  acquireLock: (hostname: string, mode: RunMode) => Promise<ReleaseLock>;
  launch: typeof launchBrowser;
  home: () => Promise<HomePaths>;
  fingerprint: (profile: LoadedProfile) => Promise<string>;
  waitForClose: typeof waitForClose;
  /** The configured mail provider (R40), resolved when a live review window opens. */
  emailClient: () => Promise<MailProvider>;
  now: () => Date;
  isAlive: (pid: number) => boolean;
  /**
   * R32: the loopback mock ATS a test harness started. Only that harness passes it; with it, a dummy
   * profile acts for real on the mock's own origin and nowhere else.
   */
  mockAts?: MockAtsGrant;
}

const defaults: EngineDeps = {
  resolve, getJobHints, detect, loadDriver, waitForClose,
  emailClient: configuredMailProvider,
  now: () => new Date(),
  isAlive: pidAlive,
  acquireLock: acquireApplicationLock,
  launch: launchBrowser,
  home: () => ensureHome(resolveHomeRoot()),
  fingerprint: applicationProfileFingerprint,
};

const needsEmployerLink = "The employer's application link is not public. " +
  "Rerun with the employer's application URL: apply <employer-url>";
export const hostBusy = 'Another run is already using this host or a live run is active.';
const jobClosed = 'Job closed: the application system reports it is no longer accepting applications.';

/** The persisted record of one application, and the writers that go with it. */
interface Application {
  store: ApplicationStore;
  tracker: Tracker;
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
  hints: JobHints;
  app?: Application;
  resume?: RunContext['resume'];
  /** Set once the driver is running; the review session needs both to submit. */
  filling?: { driver: AtsDriver; context: RunContext };
  /** Mints the submit tokens the guard accepts; only the submission gate can reach `issue`. */
  authority: SubmissionAuthority;
  /** Where the run is, for the result and the log. */
  step: string;
  /** Set when a dummy profile runs against the loopback mock ATS (R32). */
  mock?: MockAtsGrant;
  /** Set for the test-owned profile (R33): the board it is bound to; the submission gate checks it again. */
  owned?: OwnedLimit;
  /** How many times live answers re-entered the form (R56). */
  liveRounds?: number;
  /** Normalized keys of answers the model wrote that the candidate has not reviewed: highlighted when filled (R56). */
  aiKeys?: Set<string>;
}

/** For best-effort work whose failure another path already reports. */
const ignore = () => undefined;
const messageOf = (error: unknown) => error instanceof Error ? error.message : 'unexpected pipeline error';

function blocked(step: string, reason: BlockedReason, detail: string): CommandOutcome {
  const message = reason === 'needs-employer-link' ? needsEmployerLink : detail;
  return { kind: 'blocked', step, blocked: { reason, detail }, message };
}

/** The posting a URL names, or the outcome that ends the run without one. */
export async function resolveUrl(url: string, deps: Pick<EngineDeps, 'resolve'>): Promise<AtsTarget | CommandOutcome> {
  let resolved: Awaited<ReturnType<typeof resolve>>;
  try {
    resolved = await deps.resolve(url);
  } catch (error) {
    return { kind: 'error', step: 'resolve', message: messageOf(error) };
  }
  if (!('kind' in resolved)) return resolved;
  if (resolved.kind === 'blocked') {
    const result = blocked('resolve', resolved.reason, resolved.detail);
    // R52: a job board's own apply flow (sign-in, in-board apply, bot check). The run stops here;
    // the caller may offer assisted mode.
    const board = boardOf(url);
    return board ? { ...result, assist: { board, jobUrl: canonicalJobUrl(url) } } : result;
  }
  const { destination } = resolved;
  // A public page no resolver knows may still hold an application form: the generic driver decides (R48).
  // A job board that points to an employer site is not such a page: the board's own message stands.
  if (!destination && !boardOf(url)) {
    const target = genericTarget(url);
    if (target) return target;
  }
  const where = destination
    ? ` The job board points to ${destination.ats ?? 'an employer site'} (${sanitizeUrl(destination.url)}), which has no driver yet.`
    : '';
  return { kind: 'unsupported', step: 'resolve', message: `This URL is not a supported job application.${where}` };
}

/**
 * The target for a portal no driver knows (R48): the page itself, named by a hash of its address so
 * a rerun finds the same application. Credentials and the fragment are dropped.
 */
export function genericTarget(url: string): AtsTarget | undefined {
  const parsed = publicUrl(url);
  if (!parsed) return undefined;
  parsed.hash = '';
  const applyUrl = parsed.href;
  return { ats: 'generic', jobId: `g-${createHash('sha256').update(applyUrl).digest('hex').slice(0, 16)}`, applyUrl };
}

export async function run(input: string, options: RunOptions, overrides: Partial<EngineDeps> = {}): Promise<CommandOutcome> {
  const deps = { ...defaults, ...overrides };
  let target: AtsTarget;
  if (appIdSchema.safeParse(input).success) {
    let state: ApplicationState | undefined;
    try {
      state = await new ApplicationStore(await deps.home()).load(input);
    } catch (error) {
      return { kind: 'error', step: 'resolve', message: messageOf(error) };
    }
    if (!state) return { kind: 'error', step: 'resolve', message: 'No stored application has that ID' };
    target = state.target;
  } else {
    const resolved = await resolveUrl(input, deps);
    if ('kind' in resolved) return resolved;
    target = resolved;
  }
  const appId = applicationId(target);
  // R33: the test identity never touches a target but its own board, in any mode, before a lock or a browser.
  const owned = await ownedLimitFor(options.profile, options.source, await deps.home());
  const ownedWhy = ownedTargetRefusal(owned, target);
  if (ownedWhy) return { kind: 'blocked', appId, step: 'owned-board', message: ownedWhy };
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
    return { kind: 'error', appId, step: 'lock', message: hostBusy };
  }
  const mock = deps.mockAts && isDryRun(options.profile) && mockAtsAllows(deps.mockAts, target.applyUrl) ? deps.mockAts : undefined;
  return drive({
    options, deps, target, appId, hints, step: 'start', authority: createSubmissionAuthority(), ...(mock && { mock }),
  }, release);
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
        try {
          await release();
        } finally {
          // Listening until the lock is released keeps a second interrupt from killing cleanup midway.
          stopListening();
        }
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
  // SRI-126: the portal's Open window brings the run's page to the front. The listener is there before the session is
  // recorded, so a portal that has seen the session never sends SIGUSR2 to a process that would die of it.
  let shown: Page | undefined;
  const focus = () => { void (current.filling?.context.page ?? shown)?.bringToFront().catch(ignore); };
  const stopListening = () => {
    for (const signal of signals) process.removeListener(signal, interrupt);
    process.removeListener('SIGUSR2', focus);
  };
  for (const signal of signals) process.on(signal, interrupt);
  process.on('SIGUSR2', focus);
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
    try {
      // A mock run gets a throwaway browser profile that can reach nothing but the mock.
      browser = await deps.launch({
        headless: options.headless, handleSignals: false, ...(current.mock && { temporaryProfile: true, loopbackOnly: true }),
      });
      if (current.mock) await confineToMockOrigin(browser.context, current.mock);
    } catch (error) {
      return outcome = { kind: 'error', appId: current.appId, step: 'start', message: messageOf(error) };
    }
    const page = browser.context.pages()[0] ?? await browser.context.newPage();
    shown = page;
    let reached = interrupted ? undefined : await visit(current, page).catch((error: unknown) => failed(current, page, error));
    // The driver may still have finished its step: an interrupt wins, and the record says so.
    if (interrupted || !reached) {
      reached = { kind: 'error', step: current.step, message: 'Interrupted: the browser was closed.' };
      await record(current, { lastResult: { status: 'error', step: current.step } }).catch(ignore);
    }
    outcome = reached;
    if (current.app) outcome.screenshotDir = current.app.screenshots;
    outcome.appId = current.appId;
    if (outcome.kind === 'review' && options.until === 'review' && !options.headless) {
      // The interrupt listener stays on: an interrupt during review closes the browser, which ends the hold.
      outcome.hold = hold(current, browser.context, page).finally(close);
    }
    return outcome;
  } finally {
    // A held run closes when its window does.
    if (!outcome?.hold) {
      // A failure while closing must not replace the result already reached; without one, the
      // original error is the one to report.
      await close().catch((error: unknown) => {
        if (outcome) outcome.message = [outcome.message, `Cleanup failed: ${messageOf(error)}`].filter(Boolean).join('\n');
      });
    }
  }
}

/**
 * The review window's life. A live run with the real profile also listens for `apply submit` and, on a
 * terminal, asks for the confirmation itself (R17); anything else just waits for the window to close.
 */
async function hold(current: Run, context: BrowserContext, page: Page): Promise<void> {
  const { options, deps, target, appId } = current;
  const closed = deps.waitForClose(context, page);
  const app = current.app!;
  if (!current.mock && (isDryRun(options.profile) || options.mode !== 'live')) return closed;
  // Review is reached from filling, which sets both, and the session is recorded before the browser opens.
  const { driver, context: running } = current.filling!;
  // What the page shows at review is taken first: a confirmation that is there already is not the candidate's click.
  const watched = confirmationWatch(running.page, running.frame);
  const live: LiveSession = {
    sessionId: app.state.session!.id, appId, target, mode: options.mode, profile: { dummy: isDryRun(options.profile) }, driver, context: running,
    ...(options.source && { source: options.source }),
    authority: current.authority, store: app.store, home: await deps.home(),
    // An unreadable mail config only means the candidate types the verification code.
    emailClient: await deps.emailClient().catch(() => undefined),
    now: deps.now, isAlive: deps.isAlive, busy: false, spent: false, ...(current.mock && { mock: current.mock }),
    owned: current.owned,
  };
  // A channel that cannot open only disables `apply submit`: the window stays open.
  const channel = await Promise.resolve()
    .then(() => openChannel(socketPath(live.home.root, appId), (request, ask) => attemptSubmit(live, request, ask)))
    .catch((error: unknown) => {
      app.logger.warn({ step: 'review', status: 'failed', msg: `control channel: ${messageOf(error)}` });
      // Otherwise `apply submit` would later say no session is open while this window still is.
      options.io?.output.write(`apply submit cannot reach this window (${messageOf(error)}). Submit from this terminal or the window itself.\n`);
    });
  const prompting = options.io?.isTTY ? promptSubmit(live, options.io, closed).catch(ignore) : undefined;
  // R34: the candidate may click Submit in the window themselves; that is recorded, and a window closed unsent too.
  const watching = watched
    .then((confirmed) => watchManualSubmit(live, { confirmed, closed, say: (text) => { options.io?.output.write(`${text}\n`); } }))
    .catch(ignore);
  await closed;
  await Promise.allSettled([prompting, watching, channel?.close()]);
}

/** Marks the session over, so the submission gate never trusts a closed review window. */
async function endSession(current: Run): Promise<void> {
  const session = current.app?.state.session;
  if (session) await record(current, { session: { ...session, endedAt: new Date().toISOString() } });
}

/** Where a run picks up a stored application: the step, the steps done, and the walker's pages. */
const resumeFrom = (state: ApplicationState, step: string): NonNullable<RunContext['resume']> =>
  ({ step, completedSteps: state.completedSteps, ...(state.walker && { pages: state.walker.pages }) });

async function openApplication(current: Run): Promise<Application> {
  const { options, deps, target, appId } = current;
  const store = new ApplicationStore(await deps.home());
  const profileFingerprint = await deps.fingerprint(options.profile);
  const session = { id: randomUUID(), pid: process.pid, startedAt: new Date().toISOString(), reviewReachedAt: null };
  let state: ApplicationState;
  if (options.resume) {
    const stored = await store.load(appId);
    if (!stored) throw new Error('No stored application to resume');
    const step = resumePoint(stored, profileFingerprint, options.mode);
    current.resume = resumeFrom(stored, step);
    state = await store.update(appId, { pendingQuestions: [], lastResult: null, session });
  } else {
    const input = { target, mode: options.mode, currentStep: 'start', profileFingerprint, ...(options.role && { role: options.role }) };
    if (await store.load(appId)) await store.restart(appId, input);
    else await store.create(input);
    state = await store.update(appId, { session });
  }
  const logger = await store.stepLogger(appId, { sensitiveValues: stringLeaves(options.profile) });
  const tracker = new Tracker(await deps.home());
  await track(tracker, logger, (t) => t.upsert(state));
  const { directory, screenshots } = store.paths(appId);
  // Earlier runs keep their screenshots, so numbering carries on after them.
  const numbers = (await readdir(screenshots)).map((name) => Number.parseInt(name, 10)).filter(Number.isInteger);
  logger.info({ step: 'start', status: 'started', url: target.applyUrl });
  const sensitive = stringLeaves(options.profile);
  const redactor = createRedactor(sensitive);
  const redact = (text: string) => redactText(text, redactor.text, sensitive);
  return { store, tracker, state, logger, directory, screenshots, sequence: Math.max(0, ...numbers), redact };
}

/** The posting a URL names: a job page, or an embed that carries the job in its query. */
function namedPosting(address: string): Pick<AtsTarget, 'ats'> & Partial<AtsTarget> | undefined {
  const direct = parseAtsUrl(address);
  const url = URL.parse(address);
  if (direct || !url) return direct;
  const query = url.searchParams;
  if (url.pathname === '/embed/job_app' && /(?:^|\.)greenhouse\.io$/.test(url.hostname)) {
    return { ats: 'greenhouse', boardToken: query.get('for') ?? undefined, jobId: query.get('token') ?? undefined };
  }
  const greenhouse = query.get('gh_jid');
  if (greenhouse) return { ats: 'greenhouse', jobId: greenhouse };
  const jobvite = /^job\/([\w-]+)\/apply$/.exec(query.get('p') ?? '');
  if (jobvite) return { ats: 'jobvite', jobId: jobvite[1] };
}

/** A redirect or an embed can show another posting, which must not be filled under this application's ID. */
function isOtherPosting(address: string, target: AtsTarget): boolean {
  const own = namedPosting(address);
  return !!own && (own.ats !== target.ats || (['jobId', 'boardToken', 'tenant'] as const).some((key) =>
    own[key] && target[key] && own[key].toLowerCase() !== target[key].toLowerCase()));
}

async function visit(current: Run, page: Page): Promise<CommandOutcome> {
  const { deps, target, options } = current;
  current.step = 'open';
  const response = await page.goto(target.applyUrl);
  // R20: an account-based ATS (UKG) can open on its own sign-in page. That is the driver's account step, not a login
  // wall to stop at nor a posting to detect. Only the target's own driver can say so, and it is loaded only then: when
  // the page reads as a login wall, or detection finds no known ATS.
  const ownWall = async (): Promise<AtsDriver | undefined> => {
    if (target.ats === 'generic') return undefined;
    const own = await deps.loadDriver(target.ats);
    return own?.accountWall && await own.accountWall(page, target) ? own : undefined;
  };
  const accountStart = (own: AtsDriver): Promise<CommandOutcome> | CommandOutcome => options.until === 'detect'
    ? { kind: 'review', step: 'detect', message: `Detected ${target.ats} (its sign-in page)` }
    : fill(current, page, own);
  const challenge = await detectChallenge(page, response);
  if (challenge) {
    const own = challenge === 'login-required' ? await ownWall() : undefined;
    return own ? accountStart(own) : stopBlocked(current, page, challenge, 'The site asked for something only you can do.');
  }
  current.step = 'detect';
  const found = await deps.detect(page, { expected: target });
  if (found.kind !== 'detected') {
    const own = await ownWall();
    if (own) return accountStart(own);
  }
  // No known ATS, but maybe an application form: the conservative generic driver (R48). A mismatch is a contradiction, not an unknown portal.
  if (found.kind === 'unsupported') return generic(current, page, found.detail);
  if (found.kind !== 'detected') return stopUnsupported(current, page, found.detail);
  // A generic target names no posting of its own: whatever ATS its page embeds is the one to fill.
  if (target.ats !== 'generic' && [page.url(), found.frame.url()].some((url) => isOtherPosting(url, target))) {
    return stopUnsupported(current, page, 'The link led to a different job posting; stopping instead of filling it.');
  }
  const detection: CommandOutcome = { kind: 'review', step: 'detect', message: `Detected ${found.ats}` };
  const driver = await deps.loadDriver(found.ats);
  // Detection is worth reporting for an ATS that has no driver yet.
  if (!driver && options.until === 'detect') return detection;
  if (!driver) return stopUnsupported(current, page, `There is no driver for ${found.ats} yet.`);
  // Detection already confirmed an embedded application's own frame.
  if (found.via === 'page' && !await driver.confirm(page)) {
    return stopUnsupported(current, page, `The ${found.ats} driver does not recognize this page.`);
  }
  if (options.until === 'detect') return detection;
  return fill(current, page, driver, found.via === 'frame' ? found.frame : undefined);
}

/** The generic driver on a page with exactly one application form; otherwise the detector's verdict stands. */
async function generic(current: Run, page: Page, detail: string): Promise<CommandOutcome> {
  const driver = await current.deps.loadDriver('generic');
  const form = driver ? await findApplicationFrame(page) : { kind: 'none' as const };
  if (form.kind === 'many') {
    return stopUnsupported(current, page, `${detail} The page holds ${form.count} forms that look like applications; stopping instead of guessing.`);
  }
  if (form.kind === 'none') return stopUnsupported(current, page, detail);
  if (current.options.until === 'detect') {
    return { kind: 'review', step: 'detect', message: 'No known application system: the generic driver can fill this form.' };
  }
  return fill(current, page, driver!, form.frame === page.mainFrame() ? undefined : form.frame);
}

async function fill(current: Run, page: Page, driver: AtsDriver, frame?: Frame): Promise<CommandOutcome> {
  const { options, target, appId } = current;
  // Filling always has an application record; only detection runs without one.
  const { logger } = current.app!;
  const guard = createActionGuard({
    mode: options.mode, logger, dangerousActions: driver.dangerousActions, consumeAuthorization: current.authority.consume,
    ...(driver.formNavigation && { formNavigation: driver.formNavigation }),
    ...(current.mock && { mockAts: current.mock }),
  });
  // SRI-124: every text field filled through this guard is read back after each page and before review.
  attachLedger(guard);
  const { mock } = current;
  current.step = 'fill';
  // Answers the model wrote that the candidate has not reviewed (the setup wizard's, or an earlier run's) are flagged when filled.
  if (!current.aiKeys) {
    const records = await aiRecords(await current.deps.home(), stateScope(current.app!.state));
    current.aiKeys = new Set(Object.keys(records).filter((key) => !records[key]!.reviewed));
  }
  const context: RunContext = {
    // On the mock the driver takes its live paths; the guard still confines every dangerous action to the mock.
    page, frame, guard, target, mode: mock ? 'live' : options.mode, appId, profile: options.profile, hints: current.hints,
    ...(current.resume && { resume: current.resume }),
    // Accounts are for a live run with the real profile only (R20); a dry run has no way to reach them.
    ...((mock || (options.mode === 'live' && !isDryRun(options.profile))) && {
      account: createAccountServices({ driver, logger, emailClient: current.deps.emailClient, io: options.io, ...(mock && { mock }) }),
    }),
  };
  current.filling = { driver, context };
  for await (const result of driver.steps(context)) {
    if (result.kind === 'blocked') return stopBlocked(current, page, result.reason, result.detail);
    // A walker names pages from their headings, which can hold a profile value: never stored as is.
    current.step = current.app!.redact(result.step);
    if (result.kind === 'review') return toReview(current, page);
    if (result.kind === 'needs-input') return await answerLive(current, page, result) ?? needsInput(current, page, result);
    const check = await recheck(current);
    await saveStep(current, page, { ...result, fields: marked(result.fields, check, (key) => key) });
    await markState(current, check);
    const challenged = await stopOnChallenge(current, page, undefined, driver);
    if (challenged) return challenged;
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
  if (!app) return;
  app.state = await app.store.update(current.appId, progress);
  if (progress.lastResult) await track(app.tracker, app.logger, (t) => t.recordOutcome(app.state));
}

/** The tracker is an index that can be rebuilt: when it cannot be updated, the run goes on and says so. */
async function track(tracker: Tracker, logger: Logger, action: Parameters<Tracker['quietly']>[0]): Promise<void> {
  const failure = await tracker.quietly(action);
  if (failure) logger.warn({ step: 'tracker', status: 'failed', msg: `tracker: ${failure}` });
}

async function saveStep(current: Run, page: Page, result: Extract<StepResult, { kind: 'filled' }>): Promise<void> {
  const { appId, step } = current;
  const app = current.app!;
  const { redact } = app;
  const ai = (key: string, label: string | undefined, status: FieldStatus['status']) => status === 'filled' &&
    [key, label ?? ''].some((text) => current.aiKeys?.has(normalizeQuestionKey(text)));
  const highlighted = result.fields.filter(({ key, label, status }) => ai(key, label, status)).flatMap(({ label }) => label ? [label] : []);
  await highlight(current, page, highlighted);
  await screenshot(current, page, step);
  // Only these keys are kept: a driver cannot smuggle a value into state through an extra one.
  const fields: FieldStatus[] = result.fields.map(({ key, label, status, required, reason, corrected }) => ({
    key: redact(key), step, status, ...(label ? { label: redact(label) } : {}), ...(typeof required === 'boolean' && { required }),
    // Only whether an answer was missing is kept: the reason itself stays out of the state.
    ...(status === 'skipped' && reason === noAnswer && { unanswered: true as const }),
    ...(ai(key, label, status) && { ai: true as const }),
    ...(corrected && { corrected }),
  }));
  // The walker's pages go with the step, so a resumed run knows which pages it has walked (R47).
  const walker = result.page ? { walker: { pages: result.page.pages.map(redact) } } : {};
  if (app.state.completedSteps.includes(step)) {
    // Completing a step twice keeps the first fields, so a repeat replaces them here.
    await record(current, { fields: [...app.state.fields.filter((field) => field.step !== step), ...fields], ...walker });
  } else {
    await record(current, { currentStep: step, ...walker });
    app.state = await app.store.completeStep(appId, { step, nextStep: `after:${step}`, fields });
  }
  for (const field of fields) app.logger.info({ step, fieldKey: field.key, status: field.status });
  app.logger.info({ step, status: 'done' });
}

/** One question per answer key, in the form the profile saves it under. */
function pending(asked: PendingQuestion[], redact: (text: string) => string): PendingQuestion[] {
  const byKey = new Map<string, PendingQuestion>();
  for (const question of asked) {
    const key = normalizeQuestionKey(question.key);
    const first = byKey.get(key);
    // The profile holds one answer per key; it is required if any of the fields sharing it is.
    byKey.set(key, first
      ? { ...first, required: first.required || question.required }
      : { ...question, key, label: redact(question.label) });
  }
  return [...byKey.values()];
}

/** The page's text, as context for live answers: untrusted, and capped where the prompt is built. */
async function pageText(current: Run, page: Page): Promise<string | undefined> {
  const where = current.filling?.context.frame ?? page;
  // No text (a page mid-navigation) only means no job context.
  return where.locator('body').innerText({ timeout: 2_000 }).then((text) => text.slice(0, 20_000)).catch(ignore);
}

/**
 * R56: before asking the candidate, the questions the profile cannot answer go to the model. Answers that pass every
 * check are saved to the role's bank (or for this company), added to this run's profile, and the form is entered
 * again the way \`apply resume\` does, so the driver fills them like any saved answer. Returns undefined when nothing
 * was answered (the questions are asked as before).
 */
async function answerLive(current: Run, page: Page, result: Extract<StepResult, { kind: 'needs-input' }>): Promise<CommandOutcome | undefined> {
  const { options, target } = current;
  const app = current.app!;
  if (!options.live || (current.liveRounds ?? 0) >= MAX_LIVE_ROUNDS) return undefined;
  current.liveRounds = (current.liveRounds ?? 0) + 1;
  const questions = pending(result.questions, (text) => text);
  const round = await options.live.answer({
    questions, profile: options.profile, company: expectedCompany(target), jobDescription: await pageText(current, page),
  });
  app.logger.info({ step: current.step, status: 'done', msg: `live answers: ${round.answered.length} answered, ${round.asked} left to the candidate, ${round.calls} model call(s)` });
  if (!round.answered.length) return undefined;
  options.profile = { ...options.profile, answers: { ...options.profile.answers, ...Object.fromEntries(round.answered.map(({ key, value }) => [key, value])) } };
  const recorded = (app.state.aiAnswers ?? []).filter(({ key }) => !round.answered.some((answer) => answer.key === key));
  await record(current, { aiAnswers: [...recorded, ...round.answered.map(({ key, scope, recordKey }) => ({ key, scope, recordKey }))] });
  // Filling has already read the unreviewed keys.
  for (const { key } of round.answered) current.aiKeys!.add(key);
  current.resume = resumeFrom(app.state, current.step);
  return visit(current, page);
}

/**
 * SRI-124: reads back every field the tool filled that is still on the page and fills again, from the profile,
 * the ones the page changed (browser autofill, an ATS's "autofill from resume"). Logs keys only, never values.
 */
async function recheck(current: Run): Promise<Verification> {
  // Reached only while filling: `fill` set the driver's context and bound a ledger to its guard.
  const check = await verifyFilled(ledgerOf(current.filling!.context.guard)!);
  const { logger, redact } = current.app!;
  for (const key of new Set(check.corrected)) logger.info({ step: current.step, fieldKey: redact(key), status: 'corrected' });
  for (const key of new Set(check.failed)) logger.warn({ step: current.step, fieldKey: redact(key), status: 'mismatch', msg: 'changed by the page again after the refill' });
  return check;
}

/** Fields with the outcome of a recheck: corrected, or a mismatch when the page kept changing them. */
function marked(fields: FieldStatus[], { corrected, failed }: Verification, keyOf: (key: string) => string): FieldStatus[] {
  const fixed = new Set(corrected.map(keyOf));
  const broken = new Set(failed.map(keyOf));
  return fields.map((field) => {
    if (broken.has(field.key)) return { ...field, status: 'mismatch' as const };
    return fixed.has(field.key) ? { ...field, corrected: true as const } : field;
  });
}

/** Records a recheck's outcome on the stored fields of every step (a field of an earlier step can still be on the page). */
async function markState(current: Run, check: Verification): Promise<void> {
  if (!check.corrected.length && !check.failed.length) return;
  const app = current.app!;
  await record(current, { fields: marked(app.state.fields, check, app.redact) });
}

/** Outlines the fields holding unreviewed AI answers for the screenshot that follows. Best effort: a field the label does not find is left as is. */
async function highlight(current: Run, page: Page, labels: readonly string[]): Promise<void> {
  const where = current.filling?.context.frame ?? page;
  for (const label of labels) await outlineField(where, label).catch(ignore);
}

async function needsInput(
  current: Run, page: Page, result: Extract<StepResult, { kind: 'needs-input' }>,
): Promise<CommandOutcome> {
  const { step } = current;
  // Filling always has an application record.
  const app = current.app!;
  const questions = pending(result.questions, app.redact);
  await screenshot(current, page, step);
  await record(current, {
    // The resume point is the step that needs the answers; a completed step cannot be current again.
    ...(!app.state.completedSteps.includes(step) && { currentStep: step }),
    pendingQuestions: questions, lastResult: { status: 'needs-input', step },
  });
  const fillSummary = summarize(app.state.fields, questions.length);
  app.logger.warn({ step, status: 'blocked', msg: `needs input; ${countsLine(fillSummary)}` });
  return { kind: 'needs-input', step, pendingQuestions: questions, fillSummary };
}

/** Screenshots, records and logs a run that cannot go on. */
async function halt(current: Run, page: Page, status: 'blocked' | 'unsupported', msg: string): Promise<void> {
  const { step } = current;
  // The verdict stands without its picture: a page that closed itself must not turn it into an error.
  await screenshot(current, page, `${step}-${status}`).catch((error: unknown) => {
    current.app?.logger.warn({ step, status: 'failed', msg: `screenshot: ${messageOf(error)}` });
  });
  await record(current, { lastResult: { status, step } });
  current.app?.logger.warn({ step, status: status === 'blocked' ? 'blocked' : 'failed', msg });
}

async function stopBlocked(current: Run, page: Page, reason: BlockedReason, detail: string): Promise<CommandOutcome> {
  await halt(current, page, 'blocked', `${reason}: ${detail}`);
  return blocked(current.step, reason, detail);
}

async function stopOnChallenge(current: Run, page: Page, response?: Response | null, driver?: AtsDriver): Promise<CommandOutcome | undefined> {
  const challenge = await detectChallenge(page, response);
  // R20: a sign-in form that is the driver's own account step is the driver's to finish (or stop at), not a wall; so is
  // a captcha on that form (SuccessFactors'), which the account step never solves: it stops at account-required.
  if ((challenge === 'login-required' || challenge === 'captcha') && driver?.accountWall && await driver.accountWall(page, current.target)) return undefined;
  return challenge && stopBlocked(current, page, challenge, 'The site asked for something only you can do.');
}

async function stopUnsupported(current: Run, page: Page, detail: string): Promise<CommandOutcome> {
  await halt(current, page, 'unsupported', detail);
  return { kind: 'unsupported', step: current.step, message: detail };
}

/** The reason every driver gives for a field it had no answer for. */
const noAnswer = 'no answer';

/** A field as the report names it: the page's label, else the driver's key. */
const nameOf = ({ key, label }: FieldStatus): string => label ?? key;

/** What a run did with the fields, by count; labels of the optional ones left empty, never values (R12). */
function summarize(fields: readonly FieldStatus[], pending: number): FillSummary {
  const filled = fields.filter(({ status }) => status === 'filled');
  const empty = fields.filter(({ status, required }) => status === 'skipped' && required !== true);
  return {
    filled: filled.filter(({ ai }) => !ai).length,
    aiAnswered: filled.filter(({ ai }) => ai).length,
    pending,
    leftEmpty: empty.length,
    leftEmptyLabels: empty.map(nameOf),
  };
}

const countsLine = ({ filled, aiAnswered, pending, leftEmpty }: FillSummary): string =>
  `filled ${filled}, AI-answered ${aiAnswered}, pending ${pending}, left empty (optional) ${leftEmpty}`;

/**
 * R12: review is never reached with a required field nothing answered. A driver that left a required field
 * `skipped` for want of an answer gets it asked here, as any other question: answered live first when that is on
 * (R56), else the run stops for the candidate (exit 10). The question is keyed by the page's label, which is how
 * every driver looks a saved answer up. A field the driver had an answer for but could not fill (no option fits,
 * the picker did not commit) is not asked again: a new answer would not change what the profile gives it, so it
 * stands out at review, as before.
 */
async function toReview(current: Run, page: Page): Promise<CommandOutcome> {
  const app = current.app!;
  const left = app.state.fields.filter(({ required, unanswered }) => required === true && unanswered === true);
  const [first] = left;
  if (first === undefined) return reachReview(current, page);
  current.step = first.step;
  app.logger.warn({ step: first.step, status: 'blocked', msg: `${left.length} required field(s) left empty: asking instead of reaching review` });
  const result: Extract<StepResult, { kind: 'needs-input' }> = {
    kind: 'needs-input', step: first.step,
    questions: left.map((field) => ({ key: normalizeQuestionKey(nameOf(field)), label: nameOf(field), type: 'text', required: true })),
  };
  return await answerLive(current, page, result) ?? needsInput(current, page, result);
}

/** R16: a full-page screenshot and a summary of labels and statuses, never values. */
async function reachReview(current: Run, page: Page): Promise<CommandOutcome> {
  const { options } = current;
  // Reached only from filling, which always has an application record.
  const app = current.app!;
  const step = options.until === 'fill' ? 'fill' : 'review';
  // SRI-124: the last read-back before the candidate looks; a site's late "autofill from resume" is caught here.
  await markState(current, await recheck(current));
  const prefilled = await sitePrefilled(current, page);
  await highlight(current, page, app.state.fields.flatMap(({ ai, label }) => ai && label ? [label] : []));
  await screenshot(current, page, step, true);
  await record(current, {
    // A driver step may share the name; a completed step cannot be current again.
    ...(!app.state.completedSteps.includes(step) && { currentStep: step }),
    lastResult: { status: 'review', step },
    prefilled: prefilled.length ? prefilled : undefined,
    ...(step === 'review' && app.state.session && {
      session: { ...app.state.session, reviewReachedAt: new Date().toISOString() },
    }),
  });
  const summary = app.state.fields.map((field) => `  ${field.label ?? field.key}: ${field.status}${field.ai ? ' (AI answer, not reviewed yet)' : ''}` +
    (field.corrected ? ' (changed by the page, filled again from your profile)' : ''));
  const unreviewed = app.state.fields.filter(({ ai }) => ai).length;
  const fillSummary = summarize(app.state.fields, 0);
  app.logger.info({ step, status: 'done', msg: countsLine(fillSummary) });
  return {
    kind: 'review', step, fillSummary,
    message: [
      `Ready for review: ${countsLine(fillSummary)}.`,
      ...(fillSummary.leftEmpty ? [`Left empty (optional): ${fillSummary.leftEmptyLabels.join('; ')}`] : []),
      'Fields:', ...summary,
      ...(unreviewed ? [`${unreviewed} field(s) hold AI answers you have not reviewed: they are outlined in the screenshots, and a real submit waits until you accept or edit them.`] : []),
      ...(prefilled.length ? ['Prefilled by the site, not from your profile (check these):', ...prefilled.map((label) => `  ${label}`)] : []),
    ].join('\n'),
  };
}

/** SRI-124: labels of fields the site filled that the profile did not; best effort, never values. */
async function sitePrefilled(current: Run, page: Page): Promise<string[]> {
  // Review is reached only while filling.
  const { context } = current.filling!;
  const labels = await prefilledBySite(context.frame ?? page, ledgerOf(context.guard));
  return [...new Set(labels.map(current.app!.redact))].slice(0, 500);
}

/**
 * A refused submit means the driver reached the control only the candidate may use: that is review.
 * Any other guard stop (an unverifiable target, an account control) leaves the form unfinished.
 */
async function failed(current: Run, page: Page, error: unknown): Promise<CommandOutcome> {
  const { app, step } = current;
  if (error instanceof GuardStop && error.actionClass === 'submit') return toReview(current, page);
  const message = messageOf(error);
  app?.logger.error({ step, status: 'failed', msg: message });
  // Recording the failure is best effort: the original error is the one to report.
  await screenshot(current, page, `${step}-error`).catch(ignore);
  await record(current, { lastResult: { status: 'error', step } }).catch(ignore);
  return { kind: 'error', step, message };
}
