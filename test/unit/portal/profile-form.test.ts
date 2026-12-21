import { describe, expect, it } from 'vitest';
// The browser module, run in Node: it is plain JavaScript with no DOM.
// @ts-expect-error -- a browser ES module without type declarations
import { applyBlockReason, changedFields, fromProfile, issueField, maskValue, MASK_AFTER, onboardingNotice, rowIndexes, SECTIONS, toProfile } from '../../../src/portal/public/profile-form.js';
import { DUMMY_PROFILE, parseProfile, ProfileError } from '../../../src/profile/index.ts';
import { syntheticProfile } from '../profile/fixture.ts';

type Entries = Record<string, string | boolean>;
const form = fromProfile as (profile: unknown) => Entries;
const profileOf = toProfile as (entries: Entries, base?: unknown) => Record<string, unknown>;
const issuesOf = (profile: unknown) => {
  try {
    parseProfile(profile, '/tmp/profile.json');
    return [];
  } catch (error) {
    return (error as ProfileError).issues;
  }
};

const full = syntheticProfile({
  preferredName: 'Tay', pronouns: 'they/them', location: 'Testville', description: 'Builds things.', phoneType: 'Mobile',
  address: { line1: 'PO Box 1', line2: 'Unit 2', city: 'Testville', state: 'NY', postalCode: '00000', country: 'US' },
  links: { linkedin: 'li', github: 'gh', website: 'web' },
  workAuthorization: { authorizedUS: true, requiresSponsorship: false, authorizedUK: 'no' },
  experience: [
    { title: 'Engineer', company: 'A', location: 'X', start: '2020-01', end: '2021-01', description: 'Did things.' },
    { title: 'Lead', company: 'B', start: '2021-02', current: true },
  ],
  education: [{ school: 'U', degree: 'BS', field: 'CS', start: '2015', end: '2019', gpa: '3.9' }],
  skills: ['TypeScript', 'Testing'],
  gpa: '3.8',
  answers: { 'notice period': '2 weeks' },
  resume: 'cv.pdf',
  dummy: false,
  _note: 'kept',
});

