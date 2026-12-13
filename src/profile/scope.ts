import { defaultTables } from '../fill/match/tables.ts';
import { normalizeQuestionKey } from './normalize.ts';

/** Profile sections whose questions have the same answer whatever the role. */
const SHARED_SECTIONS = new Set([
  'person', 'preferredName', 'pronouns', 'contact', 'phoneType', 'address', 'links', 'workAuthorization', 'voluntary',
  'education', 'gpa',
]);

/** Words of questions about the person rather than the job: contact, work authorization, demographics. */
const SHARED_WORDS = /\b(e ?mail|phone|address|linkedin|github|authori[sz]ed|authori[sz]ation|sponsor\w*|visa|citizen\w*|gender|race|ethnic\w*|hispanic|latin[oax]|veteran|disabilit\w*|pronouns?)\b/;

/**
 * Whether an answer belongs in the base (the same for every role) rather than in the selected role: a question the
 * profile's own shared sections answer elsewhere (by the matcher's synonyms), or one about contact details, work
 * authorization or demographics. Anything else is role-specific. A guess only decides which file holds the answer.
 */
export function isRoleIndependent(question: string): boolean {
  const key = normalizeQuestionKey(question);
  if (!key) return false;
  const paths = [...defaultTables.synonyms.get(key) ?? []];
  if (paths.some((item) => SHARED_SECTIONS.has(item.split('.')[0]!))) return true;
  return SHARED_WORDS.test(key);
}
