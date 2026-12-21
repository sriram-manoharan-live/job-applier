// The profile editor's form, as data, and the mapping between the form's flat entries and the profile (schema v1).
// No DOM here: the page renders these sections, and unit tests run the mapping in Node.

/** @typedef {{ name: string, label: string, type?: 'text' | 'email' | 'textarea' | 'checkbox' | 'yesno', required?: boolean }} Field */
/** @typedef {{ id: string, title: string, fields: Field[], repeat?: 'experience' | 'education', lines?: string }} Section */

/** @type {Section[]} */
export const SECTIONS = [
  {
    id: 'person', title: 'Person', fields: [
      { name: 'person.firstName', label: 'First name', required: true },
      { name: 'person.lastName', label: 'Last name', required: true },
      { name: 'preferredName', label: 'Preferred name' },
      { name: 'pronouns', label: 'Pronouns' },
      { name: 'location', label: 'Location' },
      { name: 'headline', label: 'Role headline' },
      { name: 'summary', label: 'Role summary', type: 'textarea' },
      { name: 'description', label: 'Summary', type: 'textarea' },
    ],
  },
  {
    id: 'contact', title: 'Contact', fields: [
      { name: 'contact.email', label: 'Email', type: 'email', required: true },
      { name: 'contact.phone', label: 'Phone', required: true },
      { name: 'phoneType', label: 'Phone type' },
    ],
  },
  {
    id: 'address', title: 'Address', fields: [
      { name: 'address.line1', label: 'Address line 1' },
      { name: 'address.line2', label: 'Address line 2' },
      { name: 'address.city', label: 'City' },
      { name: 'address.state', label: 'State or region' },
      { name: 'address.postalCode', label: 'Postal code' },
      { name: 'address.country', label: 'Country' },
    ],
  },
  {
    id: 'links', title: 'Links', fields: [
      { name: 'links.linkedin', label: 'LinkedIn' },
      { name: 'links.github', label: 'GitHub' },
      { name: 'links.website', label: 'Website' },
    ],
  },
  {
    id: 'work-authorization', title: 'Work authorization', fields: [
      // Yes or No, chosen by the candidate: never a default, so an unanswered question stays missing (onboarding).
      { name: 'workAuthorization.authorizedUS', label: 'Authorized to work in the US', type: 'yesno', required: true },
      { name: 'workAuthorization.requiresSponsorship', label: 'Requires visa sponsorship', type: 'yesno', required: true },
    ],
  },
  {
    id: 'experience', title: 'Experience', repeat: 'experience', fields: [
      { name: 'title', label: 'Title', required: true },
      { name: 'company', label: 'Company', required: true },
      { name: 'location', label: 'Location' },
      { name: 'start', label: 'Start', required: true },
      { name: 'end', label: 'End' },
      { name: 'current', label: 'Current role', type: 'checkbox' },
      { name: 'description', label: 'Description', type: 'textarea' },
    ],
  },
  {
    id: 'education', title: 'Education', repeat: 'education', fields: [
      { name: 'school', label: 'School', required: true },
      { name: 'degree', label: 'Degree' },
      { name: 'field', label: 'Field of study' },
      { name: 'start', label: 'Start' },
      { name: 'end', label: 'End' },
      { name: 'gpa', label: 'GPA' },
    ],
  },
  {
    id: 'skills', title: 'Skills', lines: 'skills', fields: [
      { name: 'skills', label: 'Skills, one per line', type: 'textarea' },
    ],
  },
  {
    id: 'voluntary', title: 'Voluntary self-identification', fields: [
      { name: 'voluntary.gender', label: 'Gender', required: true },
      { name: 'voluntary.race', label: 'Race', required: true },
      { name: 'voluntary.hispanicLatino', label: 'Hispanic or Latino', required: true },
      { name: 'voluntary.veteran', label: 'Veteran status', required: true },
      { name: 'voluntary.disability', label: 'Disability status', required: true },
      { name: 'gpa', label: 'GPA (overall)' },
    ],
  },
];

/** The top-level profile keys the form owns; every other key (answers, resume, dummy, …) is kept as it was. */
const OWNED = [
  'person', 'preferredName', 'pronouns', 'location', 'headline', 'summary', 'description', 'contact', 'phoneType', 'address', 'links',
  'experience', 'education', 'skills', 'voluntary', 'gpa',
];

const flatFields = SECTIONS.filter((section) => !section.repeat && !section.lines).flatMap((section) => section.fields);
const repeaters = SECTIONS.filter((section) => section.repeat);

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function read(object, dotted) {
  let value = object;
  for (const part of dotted.split('.')) value = isObject(value) ? value[part] : undefined;
  return value;
}

