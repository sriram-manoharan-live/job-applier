/**
 * The answer panel's API (R52). It reads the candidate's own profile and the tracker, and talks to nothing else:
 * the job board's page is open in the candidate's own browser, and nothing here ever requests it.
 * "I applied" is `POST /api/applications/:id/status` with `applied`; a new answer is `POST /api/answers/edit`.
 */
import { createLiveAnswerer } from '../ai/live.ts';
import { answerText, assistFields } from '../assist/fields.ts';
import { BOARDS, isBoardName } from '../boards/index.ts';
import { loadConfig } from '../config/config.ts';
import type { HomePaths } from '../home/layout.ts';
import { LlmError, type LlmProvider } from '../llm/index.ts';
import { normalizeQuestionKey, type LoadedProfile, type ProfileSource } from '../profile/index.ts';
import type { Tracker, TrackerEntry } from '../tracker/index.ts';
import { asObject, HttpError } from './http.ts';
import type { Handler } from './api.ts';

export interface AssistRouteDeps {
  home: HomePaths;
  tracker: Tracker;
  /** The tracked application, with the tracker's refusals as HTTP ones. */
  entry: (id: string) => Promise<TrackerEntry>;
  /** The profile source of an application's role (the portal's when it has none). */
  sourceFor: (role: string | undefined) => ProfileSource;
  /** The profile a source gives, with validation failures as HTTP ones. */
  load: (source: ProfileSource) => Promise<LoadedProfile>;
  provider: () => Promise<LlmProvider>;
}

const MAX_QUESTION = 500;
const MAX_TEXT = 500;

/** A tracked application the candidate is applying to on a job board; anything else has no panel. */
async function boardEntry(deps: AssistRouteDeps, id: string): Promise<TrackerEntry & { ats: keyof typeof BOARDS }> {
  const application = await deps.entry(id);
  // An imported LinkedIn application is the candidate's own history: it was never applied to from here.
  if (!isBoardName(application.ats) || application.status === 'applied-elsewhere') {
    throw new HttpError(404, 'This application has no answer panel: it is not on a job board');
  }
  return application as TrackerEntry & { ats: keyof typeof BOARDS };
}

const optionalText = (value: unknown, name: string): string | undefined => {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > MAX_TEXT) throw new HttpError(400, `${name} must be text of at most ${MAX_TEXT} characters`);
  return value;
};

export function assistRoutes(deps: AssistRouteDeps): [string, string, Handler][] {
  /** One model call at a time: each costs money and takes a while. */
  let drafting = false;
  return [
    ['GET', '/api/applications/:id/assist', async ({ params }) => {
      const application = await boardEntry(deps, params['id']!);
      const source = deps.sourceFor(application.role);
      const profile = await deps.load(source);
      return {
        json: {
          application, board: { name: application.ats, label: BOARDS[application.ats].label },
          role: source.kind === 'role' ? source.role : null,
          fields: assistFields(profile),
        },
      };
    }],
    ['POST', '/api/applications/:id/assist/job', async ({ params, body }) => {
      const { appId } = await boardEntry(deps, params['id']!);
      const request = asObject(await body());
      const company = optionalText(request['company'], 'company');
      const title = optionalText(request['title'], 'title');
      const application = await deps.tracker.describe(appId, { ...(company !== undefined && { company }), ...(title !== undefined && { title }) });
      return { json: { application } };
    }],
    // An AI draft for a question the board asks that no saved answer covers (R46/R56): saved to the role as an
    // unreviewed AI answer, which the candidate accepts, edits or rejects (`/api/ai-answers/decide`) before copying it.
    ['POST', '/api/applications/:id/assist/draft', async ({ params, body }) => {
      const application = await boardEntry(deps, params['id']!);
      const label = asObject(await body())['question'];
      if (typeof label !== 'string' || !label.trim() || label.length > MAX_QUESTION) throw new HttpError(400, `Type the question (at most ${MAX_QUESTION} characters)`);
      const key = normalizeQuestionKey(label);
      if (!key) throw new HttpError(400, 'Type the question');
      if (drafting) throw new HttpError(409, 'An answer is already being drafted');
      drafting = true;
      try {
        const source = deps.sourceFor(application.role);
        const profile = await deps.load(source);
        const settings = (await loadConfig(deps.home.root)).llm;
        const answerer = createLiveAnswerer({ home: deps.home, source, provider: await deps.provider(), settings });
        const round = await answerer.answer({
          questions: [{ key, label: label.trim(), type: 'textarea', required: false }], profile, company: application.company,
        });
        const [answer] = round.answered;
        // The provider stopped (credentials, rate limit, outage): not the question's fault.
        if (!answer && round.stopped) throw new HttpError(502, 'The model is not available right now: answer it yourself, or try again later.');
        if (!answer) throw new HttpError(422, 'No draft: your sources do not answer this. Answer it yourself and save it.');
        return {
          json: {
            draft: {
              key, value: answerText(answer.value), scope: answer.scope, recordKey: answer.recordKey,
              role: source.kind === 'role' ? source.role : null,
            },
          },
        };
      } catch (error) {
        if (error instanceof LlmError) throw new HttpError(502, error.message);
        throw error;
      } finally {
        drafting = false;
      }
    }],
  ];
}
