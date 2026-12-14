import { normalizeQuestionKey } from '../../profile/normalize.ts';
import type { FieldStatus, PendingQuestion, RunContext, StepResult } from '../../types.ts';
import type { ValidationError } from './identify.ts';

/** No application has more pages than this; one that seems to is a loop (R47). */
export const pageCap = 25;

/** A page as an adapter names it. */
export interface WalkPage {
  key: string;
  /** Nothing to fill and nowhere to go: the review page. */
  terminal?: boolean;
  /** Position in a flow the adapter knows (Workday's steps): a lower one after a higher one is going back. */
  order?: number;
}

/** One state step a page's fill produced: a page can be filled in sections (contact, questions, …). */
export interface PageStep {
  step: string;
  fields: FieldStatus[];
}

export type PageFill =
  /** `advanced`: the fill left the page with the page's own button (sign-in, guest apply). */
  | { kind: 'filled'; steps: PageStep[]; advanced?: boolean }
  /**
   * The page cannot be finished by the walker: `steps` were filled before it stopped. `review` hands
   * the page to the candidate as it is (a field only they can settle), with nothing more clicked.
   */
  | { kind: 'stop'; steps: PageStep[]; result: Extract<StepResult, { kind: 'needs-input' | 'blocked' | 'review' }> };

export type Advance =
  | { kind: 'advanced' }
  | { kind: 'errors'; errors: ValidationError[] }
  /** Clicked, and the page neither changed nor said why. */
  | { kind: 'stuck'; detail?: string }
  /** No single button clearly goes forward. */
  | { kind: 'ambiguous'; options: string[] }
  /** The page is the last one before sending, or offers no way forward: review. */
  | { kind: 'final' };

/** How the walker reaches one ATS's pages. */
export interface PageAdapter<P extends WalkPage> {
  /** The page showing now; throws when it cannot tell. */
  identify(previous: P | undefined): Promise<P>;
  /** Fills the page; `visit` is its 0-based place in the flow. Must be idempotent (R23). */
  fill(page: P, visit: number): Promise<PageFill>;
  /** Leaves the page forward through the guard; `chosen` is the candidate's pick of the button. */
  advance(page: P, chosen?: string): Promise<Advance>;
  /** The errors the page shows now, read when it came back unasked. */
  errors?(page: P): Promise<ValidationError[]>;
  /** Goes back one page through the guard; false when there is no way back. */
  back?(page: P): Promise<boolean>;
  /** Whether this page, reached mid-flow, is a sign-in wall: the session ended. */
  signedOut?(page: P): boolean;
}

export interface WalkOptions {
  /** The ATS's name, for messages. */
  label: string;
  cap?: number;
  resume?: RunContext['resume'];
  /** The profile's saved answers: the candidate's pick of an ambiguous button lives there. */
  answers?: Readonly<Record<string, unknown>>;
}

/** The walk cannot go on safely: a loop, a stuck page, too many pages. Nothing more is clicked. */
export class WalkStop extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WalkStop';
  }
}

/**
 * The question asked when a page has no clear way forward, by the page's place in the flow: its
 * heading can hold the candidate's details, and the question is stored and shown as is.
 */
export const advanceQuestion = (page: number): string => `Which button continues the application on page ${page}?`;

/** The fields as the page's validation left them: each error marks its field a mismatch. */
export function withErrors(fields: readonly FieldStatus[], errors: readonly ValidationError[], step: string): FieldStatus[] {
  const reported = new Map<string, string>();
  for (const { key, message } of errors) reported.set(key, [reported.get(key), message].filter(Boolean).join('; '));
  const marked = fields.map((field): FieldStatus => reported.has(field.key)
    ? { ...field, status: 'mismatch', reason: 'validation error', label: reported.get(field.key) } : field);
  const known = new Set(fields.map((field) => field.key));
  const unknown = errors.filter((error) => !known.has(error.key)).map((error): FieldStatus =>
    ({ key: error.key, step, status: 'mismatch', reason: 'validation error', label: error.message }));
  return [...marked, ...unknown];
}

/**
 * Errors the walker could not fix: the page's steps again with each failing field marked, then a
 * question per failing field for the candidate. Nothing is clicked again (no blind retries). A field
 * the candidate already answered and the page still rejects is not asked again (the fill may not
 * read that answer, as for contact details): with nothing left to ask, the run stops at review with
 * the fields marked, for the candidate to fix on the page.
 */
