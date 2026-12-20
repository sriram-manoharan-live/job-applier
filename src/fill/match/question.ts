import { answersQuestion, normalizeQuestionKey } from '../../profile/normalize.ts';
import type { Profile } from '../../profile/schema.ts';
import { canonicalQuestionKey } from './canonical.ts';
import { intentsFor, type Intent } from './intents.ts';
import { defaultTables, type MatchTables } from './tables.ts';

export type QuestionMatch =
  | { kind: 'path'; path: string }
  | { kind: 'answer'; answerKey: string }
  | { kind: 'unknown' }
  /**
   * `candidates` are profile paths or `profile.answers` keys that fit equally well, or the names of the intents a
   * sentence-style label fits ("phone", "email").
   */
  | { kind: 'ambiguous'; candidates: string[] };

/**
 * The job the candidate holds now: the one marked current, else the one with no end. A profile with neither has
 * no current job, and a question about one is asked rather than answered from an old one.
 */
function currentJob(profile: Profile): Profile['experience'][number] | undefined {
  const jobs = profile.experience ?? [];
  return jobs.find((job) => job.current === true) ?? jobs.find((job) => job.end === undefined || job.end === null);
}

/** Values the profile holds only by derivation: an intent may name them, the synonym tables cannot. */
const derived: Readonly<Record<string, (profile: Profile) => unknown>> = {
  'currentJob.company': (profile) => currentJob(profile)?.company,
  'currentJob.title': (profile) => currentJob(profile)?.title,
};

export function getProfileValue(profile: Profile, path: string): unknown {
  if (Object.hasOwn(derived, path)) return derived[path]!(profile);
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

/** The exact lookups: the synonym table, then a saved answer under the key. */
function exactly(key: string, profile: Profile, tables: MatchTables): QuestionMatch {
  const paths = [...(tables.synonyms.get(key) ?? [])];
  if (paths.length > 1) return { kind: 'ambiguous', candidates: paths };
  const [path] = paths;
  const usable = path !== undefined && !wrongPhone(key, path, profile);
  if (usable && isPresent(getProfileValue(profile, path))) return { kind: 'path', path };
  return matchAnswer(key, profile.answers);
}

/** What the one intent a label fits says to fill, if the profile holds it. */
function byIntent(key: string, intent: Intent, profile: Profile, tables: MatchTables): QuestionMatch {
  const target = intent.target(key, profile, tables);
  if (target === undefined) return { kind: 'unknown' };
  if ('path' in target) {
    const usable = !wrongPhone(key, target.path, profile) && isPresent(getProfileValue(profile, target.path));
    return usable ? { kind: 'path', path: target.path } : { kind: 'unknown' };
  }
  for (const answerKey of target.answers) {
    const found = matchAnswer(answerKey, profile.answers);
    if (found.kind !== 'unknown') return found;
  }
  return { kind: 'unknown' };
}

/**
 * The profile value or saved answer a question asks for (R11). The exact label wins; then the label with its
 * lead-in and qualifiers taken off ("Please provide your phone number" reads as "phone number"); then what the
 * wording asks for, from the intent table. Deterministic, never a best effort: a label two intents fit is
 * `ambiguous`, and one nothing fits is `unknown`, so the run asks.
 */
export function matchQuestion(label: string, profile: Profile, tables: MatchTables = defaultTables): QuestionMatch {
  const key = normalizeQuestionKey(label);
  if (!key) return { kind: 'unknown' };
  const exact = exactly(key, profile, tables);
  if (exact.kind !== 'unknown') return exact;
  const canonical = canonicalQuestionKey(key);
  if (canonical !== key) {
    const plain = exactly(canonical, profile, tables);
    if (plain.kind !== 'unknown') return plain;
  }
  const fits = intentsFor(canonical);
  if (fits.length > 1) return { kind: 'ambiguous', candidates: fits.map(({ name }) => name) };
  const [intent] = fits;
  return intent === undefined ? { kind: 'unknown' } : byIntent(canonical, intent, profile, tables);
}
