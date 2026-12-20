import { activeKinds, defaultTables, optionKey, type MatchTables, type OptionDomain } from './tables.ts';

export type OptionMatch =
  | { kind: 'option'; option: string; index: number }
  | { kind: 'ambiguous'; candidates: { option: string; index: number }[] }
  | { kind: 'none' };

export interface MatchOptionSettings {
  /** Enables name/code folding. Off by default: codes such as "NO", "IN" and "OR" are also words. */
  domain?: OptionDomain;
  tables?: MatchTables;
}

export function matchOption(
  value: string | boolean,
  options: readonly string[],
  { domain, tables = defaultTables }: MatchOptionSettings = {},
): OptionMatch {
  // A yes/no answer is never a country or state; "no" would otherwise read as Norway.
  if (domain && typeof value === 'boolean') return { kind: 'none' };
  const text = typeof value === 'boolean' ? (value ? 'yes' : 'no') : value;
  const key = optionKey(text);
  if (!key) return { kind: 'none' };
  const entries = options.map((option, index) => ({ option, index, key: optionKey(option) }));
  const pick = (accept: (optionKey: string) => boolean): OptionMatch => {
    const hits = entries.filter((entry) => accept(entry.key));
    const [first] = hits;
    if (first === undefined) return { kind: 'none' };
    if (hits.length > 1) return { kind: 'ambiguous', candidates: hits.map(({ option, index }) => ({ option, index })) };
    return { kind: 'option', option: first.option, index: first.index };
  };

  const kinds = activeKinds(domain);
  const holding = tables.optionClasses.filter((c) => c.members.has(key));
  const classes = holding.filter((c) => kinds.includes(c.kind));
  const folded = (k: string) => classes.some((c) => c.members.has(k));
  // In a domain, a code that is also a word (NO) can't settle between "No" and "Norway": keep both.
  const isWordToo = holding.some((c) => !kinds.includes(c.kind) && (c.kind === 'boolean' || c.kind === 'gender'));
  const exact = pick((k) => k === key || (isWordToo && folded(k)));
  if (exact.kind !== 'none') return exact;
  const byClass = pick(folded);
  if (byClass.kind !== 'none' || domain || !classes.some((c) => c.kind === 'boolean')) return byClass;
  // Sentence-style yes/no options ("Yes, I am authorized to work…", "No, I will not require sponsorship") lead
  // with their answer: the one option that opens with the answer's own word is it.
  // Only the words themselves: "N/A" does not open with "no".
  return pick((k) => {
    const first = k.split(' ')[0]!;
    return (first === 'yes' || first === 'no') && folded(first);
  });
}