function* unfixed(
  filled: readonly PageStep[], errors: readonly ValidationError[], page: string, answers: Readonly<Record<string, unknown>>,
): Generator<StepResult> {
  // A page with nothing to fill (a consent page) still names the step its errors belong to.
  const steps = filled.length > 0 ? filled : [{ step: page, fields: [] }];
  const known = new Set(steps.flatMap(({ fields }) => fields.map(({ key }) => key)));
  for (const [at, { step, fields }] of steps.entries()) {
    const own = errors.filter(({ key }) => fields.some((field) => field.key === key) ||
      (at === steps.length - 1 && !known.has(key)));
    yield { kind: 'filled', step, fields: withErrors(fields, own, step) };
  }
  const labels = new Map(steps.flatMap(({ fields }) => fields.map(({ key, label }) => [key, label] as const)));
  const questions = new Map<string, PendingQuestion>();
  const answered = (key: string) => {
    const answer = answers[normalizeQuestionKey(key)];
    return answer !== undefined && answer !== null && answer !== '';
  };
  for (const { key, message } of errors.filter(({ key }) => !answered(key))) {
    const name = labels.get(key);
    const asked = questions.get(key);
    questions.set(key, {
      key, type: 'text', required: true,
      label: asked ? `${asked.label}; ${message}` : name && name !== message ? `${name}: ${message}` : message,
    });
  }
  const step = steps.at(-1)!.step;
  yield questions.size > 0 ? { kind: 'needs-input', step, questions: [...questions.values()] } : { kind: 'review', step };
}

/**
 * Walks an application page by page (R47): identify the page, fill it, yield it (the engine
 * screenshots `NN-<page>.png` and saves state), then leave it with its advance button.
 *
 * - Final pages (by their markers) end the walk at review; a final button is never clicked.
 * - An ambiguous way forward asks the candidate which button; their answer is used on resume.
 * - Validation errors after Next: errors on an earlier page send the walk back there (once per
 *   field) and forward again; others get one refill; what remains is asked of the candidate.
 * - A page that does not change after Next is tried once more, then the walk stops. A page that
 *   comes back unasked stops it, as do more than `cap` pages and a sign-in wall mid-flow.
 * - On resume, a draft the ATS kept continues where it is; one it lost is walked again from its
 *   first page, each page's fill verifying what is there (fills are idempotent, repeaters reconciled).
 */
