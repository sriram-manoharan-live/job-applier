import type { Locator } from 'playwright';
import { matchQuestion, getProfileValue } from '../../../fill/match/question.ts';
import type { OptionDomain } from '../../../fill/match/index.ts';
import { normalize } from '../../../fill/primitives/core.ts';
import { fillText } from '../../../fill/primitives/index.ts';
import { normalizeQuestionKey, type Profile } from '../../../profile/index.ts';
import type { FieldStatus, PendingQuestion } from '../../../types.ts';
import { byId, common, fieldContainer, locate, within, type Selector } from '../selectors.ts';
import { dropdownOptions, fillChoice, fillDropdown, fillPrompt, promptOptions } from '../widgets.ts';
import type { StepContext, StepFill, WorkdayStep } from './types.ts';

type Kind = 'text' | 'prompt' | 'dropdown' | 'radio';
type Value = string | boolean;

interface Field {
  key: string;
  /** The control's `data-automation-id`; its container is `formField-<id>`. */
  id: string;
  kind: Kind;
  /** The label to assume when the page shows none. The page's own label wins. */
  label: string;
  domain?: OptionDomain;
  /** Adapts the profile's value to what the control wants. */
  adapt?: (value: string) => string;
}

// Workday asks for the country code separately and has it preselected, so only the number is typed.
// A code is only told apart from the number by what follows it; run together, only +1 is certain.
const nationalNumber = (phone: string): string => {
  const separated = /^\+\d{1,3}(?:[\s.-]+|(?=\())/;
  if (separated.test(phone)) return phone.replace(separated, '');
  return /^\+1\d{10}$/.test(phone) ? phone.slice(2) : phone;
};

const fields: readonly Field[] = [
  { key: 'source', id: 'source', kind: 'prompt', label: 'How Did You Hear About Us?' },
  { key: 'previousWorker', id: 'candidateIsPreviousWorker', kind: 'radio', label: 'Have you previously worked for this company?' },
  { key: 'country', id: 'country', kind: 'dropdown', label: 'Country', domain: 'country' },
  { key: 'firstName', id: 'legalNameSection_firstName', kind: 'text', label: 'Legal First Name' },
  { key: 'lastName', id: 'legalNameSection_lastName', kind: 'text', label: 'Legal Last Name' },
  { key: 'addressLine1', id: 'addressSection_addressLine1', kind: 'text', label: 'Address Line 1' },
  { key: 'addressLine2', id: 'addressSection_addressLine2', kind: 'text', label: 'Address Line 2' },
  { key: 'city', id: 'addressSection_city', kind: 'text', label: 'City' },
  { key: 'state', id: 'addressSection_countryRegion', kind: 'dropdown', label: 'State', domain: 'state' },
  { key: 'postalCode', id: 'addressSection_postalCode', kind: 'text', label: 'Postal Code' },
  { key: 'email', id: 'email', kind: 'text', label: 'Email Address' },
  { key: 'phoneType', id: 'phone-device-type', kind: 'dropdown', label: 'Phone Device Type' },
  { key: 'phoneNumber', id: 'phone-number', kind: 'text', label: 'Phone Number', adapt: nationalNumber },
  { key: 'phoneExtension', id: 'phone-extension', kind: 'text', label: 'Phone Extension' },
];

/** The profile's answer to a question as the page words it, or nothing when it has none. */
function answerFor(label: string, profile: Profile): Value | undefined {
  const match = matchQuestion(label, profile);
  const value = match.kind === 'path' ? getProfileValue(profile, match.path)
    : match.kind === 'answer' ? profile.answers[match.answerKey] : undefined;
  return typeof value === 'string' || typeof value === 'boolean' ? value : undefined;
}

const requiredMark = /\s*\*\s*$/;

/** The field's label as the page shows it, and whether the page insists on an answer. */
async function describeField(container: Locator, field: Field): Promise<{ label: string; required: boolean }> {
  // Workday labels a radio group with a legend, other fields with a label.
  const labels = container.locator('label, legend');
  const text = await labels.count() > 0 ? await labels.first().innerText() : '';
  const required = requiredMark.test(text) || await container.locator('[aria-required="true"], [required]').count() > 0;
  return { label: text.replace(requiredMark, '').trim() || field.label, required };
}

/** What the candidate can pick from, read from the widget itself. */
function choices({ root, fill }: StepContext, field: Field, control: Locator, container: Locator): Promise<string[]> {
  return field.kind === 'prompt' ? promptOptions(fill, root, control)
    : field.kind === 'dropdown' ? dropdownOptions(fill, root, control)
    : container.locator('label:has(input[type="radio"])').allInnerTexts().then((texts) => texts.map(normalize));
}

async function fillField(context: StepContext, field: Field): Promise<FieldStatus | PendingQuestion | undefined> {
  const { root, fill, profile } = context;
  const container = locate(root, fieldContainer(field.id));
  // A tenant may leave a field out of its form.
  if (await container.count() === 0) return undefined;
  const { label, required } = await describeField(container, field);
  const control = locate(root, byId(field.id));
  const raw = answerFor(label, profile);
  const value = typeof raw === 'string' && field.adapt ? field.adapt(raw) : raw;
  if (value === undefined || (field.kind !== 'radio' && typeof value !== 'string')) {
    // Only what the page insists on is worth asking the candidate for.
    if (!required) return undefined;
    const type = field.kind === 'text' ? 'text' : field.kind === 'radio' ? 'radio' : 'select';
    return {
      key: normalizeQuestionKey(label), label, required: true, type,
      ...(type !== 'text' && { options: await choices(context, field, control, container) }),
    };
  }
  const { key, domain } = field;
  const status = field.kind === 'text' ? await fillText(fill, { key, input: control, value: value as string })
    : field.kind === 'prompt' ? await fillPrompt(fill, root, {
      key, trigger: control, selected: within(container, common.selectedItem), value: value as string,
    })
    : field.kind === 'dropdown' ? await fillDropdown(fill, root, { key, button: control, value, domain })
    : await fillChoice(fill, { key, container, value });
  return { ...status, label };
}

const isQuestion = (outcome: FieldStatus | PendingQuestion): outcome is PendingQuestion => 'required' in outcome;

const selectors: Record<string, Selector> = Object.fromEntries(fields.map((field) => [field.key, byId(field.id)]));

const step: WorkdayStep = {
  name: 'my-information',
  order: 1,
  marker: byId('applyFlowMyInfoPage'),
  selectors,
  async fill(context): Promise<StepFill> {
    const filled: FieldStatus[] = [];
    const questions: PendingQuestion[] = [];
    for (const field of fields) {
      const outcome = await fillField(context, field);
      if (!outcome) continue;
      if (isQuestion(outcome)) questions.push(outcome);
      else filled.push(outcome);
    }
    return questions.length > 0 ? { questions } : { fields: filled };
  },
};

export default step;