describe('profile form mapping', () => {
  it('round-trips every section of a full profile, keeping keys the form does not show', () => {
    expect(profileOf(form(full), full)).toEqual(full);
    expect(profileOf(form(DUMMY_PROFILE), DUMMY_PROFILE)).toEqual(DUMMY_PROFILE);
    expect(issuesOf(profileOf(form(full), full))).toEqual([]);
  });

  it('flattens the profile into named entries: strings for text, booleans for checkboxes, yes/no for work authorization', () => {
    const entries = form(full);
    expect(entries).toMatchObject({
      'person.firstName': 'Taylor', 'contact.email': 'taylor@example.com', 'address.city': 'Testville',
      'workAuthorization.authorizedUS': 'yes', 'workAuthorization.requiresSponsorship': 'no',
      'experience.0.title': 'Engineer', 'experience.1.current': true, 'experience.0.current': false,
      'education.0.gpa': '3.9', skills: 'TypeScript\nTesting',
    });
    // Not answered yet: no choice, never a default No.
    expect(form({})).toMatchObject({ 'person.firstName': '', skills: '', 'workAuthorization.authorizedUS': '' });
    expect(form({ experience: [null], skills: [1, 'Go'] })).toMatchObject({ 'experience.0.title': '', skills: 'Go' });
    expect(form({ person: 'not an object', address: { city: 5 } })).toMatchObject({ 'person.firstName': '', 'address.city': '' });
  });

  it('leaves empty text out, so a required field left empty is reported as required on that field', () => {
    const entries = { ...form(full), 'person.firstName': '  ', 'contact.email': '' };
    const profile = profileOf(entries, full);
    expect(profile['person']).toEqual({ lastName: 'Example' });
    expect(issuesOf(profile)).toEqual([
      { path: 'person.firstName', message: 'required' },
      { path: 'contact.email', message: 'required' },
    ]);
    expect(issuesOf(profile).map(({ path }) => issueField(path))).toEqual(['person.firstName', 'contact.email']);
  });

  it('omits an address or links section left empty, and reports a half-filled address', () => {
    const cleared: Entries = Object.fromEntries(Object.entries(form(full))
      .map(([name, value]) => [name, /^(address|links)\./.test(name) ? '' : value]));
    const profile = profileOf(cleared, full);
    expect(profile).not.toHaveProperty('address');
    expect(profile).not.toHaveProperty('links');
    const half = profileOf({ ...cleared, 'address.city': 'Testville' }, full);
    expect(issuesOf(half).map(({ path }) => path)).toEqual(['address.line1', 'address.state', 'address.postalCode', 'address.country']);
  });

  it('adds, removes and re-indexes repeater rows; empty rows are dropped', () => {
    const entries = form(full);
    for (const name of Object.keys(entries)) if (name.startsWith('experience.0.')) delete entries[name];
    entries['experience.5.title'] = 'Founder';
    entries['experience.5.company'] = 'C';
    entries['experience.5.start'] = '2023';
    entries['experience.7.title'] = '';
    entries['experience.7.current'] = false;
    expect(rowIndexes(entries, 'experience')).toEqual([1, 5, 7]);
    expect(rowIndexes(entries, 'education')).toEqual([0]);
    expect(profileOf(entries, full)['experience']).toEqual([
      { title: 'Lead', company: 'B', start: '2021-02', current: true },
      { title: 'Founder', company: 'C', start: '2023' },
    ]);
    const missing = profileOf({ ...entries, 'experience.5.company': '' }, full);
    expect(issuesOf(missing)).toEqual([{ path: 'experience[1].company', message: 'required' }]);
    expect(issueField('experience[1].company')).toBe('experience.1.company');
    // With the entries, the saved row is traced back to the form row it came from (row 0 removed, row 7 blank).
    const fill = { ...entries, 'experience.5.company': '' };
    expect(issueField('experience[1].company', fill)).toBe('experience.5.company');
    expect(issueField('experience[0].title', fill)).toBe('experience.1.title');
    expect(issueField('experience[2].title', fill)).toBeUndefined();
    expect(issueField('experience', fill)).toBeUndefined();
    expect(issueField('person.firstName', fill)).toBe('person.firstName');
  });

  it('splits skills one per line and trims them', () => {
    expect(profileOf({ ...form(full), skills: ' Go \n\n  Rust\r\n' }, full)['skills']).toEqual(['Go', 'Rust']);
    expect(profileOf({ ...form(full), skills: true }, full)['skills']).toEqual([]);
  });

  it('keeps extra work-authorization answers and starts from nothing without a base', () => {
    const entries = { ...form(full), 'workAuthorization.requiresSponsorship': 'yes' };
    expect(profileOf(entries, full)['workAuthorization']).toEqual({ authorizedUS: true, requiresSponsorship: true, authorizedUK: 'no' });
    const fresh = profileOf(form(syntheticProfile()));
    expect(fresh).toEqual({ ...syntheticProfile(), experience: [], education: [], skills: [] });
    expect(profileOf(form(syntheticProfile()), { workAuthorization: 'broken' })['workAuthorization'])
      .toEqual({ authorizedUS: true, requiresSponsorship: false });
  });

  it('maps an issue to its input, or to the first input of the object it is about', () => {
    expect(issueField('contact.email')).toBe('contact.email');
    expect(issueField('voluntary')).toBe('voluntary.gender');
    expect(issueField('workAuthorization')).toBe('workAuthorization.authorizedUS');
    expect(issueField('education[0].school')).toBe('education.0.school');
    expect(issueField('experience')).toBeUndefined();
    expect(issueField('answers.x')).toBeUndefined();
    expect(issueField('(root)')).toBeUndefined();
  });

  it('describes every section of the profile schema v1', () => {
    expect((SECTIONS as { id: string }[]).map(({ id }) => id)).toEqual([
      'person', 'contact', 'address', 'links', 'work-authorization', 'experience', 'education', 'skills', 'voluntary',
    ]);
  });

  it('never guesses a work-authorization answer: an unanswered one stays out, so it is reported missing', () => {
    const entries = { ...form({}), 'person.firstName': 'Avery', 'person.lastName': 'Example' };
    const fresh = profileOf(entries);
    expect(fresh).not.toHaveProperty('workAuthorization');
    expect(issuesOf(fresh).map(({ path: at }: { path: string }) => at)).toEqual(['contact', 'workAuthorization', 'voluntary']);
    const half = profileOf({ ...entries, 'workAuthorization.authorizedUS': 'no' });
    expect(half['workAuthorization']).toEqual({ authorizedUS: false });
    expect(profileOf({ ...entries, 'workAuthorization.authorizedUS': 'maybe' })).not.toHaveProperty('workAuthorization');
  });
});

