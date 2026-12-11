import { z } from 'zod';
import { normalizeQuestionKey } from '../../profile/normalize.ts';
import optionClassData from './data/option-classes.json' with { type: 'json' };
import synonymData from './data/synonyms.json' with { type: 'json' };

const Text = z.string().refine((s) => normalizeQuestionKey(s) !== '', 'empty after normalization');
const SynonymsSchema = z.array(z.object({ path: z.string().min(1), labels: z.array(Text).min(1) }));
const OptionClassesSchema = z.array(
  z.object({ kind: z.enum(['decline', 'boolean', 'gender', 'country', 'state']), members: z.array(Text).min(1) }),
);

export type SynonymEntry = z.infer<typeof SynonymsSchema>[number];
export type OptionClassEntry = z.infer<typeof OptionClassesSchema>[number];
export type OptionKind = OptionClassEntry['kind'];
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

/** Kinds that are active together when no domain is given, so their members must not overlap. */
const GENERAL_KINDS: readonly OptionKind[] = ['decline', 'boolean', 'gender'];
const isGeneral = (kind: OptionKind): boolean => GENERAL_KINDS.includes(kind);

/** The `matchOption` domain to use for a profile path's value, if it needs one. */
export function optionDomainFor(path: string): 'country' | 'state' | undefined {
  if (path === 'address.country') return 'country';
  if (path === 'address.state') return 'state';
  return undefined;
}

/**
 * A class sharing a member with a same-kind class extends it. One that would join two classes
 * (e.g. "yes" with "no"), or share a member with another kind that is active at the same time
 * (e.g. decline "No" with boolean "No"), is rejected. Country and state overlap with those on
 * purpose: the domain guard keeps them apart.
 */
export function buildOptionClasses(entries: unknown, base: readonly OptionClass[] = []): readonly OptionClass[] {
  const classes = [...base];
  for (const { kind, members } of OptionClassesSchema.parse(entries)) {
    const keys = members.map(normalizeQuestionKey);
    const overlapping = classes.filter((c) => c.kind === kind && keys.some((k) => c.members.has(k)));
    if (overlapping.length > 1) throw new Error(`option class would join separate ${kind} classes`);
    const clash = classes.find(
      (c) => c.kind !== kind && isGeneral(c.kind) && isGeneral(kind) && keys.some((k) => c.members.has(k)),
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
