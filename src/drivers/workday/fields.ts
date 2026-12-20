import type { Locator } from 'playwright';
import { getProfileValue, matchOption, matchQuestion } from '../../fill/match/index.ts';
import { GuardStop } from '../../browser/guard.ts';
import { attempt, matchReason, normalize, skipped, type FillContext } from '../../fill/primitives/core.ts';
import { fillCheckbox, fillText } from '../../fill/primitives/index.ts';
import { normalizeQuestionKey, type Profile } from '../../profile/index.ts';
import type { FieldStatus, PendingQuestion } from '../../types.ts';
import { byId, common, containerPrefix, locate, within, type Selector } from './selectors.ts';
import type { StepContext } from './steps/types.ts';
import { dropdownOptions, fillCheck, fillChoice, fillDate, fillDropdown, fillPrompt, promptOptions } from './widgets.ts';

/** What the profile can hold for a question. */
export type Value = string | boolean;

/** The kinds of control a Workday field can hold, read from the field's own DOM. */
export type Kind = 'dropdown' | 'prompt' | 'radio' | 'checkbox' | 'checkboxes' | 'date' | 'text' | 'unsupported';

/** The profile's answer to a question as the page words it, or nothing when it has none. */
export function answerFor(label: string, profile: Profile): Value | undefined {
  const match = matchQuestion(label, profile);
  const value = match.kind === 'path' ? getProfileValue(profile, match.path)
    : match.kind === 'answer' ? profile.answers[match.answerKey] : undefined;
  return typeof value === 'string' || typeof value === 'boolean' ? value : undefined;
}

const requiredMark = /\s*\*\s*$/;

/** The field's label as the page shows it, and whether the page insists on an answer. */
export async function describeField(container: Locator, fallback: string): Promise<{ label: string; required: boolean }> {
  // Workday labels a radio group with a legend, other fields with a label.
  const labels = container.locator('label, legend');
  const text = await labels.count() > 0 ? await labels.first().innerText() : '';
  const required = requiredMark.test(text) || await container.locator('[aria-required="true"], [required]').count() > 0;
  return { label: normalize(text.replace(requiredMark, '')) || fallback, required };
}

/** A field on a step's page: its id, and its container, told apart from any other with the same id. */
export interface PageField {
  id: string;
  /** Which of the fields with this id it is, in page order. */
  place: number;
  container: Locator;
}

