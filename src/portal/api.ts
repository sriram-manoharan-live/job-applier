import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { AnswerError, checkAnswers, type Answer } from '../engine/answers.ts';
import { writeFileAtomic } from '../home/atomic.ts';
import {
  AnswerValueSchema, normalizeQuestionKey, parseProfile, saveAnswer, type ProfileError,
} from '../profile/index.ts';
import type { ApplicationState, ApplicationStore } from '../state/index.ts';
import { InvalidTransition, isStatus, type Tracker, type TrackerEntry } from '../tracker/index.ts';
import { asObject, HttpError } from './http.ts';
import type { JobRunner } from './jobs.ts';
import type { Route } from './router.ts';
import { listScreenshots, readScreenshot } from './screenshots.ts';

export interface ApiContext {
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
    const { appId } = await entry(id);
    const state = await stateOf(appId);
    if (!state) throw new HttpError(404, 'This application has no stored progress');
    if (state.finished) throw new HttpError(409, 'This application is finished');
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

  async function saveProfile(file: string, raw: Record<string, unknown>): Promise<void> {
    try {
      parseProfile(raw, file);
    } catch (error) {
      // parseProfile throws only ProfileError. Paths and reasons only: an issue never carries the value that failed.
      throw new HttpError(400, 'Invalid profile', { issues: (error as ProfileError).issues });
    }
    await writeFileAtomic(file, `${JSON.stringify(raw, null, 2)}\n`);
  }

  const routes: [string, string, Handler][] = [
    ['GET', '/api/applications', async ({ query }) => {
      const status = query.get('status') ?? undefined;
      if (status !== undefined && !isStatus(status)) throw new HttpError(400, 'Unknown status');
      return { json: { applications: (await tracker.list(status)).map(summary) } };
    }],
    ['GET', '/api/applications/:id', async ({ params }) => {
      const application = await entry(params['id']!);
      const [state, screenshots] = await Promise.all([
        stateOf(application.appId), listScreenshots(store.paths(application.appId).directory),
      ]);
      return { json: { application, progress: state ? progress(state) : null, screenshots } };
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
      await serial(async () => {
        for (const { key, value } of answers) await saveAnswer(profilePath, key, value);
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
    ['GET', '/api/jobs/current', async () => ({ json: { job: runner.current ?? null } })],
    ['GET', '/api/profile', async () => ({ json: { profile: (await readProfile()).raw } })],
    ['PUT', '/api/profile', async ({ body }) => {
      const profile = asObject(asObject(await body())['profile']);
      return serial(async () => {
        await saveProfile(await realpath(profilePath), profile);
        answered.clear();
        return { json: { profile } };
      });
    }],
    ['GET', '/api/answers', async () => ({ json: { answers: (await readProfile()).raw['answers'] ?? {} } })],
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
      return serial(async () => {
        const { file, raw } = await readProfile();
        await saveProfile(file, { ...raw, answers });
        answered.clear();
        return { json: { answers } };
      });
    }],
  ];
  return routes.map(([method, pattern, handler]) => ({ method, pattern, handler }));
}