export async function* walkPages<P extends WalkPage>(adapter: PageAdapter<P>, options: WalkOptions): AsyncGenerator<StepResult> {
  const { label, cap = pageCap, resume, answers = {} } = options;
  const order: string[] = [];
  const filledOf = new Map<string, PageStep[]>();
  const owner = new Map<string, string>();
  const backFixed = new Set<string>();
  const revisits = new Set<string>();
  let previous: P | undefined;

  /** A section name an earlier page already used is this page's own, prefixed with the page. */
  const done = new Set(resume?.completedSteps ?? []);
  const own = (page: string, steps: PageStep[]): PageStep[] => steps.map(({ step, fields }) => {
    // On resume the earlier pages are not filled again in this run: a section saved under this
    // page's prefixed name the first time keeps that name, so it does not replace the earlier page's.
    const taken = owner.get(step) ?? (done.has(`${page}-${step}`) ? '' : page);
    const name = taken === page ? step : `${page}-${step}`;
    owner.set(name, page);
    return { step: name, fields: fields.map((field) => ({ ...field, step: name })) };
  });

  const chosen = (page: number): string | undefined => {
    const answer = answers[normalizeQuestionKey(advanceQuestion(page))];
    return typeof answer === 'string' ? answer : undefined;
  };

  for (let turn = 0; ; turn++) {
    if (turn > cap * 3) throw new WalkStop(`${label}: the walk kept moving between pages; stopped after ${turn} visits`);
    const page = await adapter.identify(previous);
    if (previous && adapter.signedOut?.(page)) {
      yield {
        kind: 'blocked', reason: 'login-required',
        detail: `${label} signed you out after page ${previous.key}. Sign in again in the browser, then run apply resume.`,
      };
      return;
    }
    // A draft the ATS kept: the pages before this one are behind it, as on the first run.
    if (turn === 0 && resume?.pages) {
      const at = resume.pages.indexOf(page.key);
      if (at > 0) order.push(...resume.pages.slice(0, at));
    }
    const seen = order.includes(page.key);
    const behind = seen || (page.order !== undefined && previous?.order !== undefined && page.order <= previous.order);
    if (behind && !revisits.has(page.key)) {
      // Each pass moves forward, so the walk ends: a page that comes back unasked is not filled and
      // clicked again. With errors showing (a server-side check failed), it is reported like errors after Next.
      const errors = await adapter.errors?.(page) ?? [];
      if (errors.length === 0) throw new WalkStop(`${label} returned to page ${page.key} after ${previous!.key} advanced`);
      yield* unfixed(page.key === previous?.key ? filledOf.get(page.key)! : [], errors, page.key, answers);
      return;
    }
    revisits.delete(page.key);
    if (!seen) {
      order.push(page.key);
      if (order.length > cap) throw new WalkStop(`${label}: more than ${cap} pages in one application; stopped at ${page.key}`);
    }
    if (page.terminal) {
      yield { kind: 'review', step: page.key };
      return;
    }
    const visit = order.indexOf(page.key);
    let outcome: Advance = { kind: 'stuck' };
    let steps: PageStep[] = [];
    let earlier: number | undefined;
    /** Whether the page moved on by itself while the walker waited (slow backend, a toast before the change). */
    const movedOn = async () => (await adapter.identify(page)).key !== page.key;
    // Errors after Next on this page get one refill (fills are idempotent) and one more Next.
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt > 0 && await movedOn()) {
        outcome = { kind: 'advanced' };
        break;
      }
      const filled = await adapter.fill(page, visit);
      // A page with nothing to fill is still a page: it gets its screenshot and its place in the saved pages.
      steps = own(page.key, filled.steps.length > 0 || filled.kind === 'stop' || filled.advanced ? filled.steps : [{ step: page.key, fields: [] }]);
      filledOf.set(page.key, steps);
      for (const { step, fields } of steps) {
        yield { kind: 'filled', step, fields, page: { index: visit + 1, pages: [...order] } };
      }
      if (filled.kind === 'stop') {
        yield filled.result;
        return;
      }
      if (filled.advanced) {
        outcome = { kind: 'advanced' };
        break;
      }
      outcome = await adapter.advance(page, chosen(visit + 1));
      if (outcome.kind === 'stuck') outcome = await movedOn() ? { kind: 'advanced' } : await adapter.advance(page, chosen(visit + 1));
      if (outcome.kind === 'stuck') {
        throw new WalkStop(`${label} stayed on page ${page.key} after Next twice, with no error shown${outcome.detail ? `: ${outcome.detail}` : ''}`);
      }
      if (outcome.kind !== 'errors') break;
      earlier = adapter.back && earliestPage(order.slice(0, visit), filledOf, outcome.errors, backFixed);
      if (earlier !== undefined) break;
    }

    if (outcome.kind === 'advanced') {
      previous = page;
      continue;
    }
    if (outcome.kind === 'final') {
      yield { kind: 'review', step: 'review' };
      return;
    }
    if (outcome.kind === 'ambiguous') {
      yield {
        kind: 'needs-input', step: page.key,
        questions: [{ key: advanceQuestion(visit + 1), label: advanceQuestion(visit + 1), type: 'select', options: outcome.options, required: true }],
      };
      return;
    }
    const { errors } = outcome as Extract<Advance, { kind: 'errors' }>;
    const went = earlier === undefined ? 0 : await goBack(adapter, page, visit - earlier);
    if (earlier !== undefined && went === visit - earlier) {
      for (const { key } of errors) backFixed.add(key);
      for (const key of order.slice(earlier, visit + 1)) revisits.add(key);
      previous = page;
      continue;
    }
    if (went > 0) {
      // Part of the way back: the errors are reported on the page the browser shows now.
      const here = await adapter.identify(page);
      yield* unfixed(filledOf.get(here.key) ?? [], errors, here.key, answers);
      return;
    }
    yield* unfixed(steps, errors, page.key, answers);
    return;
  }
}

/** The first earlier page holding a field an error names, unless that field was already fixed by going back. */
function earliestPage(
  earlier: readonly string[], filledOf: ReadonlyMap<string, PageStep[]>, errors: readonly ValidationError[], fixed: ReadonlySet<string>,
): number | undefined {
  const at = earlier.findIndex((key) => (filledOf.get(key) ?? []).some(({ fields }) =>
    fields.some((field) => errors.some((error) => error.key === field.key && !fixed.has(error.key)))));
  return at < 0 ? undefined : at;
}

/** Goes back up to `times` pages; how many it went. */
async function goBack<P extends WalkPage>(adapter: PageAdapter<P>, page: P, times: number): Promise<number> {
  for (let step = 0; step < times; step++) if (!await adapter.back!(page)) return step;
  return times;
}
