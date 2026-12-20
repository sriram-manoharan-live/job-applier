import { createHash } from 'node:crypto';
import { z } from 'zod';
import { normalizeQuestionKey } from '../profile/normalize.ts';
import { normalizeCompany, normalizeTitle } from '../tracker/company.ts';
import type { ImportedPosition, ImportedSchool } from './linkedin.ts';

export const SECTIONS = ['person', 'contact', 'location', 'links', 'experience', 'education', 'skills'] as const;

/** One proposed change to the profile. `path` is dotted (`experience.0.end`); `add` appends an item to the list at `path`, `change` sets the value there. */
export const changeSchema = z.strictObject({
  id: z.string().regex(/^[a-f0-9]{12}$/),
  section: z.enum(SECTIONS),
  op: z.enum(['add', 'change']),
  label: z.string(),
  path: z.string(),
  before: z.unknown().optional(),
  after: z.unknown(),
  /** The words of the source (a resume) the change was read from; absent for a LinkedIn export. */
  quote: z.string().optional(),
});

export type Change = z.infer<typeof changeSchema>;
type Raw = Record<string, unknown>;

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const asRecord = (value: unknown): Raw => (typeof value === 'object' && value !== null ? value as Raw : {});
const asList = (value: unknown): Raw[] => (Array.isArray(value) ? value.map(asRecord) : []);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
/** The last ten digits, so `+1 212 555-0142` and `(212) 555-0142` are one number. */
const digits = (value: string): string => value.replace(/\D/g, '').slice(-10);
const sameText = (a: unknown, b: unknown): boolean => typeof a === 'string' && normalizeQuestionKey(a) === normalizeQuestionKey(String(b));
const link = (value: string): string => value.trim().toLowerCase().replace(/\/+$/, '');
const clip = (value: string, length = 60): string => (value.length > length ? `${value.slice(0, length - 1)}…` : value);

function change(section: Change['section'], op: Change['op'], path: string, label: string, after: unknown, before?: unknown, quote?: string): Change {
  const id = createHash('sha256').update(JSON.stringify([section, op, path, after])).digest('hex').slice(0, 12);
  return { id, section, op, path, label, after, ...(before !== undefined && { before }), ...(quote && { quote }) };
}

/** A scalar the export knows and the profile lacks (`add`) or has differently (`change`). */
function scalar(found: Change[], section: Change['section'], path: string, name: string, now: unknown, next: Sourced | string | undefined, equal = sameText, quote?: string): void {
  const fact = typeof next === 'string' ? { value: next } : next;
  if (!fact?.value || equal(now, fact.value)) return;
  found.push(change(section, 'change', path, `${name}: ${now === undefined ? '' : `${clip(String(now))} → `}${clip(fact.value)}`, fact.value, now, fact.quote ?? quote));
}

function positionChanges(found: Change[], current: Raw[], positions: readonly ImportedPosition[]): void {
  const taken = new Set<number>();
  for (const position of positions) {
    const key = `${normalizeCompany(position.company)}|${normalizeTitle(position.title)}`;
    const candidates = current.map((item, index) => ({ item, index }))
      .filter(({ item, index }) => !taken.has(index) && `${normalizeCompany(text(item['company']))}|${normalizeTitle(text(item['title']))}` === key);
    const match = candidates.find(({ item }) => item['start'] === position.start) ?? candidates[0];
    const name = `Experience ${position.title} at ${position.company}`;
    if (!match) {
      const item = {
        title: position.title, company: position.company, ...(position.location && { location: position.location }), start: position.start,
        ...(position.end ? { end: position.end } : { current: true }), ...(position.description && { description: position.description }),
      };
      found.push(change('experience', 'add', 'experience', `Add experience: ${position.title} at ${position.company} (${position.start} – ${position.end ?? 'now'})`, item, undefined, position.quote));
      continue;
    }
    taken.add(match.index);
    const at = `experience.${match.index}`;
    scalar(found, 'experience', `${at}.location`, `${name} location`, match.item['location'], position.location, sameText, position.quote);
    scalar(found, 'experience', `${at}.start`, `${name} start`, match.item['start'], position.start, sameText, position.quote);
    scalar(found, 'experience', `${at}.end`, `${name} end`, match.item['end'] ?? undefined, position.end, sameText, position.quote);
    scalar(found, 'experience', `${at}.description`, `${name} description`, match.item['description'], position.description, sameText, position.quote);
    // Ended or not: the profile's `current` flag follows the export.
    if (Boolean(match.item['current']) !== !position.end) {
      found.push(change('experience', 'change', `${at}.current`, `${name}: ${position.end ? 'no longer current' : 'current'}`, !position.end, match.item['current'], position.quote));
    }
  }
}

function schoolChanges(found: Change[], current: Raw[], schools: readonly ImportedSchool[]): void {
  const taken = new Set<number>();
  for (const school of schools) {
    const match = current.map((item, index) => ({ item, index })).find(({ item, index }) => !taken.has(index)
      && normalizeCompany(text(item['school'])) === normalizeCompany(school.school)
      && (!school.degree || !item['degree'] || normalizeTitle(text(item['degree'])) === normalizeTitle(school.degree)));
    if (!match) {
      const item = { school: school.school, ...(school.degree && { degree: school.degree }), ...(school.field && { field: school.field }), ...(school.start && { start: school.start }), ...(school.end && { end: school.end }) };
      found.push(change('education', 'add', 'education', `Add education: ${school.school}${school.degree ? ` (${school.degree})` : ''}`, item, undefined, school.quote));
      continue;
    }
    taken.add(match.index);
    const at = `education.${match.index}`;
    const name = `Education ${school.school}`;
    for (const field of ['degree', 'field', 'start', 'end'] as const) {
      scalar(found, 'education', `${at}.${field}`, `${name} ${field}`, match.item[field], school[field], sameText, school.quote);
    }
  }
}

