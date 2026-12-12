import { answerFor, fillFields, type FieldSpec } from '../fields.ts';
import { byId, fieldContainer, locate } from '../selectors.ts';
import type { WorkdayStep } from './types.ts';

type Voluntary = 'gender' | 'race' | 'hispanicLatino' | 'veteran';

// What the profile holds is the candidate's own choice, decline included: only a blank is no answer.
const disclosures: readonly { key: Voluntary; id: string; label: string }[] = [
  { key: 'gender', id: 'gender', label: 'Gender' },
  { key: 'race', id: 'ethnicityDropdown', label: 'Race/Ethnicity' },
  { key: 'hispanicLatino', id: 'hispanicOrLatino', label: 'Hispanic or Latino' },
  { key: 'veteran', id: 'veteranStatus', label: 'Veteran status' },
];
const terms = { key: 'terms', id: 'agreementCheckbox', label: 'Terms and conditions' };

const stated = (value: string): string | undefined => value.trim() === '' ? undefined : value;

const step: WorkdayStep = {
  name: 'voluntary-disclosures',
  order: 4,
  marker: byId('applyFlowVoluntaryDisclosuresPage'),
  selectors: Object.fromEntries([...disclosures, terms].map(({ key, id }) => [key, byId(id)])),
  async fill(context) {
    const { root, profile } = context;
    const specs: FieldSpec[] = disclosures.map(({ key, id, label }) => ({
      container: locate(root, fieldContainer(id)), key, fallback: label,
      value: (page) => answerFor(page, profile) ?? stated(profile.voluntary[key]),
    }));
    // Consent is the candidate's to give: ticked only on an answer they gave, asked for otherwise.
    specs.push({
      container: locate(root, fieldContainer(terms.id)), key: terms.key, fallback: terms.label,
      value: (page) => answerFor(page, profile),
    });
    return await fillFields(context, specs);
  },
};

export default step;
