import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { prepareBatch } from '../ai/batch.ts';
import { copyReviewRecords } from '../draft/provenance.ts';
import { copyRole, deleteRole, renameRole } from '../profile/index.ts';
import { mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { acceptAll, decideAiAnswer, listAiAnswers, REVIEW_ACTIONS, ReviewError, type ReviewAction } from '../ai/review.ts';
import { decideProfileDraft, readProfileDraft } from '../ai/setup.ts';
import { loadConfig } from '../config/config.ts';
import {
  AI_DRAFT_APPROVED, approvedKeys, clearApproved, currentDrafts, decideDraft, DRAFT_ACTIONS, DraftDecisionError, DraftStoreError,
  planDrafts, priceOf, provenanceScope, readDrafts, runDrafts, undrafted, type DraftAction,
} from '../draft/index.ts';
import { AnswerError, checkAnswers, type Answer } from '../engine/answers.ts';
import { writeFileAtomic } from '../home/atomic.ts';
import type { HomePaths } from '../home/layout.ts';
import { acceptChanges, readProposal, settleChanges, type ImportSource } from '../importer/index.ts';
import { LlmError, type LlmProvider } from '../llm/index.ts';
import { defaultResumePath, importResume, ResumeError } from '../resume/index.ts';
import {
  answerLayer, AnswerValueSchema, answersQuestion, createRole, deepMerge, defaultRole, DUMMY_PROFILE, finishProfileHint, inspectSource, isDryRun, isRoleSlug,
  listRoles, loadFromSource, missingSections, normalizeQuestionKey, ProfileError, profileStore, readRoleFiles, roleExists, RoleError,
  roleSource, setDefaultRole, splitForRole, writeProfile, writeRoleFiles, type AnswerBank, type ProfileSource, type RoleState,
} from '../profile/index.ts';
import type { ApplicationState, ApplicationStore } from '../state/index.ts';
import type { RunMode } from '../types.ts';
import { InvalidTransition, isStatus, type Tracker, type TrackerEntry } from '../tracker/index.ts';
import { assistRoutes } from './assist.ts';
import { currentFingerprint, isOpen, profileChanged } from './freshness.ts';
import { asObject, HttpError } from './http.ts';
import type { JobRunner } from './jobs.ts';
import type { Route } from './router.ts';
import { busyError, runRoutes } from './runs.ts';
import { listScreenshots, readScreenshot } from './screenshots.ts';

export interface ApiContext {
  /** Where an import's proposal waits (`imports/`). */
  home: HomePaths;
  tracker: Tracker;
  store: ApplicationStore;
  /** The portal's profile: one file, or role profiles with the role the portal was started with (R55). */
  source: ProfileSource;
  runner: JobRunner;
  /** Options every run the portal starts gets (`--headless` when asked). The run's mode is chosen per run, never here. */
  runArgs: string[];
  /** The private (0700) directory a resume's answers file is written under, in a new 0700 directory each time. */
  tempRoot: string;
  /** The model that reads a resume (R45), made when an import starts so a changed config.json is picked up. */
  provider: () => Promise<LlmProvider>;
}

export interface ApiRequest {
  params: Record<string, string>;
  query: URLSearchParams;
  body: () => Promise<unknown>;
}

export type ApiResult = { status?: number; json: unknown } | { status?: number; png: Buffer };
export type Handler = (request: ApiRequest) => Promise<ApiResult>;

/** The tracker's refusals as HTTP ones; anything else (a damaged file, a permission error) stays a server error. */
async function tracked<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    const message = (error as Error).message;
    if (error instanceof InvalidTransition) throw new HttpError(409, message);
    if (message.startsWith('No tracked application')) throw new HttpError(404, message);
    // The tracker's message quotes the status it was given; the portal never echoes a request value.
    if (message.startsWith('Unknown status')) throw new HttpError(400, 'Unknown status');
    if (/^(That ID matches|A note must)/.test(message)) throw new HttpError(400, message);
    throw error;
  }
}

interface Usage { appId: string; company: string; title?: string | null | undefined; status: string }

const summary = ({ appId, ats, company, title, jobUrl, status, role, mode, createdAt, updatedAt }: TrackerEntry) =>
  ({ appId, ats, company, title, jobUrl, status, role: role ?? null, mode: mode ?? null, createdAt, updatedAt });

/** A job URL the portal may start a run for: http(s) only, at most 2000 characters. */
function jobUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 2000) throw new HttpError(400, 'Enter the job\'s http(s) address');
  try {
    const url = new URL(value.trim());
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.href;
  } catch { /* refused below */ }
  throw new HttpError(400, 'Enter the job\'s http(s) address');
}

const progress = (state: ApplicationState) => ({
  mode: state.mode,
  currentStep: state.currentStep,
  completedSteps: state.completedSteps,
  pendingQuestions: state.pendingQuestions,
  lastResult: state.lastResult,
  finished: state.finished,
  updatedAt: state.updatedAt,
});

