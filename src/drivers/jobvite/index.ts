import { confirmAts, urlMatches } from '../../detect/index.ts';
import { getProfileValue, matchQuestion, optionDomainFor, type MatchOptionSettings } from '../../fill/match/index.ts';
import { skipped, type FillContext } from '../../fill/primitives/core.ts';
import type { LoadedProfile } from '../../profile/index.ts';
import type { AtsDriver, FieldStatus, RunContext, StepResult } from '../../types.ts';
import { fillField, pendingQuestion, readFields, type Answer, type Field } from './form.ts';
import { resumeLabel, selectors, submitName } from './selectors.ts';
import { jobviteTables } from './synonyms.ts';

type Section = 'details' | 'questions' | 'voluntary';

/** A field with what it is to be filled with; no `answer` means the profile has none. */
interface Planned {
  field: Field;
  section: Section;
  answer?: Answer;
  settings?: MatchOptionSettings;
}

/**
 * Decides where a field belongs and what fills it, from the page's own label: a profile path
 * (details, or voluntary inside the EEO block), a saved answer or nothing (questions). A match
 * that is missing or ambiguous is never guessed at.
 */
function plan(field: Field, profile: LoadedProfile): Planned {
  if (field.kind === 'file') {
    return { field, section: 'details', answer: resumeLabel.test(field.label) ? profile.resumePath : undefined };
  }
  const match = matchQuestion(field.label, profile, jobviteTables);
  if (match.kind === 'path') {
    return {
      field,
      section: field.voluntary ? 'voluntary' : 'details',
      answer: getProfileValue(profile, match.path) as Answer,
      settings: { domain: optionDomainFor(match.path) },
    };
  }
  return {
    field,
    section: field.voluntary ? 'voluntary' : 'questions',
    answer: match.kind === 'answer' ? profile.answers[match.answerKey] : undefined,
  };
}

async function fillSection(ctx: RunContext, step: Section, planned: Planned[]): Promise<FieldStatus[]> {
  const fill: FillContext = { guard: ctx.guard, step };
  const statuses: FieldStatus[] = [];
  for (const { field, answer, settings } of planned) {
    const status = answer === undefined
      ? skipped(fill, field.key, 'no answer')
      : await fillField(fill, field, answer, settings);
    statuses.push({ ...status, label: field.label });
  }
  return statuses;
}

/**
 * Fills the one-page Jobvite form: the fields the profile maps (details and the resume upload),
 * the custom questions, then the voluntary block. A required field that could not be filled stops
 * the run for the candidate; every other gap is skipped and shown at review. There is no draft to
 * continue, so a resumed run fills every section again, which is safe (R23). Nothing here clicks
 * the form's send button: the run ends at review.
 */
async function* steps(ctx: RunContext): AsyncIterable<StepResult> {
  const root = ctx.frame ?? ctx.page.mainFrame();
  if (await root.locator(selectors.form).count() === 0) throw new Error('The Jobvite application form was not found');
  const profile = ctx.profile as LoadedProfile;
  const planned = (await readFields(root)).map((field) => plan(field, profile));
  const inSection = (section: Section) => planned.filter((item) => item.section === section);

  const details = await fillSection(ctx, 'details', inSection('details'));
  const questions = await fillSection(ctx, 'questions', inSection('questions'));
  yield { kind: 'filled', step: 'details', fields: details };

  // A required field left empty, for want of an answer or because the saved one does not fit the
  // control, is the candidate's to answer. The voluntary block is never asked.
  const required = new Set(planned.filter(({ field, section }) => field.required && section !== 'voluntary').map(({ field }) => field.key));
  const blocked = [...details, ...questions].filter(({ key, status }) => status === 'skipped' && required.has(key));
  if (blocked.length > 0) {
    // The engine stops reading here; nothing after it runs until the answers are saved and the run resumes.
    const pending = planned.filter(({ field }) => blocked.some(({ key }) => key === field.key));
    yield { kind: 'needs-input', step: 'questions', questions: pending.map(({ field }) => pendingQuestion(field)) };
  } else {
    yield { kind: 'filled', step: 'questions', fields: questions };
    yield { kind: 'filled', step: 'voluntary', fields: await fillSection(ctx, 'voluntary', inSection('voluntary')) };
    yield { kind: 'review', step: 'review' };
  }
}

const driver: AtsDriver = {
  ats: 'jobvite',
  matches: (url) => urlMatches('jobvite', url),
  confirm: (page) => confirmAts(page, 'jobvite'),
  steps,
  dangerousActions: [{ class: 'submit', role: 'button', name: submitName }],
  // Jobvite sends no verification code in this flow.
  verificationSenders: [],
};

export default driver;
