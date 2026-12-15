import { answersQuestion, normalizeQuestionKey } from '../../profile/normalize.ts';
import type { Profile } from '../../profile/schema.ts';
import { defaultTables, type MatchTables } from './tables.ts';

export type QuestionMatch =
  | { kind: 'path'; path: string }
  | { kind: 'answer'; answerKey: string }
  | { kind: 'unknown' }
  /** `candidates` are profile paths or `profile.answers` keys that fit equally well. */
  | { kind: 'ambiguous'; candidates: string[] };

export function getProfileValue(profile: Profile, path: string): unknown {
  // A single "Full name" box (Lever): the one derived value, so a spec can map it.
  if (path === 'person.fullName') return `${profile.person.firstName} ${profile.person.lastName}`.trim();
  let value: unknown = profile;
  for (const part of path.split('.')) {
    if (typeof value !== 'object' || value === null || !Object.hasOwn(value, part)) return undefined;
    value = (value as Record<string, unknown>)[part];
  }
  return value;
}

function isPresent(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'string') return value.trim() !== '';
  return !Array.isArray(value) || value.length > 0;
}

function matchAnswer(key: string, answers: Profile['answers']): QuestionMatch {
  const present = Object.keys(answers).filter((stored) => isPresent(answers[stored]));
  // The exact key is what `saveAnswer` writes, so it wins over older spellings.
  if (present.includes(key)) return { kind: 'answer', answerKey: key };
  const hits = present.filter((stored) => answersQuestion(stored, key));
  const [first] = hits;
  if (first === undefined) return { kind: 'unknown' };
  if (hits.length > 1) return { kind: 'ambiguous', candidates: hits };
  return { kind: 'answer', answerKey: first };
}

/** A "mobile number" field only gets a number the profile says is a mobile. */
const wrongPhone = (key: string, path: string, profile: Profile): boolean =>
  path === 'contact.phone' &&
  /\b(mobile|cell)\b/.test(key) &&
  !/^(mobile|cell)( ?phone)?$/i.test(profile.phoneType?.trim() ?? '');

/** Exact normalized label matching only: no substrings, no scoring, never a best effort. */
export function matchQuestion(label: string, profile: Profile, tables: MatchTables = defaultTables): QuestionMatch {
  const key = normalizeQuestionKey(label);
  if (!key) return { kind: 'unknown' };
  const paths = [...(tables.synonyms.get(key) ?? [])];
  if (paths.length > 1) return { kind: 'ambiguous', candidates: paths };
  const [path] = paths;
  const usable = path !== undefined && !wrongPhone(key, path, profile);
  if (usable && isPresent(getProfileValue(profile, path))) return { kind: 'path', path };
  return matchAnswer(key, profile.answers);
}
