import { confirmAts, urlMatches } from '../../detect/index.ts';
import { getProfileValue, matchQuestion, optionDomainFor, type MatchOptionSettings } from '../../fill/match/index.ts';
import { skipped, type FillContext } from '../../fill/primitives/core.ts';
import type { Frame } from 'playwright';
import type { LoadedProfile } from '../../profile/index.ts';
import type { AtsDriver, FieldStatus, RunContext, StepResult } from '../../types.ts';
import { pageFill, walkApplication } from '../../engine/walker/dom.ts';
import { fillField, pendingQuestion, readFields, type Answer, type Field } from './form.ts';
import { coverLabel, resumeLabel, selectors, submitName } from './selectors.ts';
import { jobviteTables } from './synonyms.ts';
import { createSubmitter } from '../submit.ts';

type Section = 'details' | 'questions' | 'voluntary';

/** A field with what it is to be filled with; no `answer` means the profile has none. */
interface Planned {
  field: Field;
  section: Section;
  answer?: Answer;
  /** An answer saved for this question, tried when `answer` cannot fill the control. */
  saved?: Answer;
  settings?: MatchOptionSettings;
}

/**
 * Decides where a field belongs and what fills it, from the page's own label: a profile path
 * (details, or voluntary inside the EEO block), a saved answer or nothing (questions). A match
 * that is missing or ambiguous is never guessed at.
 */
function plan(field: Field, profile: LoadedProfile): Planned {
  if (field.kind === 'file') {
    return { field, section: 'details', answer: resumeLabel.test(field.label) && !coverLabel.test(field.label) ? profile.resumePath : undefined };
  }
  const match = matchQuestion(field.label, profile, jobviteTables);
  if (match.kind === 'path') {
    return {
      field,
      section: field.voluntary ? 'voluntary' : 'details',
      answer: getProfileValue(profile, match.path) as Answer,
      // Used only when the profile value does not fit the control (the candidate was asked then),
      // so a current profile always wins and the question is not asked on every resume.
      saved: profile.answers[field.key],
      settings: { domain: optionDomainFor(match.path) },
    };
  }
  return {
    field,
    section: field.voluntary ? 'voluntary' : 'questions',
    answer: match.kind === 'answer' ? profile.answers[match.answerKey] : undefined,
  };
}

/** Fills each item with the primitive for its control, in order; one status per item. */
async function fillAll(ctx: RunContext, planned: Planned[]): Promise<FieldStatus[]> {
  const statuses: FieldStatus[] = [];
  for (const { field, section, answer, saved, settings } of planned) {
    const fill: FillContext = { guard: ctx.guard, step: section };
    let status = answer === undefined
      ? skipped(fill, field.key, 'no answer')
      : await fillField(fill, field, answer, settings);
    if (status.status === 'skipped' && saved !== undefined) status = await fillField(fill, field, saved);
    statuses.push({ ...status, label: field.label, required: field.required && field.kind !== 'file' });
  }
  return statuses;
}

/**
 * Reads the form and plans the fields not read before. A label can repeat, so a field is new when
 * its label shows more often than it did: an answer can reveal a follow-up question.
 */
async function readNew(root: Frame, profile: LoadedProfile, seen: Map<string, number>): Promise<Planned[]> {
  const counts = new Map<string, number>();
  const fresh: Planned[] = [];
  for (const field of await readFields(root)) {
    const nth = (counts.get(field.key) ?? 0) + 1;
    counts.set(field.key, nth);
    if (nth > (seen.get(field.key) ?? 0)) {
      seen.set(field.key, nth);
      fresh.push(plan(field, profile));
    }
  }
  return fresh;
}

/**
 * Fills one page of the Jobvite form: the fields the profile maps (details and the resume upload),
 * the custom questions, then the voluntary block. A required question the profile has no usable
 * answer for stops the run for the candidate; every other gap, and a fill that failed, is shown at
 * review. There is no draft to continue, so a resumed run fills every section again, which is safe
 * (R23). Nothing here clicks the form's send button: the walker ends the run at review.
 */
async function* fillPage(ctx: RunContext, first: boolean): AsyncIterable<StepResult> {
  const root = ctx.frame ?? ctx.page.mainFrame();
  if (await root.locator(selectors.form).count() === 0) throw new Error('The Jobvite application form was not found');
  const profile = ctx.profile as LoadedProfile;
  const inSection = (items: Planned[], section: Section) => items.filter((item) => item.section === section);

  const filled: Planned[] = [];
  const statuses: FieldStatus[] = [];
  const voluntary: Planned[] = [];
  const seen = new Map<string, number>();
  // Filling can reveal follow-up questions, so the form is read again until nothing new shows.
  let fresh = await readNew(root, profile, seen);
  // A later page may ask nothing required (a notice, an EEO page left blank); the first must have fields.
  if (first && fresh.length === 0) throw new Error('The Jobvite application form has no fields to fill');
  for (; fresh.length > 0; fresh = await readNew(root, profile, seen)) {
    const now = [...inSection(fresh, 'details'), ...inSection(fresh, 'questions')];
    filled.push(...now);
    statuses.push(...await fillAll(ctx, now));
    voluntary.push(...inSection(fresh, 'voluntary'));
  }
  const of = (section: Section) => statuses.filter((_, index) => filled[index]!.section === section);
  yield { kind: 'filled', step: 'details', fields: of('details') };

  // A required field left empty, for want of an answer or because the saved one does not fit the
  // control, is the candidate's to answer. An upload is not: an answer cannot attach a file, so a
  // missing one is shown at review. The voluntary block is never asked.
  const blocked = filled.filter(({ field }, index) =>
    field.required && field.kind !== 'file' && statuses[index]!.status === 'skipped');
  if (blocked.length > 0) {
    // The engine stops reading here; nothing after it runs until the answers are saved and the run resumes.
    yield { kind: 'needs-input', step: 'questions', questions: blocked.map(({ field }) => pendingQuestion(field)) };
  } else {
    yield { kind: 'filled', step: 'questions', fields: of('questions') };
    yield { kind: 'filled', step: 'voluntary', fields: await fillAll(ctx, voluntary) };
  }
}

/** Walks every step of the application (R47); a one-page form is its own last page. */
function steps(ctx: RunContext): AsyncIterable<StepResult> {
  return walkApplication(ctx, (_page, visit) => pageFill(fillPage(ctx, visit === 0)), { label: 'Jobvite' });
}

const driver: AtsDriver = {
  ats: 'jobvite',
  matches: (url) => urlMatches('jobvite', url),
  confirm: (page) => confirmAts(page, 'jobvite'),
  steps,
  dangerousActions: [{ class: 'submit', role: 'button', name: submitName }],
  // Jobvite sends no verification code in this flow.
  verificationSenders: [],
  // Only the submission gate calls this, with its one-time token (R17).
  submitApplication: createSubmitter((root) => root.getByRole('button', { name: submitName })),
};

export default driver;
