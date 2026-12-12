import type { Profile } from '../../../profile/index.ts';
import { answerFor, fieldsOf, fillFields, idOf, type FieldSpec } from '../fields.ts';
import { byId, type Selector } from '../selectors.ts';
import type { WorkdayStep } from './types.ts';

type Voluntary = keyof Pick<Profile['voluntary'], 'gender' | 'race' | 'hispanicLatino' | 'veteran'>;

const marker = byId('applyFlowVoluntaryDisclosuresPage');

// The disclosures Workday asks for, by the ids tenants give them. Race is a dropdown on some
// tenants and a multiselect on others.
const disclosures: Readonly<Record<string, { key: Voluntary; label: string }>> = {
  gender: { key: 'gender', label: 'Gender' },
  ethnicityDropdown: { key: 'race', label: 'Race/Ethnicity' },
  ethnicityMultiselect: { key: 'race', label: 'Race/Ethnicity' },
  hispanicOrLatino: { key: 'hispanicLatino', label: 'Hispanic or Latino' },
  veteranStatus: { key: 'veteran', label: 'Veteran status' },
};
const terms = { key: 'terms', id: 'agreementCheckbox', label: 'Terms and conditions' };

const stated = (value: string): string | undefined => value.trim() === '' ? undefined : value;

const selectors: Readonly<Record<string, Selector>> = {
  gender: byId('gender'),
  race: byId('ethnicityDropdown'),
  hispanicLatino: byId('hispanicOrLatino'),
  veteran: byId('veteranStatus'),
  [terms.key]: byId(terms.id),
};

/** A field's status key: the one its validation errors are reported under, its own id otherwise. */
const keyOf = (id: string): string =>
  Object.entries(selectors).find(([, selector]) => selector.automationId === id)?.[0] ?? id;

/**
 * Every field the page shows. A disclosure is answered from the profile's own questions first,
 * then from `profile.voluntary`: what it holds is the candidate's own choice, decline included,
 * and only a blank is no answer. Consent and any other field the tenant adds are answered only
 * from the profile's questions, and asked for otherwise when required.
 */
const step: WorkdayStep = {
  name: 'voluntary-disclosures',
  order: 4,
  marker,
  selectors,
  async fill(context) {
    const { profile } = context;
    const containers = await fieldsOf(context, marker);
    const specs: FieldSpec[] = [];
    for (const container of containers) {
      const id = await idOf(container);
      const disclosure = Object.hasOwn(disclosures, id) ? disclosures[id] : undefined;
      if (disclosure) {
        specs.push({
          container, key: keyOf(id), fallback: disclosure.label,
          value: (page) => answerFor(page, profile) ?? stated(profile.voluntary[disclosure.key]),
        });
      } else {
        specs.push({
          container, key: keyOf(id), ...(id === terms.id && { fallback: terms.label }),
          value: (page) => answerFor(page, profile),
        });
      }
    }
    return await fillFields(context, specs);
  },
};

export default step;
