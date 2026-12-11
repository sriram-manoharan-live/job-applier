import { normalizeQuestionKey } from '../../profile/normalize.ts';
import { defaultTables, type MatchTables, type OptionKind } from './tables.ts';

export type OptionMatch =
  | { kind: 'option'; option: string; index: number }
  | { kind: 'ambiguous'; candidates: { option: string; index: number }[] }
  | { kind: 'none' };

export interface MatchOptionSettings {
  /** Enables name/code folding. Off by default: codes such as "NO", "IN" and "OR" are also words. */
  domain?: 'country' | 'state';
  tables?: MatchTables;
}

export function matchOption(
  value: string | boolean,
  options: readonly string[],
  { domain, tables = defaultTables }: MatchOptionSettings = {},
): OptionMatch {
  const text = typeof value === 'boolean' ? (value ? 'yes' : 'no') : value;
  const key = normalizeQuestionKey(text);
  if (!key) return { kind: 'none' };
  const entries = options.map((option, index) => ({ option, index, key: normalizeQuestionKey(option) }));
  const pick = (accept: (optionKey: string) => boolean): OptionMatch => {
    const hits = entries.filter((entry) => accept(entry.key));
    const [first] = hits;
    if (first === undefined) return { kind: 'none' };
    if (hits.length > 1) return { kind: 'ambiguous', candidates: hits.map(({ option, index }) => ({ option, index })) };
    return { kind: 'option', option: first.option, index: first.index };
  };

  const exact = pick((k) => k === key);
  if (exact.kind !== 'none') return exact;

  // With a domain, yes/no and gender folding are off so a code is only read as a code.
  const kinds: OptionKind[] = domain ? ['decline', domain] : ['decline', 'boolean', 'gender'];
  const classes = tables.optionClasses.filter((c) => kinds.includes(c.kind) && c.members.has(key));
  return pick((k) => classes.some((c) => c.members.has(k)));
}
