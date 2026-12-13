import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { AnswerError, checkAnswers, type Answer } from '../engine/answers.ts';
import { writeFileAtomic } from '../home/atomic.ts';
import type { HomePaths } from '../home/layout.ts';
import { acceptChanges, readProposal, settleChanges } from '../importer/index.ts';
import {
  AnswerValueSchema, answersQuestion, DUMMY_PROFILE, normalizeQuestionKey, ProfileError, writeProfile,
} from '../profile/index.ts';
import type { ApplicationState, ApplicationStore } from '../state/index.ts';
import { InvalidTransition, isStatus, type Tracker, type TrackerEntry } from '../tracker/index.ts';
import { currentFingerprint, isOpen, profileChanged } from './freshness.ts';
import { asObject, HttpError } from './http.ts';
import type { JobRunner } from './jobs.ts';
import type { Route } from './router.ts';
import { listScreenshots, readScreenshot } from './screenshots.ts';

export interface ApiContext {
  /** Where an import's proposal waits (`imports/`). */
  home: HomePaths;
  tracker: Tracker;
  store: ApplicationStore;
  profilePath: string;
  runner: JobRunner;
  /** Options every `apply resume` the portal starts gets: the profile, and `--live` only when the portal is live. */
  runArgs: string[];
  /** The private (0700) directory a resume's answers file is written under, in a new 0700 directory each time. */
  tempRoot: string;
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

const summary = ({ appId, ats, company, title, jobUrl, status, createdAt, updatedAt }: TrackerEntry) =>
  ({ appId, ats, company, title, jobUrl, status, createdAt, updatedAt });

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
  const { tracker, store, profilePath, runner } = context;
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
    const file = await realpath(profilePath);
    try {
      return { file, raw: asObject(JSON.parse(await readFile(file, 'utf8'))) };
    } catch {
      throw new HttpError(409, 'The stored profile is not a JSON object');
    }
  }

  /** An invalid profile as a 400 with its issues (paths and reasons only: an issue never carries the value that failed). */
  const invalidProfile = (error: unknown): never => {
    if (error instanceof ProfileError) throw new HttpError(400, 'Invalid profile', { issues: error.issues });
    throw error;
  };

  /** Validated with the CLI's schema, the previous version kept as `.bak`, written atomically with 0600. */
  const saveProfile = (file: string, raw: Record<string, unknown>): Promise<void> => writeProfile(file, raw).then(() => undefined, invalidProfile);

  /** Changes the stored answers bank (a change edits its copy, or returns a whole new bank), so a save never drops an answer another write added meanwhile. */
  const editAnswers = (change: (answers: Record<string, unknown>) => Record<string, unknown> | void) => serial(async () => {
    const { file, raw } = await readProfile();
    const current = { ...(raw['answers'] ?? {}) as Record<string, unknown> };
    const answers = change(current) ?? current;
    await saveProfile(file, { ...raw, answers });
    answered.clear();
    return { json: { answers } };
  });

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
  const changeIds = async (body: () => Promise<unknown>): Promise<Set<string>> => {
    const ids = asObject(await body())['ids'];
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) throw new HttpError(400, 'ids must be a list of change ids');
    return new Set(ids as string[]);
  };

  const routes: [string, string, Handler][] = [
    ['GET', '/api/applications', async ({ query }) => {
      const status = query.get('status') ?? undefined;
      if (status !== undefined && !isStatus(status)) throw new HttpError(400, 'Unknown status');
      const [applications, fingerprint] = await Promise.all([tracker.list(status), currentFingerprint(profilePath)]);
      return {
        json: {
          applications: await Promise.all(applications.map(async (application) => ({
            ...summary(application),
            // Only an open application can be flagged: a finished one needs no state read.
            profileChanged: isOpen(application.status)
              && profileChanged(application.status, await stateOf(application.appId), fingerprint),
          }))),
        },
      };
    }],
    ['GET', '/api/applications/:id', async ({ params }) => {
      const application = await entry(params['id']!);
      const [state, screenshots, fingerprint] = await Promise.all([
        stateOf(application.appId), listScreenshots(store.paths(application.appId).directory), currentFingerprint(profilePath),
      ]);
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
      await editAnswers((bank) => {
        for (const { key, value } of answers) bank[answerKey(key)] = value;
      });
      answered.set(state.appId, answers);
      return { json: { saved: answers.map(({ key }) => key) } };
    }],
    ['POST', '/api/applications/:id/resume', async ({ params }) => {
      const state = await openState(params['id']!);
      if (runner.busy) throw new HttpError(409, 'Another application is already running');
      const args = ['resume', state.appId, '--json', ...context.runArgs];
      if (!state.pendingQuestions.length) return { status: 202, json: { job: runner.start(state.appId, args) } };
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
        const job = runner.start(state.appId, [...args, '--answers', file], cleanup);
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
      if (!profileChanged(application.status, state, await currentFingerprint(profilePath))) {
        throw new HttpError(409, 'Only an open application filled from an older profile can be filled again');
      }
      if (runner.busy) throw new HttpError(409, 'Another application is already running');
      // `apply <stored URL>` resolves to the same appId and restarts it from the current profile; it stops at review
      // and never submits. The CLI takes only a URL there, not an appId.
      const args = [state!.target.applyUrl, '--json', ...context.runArgs];
      return { status: 202, json: { job: runner.start(application.appId, args, undefined, 'refill') } };
    }],
    ['GET', '/api/jobs/current', async () => ({ json: { job: runner.current ?? null } })],
    ['GET', '/api/profile', async () => ({ json: { profile: (await readProfile()).raw } })],
    // A starting point for trying the portal: the editor shows it, and nothing is written until it is saved.
    ['GET', '/api/profile/dummy', async () => ({ json: { profile: DUMMY_PROFILE } })],
    ['PUT', '/api/profile', async ({ body }) => {
      const given = asObject(asObject(await body())['profile']);
      return serial(async () => {
        // The answers bank is the stored one: the page's copy may predate answers saved since (a resume, the bank).
        // A stored file that is not JSON has no bank to keep: the given profile replaces it (the damaged one is the .bak).
        const stored = await readProfile().catch((error: unknown) => {
          if (error instanceof HttpError) return undefined;
          throw error;
        });
        const profile = stored ? { ...given, answers: stored.raw['answers'] } : given;
        await saveProfile(stored?.file ?? await realpath(profilePath), profile);
        answered.clear();
        return { json: { profile } };
      });
    }],
    ['GET', '/api/answers', async () => {
      const answers = ((await readProfile()).raw['answers'] ?? {}) as Record<string, unknown>;
      return { json: { answers, usedBy: await answerUsage(Object.keys(answers)) } };
    }],
    ['POST', '/api/answers/edit', async ({ body }) => {
      const request = asObject(await body());
      const parsed = AnswerValueSchema.safeParse(request['value']);
      if (!parsed.success) throw new HttpError(400, 'An answer is invalid');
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
      });
    }],
    ['POST', '/api/answers/remove', async ({ body }) => {
      const requested = asObject(await body())['key'];
      return editAnswers((answers) => {
        const key = savedKey(answers, requested);
        if (!Object.hasOwn(answers, key)) throw new HttpError(404, 'No answer is saved for that question');
        delete answers[key];
      });
    }],
    // The profile changes an import of the candidate's LinkedIn export proposed: applied only when accepted here.
    ['GET', '/api/import/linkedin', async () => ({ json: { proposal: await readProposal(context.home) ?? null } })],
    ['POST', '/api/import/linkedin/accept', async ({ body }) => {
      const ids = await changeIds(body);
      return serial(async () => {
        const { file } = await readProfile();
        const result = await acceptChanges(context.home, file, ids).catch(invalidProfile);
        answered.clear();
        return { json: { applied: result.applied.map(({ id }) => id), stale: result.stale.map(({ id }) => id), proposal: await readProposal(context.home) ?? null } };
      });
    }],
    ['POST', '/api/import/linkedin/dismiss', async ({ body }) => {
      const ids = await changeIds(body);
      return serial(async () => ({ json: { proposal: await settleChanges(context.home, ids) ?? null } }));
    }],
    ['PUT', '/api/answers', async ({ body }) => {
      const given = asObject(asObject(await body())['answers']);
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
      return editAnswers(() => answers);
    }],
  ];
  return routes.map(([method, pattern, handler]) => ({ method, pattern, handler }));
}
