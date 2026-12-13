import { normalizeQuestionKey } from '../profile/normalize.ts';

const SUFFIXES = new Set(['inc', 'incorporated', 'llc', 'ltd', 'limited', 'corp', 'corporation', 'co', 'gmbh', 'plc', 'ag']);

/**
 * A company or job title as it is compared: case, accents and punctuation dropped, and for a company the legal
 * suffix too (`Globex Corp.` and `GLOBEX` are one company).
 */
export function normalizeCompany(name: string): string {
  const words = normalizeQuestionKey(name).split(' ');
  while (words.length > 1 && SUFFIXES.has(words.at(-1)!)) words.pop();
  return words.join(' ');
}

export const normalizeTitle = (title: string): string => normalizeQuestionKey(title);