function write(object, dotted, value) {
  const parts = dotted.split('.');
  const last = parts.pop();
  let target = object;
  for (const part of parts) target = target[part] ??= {};
  target[last] = value;
}

const asText = (value) => typeof value === 'string' ? value : '';
/** A yes/no answer as the form's choice: `yes`, `no`, or `` when there is none yet. */
const asChoice = (value) => value === true ? 'yes' : value === false ? 'no' : '';
/** The form's entry for a field, by its type. */
const entryOf = (field, value) => field.type === 'checkbox' ? value === true : field.type === 'yesno' ? asChoice(value) : asText(value);
const text = (entries, name) => typeof entries[name] === 'string' ? entries[name].trim() : '';

/**
 * A profile as the form's entries: `{ 'person.firstName': 'Ada', 'experience.0.title': '…', skills: 'a\nb',
 * 'workAuthorization.authorizedUS': true }`. Strings for text inputs, booleans for checkboxes.
 */
export function fromProfile(profile) {
  const entries = {};
  for (const field of flatFields) entries[field.name] = entryOf(field, read(profile, field.name));
  for (const { repeat, fields } of repeaters) {
    const rows = Array.isArray(profile[repeat]) ? profile[repeat] : [];
    rows.forEach((row, index) => {
      for (const field of fields) {
        entries[`${repeat}.${index}.${field.name}`] = entryOf(field, isObject(row) ? row[field.name] : undefined);
      }
    });
  }
  entries.skills = Array.isArray(profile.skills) ? profile.skills.filter((skill) => typeof skill === 'string').join('\n') : '';
  return entries;
}

/** The row indexes of a repeater the entries hold, ascending (they need not be contiguous: removed rows leave gaps). */
export function rowIndexes(entries, repeat) {
  const indexes = new Set();
  const prefix = `${repeat}.`;
  for (const name of Object.keys(entries)) {
    if (name.startsWith(prefix)) indexes.add(Number(name.slice(prefix.length).split('.')[0]));
  }
  return [...indexes].sort((a, b) => a - b);
}

/** A repeated section's rows as saved, each with the form row it came from: removed and blank rows are left out. */
function keptRows(entries, repeat, fields) {
  return rowIndexes(entries, repeat).map((index) => {
    const row = {};
    for (const field of fields) {
      const name = `${repeat}.${index}.${field.name}`;
      if (field.type === 'checkbox') {
        if (entries[name] === true) row[field.name] = true;
      } else {
        const value = text(entries, name);
        if (value) row[field.name] = value;
      }
    }
    return { index, row };
  }).filter(({ row }) => Object.keys(row).length > 0);
}

/**
 * The form's entries as a profile, on top of `base` (the stored profile) so keys the form does not show are kept.
 * Empty text is left out, so a required field left empty is reported by the schema as `required` on that field.
 */
export function toProfile(entries, base = {}) {
  const profile = JSON.parse(JSON.stringify(base));
  for (const key of OWNED) delete profile[key];
  // Extra work-authorization answers (other countries, …) are kept; the form owns the two booleans.
  profile.workAuthorization = isObject(profile.workAuthorization) ? profile.workAuthorization : {};
  for (const field of flatFields) {
    // (The only checkboxes are in repeated rows: `current` of an experience.)
    if (field.type === 'yesno') {
      // An unanswered yes/no is left out, so the schema reports it as missing rather than saving a guess.
      if (entries[field.name] === 'yes' || entries[field.name] === 'no') write(profile, field.name, entries[field.name] === 'yes');
    } else {
      const value = text(entries, field.name);
      if (value) write(profile, field.name, value);
    }
  }
  if (Object.keys(profile.workAuthorization).length === 0) delete profile.workAuthorization;
  for (const { repeat, fields } of repeaters) profile[repeat] = keptRows(entries, repeat, fields).map(({ row }) => row);
  profile.skills = text(entries, 'skills').split('\n').map((skill) => skill.trim()).filter(Boolean);
  return profile;
}

/**
 * The input an issue from the server belongs to: `experience[0].title` → `experience.0.title`. An issue on a whole
 * object (a missing `voluntary`) points at that object's first field, so it still shows next to an input. Given the
 * form's entries, a row number in the path is translated to the form row it was saved from.
 */
