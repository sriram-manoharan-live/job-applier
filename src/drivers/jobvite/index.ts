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
 * the custom questions, then the voluntary block. A required question without an answer stops the
 * run for the candidate; every other gap is skipped and shown at review. There is no draft to
 * continue, so a resumed run fills every section again, which is safe (R23). Nothing here clicks
 * the form's send button: the run ends at review.
 */
async function* steps(ctx: RunContext): AsyncIterable<StepResult> {
  const root = ctx.frame ?? ctx.page.mainFrame();
  if (await root.locator(selectors.form).count() === 0) throw new Error('The Jobvite application form was not found');
  const profile = ctx.profile as LoadedProfile;
  const planned = (await readFields(root)).map((field) => plan(field, profile));
  const inSection = (section: Section) => planned.filter((item) => item.section === section);

  yield { kind: 'filled', step: 'details', fields: await fillSection(ctx, 'details', inSection('details')) };

  const questions = inSection('questions');
  const unanswered = questions.filter(({ answer, field }) => answer === undefined && field.required);
  if (unanswered.length > 0) {
    // The engine stops reading here; nothing after it runs until the answers are saved and the run resumes.
    yield { kind: 'needs-input', step: 'questions', questions: unanswered.map(({ field }) => pendingQuestion(field)) };
  } else {
    yield { kind: 'filled', step: 'questions', fields: await fillSection(ctx, 'questions', questions) };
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
