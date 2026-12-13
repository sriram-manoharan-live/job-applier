import { defaultTables } from '../fill/match/tables.ts';
import { normalizeQuestionKey } from '../profile/normalize.ts';
import type { PendingQuestion } from '../types.ts';
import type { NeverDraftCategory } from './schema.ts';

/**
 * Questions the model never drafts (R46): the candidate (or the profile as it is) answers them. Matched on the
 * question's own words, help text and options, so a page cannot slip one past by naming it oddly in only one place.
 * Over-matching is the safe direction: the candidate simply types that answer.
 */
const RULES: readonly [NeverDraftCategory, RegExp][] = [
  ['demographic', /\b(gender|sex|sexual orientation|transgender|lgbt\w*|race|racial|ethnic\w*|hispanic|latin[oax]|pronouns?|self ?identif\w*|voluntary|eeo\w*|equal employment|equal opportunity|demographic\w*)\b/],
  ['disability', /\b(disabilit\w*|disabled|impairment|accommodations?)\b/],
  ['veteran', /\b(veteran\w*|military|armed forces|national guard|reserves|service member)\b/],
  ['work-authorization', /\b(authori[sz]ed to work|work authori[sz]ation|legally (authori[sz]ed|eligible|able)|eligible to work|sponsor\w*|visa|citizen\w*|right to work|immigration|work permit)\b/],
  ['criminal', /\b(criminal|convict\w*|felon\w*|misdemeanou?r|arrest\w*|background check|pending charges?|offen[cs]es?)\b/],
  ['attestation', /\b(signature|sign (here|below|your name)|e ?sign\w*|attest\w*|i (hereby )?(certify|agree|acknowledge|declare|confirm|understand|consent)|certify that|acknowledg\w*|consent\w*|agree\w*|terms|privacy (policy|notice)|true (and|,)? ?(complete|correct|accurate)|full legal name|legal name|today s date|date signed)\b/],
  ['salary', /\b(salary|salaries|compensation|pay|paid|wages?|remuneration|hourly rate|day rate|rate expectations?|ctc|ote|base pay|desired pay|earnings|bonus|equity expectations?)\b/],
];

const LABELS: Record<NeverDraftCategory, string> = {
  demographic: 'Voluntary self-identification is yours to answer',
  disability: 'Disability questions are yours to answer',
  veteran: 'Veteran and military status is yours to answer',
  'work-authorization': 'Work authorization is a legal statement: yours to answer',
  attestation: 'Attestations, agreements and signatures are yours to give',
  criminal: 'Criminal history questions are yours to answer',
  salary: 'Salary expectations are yours to give (save one in your answers to fill it every time)',
  file: 'A file upload is yours to choose',
};

export const neverDraftReason = (category: NeverDraftCategory): string => LABELS[category];

/** Profile sections whose questions are never drafted, when the matcher maps the question to one of them. */
const GUARDED_PATHS: Record<string, NeverDraftCategory> = {
  'voluntary.veteran': 'veteran', 'voluntary.disability': 'disability', voluntary: 'demographic', workAuthorization: 'work-authorization',
};

export interface GuardInput {
  question: PendingQuestion;
  /** The question's help text from the page, when the driver captured it. */
  help?: string | undefined;
}

/** The never-draft category a question falls in, or undefined when the model may draft it. Runs before any model call. */
export function neverDraftCategory({ question, help }: GuardInput): NeverDraftCategory | undefined {
  if (question.type === 'file') return 'file';
  const key = normalizeQuestionKey(question.key.replace(/\p{Cf}/gu, ''));
  for (const path of defaultTables.synonyms.get(key) ?? []) {
    const category = GUARDED_PATHS[path] ?? GUARDED_PATHS[path.split('.')[0]!];
    if (category) return category;
  }
  // Invisible format characters (zero-width spaces and the like) are dropped first, so "gen\u200bder" still reads as "gender".
  const text = [question.label, question.key, help ?? '', ...(question.options ?? [])].map((part) => normalizeQuestionKey(part.replace(/\p{Cf}/gu, ''))).join(' \n ');
  for (const [category, pattern] of RULES) {
    if (pattern.test(text)) return category;
  }
  return undefined;
}

/** Whether a saved answer's key is about a never-draft subject, so it is kept out of the model's sources too. */
export const isGuardedKey = (key: string): boolean =>
  neverDraftCategory({ question: { key, label: key, type: 'text', required: false } }) !== undefined;
