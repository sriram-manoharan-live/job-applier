import { z } from 'zod';
import { normalizeQuestionKey } from '../../profile/normalize.ts';
import { ProfileSchema } from '../../profile/schema.ts';
import optionClassData from './data/option-classes.json' with { type: 'json' };
import synonymData from './data/synonyms.json' with { type: 'json' };

/** `normalizeQuestionKey` for option wordings, keeping symbols that change an answer: "C++", "1.5", "<1". */
export const optionKey = (text: string): string =>
  normalizeQuestionKey(
    text
      .normalize('NFKD') // first, so that full-width signs are seen below
      .replace(/(?<![\p{L}\p{N}])[-\u2212](?=\p{N})/gu, ' minus ')
      .replace(/\u2265/g, ' over equal ')
      .replace(/\u2264/g, ' under equal ')
      .replace(/=/g, ' equal ')
      .replace(/(?<!\p{L})\.(?=\p{N})/gu, ' point ')
      .replace(/\+/g, ' plus ')
      .replace(/#/g, ' sharp ')
      .replace(/</g, ' under ')
      .replace(/>/g, ' over '),
  );

const Text = z.string().refine((s) => normalizeQuestionKey(s) !== '', 'empty after normalization');
/** True when `path` names a field of the profile schema, e.g. `address.city`. */
function isProfilePath(path: string): boolean {
  let schema: z.core.$ZodType = ProfileSchema;
  for (const segment of path.split('.')) {
    while (schema instanceof z.ZodOptional || schema instanceof z.ZodDefault) schema = schema.unwrap();
    if (!(schema instanceof z.ZodObject)) return false;
    const shape = schema.shape as Record<string, z.core.$ZodType>;
    // `workAuthorization` takes extra fields (e.g. `authorizedIndia`) through its catchall.
    const next = Object.hasOwn(shape, segment) ? shape[segment] : schema.def.catchall;
    if (next === undefined) return false;
    schema = next;
  }
  while (schema instanceof z.ZodOptional || schema instanceof z.ZodDefault) schema = schema.unwrap();
  // Only single values can fill a field; a section such as `person` or `answers` cannot.
  return ['string', 'boolean', 'number', 'union'].includes(schema._zod.def.type);
}
const SynonymsSchema = z.array(
  z.object({ path: z.string().refine(isProfilePath, 'not a profile path'), labels: z.array(Text).min(1) }),
);
const OptionClassesSchema = z.array(
  z.object({ kind: z.enum(['decline', 'boolean', 'gender', 'country', 'state']), members: z.array(Text).min(1) }),
);

export type SynonymEntry = z.infer<typeof SynonymsSchema>[number];
export type OptionClassEntry = z.infer<typeof OptionClassesSchema>[number];
export type OptionKind = OptionClassEntry['kind'];
export type OptionDomain = Extract<OptionKind, 'country' | 'state'>;
export type SynonymIndex = ReadonlyMap<string, ReadonlySet<string>>;
export interface OptionClass {
  readonly kind: OptionKind;
  readonly members: ReadonlySet<string>;
}
export interface MatchTables {
  readonly synonyms: SynonymIndex;
  readonly optionClasses: readonly OptionClass[];
}

/** A label listed under two paths keeps both, so a lookup of it reports `ambiguous`. */
export function buildSynonymIndex(entries: unknown, base: SynonymIndex = new Map()): SynonymIndex {
  const index = new Map([...base].map(([label, paths]) => [label, new Set(paths)]));
  for (const { path, labels } of SynonymsSchema.parse(entries)) {
    for (const label of labels) {
      const key = normalizeQuestionKey(label);
      index.set(key, (index.get(key) ?? new Set<string>()).add(path));
    }
  }
  return index;
}

/**
 * The kinds `matchOption` folds together. Members of kinds active together must not overlap.
 * With a domain, yes/no and gender are off so that a code is only read as a code.
 */
export function activeKinds(domain?: OptionDomain): readonly OptionKind[] {
  return domain ? ['decline', domain] : ['decline', 'boolean', 'gender'];
}
const activeTogether = (a: OptionKind, b: OptionKind): boolean =>
  [undefined, 'country' as const, 'state' as const].some((domain) => {
    const kinds = activeKinds(domain);
    return kinds.includes(a) && kinds.includes(b);
  });

/** The `matchOption` domain to use for a profile path's value, if it needs one. */
export function optionDomainFor(path: string): OptionDomain | undefined {
  if (path === 'address.country') return 'country';
  if (path === 'address.state') return 'state';
  return undefined;
}

/**
 * A class sharing a member with a same-kind class extends it. One that would join two classes
 * (e.g. "yes" with "no"), or share a member with another kind that is active at the same time
 * (e.g. decline "No" with boolean "No"), is rejected. Country and state may overlap boolean and
 * gender on purpose: the domain guard keeps them apart.
 */
export function buildOptionClasses(entries: unknown, base: readonly OptionClass[] = []): readonly OptionClass[] {
  const classes = [...base];
  for (const { kind, members } of OptionClassesSchema.parse(entries)) {
    const keys = members.map(optionKey);
    const overlapping = classes.filter((c) => c.kind === kind && keys.some((k) => c.members.has(k)));
    if (overlapping.length > 1) throw new Error(`option class would join separate ${kind} classes`);
    const clash = classes.find(
      (c) => c.kind !== kind && activeTogether(c.kind, kind) && keys.some((k) => c.members.has(k)),
    );
    if (clash) throw new Error(`option class would overlap ${clash.kind} with ${kind}`);
    const existing = overlapping[0];
    const merged = { kind, members: new Set([...(existing?.members ?? []), ...keys]) };
    if (existing) classes[classes.indexOf(existing)] = merged;
    else classes.push(merged);
  }
  return classes;
}

export const defaultTables: MatchTables = {
  synonyms: buildSynonymIndex(synonymData),
  optionClasses: buildOptionClasses(optionClassData),
};

/** Returns new tables; `base` is not changed. Drivers use this to add label variants. */
export function mergeSynonyms(base: MatchTables, extra: readonly SynonymEntry[]): MatchTables {
  return { ...base, synonyms: buildSynonymIndex(extra, base.synonyms) };
}

/** Returns new tables; `base` is not changed. Drivers use this to add option variants. */
export function mergeOptionClasses(base: MatchTables, extra: readonly OptionClassEntry[]): MatchTables {
  return { ...base, optionClasses: buildOptionClasses(extra, base.optionClasses) };
}