const quoted = (text: string): string => text.replace(/["\\]/g, '\\$&');

/**
 * Every field container a step's page shows now, each found by its own id (and, for an id the page
 * repeats, by its place among them): a question that answering another one reveals does not shift
 * the later fields onto the wrong containers.
 */
export async function fieldsOf({ root }: StepContext, marker: Selector): Promise<PageField[]> {
  const page = locate(root, marker);
  const shown: Locator[] = [];
  // A conditional question the page has not revealed is no question yet.
  for (const container of await page.locator(`[data-automation-id^="${containerPrefix}"]`).all()) {
    if (await container.isVisible()) shown.push(container);
  }
  const ids = await Promise.all(shown.map(idOf));
  const seen = new Map<string, number>();
  return ids.map((id) => {
    const place = seen.get(id) ?? 0;
    seen.set(id, place + 1);
    return { id, place, container: page.locator(`[data-automation-id="${quoted(containerPrefix + id)}"]`).nth(place) };
  });
}

/** The id of a field's container, without the `formField-` prefix. */
export async function idOf(container: Locator): Promise<string> {
  return (await container.getAttribute('data-automation-id') as string).slice(containerPrefix.length);
}

const textControl = ['textarea', 'input:not([type])', ...['text', 'email', 'tel', 'number', 'url', 'search']
  .map((type) => `input[type="${type}"]`)].join(', ');
const dateControl = '[data-automation-id="dateSectionMonth-input"]';
const popupButton = '[aria-haspopup="listbox"]';

export async function kindOf(container: Locator): Promise<Kind> {
  if (await container.locator(popupButton).count() > 0) {
    return await within(container, common.selectedItem).count() > 0 ? 'prompt' : 'dropdown';
  }
  if (await container.getByRole('radio').count() > 0) return 'radio';
  if (await container.locator(dateControl).count() > 0) return 'date';
  const boxes = await container.getByRole('checkbox').count();
  if (boxes > 1) return 'checkboxes';
  if (boxes === 1) return 'checkbox';
  return await container.locator(textControl).count() > 0 ? 'text' : 'unsupported';
}

/** A control's own name: the label around it, the label for it, else its aria-label. */
async function nameOf(container: Locator, control: Locator): Promise<string> {
  const around = control.locator('xpath=ancestor::label[1]');
  if (await around.count() > 0) return normalize(await around.innerText());
  const id = await control.getAttribute('id');
  const forIt = id ? container.locator(`label[for="${id.replace(/["\\]/g, '\\$&')}"]`) : undefined;
  if (forIt && await forIt.count() > 0) return normalize(await forIt.first().innerText());
  return normalize(await control.getAttribute('aria-label') ?? '');
}

// Each name is read from its own control, so a name and the control it names never come apart.
const labelsOf = async (container: Locator, role: 'radio' | 'checkbox'): Promise<string[]> =>
  await Promise.all((await container.getByRole(role).all()).map((control) => nameOf(container, control)));

/** What the candidate can pick from, read from the widget itself. */
async function optionsOf({ root, fill }: StepContext, kind: Kind, container: Locator): Promise<string[]> {
  const button = container.locator(popupButton).first();
  switch (kind) {
    case 'dropdown': return await dropdownOptions(fill, root, button);
    case 'prompt': return await promptOptions(fill, root, button);
    case 'radio': return (await labelsOf(container, 'radio')).filter(Boolean);
    default: return (await labelsOf(container, 'checkbox')).filter(Boolean);
  }
}

/** The options, or none when the widget will not show them: the field then stays as it was reported. */
async function readOptions(context: StepContext, kind: Kind, container: Locator): Promise<string[]> {
  try {
    return await optionsOf(context, kind, container);
  } catch (error) {
    if (error instanceof GuardStop) throw error;
    return [];
  }
}

const declined = /\b(decline|not declared|do(?: not|n['’]t) (?:wish|want)|prefer not|choose not)\b/i;
const affirmative = /^(yes\b|i identify as\b)/i;
const negative = /^(no\b|i am not\b)/i;
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Workday words its choices at length ("No, I do not have a disability…", "I am not a protected
 * veteran", "Asian (Not Hispanic or Latino) (United States of America)"). When the matcher finds
 * nothing for a value, a decline, a yes or a no is looked for by how such options start or read,
 * and any value by what the option begins with. One hit or none: a choice is never guessed.
 */
export function chooseOption(value: string, options: readonly string[]): string {
  const direct = matchOption(value, options);
  // A sentence-style option that opens with the answer ("Yes, I have …") is named by its own text; any other match
  // keeps the value, which the fill matches the same way.
  if (direct.kind === 'option' && normalize(direct.option).toLowerCase().startsWith(`${value.trim().toLowerCase()},`)) return direct.option;
  if (direct.kind !== 'none') return value;
  const only = (accept: (option: string) => boolean): string | undefined => {
    const hits = options.filter(accept);
    return hits.length === 1 ? hits[0] : undefined;
  };
  const is = (word: string): boolean => matchOption(value, [word]).kind === 'option';
  const pattern = is('Decline') ? declined : is('Yes') ? affirmative : is('No') ? negative : undefined;
  const prefix = new RegExp(`^${escapeRegExp(value.trim())}\\b`, 'i');
  return (pattern && only((option) => pattern.test(option))) ?? only((option) => prefix.test(option)) ?? value;
}

const asText = (value: Value): string => typeof value === 'boolean' ? (value ? 'Yes' : 'No') : value;

/** A group of checkboxes that is one choice (CC-305): tick the matching one, clear the others. */
function fillGroup(ctx: FillContext, container: Locator, key: string, value: Value): Promise<FieldStatus> {
  return attempt(ctx, key, async () => {
    const boxes = container.getByRole('checkbox');
    const match = matchOption(value, await labelsOf(container, 'checkbox'));
    if (match.kind !== 'option') return skipped(ctx, key, matchReason(match));
    for (const [index, box] of (await boxes.all()).entries()) {
      if (index !== match.index && await box.isChecked()) await ctx.guard(box, { kind: 'uncheck' });
    }
    return await fillCheckbox(ctx, { key, checkbox: boxes.nth(match.index), value: true });
  });
}

function fillAs(
  { root, fill }: StepContext, kind: Kind, container: Locator, key: string, value: Value,
): Promise<FieldStatus> {
  const button = container.locator(popupButton).first();
  switch (kind) {
    case 'dropdown': return fillDropdown(fill, root, { key, button, value });
    case 'prompt':
      return fillPrompt(fill, root, { key, trigger: button, selected: within(container, common.selectedItem), value: asText(value) });
    case 'radio': return fillChoice(fill, { key, container, value });
    case 'checkboxes': return fillGroup(fill, container, key, value);
    case 'checkbox':
      return typeof value === 'boolean' ? fillCheck(fill, { key, container, value })
        : Promise.resolve(skipped(fill, key, 'not a yes or no answer'));
    case 'date':
      return typeof value === 'string' ? fillDateParts(fill, container, key, value)
        : Promise.resolve(skipped(fill, key, 'not a date'));
    default: return fillText(fill, { key, input: container.locator(textControl).first(), value: asText(value) });
  }
}

/** The month and year through the widget, and the day too when the field has one. */
async function fillDateParts(ctx: FillContext, container: Locator, key: string, value: string): Promise<FieldStatus> {
  const day = within(container, byId('dateSectionDay-input'));
  const given = /^\d{4}-\d{2}-(\d{2})$/.exec(value)?.[1];
  // Nothing is written until the whole date can be.
  if (await day.count() > 0 && !given) return skipped(ctx, key, 'the date has no day');
  const status = await fillDate(ctx, { key, container, value });
  return given && status.status === 'filled' && await day.count() > 0 ? await fillText(ctx, { key, input: day, value: given }) : status;
}

const pendingTypes: Record<Exclude<Kind, 'unsupported'>, PendingQuestion['type']> = {
  dropdown: 'select', prompt: 'select', checkboxes: 'select', radio: 'radio', checkbox: 'checkbox', date: 'date', text: 'text',
};

export interface FieldSpec {
  /** The field's `formField-*` container. */
  container: Locator;
  /**
   * The key of the field's status; the container's id when omitted, which is the key the page's
   * validation errors for the field are reported under.
   */
  key?: string;
  /** The label to assume when the page shows none. */
  fallback?: string;
  /** What to enter for the field the page labels so, or nothing when the profile has no answer. */
  value(label: string): Value | undefined;
}

/**
 * Fills one field from the profile. A field with no answer is left alone when optional, and
 * becomes a question for the candidate when required. A required control it cannot read is
 * reported, never guessed. A field the page does not have is nothing.
 */
export async function fillOne(context: StepContext, spec: FieldSpec): Promise<FieldStatus | PendingQuestion | undefined> {
  const { container } = spec;
  if (await container.count() === 0) return undefined;
  const { label, required } = await describeField(container, spec.fallback ?? '');
  const questionKey = normalizeQuestionKey(label);
  const key = spec.key ?? await idOf(container);
  const kind = await kindOf(container);
  if (kind === 'unsupported' || !label) {
    return required
      ? { key, step: context.fill.step, status: 'mismatch', reason: 'required control not understood', label }
      : undefined;
  }
  const value = spec.value(label);
  if (value === undefined) {
    if (!required) return undefined;
    const options = kind === 'text' || kind === 'checkbox' || kind === 'date' ? [] : await readOptions(context, kind, container);
    return { key: questionKey, label, required: true, type: pendingTypes[kind], ...(options.length > 0 && { options }) };
  }
  let status = await fillAs(context, kind, container, key, value);
  if (status.status === 'skipped') {
    // A yes or no from the profile is worded as the page words it ("Yes, I am legally authorized…").
    const text = asText(value);
    const adapted = chooseOption(text, await readOptions(context, kind, container));
    if (adapted !== text) status = await fillAs(context, kind, container, key, adapted);
  }
  return { ...status, label };
}

const isQuestion = (outcome: FieldStatus | PendingQuestion): outcome is PendingQuestion => 'type' in outcome;

const settle = (
  outcomes: readonly (FieldStatus | PendingQuestion)[],
): { fields: FieldStatus[] } | { questions: PendingQuestion[] } => {
  const questions = outcomes.filter(isQuestion);
  return questions.length > 0 ? { questions } : { fields: outcomes.filter((outcome): outcome is FieldStatus => !isQuestion(outcome)) };
};

/** Fills the fields of a step in order: the questions the candidate must answer, else what was filled. */
export async function fillFields(
  context: StepContext, specs: readonly FieldSpec[],
): Promise<{ fields: FieldStatus[] } | { questions: PendingQuestion[] }> {
  const outcomes: (FieldStatus | PendingQuestion)[] = [];
  for (const spec of specs) {
    const outcome = await fillOne(context, spec);
    if (outcome) outcomes.push(outcome);
  }
  return settle(outcomes);
}

/**
 * Fills every field the page shows, and looks again after each one: an answer can reveal a question
 * that was not there before, and that question is answered, or asked for, before Next is clicked.
 */
export async function fillPage(
  context: StepContext, marker: Selector, specOf: (field: PageField) => FieldSpec,
): Promise<{ fields: FieldStatus[] } | { questions: PendingQuestion[] }> {
  const outcomes: (FieldStatus | PendingQuestion)[] = [];
  const done = new Set<string>();
  for (;;) {
    const next = (await fieldsOf(context, marker)).find(({ id, place }) => !done.has(`${id}#${place}`));
    if (!next) return settle(outcomes);
    done.add(`${next.id}#${next.place}`);
    const outcome = await fillOne(context, specOf(next));
    if (outcome) outcomes.push(outcome);
  }
}
