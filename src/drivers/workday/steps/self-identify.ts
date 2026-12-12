import type { Locator } from 'playwright';
import { fillText } from '../../../fill/primitives/index.ts';
import type { FieldStatus } from '../../../types.ts';
import { answerFor, fillFields, type FieldSpec } from '../fields.ts';
import { byId, fieldContainer, locate, within } from '../selectors.ts';
import type { StepContext, WorkdayStep } from './types.ts';

const ids = { name: 'name', date: 'dateSignedOn', disability: 'disabilityStatus' } as const;

/** The three parts of a date as the CC-305 form takes them. */
export function signedOn(date: Date): { month: string; day: string; year: string } {
  const two = (part: number): string => String(part).padStart(2, '0');
  return { month: two(date.getMonth() + 1), day: two(date.getDate()), year: String(date.getFullYear()) };
}

const parts = [
  ['month', byId('dateSectionMonth-input')], ['day', byId('dateSectionDay-input')], ['year', byId('dateSectionYear-input')],
] as const;

/** Signed today, in the form's month, day and year inputs: filled when all three read back. */
async function fillDate({ fill }: StepContext, container: Locator): Promise<FieldStatus | undefined> {
  if (await container.count() === 0) return undefined;
  const today = signedOn(new Date());
  const statuses: FieldStatus[] = [];
  for (const [part, selector] of parts) {
    statuses.push(await fillText(fill, { key: 'dateSigned', input: within(container, selector), value: today[part] }));
  }
  return { ...(statuses.find(({ status }) => status !== 'filled') ?? statuses[0]!), label: 'Date' };
}

/** CC-305, the voluntary disability form [43]: the candidate's name, today's date and one choice. */
const step: WorkdayStep = {
  name: 'self-identify',
  order: 5,
  marker: byId('applyFlowSelfIdentifyPage'),
  selectors: { name: byId(ids.name), dateSigned: byId(ids.date), disability: byId(ids.disability) },
  async fill(context) {
    const { root, profile } = context;
    const fullName = `${profile.person.firstName} ${profile.person.lastName}`;
    const disability = profile.voluntary.disability.trim();
    const specs: FieldSpec[] = [
      { container: locate(root, fieldContainer(ids.name)), key: 'name', fallback: 'Name', value: () => fullName },
      {
        container: locate(root, fieldContainer(ids.disability)), key: 'disability', fallback: 'Disability status',
        value: (label) => answerFor(label, profile) ?? (disability || undefined),
      },
    ];
    const filled = await fillFields(context, specs);
    if ('questions' in filled) return filled;
    const date = await fillDate(context, locate(root, fieldContainer(ids.date)));
    return { fields: date ? [...filled.fields, date] : filled.fields };
  },
};

export default step;