/** Every API route over the tracker, the stored applications and the profile. */
export function apiRoutes(context: ApiContext): Route<Handler>[] {
  const { tracker, store, source, runner } = context;
  const runs = { runner, store, tracker };
  /** Who a run is for and where: its role and its job's host (runs on one host wait for each other, R19). */
  const runDetails = (state: ApplicationState) => ({ role: state.role, host: new URL(state.target.applyUrl).hostname });
  const layered = source.kind === 'role';
  const home = source.kind === 'role' ? source.home : undefined;
  /**
   * The portal's own role: the one it was started with, while it exists. On a first run it may not exist yet (R55
   * onboarding): then the default role, else the first one there is, else none until the candidate creates one.
   */
  let started = source.kind === 'role' ? source.role : undefined;
  const portalRole = async (): Promise<string | undefined> => {
    const { home: root } = source as { home: string };
    if (started !== undefined && await roleExists(root, started)) return started;
    const fallback = await defaultRole(root);
    if (await roleExists(root, fallback)) return fallback;
    return (await listRoles(root))[0]?.slug;
  };
  /** The role a request names (`?role=`), else the portal's; refused when it does not exist. */
  const requestedRole = async (value: unknown): Promise<string> => {
    if (source.kind !== 'role') throw new HttpError(409, 'Role profiles are not in use: the portal runs with one profile file');
    const given = value === undefined || value === null || value === '';
    const role = given ? await portalRole() : value;
    if (role === undefined) throw new HttpError(409, 'No role profile yet: create your first role on the Profile page');
    if (typeof role !== 'string' || !isRoleSlug(role) || !await roleExists(source.home, role)) {
      throw new HttpError(400, 'No such role');
    }
    return role;
  };
  /** Where a profile stands, for the onboarding view: the missing paths and sections only, never a value. */
  const completeness = (state: RoleState) => state.complete
    ? { complete: true, missing: [], sections: [] }
    : { complete: false, missing: state.missing, sections: missingSections(state.missing) };
  /** Where a stored profile stands; one with wrong values (to fix in the editor) is not complete, with its issues. */
  const standing = async (chosen: ProfileSource) => {
    try {
      return completeness(await inspectSource(chosen));
    } catch (error) {
      if (error instanceof ProfileError && error.issues.length) return { complete: false, missing: [], sections: [], issues: error.issues };
      throw error;
    }
  };
  /** An application runs only with a complete profile; the Apply page says so too, but the server decides. */
  const requireComplete = async (chosen: ProfileSource): Promise<void> => {
    const state = await validated(() => inspectSource(chosen));
    if (!state.complete) {
      throw new HttpError(409, finishProfileHint(state.missing), { missing: state.missing, sections: missingSections(state.missing) });
    }
  };
  /** The profile an application is filled with: its own role when it has one, else the portal's. */
  const sourceFor = (role: string | undefined): ProfileSource =>
    source.kind === 'role' && role ? roleSource(source.home, role) : source;
  /** `--live` for a run the candidate chose to make real; a dry run needs no flag. */
  const modeArgs = (mode: RunMode): string[] => mode === 'live' ? ['--live'] : [];
  /** Whether a real application is possible with this role's profile: a dummy one (any dummy layer) is never real. */
  const realAllowance = async (role: string | undefined): Promise<{ realAllowed: boolean; reason: string | null }> => {
    const loaded = await loadFromSource(sourceFor(role)).catch(() => undefined);
    if (!loaded) return { realAllowed: false, reason: 'The profile could not be read, so only a dry run is possible.' };
    if (isDryRun(loaded)) return { realAllowed: false, reason: 'The dummy profile is loaded: only a dry run is possible.' };
    return { realAllowed: true, reason: null };
  };
  /** The options that give a child the same profile. */
  const profileArgs = (role: string | undefined): string[] => {
    const chosen = sourceFor(role);
    return chosen.kind === 'file' ? ['--profile', chosen.path] : ['--role', chosen.role];
  };
  /** Fingerprints per role, once per request. */
  const fingerprints = () => {
    const cache = new Map<string, Promise<string | undefined>>();
    return (role: string | undefined) => {
      const chosen = sourceFor(role);
      const key = chosen.kind === 'file' ? '' : chosen.role;
      if (!cache.has(key)) cache.set(key, currentFingerprint(chosen));
      return cache.get(key)!;
    };
  };
  const tempDir = () => mkdtemp(path.join(context.tempRoot, 'portal-answers-'));
  /** Answers checked by `POST …/answers`, kept for that application's next resume. */
  const answered = new Map<string, Answer[]>();
  // Profile writes from this process take turns, so two saves cannot lose one another's change.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(operation: () => Promise<T>): Promise<T> => {
    const run = queue.then(operation);
    queue = run.catch(() => undefined);
    return run;
  };

  /** One resume import at a time: each is a model call that takes a while and costs money. */
  let reading = false;
  type Batch = Awaited<ReturnType<typeof prepareBatch>>;
  let pending: { id: string; batch: Batch; review?: Awaited<ReturnType<Batch['draft']>> } | undefined;
  /** One drafting batch at a time (R46), for the same reason. */
  let drafting = false;
  /** The provenance scope of the bank an answers request edits. */
  const scopeOf = (role: string | undefined): string => provenanceScope(sourceFor(role));
  /** The drafts of an application, with the failures a request can cause as HTTP ones. */
  const draftsOf = async (state: ApplicationState) => {
    try {
      return currentDrafts(await readDrafts(store, state.appId), state.pendingQuestions);
    } catch (error) {
      if (error instanceof DraftStoreError) throw new HttpError(409, error.message);
      throw error;
    }
  };
  /** What drafting this application's open questions would send and cost; nothing is sent. */
  const draftPlan = async (state: ApplicationState) => {
    const settings = (await loadConfig(context.home.root)).llm;
    const provider = await context.provider();
    const price = priceOf(settings.model, settings.pricing);
    const questions = await undrafted(store, state.appId, state.pendingQuestions).catch(() => state.pendingQuestions);
    const plan = await planDrafts({ home: context.home, profile: await loadFromSource(sourceFor(state.role)), questions, price });
    return { settings, provider, price, plan };
  };
  const resumeAvailable = async (): Promise<boolean> => (await stat(defaultResumePath(context.home)).catch(() => undefined))?.isFile() === true;

  const entry = (id: string) => tracked(() => tracker.get(id));
  /** The stored progress; an unreadable state counts as none. */
  const stateOf = (appId: string) => store.load(appId).catch(() => undefined);
  const openState = async (id: string) => {
    const { appId, status } = await entry(id);
    const state = await stateOf(appId);
    if (!state) throw new HttpError(404, 'This application has no stored progress');
    // A state still unfinished for an application marked submitted by hand is no longer open for answers or a resume.
    if (state.finished || !isOpen(status)) throw new HttpError(409, 'This application is finished');
    return state;
  };

  async function readProfile(): Promise<{ file: string; raw: Record<string, unknown> }> {
    const file = await realpath((source as { path: string }).path);
    try {
      return { file, raw: asObject(JSON.parse(await readFile(file, 'utf8'))) };
    } catch {
      throw new HttpError(409, 'The stored profile is not a JSON object');
    }
  }

  /** Paths and reasons only: an issue never carries the value that failed. */
  async function validated<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch (error) {
      if (error instanceof ProfileError) throw new HttpError(400, error.issues.length ? 'Invalid profile' : error.message, { issues: error.issues });
      throw error;
    }
  }

  /** Validated with the CLI's schema, the previous version kept as `.bak`, written atomically with 0600. */
  const saveProfile = (file: string, raw: Record<string, unknown>) => validated(() => writeProfile(file, raw));

  /** A role's layers; a damaged file is a conflict to fix, not a server error. */
  const roleFiles = (role: string) => validated(() => readRoleFiles(home!, role));

  /** The answers the role uses, role first then base, and which layer holds each. */
  async function roleBank(role: string): Promise<{ answers: AnswerBank; scopes: Record<string, 'role' | 'base'> }> {
    const { baseAnswers, roleAnswers } = await roleFiles(role);
    const answers = { ...baseAnswers, ...roleAnswers };
    return { answers, scopes: Object.fromEntries(Object.keys(answers).map((key) => [key, Object.hasOwn(roleAnswers, key) ? 'role' : 'base'])) };
  }

  /**
   * Changes the stored answers bank (a change edits its copy, or returns a whole new bank), so a save never drops an
   * answer another write added meanwhile. With role profiles the bank is the role's answers over the base's: an
   * answer stays in the layer that holds it, a new one goes where `answerLayer` says, and a removed one leaves both.
   */
  const editAnswers = (change: (answers: Record<string, unknown>) => Record<string, unknown> | void, role?: string) => serial(async () => {
    if (role === undefined) {
      const { file, raw } = await readProfile();
      const current = { ...(raw['answers'] ?? {}) as Record<string, unknown> };
      const answers = change(current) ?? current;
      await saveProfile(file, { ...raw, answers });
      answered.clear();
      return { json: { answers } };
    }
    const { baseAnswers, roleAnswers } = await roleFiles(role);
    const current = { ...baseAnswers, ...roleAnswers };
    const answers = change(current) ?? current;
    const next = { baseAnswers: {} as AnswerBank, roleAnswers: {} as AnswerBank };
    for (const [key, value] of Object.entries(answers)) {
      next[answerLayer(key, roleAnswers, baseAnswers) === 'base' ? 'baseAnswers' : 'roleAnswers'][key] = value;
    }
    // An answer the role overrides keeps the base's own value for the other roles, unless it was removed.
    for (const [key, value] of Object.entries(baseAnswers)) {
      if (Object.hasOwn(answers, key) && !Object.hasOwn(next.baseAnswers, key)) next.baseAnswers[key] = value;
    }
    await validated(() => writeRoleFiles(home!, role, next));
    answered.clear();
    return { json: { answers, role, scopes: (await roleBank(role)).scopes } };
  });
  /** The role an answers request is about, or undefined for a single profile file. */
  const answersRole = async (value: unknown) => layered ? requestedRole(value) : undefined;

  const answerKey = (value: unknown): string => {
    const key = typeof value === 'string' ? normalizeQuestionKey(value) : '';
    if (!key) throw new HttpError(400, 'An answer has an empty key');
    return key;
  };
  /** An answer already in the bank, by the key it is stored under (an older spelling stays reachable), else normalized. */
  const savedKey = (answers: Record<string, unknown>, value: unknown): string =>
    typeof value === 'string' && Object.hasOwn(answers, value) ? value : answerKey(value);

  /**
   * The applications that asked each saved question: a filled field or a pending question whose normalized label
   * (or key) is the answer's key. Derived from stored progress; nothing extra is recorded.
   */
  async function answerUsage(keys: string[]): Promise<Record<string, Usage[]>> {
    const [listed, stored] = await Promise.all([tracker.list(), store.list()]);
    const entries = new Map(listed.map((application) => [application.appId, application]));
    const usage = new Map<string, Usage[]>();
    for (const { appId, state } of stored) {
      const application = entries.get(appId);
      if (!state || !application) continue;
      const asked = [
        ...state.fields.filter(({ status }) => status === 'filled').map(({ key, label }) => normalizeQuestionKey(label ?? key)),
        ...state.pendingQuestions.flatMap(({ key, label }) => [normalizeQuestionKey(label), normalizeQuestionKey(key)]),
      ];
      const { company, title, status } = application;
      // The engine's own test, so an answer stored under an older spelling shows the applications that used it.
      for (const key of keys) {
        if (!asked.some((question) => answersQuestion(key, question))) continue;
        usage.set(key, [...usage.get(key) ?? [], { appId, company, title, status }]);
      }
    }
    return Object.fromEntries(usage);
  }

  /** The change ids a request names. */
  const changeIds = (request: Record<string, unknown>): Set<string> => {
    const ids = request['ids'];
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) throw new HttpError(400, 'ids must be a list of change ids');
    return new Set(ids as string[]);
  };

  const routes: [string, string, Handler][] = [
    ['GET', '/api/applications', async ({ query }) => {
      const status = query.get('status') ?? undefined;
      if (status !== undefined && !isStatus(status)) throw new HttpError(400, 'Unknown status');
      const applications = await tracker.list(status);
      const fingerprint = fingerprints();
      return {
        json: {
          applications: await Promise.all(applications.map(async (application) => {
            // Only an open application can be flagged: a finished one needs no state read.
            const state = isOpen(application.status) ? await stateOf(application.appId) : undefined;
            return {
              ...summary(application),
              profileChanged: state !== undefined && profileChanged(application.status, state, await fingerprint(state.role)),
            };
          })),
        },
      };
    }],
    ['GET', '/api/applications/:id', async ({ params }) => {
      const application = await entry(params['id']!);
      const [state, screenshots] = await Promise.all([
        stateOf(application.appId), listScreenshots(store.paths(application.appId).directory),
      ]);
      const fingerprint = await fingerprints()(state?.role);
      return {
        json: {
          application, progress: state ? progress(state) : null, screenshots,
          profileChanged: profileChanged(application.status, state, fingerprint), open: isOpen(application.status),
        },
      };
    }],
    ['POST', '/api/applications/:id/status', async ({ params, body }) => {
      const { status, note } = asObject(await body());
      if (typeof status !== 'string') throw new HttpError(400, 'status must be a string');
      if (note !== undefined && typeof note !== 'string') throw new HttpError(400, 'note must be a string');
      const application = await tracked(() => tracker.mark(params['id']!, status, {
        source: 'portal', ...(note !== undefined && { note }),
      }));
      return { json: { application } };
    }],
    ['GET', '/api/applications/:id/screenshots/:n', async ({ params }) => {
      const { appId } = await entry(params['id']!);
      const png = await readScreenshot(store.paths(appId).directory, Number(params['n']));
      if (!png) throw new HttpError(404, 'No such screenshot');
      return { png };
    }],
    ['POST', '/api/applications/:id/answers', async ({ params, body }) => {
      const state = await openState(params['id']!);
      if (!state.pendingQuestions.length) throw new HttpError(409, 'No questions are pending');
      let answers: Answer[];
      try {
        answers = await checkAnswers(asObject(await body())['answers'], state.pendingQuestions, 'The answers');
      } catch (error) {
        if (error instanceof AnswerError) throw new HttpError(400, error.message);
        throw error;
      }
      // One write for all of them: a failure leaves the bank as it was, never half updated.
      // Saved to the role the application is filled with (or the base, for a question about the person).
      await editAnswers((bank) => {
        for (const { key, value } of answers) bank[answerKey(key)] = value;
      }, layered ? state.role ?? (source as { role: string }).role : undefined);
      answered.set(state.appId, answers);
      return { json: { saved: answers.map(({ key }) => key) } };
    }],
    ['POST', '/api/applications/:id/resume', async ({ params }) => {
      const state = await openState(params['id']!);
      const args = ['resume', state.appId, '--json', ...modeArgs(state.mode), ...profileArgs(state.role), ...context.runArgs];
      const details = runDetails(state);
      if (!state.pendingQuestions.length) return { status: 202, json: { job: runner.start(state.appId, args, undefined, 'resume', state.mode, details) } };
      // With nothing answered yet, questions that are all optional need no answers; a required one does.
      const stored = answered.get(state.appId) ?? [];
      // The questions may have changed since (a resume from the terminal): stale answers are asked for again.
      let answers: Answer[];
      try {
        answers = await checkAnswers(Object.fromEntries(stored.map(({ key, value }) => [key, value])), state.pendingQuestions);
      } catch {
        const changed = answered.delete(state.appId);
        throw new HttpError(409, changed ? 'The pending questions have changed; answer them again' : 'Answer the pending questions first');
      }
      // The resume asks every pending question again; a non-interactive child takes them from a file.
      const directory = await tempDir();
      const cleanup = () => rm(directory, { recursive: true, force: true });
      try {
        const file = path.join(directory, 'answers.json');
        await writeFileAtomic(file, JSON.stringify(Object.fromEntries(answers.map(({ key, value }) => [key, value]))));
        // Another resume may have started while the file was written: then this one is refused here.
        const job = runner.start(state.appId, [...args, '--answers', file], cleanup, 'resume', state.mode, details);
        answered.delete(state.appId);
        return { status: 202, json: { job } };
      } catch (error) {
        await cleanup();
        throw error;
      }
    }],
    ['POST', '/api/applications/:id/refill', async ({ params }) => {
      const application = await entry(params['id']!);
      const state = await stateOf(application.appId);
      if (!profileChanged(application.status, state, await fingerprints()(state?.role))) {
        throw new HttpError(409, 'Only an open application filled from an older profile can be filled again');
      }
      // `apply <stored URL>` resolves to the same appId and restarts it from the current profile; it stops at review
      // and never submits. The CLI takes only a URL there, not an appId.
      const args = [state!.target.applyUrl, '--json', ...modeArgs(state!.mode), ...profileArgs(state!.role), ...context.runArgs];
      return { status: 202, json: { job: runner.start(application.appId, args, undefined, 'refill', state!.mode, runDetails(state!)) } };
    }],
    // AI-drafted answers to an application's pending questions (R46): drafts with their sources, the cost before a
    // batch, and the candidate's decision on each. Only an accepted or edited answer reaches the answers bank.
    ['GET', '/api/applications/:id/drafts', async ({ params }) => {
      const state = await openState(params['id']!);
      return { json: { drafts: await draftsOf(state) } };
    }],
    ['GET', '/api/applications/:id/drafts/estimate', async ({ params }) => {
      const state = await openState(params['id']!);
      if (!state.pendingQuestions.length) throw new HttpError(409, 'No questions are pending');
      const { settings, provider, plan } = await draftPlan(state);
      const billed = provider.kind === 'anthropic';
      return {
        json: {
          provider: provider.label, billed, questions: plan.estimate.questions,
          neverDraft: plan.items.filter(({ category }) => category).length,
          inputTokens: plan.estimate.inputTokens, outputTokens: plan.estimate.outputTokens,
          ...(billed && { usd: plan.estimate.usd, capUsd: settings.maxDraftCostUsd }),
          sources: Object.keys(plan.sources),
        },
      };
    }],
    ['POST', '/api/applications/:id/drafts', async ({ params, body }) => {
      const state = await openState(params['id']!);
      // The browser shows the estimate first; the batch runs only on an explicit confirmation.
      if (asObject(await body())['confirm'] !== true) throw new HttpError(400, 'Confirm the estimate first');
      if (!state.pendingQuestions.length) throw new HttpError(409, 'No questions are pending');
      if (drafting) throw new HttpError(409, 'Answers are already being drafted');
      drafting = true;
      try {
        const { settings, provider, price, plan } = await draftPlan(state);
        if (provider.kind === 'anthropic' && plan.estimate.usd > settings.maxDraftCostUsd) {
          throw new HttpError(409, 'The estimate is over the cost cap: raise llm.maxDraftCostUsd in config.json');
        }
        const { drafts, stats } = await runDrafts({ plan, provider, store, appId: state.appId, pending: state.pendingQuestions, price, capUsd: settings.maxDraftCostUsd });
        return { json: { drafts, stats } };
      } catch (error) {
        if (error instanceof LlmError) throw new HttpError(502, error.message);
        throw error;
      } finally {
        drafting = false;
      }
    }],
    ['POST', '/api/applications/:id/drafts/decide', async ({ params, body }) => {
      const state = await openState(params['id']!);
      const request = asObject(await body());
      const { key, action } = request;
      if (typeof key !== 'string') throw new HttpError(400, 'key must be a pending question key');
      if (typeof action !== 'string' || !DRAFT_ACTIONS.includes(action as DraftAction)) throw new HttpError(400, 'action must be accept, edit or reject');
      return serial(async () => {
        let draft;
        try {
          draft = await validated(() => decideDraft({
            home: context.home, store, appId: state.appId, questions: state.pendingQuestions, source: sourceFor(state.role),
            key, action: action as DraftAction, value: request['value'],
          }));
        } catch (error) {
          if (error instanceof DraftDecisionError || error instanceof DraftStoreError) throw new HttpError(409, error.message);
          throw error;
        }
        // The approved answer counts as answered for this application's next resume, like one saved from the form.
        if (draft.value !== undefined) {
          answered.set(state.appId, [...(answered.get(state.appId) ?? []).filter((answer) => answer.key !== key), { key, value: draft.value }]);
        }
        return { json: { draft } };
      });
    }],
    ['GET', '/api/jobs/current', async () => ({ json: { job: runner.current ?? null } })],
    ...runRoutes(runs),
    ['POST', '/api/roles/manage', async ({ body }) => {
      const parsed = z.discriminatedUnion('action', [
        z.object({ action: z.enum(['copy', 'rename']), name: z.string().trim().min(1).max(100), role: z.string().min(1) }),
        z.object({ action: z.literal('default'), role: z.string().min(1) }),
        z.object({ action: z.literal('delete'), role: z.string().min(1), confirmed: z.literal(true) }),
      ]).safeParse(await body());
      if (!parsed.success) throw new HttpError(400, 'Check the action, role and confirmation');
      const action = parsed.data;
      return serial(async () => {
        const role = await requestedRole(action.role);
        if (runner.busy) throw await busyError(runs, 'Wait for the running applications to finish, or cancel them');
        try {
          if (action.action === 'default') {
            await setDefaultRole(home!, role);
            started = role;
          } else if (action.action === 'delete') {
            await deleteRole(home!, role);
          } else {
            const rename = action.action === 'rename';
            const created = await (rename ? renameRole : copyRole)(home!, role, action.name);
            await copyReviewRecords(context.home, role, created.slug);
            if (rename && started === role) started = created.slug;
            return { json: { selected: created.slug } };
          }
          return { json: { selected: await portalRole() } };
        } catch (error) {
          if (error instanceof RoleError) throw new HttpError(400, 'Use a unique valid name and keep the default and last role.');
          throw error;
        }
      });
    }],
    ['POST', '/api/roles/setup', async ({ body }) => {
      if (!layered || reading) throw new HttpError(409, 'Setup needs role profiles and an idle resume reader');
      const request = asObject(await body());
      reading = true;
      try {
        if (typeof request['titles'] === 'string') {
          const batch = await prepareBatch(context.home, request['titles'], await context.provider(), (await loadConfig(context.home.root)).llm);
          pending = { batch, id: randomUUID() };
          return { json: { id: pending.id, cost: batch.cost } };
        }
        if (!pending || pending.id !== request['id']) throw new HttpError(409, 'Restart setup to review the current proposal');
        if (request['consent'] === true && !pending.review) {
          pending.review = await pending.batch.draft();
          const { changes, proposals } = pending.review;
          return { json: { changes, proposals } };
        }
        const selected = z.array(z.string()).safeParse(request['selected']);
        if (!selected.success || !pending.review) throw new HttpError(400, 'Review the proposals before saving');
        const review = pending.review;
        const role = await serial(() => review.save(selected.data));
        pending = undefined;
        return { json: { role } };
      } catch (error) {
        if (error instanceof RoleError || error instanceof ResumeError || error instanceof LlmError) throw new HttpError(400, error.message);
        throw error;
      } finally {
        reading = false;
      }
    }],
    ['GET', '/api/roles', async () => {
      if (source.kind === 'file') return { json: { layered: false, roles: [], defaultRole: null } };
      // The page pre-selects the role the portal was started with: `--role`, else the default role.
      return { json: { layered: true, roles: await listRoles(source.home), defaultRole: await portalRole() ?? null } };
    }],
    // First run (R55 onboarding): the candidate's first role, or another one, made from the portal. The first role
    // becomes the default (and the portal's), as does any role created with `makeDefault`.
    ['POST', '/api/roles', async ({ body }) => {
      if (source.kind !== 'role') throw new HttpError(409, 'Role profiles are not in use: the portal runs with one profile file');
      const request = asObject(await body());
      const name = request['name'];
      if (typeof name !== 'string' || !name.trim() || name.length > 100) throw new HttpError(400, 'Give the role a name (up to 100 characters)');
      return serial(async () => {
        const first = await portalRole() === undefined;
        let created;
        try {
          created = await createRole(source.home, name);
        } catch (error) {
          // The store's messages quote the name; the portal never echoes what it was sent.
          if (error instanceof RoleError) {
            throw new HttpError(400, /already exists/.test(error.message) ? 'A role with that name already exists' : 'Give the role a name with letters or digits (not "base")');
          }
          throw error;
        }
        if (first || request['makeDefault'] === true) {
          await setDefaultRole(source.home, created.slug);
          started = created.slug;
        }
        // A role was just made, so the portal has one.
        return { status: 201, json: { role: { ...created, default: started === created.slug }, roles: await listRoles(source.home), defaultRole: (await portalRole())! } };
      });
    }],
    // Where onboarding stands: whether there is a role yet, and what the chosen role's profile still lacks (paths only).
    ['GET', '/api/onboarding', async ({ query }) => {
      if (source.kind === 'file') return { json: { layered: false, needsRole: false, role: null, ...await standing(source) } };
      if (!query.get('role') && await portalRole() === undefined) {
        return { json: { layered: true, needsRole: true, role: null, complete: false, missing: [], sections: [] } };
      }
      const role = await requestedRole(query.get('role'));
      return { json: { layered: true, needsRole: false, role, ...await standing(roleSource(source.home, role)) } };
    }],
    // A new application for a job URL with the chosen role (R55). Like every `apply <url>`, the run stops at review:
    // nothing is ever submitted from here, and a submit still needs the candidate's own confirmation.
    // Whether this role's profile allows a real application (the Apply page disables the choice otherwise).
    ['GET', '/api/apply/mode', async ({ query }) => {
      const role = layered ? await requestedRole(query.get('role')) : undefined;
      return { json: await realAllowance(role) };
    }],
    ['POST', '/api/apply', async ({ body }) => {
      const request = asObject(await body());
      const url = jobUrl(request['url']);
      const role = layered ? await requestedRole(request['role']) : undefined;
      await requireComplete(sourceFor(role));
      // R56: the Apply page's "Answer unknown questions with AI" box; absent, config.json decides.
      const ai = request['ai'] === true ? ['--ai'] : request['ai'] === false ? ['--no-ai'] : [];
      // Dry run unless a real application is asked for; a dummy profile is dry run whatever the request says.
      const asked = request['mode'];
      if (asked !== undefined && asked !== 'dry-run' && asked !== 'live') throw new HttpError(400, 'mode must be dry-run or live');
      const mode: RunMode = asked === 'live' && (await realAllowance(role)).realAllowed ? 'live' : 'dry-run';
      // R52: a job board posting opens in the candidate's own browser, with the answer panel here; nothing is automated there.
      const args = ['--assisted', url, '--json', ...modeArgs(mode), ...profileArgs(role), ...ai, ...context.runArgs];
      return { status: 202, json: { job: runner.start(null, args, undefined, 'apply', mode, { role, host: new URL(url).hostname }) } };
    }],
    ['GET', '/api/profile', async ({ query }) => {
      if (!layered) return { json: { profile: (await readProfile()).raw } };
      const role = await requestedRole(query.get('role'));
      const { base, role: own } = await roleFiles(role);
      // The editor works on the whole profile; a save splits it back into the base and the role.
      return { json: { profile: deepMerge(base, own), role, ...await standing(roleSource(home!, role)) } };
    }],
    // A starting point for trying the portal: the editor shows it, and nothing is written until it is saved.
    ['GET', '/api/profile/dummy', async () => ({ json: { profile: DUMMY_PROFILE } })],
    ['PUT', '/api/profile', async ({ body, query }) => {
      const given = asObject(asObject(await body())['profile']);
      if (layered) {
        const role = await requestedRole(query.get('role'));
        return serial(async () => {
          const { base, role: next } = splitForRole(await roleFiles(role), given);
          // An unfinished profile is saved too (onboarding fills it in steps); the response says what is still missing.
          const state = await validated(() => writeRoleFiles(home!, role, { base, role: next }));
          answered.clear();
          return { json: { profile: deepMerge(base, next), role, ...completeness(state) } };
        });
      }
      return serial(async () => {
        // The answers bank is the stored one: the page's copy may predate answers saved since (a resume, the bank).
        // A stored file that is not JSON has no bank to keep: the given profile replaces it (the damaged one is the .bak).
        const stored = await readProfile().catch((error: unknown) => {
          if (error instanceof HttpError) return undefined;
          throw error;
        });
        const profile = stored ? { ...given, answers: stored.raw['answers'] } : given;
        await saveProfile(stored?.file ?? await realpath(source.path), profile);
        answered.clear();
        return { json: { profile } };
      });
    }],
    ['GET', '/api/answers', async ({ query }) => {
      const role = await answersRole(query.get('role'));
      const bank = role === undefined ? { answers: ((await readProfile()).raw['answers'] ?? {}) as Record<string, unknown> } : await roleBank(role);
      return {
        json: {
          ...bank, ...(role !== undefined && { role }), usedBy: await answerUsage(Object.keys(bank.answers)),
          // Answers approved from AI drafts (R46), labelled as such in the editor.
          [AI_DRAFT_APPROVED]: await approvedKeys(context.home, scopeOf(role)),
        },
      };
    }],
    ['POST', '/api/answers/edit', async ({ body }) => {
      const request = asObject(await body());
      const parsed = AnswerValueSchema.safeParse(request['value']);
      if (!parsed.success) throw new HttpError(400, 'An answer is invalid');
      const role = await answersRole(request['role']);
      let edited: string[] = [];
      return editAnswers((answers) => {
        const key = savedKey(answers, request['key']);
        // Adding never replaces an answer the bank already holds for that question, under any spelling.
        if (request['create'] === true && Object.keys(answers).some((stored) => answersQuestion(stored, key))) {
          throw new HttpError(409, 'An answer is already saved for that question: edit it instead');
        }
        const previous = request['previousKey'] === undefined ? key : savedKey(answers, request['previousKey']);
        // An edit or rename of an answer another tab deleted must not bring it back.
        if (request['previousKey'] !== undefined && !Object.hasOwn(answers, previous)) {
          throw new HttpError(404, 'No answer is saved for that question');
        }
        if (previous !== key) {
          if (Object.keys(answers).some((stored) => stored !== previous && answersQuestion(stored, key))) {
            throw new HttpError(409, 'Another answer is already saved for that question');
          }
          delete answers[previous];
        }
        answers[key] = parsed.data;
        edited = [previous, key];
      }, role).then(async (result) => {
        // Edited by hand: no longer the approved AI draft it may have been.
        for (const changed of edited) await clearApproved(context.home, scopeOf(role), changed);
        return result;
      });
    }],
    ['POST', '/api/answers/remove', async ({ body }) => {
      const request = asObject(await body());
      const role = await answersRole(request['role']);
      let removed = '';
      return editAnswers((answers) => {
        const key = savedKey(answers, request['key']);
        if (!Object.hasOwn(answers, key)) throw new HttpError(404, 'No answer is saved for that question');
        delete answers[key];
        removed = key;
      }, role).then(async (result) => {
        await clearApproved(context.home, scopeOf(role), removed);
        return result;
      });
    }],
    // Copies one answer from a role to another (R55): into the target role's own answers, never over one it has.
    ['POST', '/api/answers/copy', async ({ body }) => {
      const request = asObject(await body());
      const from = await requestedRole(request['from']);
      const to = await requestedRole(request['to']);
      if (from === to) throw new HttpError(400, 'Choose another role to copy to');
      const { answers } = await roleBank(from);
      const key = savedKey(answers, request['key']);
      if (!Object.hasOwn(answers, key)) throw new HttpError(404, 'No answer is saved for that question');
      return serial(async () => {
        const { roleAnswers } = await roleFiles(to);
        if (Object.keys(roleAnswers).some((stored) => answersQuestion(stored, normalizeQuestionKey(key)))) {
          throw new HttpError(409, 'That role already has an answer for this question');
        }
        await validated(() => writeRoleFiles(home!, to, { roleAnswers: { ...roleAnswers, [key]: answers[key] } }));
        answered.clear();
        return { json: { copied: key, to } };
      });
    }],
    // The profile changes an import (a LinkedIn export, or the resume) proposed: applied only when accepted here.
    ['GET', '/api/import/:source', async ({ params }) => ({
      json: { proposal: await readProposal(context.home, params['source'] as ImportSource) ?? null, resumeAvailable: await resumeAvailable() },
    })],
    // Reads the resume at its fixed place (the browser never names a file) and proposes changes; nothing is applied.
    ['POST', '/api/import/resume', async ({ body }) => {
      const request = asObject(await body());
      const target = source.kind === 'role' ? roleSource(source.home, await requestedRole(request['role'])) : source;
      if (reading) throw new HttpError(409, 'The resume is already being read');
      reading = true;
      try {
        const { proposal, dropped } = await importResume({ home: context.home, profile: profileStore(target), path: defaultResumePath(context.home), provider: await context.provider() });
        return { json: { proposal, dropped } };
      } catch (error) {
        // The fixed messages of a resume or model failure are safe to show; anything else is a server error.
        if (error instanceof ResumeError) throw new HttpError(400, error.message);
        if (error instanceof LlmError) throw new HttpError(502, error.message);
        throw error;
      } finally {
        reading = false;
      }
    }],
    ['POST', '/api/import/:source/accept', async ({ body, params }) => {
      const request = asObject(await body());
      const ids = changeIds(request);
      const kind = params['source'] as ImportSource;
      // With role profiles the changes go to the role the editor shows, over the shared base.
      const target = source.kind === 'role' ? roleSource(source.home, await requestedRole(request['role'])) : source;
      return serial(async () => {
        if (target.kind === 'file') await readProfile();
        const result = await validated(() => acceptChanges(context.home, profileStore(target), ids, kind));
        answered.clear();
        return { json: { applied: result.applied.map(({ id }) => id), stale: result.stale.map(({ id }) => id), proposal: await readProposal(context.home, kind) ?? null } };
      });
    }],
    ['POST', '/api/import/:source/dismiss', async ({ body, params }) => {
      const ids = changeIds(asObject(await body()));
      return serial(async () => ({ json: { proposal: await settleChanges(context.home, ids, params['source'] as ImportSource) ?? null } }));
    }],
    ['PUT', '/api/answers', async ({ body }) => {
      const request = asObject(await body());
      const given = asObject(request['answers']);
      const bank = new Map<string, unknown>();
      for (const [name, value] of Object.entries(given)) {
        const key = normalizeQuestionKey(name);
        if (!key) throw new HttpError(400, 'An answer has an empty key');
        if (bank.has(key)) throw new HttpError(400, 'Two answers are for the same question');
        const parsed = AnswerValueSchema.safeParse(value);
        if (!parsed.success) throw new HttpError(400, 'An answer is invalid');
        bank.set(key, parsed.data);
      }
      const answers = Object.fromEntries(bank);
      return editAnswers(() => answers, await answersRole(request['role']));
    }],
    // R56: the AI answers saved to a role (the setup wizard's and live ones), for the candidate's bulk review.
    ['GET', '/api/ai-answers', async ({ query }) => {
      const role = await answersRole(query.get('role'));
      const chosen = sourceFor(role);
      // A role whose profile does not validate is the candidate's to fix, as on the answers list itself.
      const items = await validated(() => listAiAnswers(context.home, chosen));
      const profileDraft = chosen.kind === 'role' ? await readProfileDraft(chosen) ?? null : null;
      return { json: { ...(role !== undefined && { role }), items, profileDraft } };
    }],
    ['POST', '/api/ai-answers/decide', async ({ body }) => {
      const request = asObject(await body());
      const chosen = sourceFor(await answersRole(request['role']));
      const { scope, key, action } = request;
      if (typeof scope !== 'string' || typeof key !== 'string' || !REVIEW_ACTIONS.includes(action as ReviewAction)) {
        throw new HttpError(400, 'Name the answer and accept, edit or reject');
      }
      return serial(async () => {
        try {
          await validated(() => decideAiAnswer({ home: context.home, source: chosen, scope, key, action: action as ReviewAction, value: request['value'] }));
        } catch (error) {
          if (error instanceof ReviewError) throw new HttpError(error.message.startsWith('No AI answer') ? 404 : 400, error.message);
          throw error;
        }
        answered.clear();
        return { json: { items: await listAiAnswers(context.home, chosen) } };
      });
    }],
    ['POST', '/api/ai-answers/accept-all', async ({ body }) => {
      const chosen = sourceFor(await answersRole(asObject(await body())['role']));
      return serial(async () => {
        const accepted = await acceptAll(context.home, chosen);
        return { json: { accepted, items: await listAiAnswers(context.home, chosen) } };
      });
    }],
    ['POST', '/api/ai-answers/profile', async ({ body }) => {
      const request = asObject(await body());
      const role = await requestedRole(request['role']);
      const action = request['action'];
      if (action !== 'accept' && action !== 'reject') throw new HttpError(400, 'Accept or reject the drafted profile');
      const edits = request['edits'] === undefined ? {} : asObject(request['edits']);
      const chosen = { kind: 'role' as const, home: home!, role };
      const given: Parameters<typeof decideProfileDraft>[2] = {};
      if (typeof edits['headline'] === 'string') given.headline = edits['headline'].slice(0, 200);
      if (typeof edits['summary'] === 'string') given.summary = edits['summary'].slice(0, 2000);
      if (Array.isArray(edits['skills']) && edits['skills'].every((skill) => typeof skill === 'string')) given.skills = (edits['skills'] as string[]).slice(0, 100);
      return serial(async () => {
        if (!await readProfileDraft(chosen)) throw new HttpError(404, 'No drafted role profile is waiting');
        await validated(() => decideProfileDraft(chosen, action, given));
        return { json: { profileDraft: null } };
      });
    }],
    ...assistRoutes({
      home: context.home, tracker, entry, sourceFor, provider: context.provider,
      load: (chosen) => validated(() => loadFromSource(chosen)),
    }),
  ];
  return routes.map(([method, pattern, handler]) => ({ method, pattern, handler }));
}