describe('onboarding messages', () => {
  const notice = onboardingNotice as (state: unknown) => string | null;
  const reason = applyBlockReason as (state: unknown) => string | null;

  it('asks for a first role, then names the missing sections, and says nothing once complete', () => {
    expect(notice({ needsRole: true, complete: false })).toMatch(/^Welcome\. Create your first role/);
    expect(notice({ complete: true })).toBeNull();
    expect(notice({ complete: false, issues: [{ path: 'contact.email' }] })).toBe('Some profile fields are not valid: fix them below and save.');
    const text = notice({ complete: false, sections: ['person', 'workAuthorization', 'other'] })!;
    expect(text).toContain('Still missing: Person (first and last name), Work authorization, other.');
    expect(text).toContain('never imported or guessed');
    expect(notice({ complete: false })).toContain('Still missing: .');
  });

  it('gives the Apply page its reason to wait, or none', () => {
    expect(reason({ needsRole: true, complete: false })).toBe('Create your first role on the Profile page before applying.');
    expect(reason({ complete: true })).toBeNull();
    expect(reason({ complete: false, issues: [{}] })).toBe('Your profile has fields that are not valid: fix them on the Profile page before applying.');
    expect(reason({ complete: false, sections: ['contact', 'voluntary'] }))
      .toBe('Finish your profile before applying. Still missing: Contact (email and phone), Voluntary self-identification. Fill them in on the Profile page.');
    expect(reason({ complete: false })).toContain('Still missing: .');
  });
});

type Change = { path: string; label: string; from: string; to: string };
const changes = changedFields as (before: Entries, after: Entries) => Change[];
const mask = maskValue as (value: unknown) => string;

describe('the save confirmation (SRI-124)', () => {
  it('lists nothing when the form holds the stored profile, whitespace aside', () => {
    const before = form(full);
    expect(changes(before, { ...before, 'person.firstName': ` ${String(before['person.firstName'])} ` })).toEqual([]);
  });

  it('lists each changed field by label and path, in form order, with masked values', () => {
    const before = form(full);
    const after = {
      ...before, 'contact.email': 'autofilled@example.net', 'workAuthorization.authorizedUS': 'no',
      'experience.1.title': 'Principal', description: '', 'experience.2.title': 'Founder', 'experience.2.current': false,
    };
    delete (after as Entries)['education.0.gpa'];
    expect(changes(before, after)).toEqual([
      { path: 'description', label: 'Summary', from: 'Builds things.', to: '(empty)' },
      { path: 'contact.email', label: 'Email', from: 'taylor@example.com', to: 'autofilled@example.net' },
      { path: 'workAuthorization.authorizedUS', label: 'Authorized to work in the US', from: 'yes', to: 'no' },
      { path: 'experience.1.title', label: 'Experience 2: Title', from: 'Lead', to: 'Principal' },
      { path: 'experience.2.title', label: 'Experience 3: Title', from: '(empty)', to: 'Founder' },
      { path: 'education.0.gpa', label: 'Education 1: GPA', from: '3.9', to: '(empty)' },
    ]);
  });

  it('names an entry no section knows by its path', () => {
    expect(changes({}, { 'other.x': 'y', 'experience.0.nope': 'z' })).toEqual([
      { path: 'other.x', label: 'other.x', from: '(empty)', to: 'y' },
      { path: 'experience.0.nope', label: 'experience.0.nope', from: '(empty)', to: 'z' },
    ]);
  });

  it('masks long values by their ends and length, and shows short ones as they are', () => {
    expect(mask(true)).toBe('yes');
    expect(mask(false)).toBe('no');
    expect(mask('')).toBe('(empty)');
    expect(mask(undefined)).toBe('(empty)');
    expect(mask('  a\n b ')).toBe('a b');
    expect(mask('x'.repeat(MASK_AFTER as number))).toBe('x'.repeat(40));
    const long = `${'a'.repeat(16)}${'m'.repeat(30)}${'z'.repeat(8)}`;
    expect(mask(long)).toBe(`${'a'.repeat(16)}…${'z'.repeat(8)} (54 characters)`);
  });
});
