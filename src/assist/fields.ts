/**
 * The answer panel's field map (R52): what a job board's own apply form usually asks, from the candidate's profile
 * and saved answers, so they can copy each value into the board themselves. Pure: no I/O, no browser.
 */
import type { LoadedProfile } from '../profile/load.ts';
import { normalizeQuestionKey } from '../profile/normalize.ts';

export type FieldGroup = 'contact' | 'links' | 'work' | 'documents' | 'answers';

export interface AssistField {
  /** Stable within one panel: `profile.<path>` or `answer.<key>`. */
  id: string;
  group: FieldGroup;
  label: string;
  value: string;
  /** Where the value comes from, shown next to it. */
  source: 'profile' | 'answers' | 'computed';
  /** Long text (a cover letter, a paragraph answer): shown in a text box. */
  multiline?: true;
}

type AnswerValue = string | boolean | string[];

/** A saved answer as the text a form takes. */
export function answerText(value: AnswerValue): string {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  return Array.isArray(value) ? value.join(', ') : value;
}

const yesNo = (value: boolean): string => (value ? 'Yes' : 'No');

/** Saved answers for the board questions the profile itself does not cover, by what they ask. */
const KNOWN_QUESTIONS: readonly { id: string; label: string; group: FieldGroup; pattern: RegExp; multiline?: true }[] = [
  { id: 'years', label: 'Years of experience', group: 'work', pattern: /\byears?\b.*\bexperience\b|\bexperience\b.*\byears?\b/ },
  { id: 'salary', label: 'Desired salary', group: 'work', pattern: /\b(?:salary|compensation|pay)\b/ },
  { id: 'notice', label: 'Notice period / start date', group: 'work', pattern: /\b(?:notice period|start date|available to start|earliest start)\b/ },
  { id: 'relocate', label: 'Willing to relocate', group: 'work', pattern: /\brelocat/ },
  { id: 'cover', label: 'Cover letter', group: 'documents', pattern: /\bcover letter\b/, multiline: true },
];

/** `2019`, `2019-06` or `2019-06-01` as a month count; no date, or "present", is now; anything else is unknown. */
function months(date: string | null | undefined, now: Date): number | undefined {
  if (date === null || date === undefined || /^(?:present|current|now)$/i.test(date.trim())) return now.getUTCFullYear() * 12 + now.getUTCMonth();
  const match = /^(\d{4})(?:-(\d{1,2}))?/.exec(date.trim());
  if (!match) return undefined;
  return Number(match[1]) * 12 + Number(match[2] ?? 1) - 1;
}

/** Whole years the experience entries cover, overlaps counted once; undefined when no entry has usable dates. */
export function yearsOfExperience(experience: LoadedProfile['experience'], now: Date): number | undefined {
  const spans = experience.flatMap((job) => {
    const start = months(job.start, now);
    const end = job.current ? months(null, now) : months(job.end, now);
    return start !== undefined && end !== undefined && end >= start ? [[start, end] as const] : [];
  }).sort((a, b) => a[0] - b[0]);
  if (!spans.length) return undefined;
  let total = 0;
  let [from, to] = spans[0]!;
  for (const [start, end] of spans.slice(1)) {
    if (start > to) {
      total += to - from;
      [from, to] = [start, end];
    } else {
      to = Math.max(to, end);
    }
  }
  return Math.floor((total + to - from) / 12);
}

/**
 * Every field the panel shows, in the order a board's form asks them: contact, links, work, documents, then every
 * other saved answer. Empty values are left out (salary only when saved, a cover letter only when saved).
 */
export function assistFields(profile: LoadedProfile, now: Date = new Date()): AssistField[] {
  const fields: AssistField[] = [];
  const add = (field: Omit<AssistField, 'source'> & { source?: AssistField['source'] }) => {
    if (field.value.trim()) fields.push({ source: 'profile', ...field });
  };
  const { person, contact, address, links = {}, workAuthorization } = profile;
  add({ id: 'profile.firstName', group: 'contact', label: 'First name', value: person.firstName });
  add({ id: 'profile.lastName', group: 'contact', label: 'Last name', value: person.lastName });
  add({ id: 'profile.fullName', group: 'contact', label: 'Full name', value: `${profile.preferredName ?? person.firstName} ${person.lastName}` });
  add({ id: 'profile.email', group: 'contact', label: 'Email', value: contact.email });
  add({ id: 'profile.phone', group: 'contact', label: 'Phone', value: contact.phone });
  const place = profile.location ?? (address ? [address.city, address.state, address.country].filter(Boolean).join(', ') : '');
  add({ id: 'profile.location', group: 'contact', label: 'Location', value: place });
  if (address) {
    add({ id: 'profile.address', group: 'contact', label: 'Street address', value: [address.line1, address.line2].filter(Boolean).join(', ') });
    add({ id: 'profile.postalCode', group: 'contact', label: 'Postal code', value: address.postalCode });
  }
  add({ id: 'profile.linkedin', group: 'links', label: 'LinkedIn', value: links.linkedin ?? '' });
  add({ id: 'profile.github', group: 'links', label: 'GitHub', value: links.github ?? '' });
  add({ id: 'profile.website', group: 'links', label: 'Website / portfolio', value: links.website ?? '' });
  add({ id: 'profile.authorized', group: 'work', label: 'Authorized to work in the US', value: yesNo(workAuthorization.authorizedUS) });
  add({ id: 'profile.sponsorship', group: 'work', label: 'Requires visa sponsorship (now or in the future)', value: yesNo(workAuthorization.requiresSponsorship) });
  const current = profile.experience.find((job) => job.current) ?? profile.experience[0];
  if (current) {
    add({ id: 'profile.currentTitle', group: 'work', label: 'Most recent job title', value: current.title });
    add({ id: 'profile.currentCompany', group: 'work', label: 'Most recent company', value: current.company });
  }
  const school = profile.education[0];
  if (school) add({ id: 'profile.education', group: 'work', label: 'Education', value: [school.degree, school.field, school.school].filter(Boolean).join(', ') });

  const used = new Set<string>();
  const answers = Object.entries(profile.answers).map(([key, value]) => ({ key, normalized: normalizeQuestionKey(key), value }));
  for (const known of KNOWN_QUESTIONS) {
    const saved = answers.find((answer) => !used.has(answer.key) && known.pattern.test(answer.normalized));
    if (saved) {
      used.add(saved.key);
      add({ id: `answer.${saved.key}`, group: known.group, label: known.label, value: answerText(saved.value), source: 'answers', ...(known.multiline && { multiline: true }) });
    } else if (known.id === 'years') {
      const years = yearsOfExperience(profile.experience, now);
      if (years !== undefined) add({ id: 'computed.years', group: 'work', label: known.label, value: String(years), source: 'computed' });
    }
  }
  add({ id: 'profile.resume', group: 'documents', label: 'Resume file (upload it from here)', value: profile.resumePath });
  for (const answer of answers) {
    if (used.has(answer.key)) continue;
    const value = answerText(answer.value);
    add({ id: `answer.${answer.key}`, group: 'answers', label: answer.key, value, source: 'answers', ...(value.length > 120 && { multiline: true }) });
  }
  return fields;
}