/** A value read from a source, with the source's own words for it when it has them. */
export interface Sourced { value: string; quote?: string | undefined }

/** What a source (a LinkedIn export, a resume) says about the candidate, in one neutral shape. */
export interface ProfileFacts {
  firstName?: Sourced | undefined;
  lastName?: Sourced | undefined;
  email?: Sourced | undefined;
  phone?: Sourced | undefined;
  location?: Sourced | undefined;
  summary?: Sourced | undefined;
  links: { linkedin?: Sourced | undefined; github?: Sourced | undefined; website?: Sourced | undefined };
  positions: readonly ImportedPosition[];
  education: readonly ImportedSchool[];
  skills: readonly Sourced[];
}

/** What the facts would change in the profile: additions and differences only, nothing is removed. */
export function proposeProfileDiff(profile: Raw, facts: ProfileFacts): Change[] {
  const found: Change[] = [];
  const person = asRecord(profile['person']);
  const contact = asRecord(profile['contact']);
  const links = asRecord(profile['links']);
  scalar(found, 'person', 'person.firstName', 'First name', person['firstName'], facts.firstName);
  scalar(found, 'person', 'person.lastName', 'Last name', person['lastName'], facts.lastName);
  scalar(found, 'contact', 'contact.email', 'Email', contact['email'], facts.email, (a, b) => text(a).toLowerCase() === text(b).toLowerCase());
  scalar(found, 'contact', 'contact.phone', 'Phone', contact['phone'], facts.phone, (a, b) => digits(text(a)) === digits(text(b)));
  scalar(found, 'location', 'location', 'Location', profile['location'], facts.location);
  scalar(found, 'person', 'description', 'Summary', profile['description'], facts.summary);
  const sameLink = (a: unknown, b: unknown) => link(text(a)) === link(text(b));
  scalar(found, 'links', 'links.linkedin', 'LinkedIn', links['linkedin'], facts.links.linkedin, sameLink);
  scalar(found, 'links', 'links.website', 'Website', links['website'], facts.links.website, sameLink);
  scalar(found, 'links', 'links.github', 'GitHub', links['github'], facts.links.github, sameLink);
  positionChanges(found, asList(profile['experience']), facts.positions);
  schoolChanges(found, asList(profile['education']), facts.education);
  const known = new Set(((profile['skills'] ?? []) as unknown[]).map((skill) => text(skill).toLowerCase()));
  for (const skill of facts.skills) {
    if (known.has(skill.value.toLowerCase())) continue;
    known.add(skill.value.toLowerCase());
    found.push(change('skills', 'add', 'skills', `Add skill: ${skill.value}`, skill.value, undefined, skill.quote));
  }
  return found;
}

/** Whether an item an `add` would append is already in the profile (it was added by hand since the proposal). */
function present(section: string, items: unknown[], after: unknown): boolean {
  const next = asRecord(after);
  return items.some((item) => {
    const old = asRecord(item);
    if (section === 'skills') return text(item).toLowerCase() === text(after).toLowerCase();
    if (section === 'education') return normalizeCompany(text(old['school'])) === normalizeCompany(text(next['school'])) && text(old['degree']) === text(next['degree']);
    return normalizeCompany(text(old['company'])) === normalizeCompany(text(next['company']))
      && normalizeTitle(text(old['title'])) === normalizeTitle(text(next['title'])) && old['start'] === next['start'];
  });
}

export interface Applied { profile: Raw; applied: string[]; stale: string[] }

/** Parts of the profile an import never touches, whatever a proposal says: the EEO answers, work authorization and the rest. */
const PROTECTED = new Set(['voluntary', 'workAuthorization', 'answers', 'dummy', 'resume']);
/** Sections an import fills key by key: a profile without one yet (a first run) gets it when a change lands in it. */
const OBJECT_SECTIONS = new Set(['person', 'contact', 'links']);

/**
 * The profile with the chosen changes made. A change whose starting point is no longer what the proposal saw (the
 * profile was edited meanwhile) is skipped and reported as stale, never forced.
 */
export function applyChanges(profile: Raw, changes: readonly Change[], accepted: ReadonlySet<string>): Applied {
  const next = structuredClone(profile);
  const result: Applied = { profile: next, applied: [], stale: [] };
  for (const item of changes.filter(({ id }) => accepted.has(id))) {
    const parts = item.path.split('.');
    if (PROTECTED.has(parts[0]!)) { result.stale.push(item.id); continue; }
    const leaf = parts.pop()!;
    let holder: unknown = next;
    for (const part of parts) {
      if (holder !== null && typeof holder === 'object' && !(part in holder) && OBJECT_SECTIONS.has(part)) (holder as Raw)[part] = {};
      holder = (holder as Raw | undefined)?.[part];
    }
    const target = holder !== null && typeof holder === 'object' ? holder as Raw : undefined;
    // A profile written without a list (the schema defaults it) gets one when something is added to it.
    if (target && item.op === 'add') target[leaf] ??= [];
    const list = target?.[leaf];
    const ok = target !== undefined && (item.op === 'add' ? Array.isArray(list) && !present(item.section, list, item.after) : same(target[leaf], item.before));
    if (!ok) { result.stale.push(item.id); continue; }
    if (item.op === 'add') (list as unknown[]).push(item.after);
    else target![leaf] = item.after;
    result.applied.push(item.id);
  }
  return result;
}