export function issueField(path, entries) {
  let name = path.replace(/\[(\d+)\]/g, '.$1');
  // `experience[0]` is the first row saved, not the form's row 0: blank and removed rows were left out of the array.
  const [head, position, ...rest] = name.split('.');
  const section = entries && repeaters.find(({ repeat }) => repeat === head);
  if (section && /^\d+$/.test(position ?? '')) {
    const kept = keptRows(entries, head, section.fields)[Number(position)];
    if (!kept) return undefined;
    name = [head, kept.index, ...rest].join('.');
  }
  const exact = SECTIONS.some((section) => section.fields.some((field) =>
    field.name === name || (section.repeat && name === `${section.repeat}.${name.split('.')[1]}.${field.name}`)));
  if (exact) return name;
  const inside = flatFields.find((field) => field.name.startsWith(`${name}.`));
  return inside ? inside.name : undefined;
}

/** The form field an entry belongs to: `contact.email`, `experience.0.title`, `skills`. */
function fieldOf(name) {
  const flat = SECTIONS.flatMap((section) => section.repeat ? [] : section.fields).find((field) => field.name === name);
  if (flat) return { label: flat.label, type: flat.type };
  const [repeat, index, rest] = name.split('.');
  const section = repeaters.find((candidate) => candidate.repeat === repeat);
  const field = section?.fields.find((candidate) => candidate.name === rest);
  return field ? { label: `${section.title} ${Number(index) + 1}: ${field.label}`, type: field.type } : { label: name };
}

/** An entry as saved: text trimmed (the save trims it), a checkbox as a boolean. */
const comparable = (value, type) => type === 'checkbox' ? value === true : typeof value === 'string' ? value.trim() : '';

/** How long a value may be before only its ends are shown in the confirmation. */
export const MASK_AFTER = 40;

/**
 * A value as the save confirmation shows it (SRI-124): booleans as yes/no, nothing as (empty), and a long value
 * by its ends and length only, so the list stays readable and a long answer is not spelled out on screen.
 */
export function maskValue(value) {
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!text) return '(empty)';
  if (text.length <= MASK_AFTER) return text;
  return `${text.slice(0, 16)}…${text.slice(-8)} (${text.length} characters)`;
}

/**
 * Every field the save would change (SRI-124), so a value the browser autofilled cannot slip in unnoticed:
 * `[{ path, label, from, to }]` with masked values, in form order. `before` and `after` are form entries
 * (`fromProfile(stored)` and what the form holds now).
 */
export function changedFields(before, after) {
  const names = [...new Set([...Object.keys(after), ...Object.keys(before)])];
  const changes = [];
  for (const name of names) {
    const { label, type } = fieldOf(name);
    const from = comparable(before[name], type);
    const to = comparable(after[name], type);
    if (from !== to) changes.push({ path: name, label, from: maskValue(from), to: maskValue(to) });
  }
  return changes;
}

/** The required sections as the Profile page names them (first-run onboarding). */
export const SECTION_TITLES = {
  person: 'Person (first and last name)',
  contact: 'Contact (email and phone)',
  workAuthorization: 'Work authorization',
  voluntary: 'Voluntary self-identification',
};

const titles = (sections) => sections.map((section) => SECTION_TITLES[section] ?? section).join(', ');

/**
 * What the Profile page says about where the profile stands (GET /api/onboarding or /api/profile), or null when there
 * is nothing to say. Section names only, never a value.
 * @param {{ needsRole?: boolean, complete: boolean, sections?: string[], issues?: unknown[] }} state
 */
export function onboardingNotice(state) {
  if (state.needsRole) return 'Welcome. Create your first role to start your profile: a role is the kind of job you apply for (you can add more later).';
  if (state.complete) return null;
  if (state.issues?.length) return 'Some profile fields are not valid: fix them below and save.';
  return `Your profile is not finished. Still missing: ${titles(state.sections ?? [])}. `
    + 'Import your resume or LinkedIn export to fill in what they know, then answer the rest below and save. '
    + 'Work authorization and voluntary self-identification are yours to answer: they are never imported or guessed.';
}

/**
 * Why the Apply page cannot start yet, or null when it can.
 * @param {{ needsRole?: boolean, complete: boolean, sections?: string[], issues?: unknown[] }} state
 */
export function applyBlockReason(state) {
  if (state.needsRole) return 'Create your first role on the Profile page before applying.';
  if (state.complete) return null;
  if (state.issues?.length) return 'Your profile has fields that are not valid: fix them on the Profile page before applying.';
  return `Finish your profile before applying. Still missing: ${titles(state.sections ?? [])}. Fill them in on the Profile page.`;
}
