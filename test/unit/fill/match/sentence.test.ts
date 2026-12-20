import { describe, expect, it } from 'vitest';
import { getProfileValue, matchOption, matchQuestion } from '../../../../src/fill/match/index.ts';
import { canonicalQuestionKey } from '../../../../src/fill/match/canonical.ts';
import { intents, intentsFor } from '../../../../src/fill/match/intents.ts';
import { parseProfile } from '../../../../src/profile/load.ts';
import { normalizeQuestionKey } from '../../../../src/profile/normalize.ts';
import { syntheticProfile } from '../../profile/fixture.ts';

const profileWith = (overrides: Record<string, unknown> = {}) =>
  parseProfile(syntheticProfile(overrides), '/tmp/profile.json');

const full = profileWith({
  phoneType: 'Mobile',
  links: { linkedin: 'example.com/in', github: 'example.com/gh', website: 'example.org' },
  location: 'Springfield',
  workAuthorization: { authorizedUS: true, requiresSponsorship: false, authorizedUK: false, requiresSponsorshipUK: true },
  experience: [
    { title: 'Engineer', company: 'Old Co', start: '2018-01', end: '2020-01' },
    { title: 'Senior Engineer', company: 'Now Co', start: '2020-02', current: true },
  ],
  answers: {
    'years of experience': '7',
    'notice period': 'Two weeks',
    'earliest start date': '2027-01-04',
    'willing to relocate': false,
    'salary expectations': 'Open',
    'able to work on site': true,
  },
});

/** Real-world phrasings per field, as ATS forms show them. The first five are the Ashby run's (SRI-128). */
const phrasings: [string, string][] = [
  ['Please provide your phone number', 'contact.phone'],
  ['Please provide your LinkedIn profile', 'links.linkedin'],
  ['Are you legally authorized to work in the United States?', 'workAuthorization.authorizedUS'],
  ['Will you now or in the future require visa sponsorship to work in the United States?', 'workAuthorization.requiresSponsorship'],
  ['This role requires being in the office 3-4 days a week. Are you able to commute to this location?', 'answer:able to work on site'],

  ['What is your phone number?', 'contact.phone'],
  ["What's the best phone number to reach you at?", 'contact.phone'],
  ['Phone (optional)', 'contact.phone'],
  ['Your phone', 'contact.phone'],
  ['Cell phone', 'contact.phone'],
  ['Mobile', 'contact.phone'],
  ['Please enter your email address', 'contact.email'],
  ['What is your email?', 'contact.email'],
  ['Your e-mail (required)', 'contact.email'],
  ['LinkedIn Profile Link (optional)', 'links.linkedin'],
  ['Link to your LinkedIn', 'links.linkedin'],
  ['Could you share your LinkedIn URL?', 'links.linkedin'],
  ['GitHub username or URL', 'links.github'],
  ['Please share a link to your portfolio', 'links.website'],
  ['Personal website (if any)', 'links.website'],
  ['Where are you currently located?', 'location'],
  ['Current location (city, state)', 'location'],
  ['Where do you currently live?', 'location'],
  ['Are you legally authorized to work in the U.S.?', 'workAuthorization.authorizedUS'],
  ['Are you legally authorized to work in the US for any employer?', 'workAuthorization.authorizedUS'],
  ['Are you currently eligible to work in the USA?', 'workAuthorization.authorizedUS'],
  ['Do you have the legal right to work in the United States of America?', 'workAuthorization.authorizedUS'],
  ['Are you authorized to work lawfully?', 'workAuthorization.authorizedUS'],
  ['Are you legally authorized to work in the United Kingdom?', 'workAuthorization.authorizedUK'],
  ['Are you eligible to work in the UK?', 'workAuthorization.authorizedUK'],
  ['Do you now or will you in the future need sponsorship for an employment visa?', 'workAuthorization.requiresSponsorship'],
  ['Will you require H-1B visa sponsorship to work in the U.S.?', 'workAuthorization.requiresSponsorship'],
  ['Will you require sponsorship to work in the UK?', 'workAuthorization.requiresSponsorshipUK'],
  ['Current company', 'currentJob.company'],
  ['What is your current employer?', 'currentJob.company'],
  ['Current job title', 'currentJob.title'],
  ['Your present role', 'currentJob.title'],
  ['How many years of experience do you have?', 'answer:years of experience'],
  ['Years of professional experience', 'answer:years of experience'],
  ['What is your notice period?', 'answer:notice period'],
  ['When can you start?', 'answer:earliest start date'],
  ['Earliest possible start date', 'answer:earliest start date'],
  ['Are you open to relocation?', 'answer:willing to relocate'],
  ['Would you be willing to relocate for this role?', 'answer:willing to relocate'],
  ['What are your salary expectations?', 'answer:salary expectations'],
  ['Desired compensation (optional)', 'answer:salary expectations'],
  ['Are you willing to work onsite in our hybrid model?', 'answer:able to work on site'],
  ['Are you comfortable working in the office 3 days a week?', 'answer:able to work on site'],
];

const expected = (target: string) => target.startsWith('answer:')
  ? { kind: 'answer', answerKey: target.slice('answer:'.length) }
  : { kind: 'path', path: target };

describe('sentence-style labels (R11)', () => {
  it.each(phrasings)('%s -> %s', (label, target) => {
    expect(matchQuestion(label, full)).toEqual(expected(target));
  });

  it('reads the values the run fills for the five Ashby questions', () => {
    expect(getProfileValue(full, 'contact.phone')).toBe('+1 555-0142');
    expect(getProfileValue(full, 'currentJob.company')).toBe('Now Co');
    expect(getProfileValue(full, 'currentJob.title')).toBe('Senior Engineer');
  });

  it.each([
    // Mentions, not requests for the value.
    'Are you available for a phone interview?',
    'Do you consent to receive text messages on your mobile phone?',
    'Phone number of your reference',
    'Referral email',
    "Your friend's phone number",
    'Emergency contact phone',
    'Do you have a LinkedIn profile?',
    'How did you hear about us? (LinkedIn, Indeed, …)',
    'Why do you want to work at LinkedIn?',
    'Link to a GitHub project you are proud of',
    'Would you like to receive email updates about future roles?',
    'Which location are you applying for?',
    'Are you based in the United States?',
    'Are you legally authorized to work in the country where this job is located?',
    'Are you authorized to work in Canada or the United States?',
    'How many years of experience do you have with Python?',
    'Tell us about yourself',
    'Please',
    'Favourite colour',
    'Address',
  ])('leaves %j to the candidate', (label) => {
    expect(matchQuestion(label, full)).toEqual({ kind: 'unknown' });
  });

  it('is ambiguous when a label asks for two things', () => {
    expect(matchQuestion('Website, GitHub or LinkedIn profile', full)).toMatchObject({ kind: 'ambiguous' });
    expect(matchQuestion('Phone or email', full)).toEqual({ kind: 'ambiguous', candidates: ['email', 'phone'] });
  });

  it('only answers from what the profile holds', () => {
    const bare = profileWith();
    for (const label of [
      'Please provide your LinkedIn profile', 'Current company', 'Current job title', 'What is your notice period?',
      'Are you legally authorized to work in the United Kingdom?', 'Will you require sponsorship to work in the UK?',
    ]) expect(matchQuestion(label, bare)).toEqual({ kind: 'unknown' });
    // A job that ended is not a current one.
    const past = profileWith({ experience: [{ title: 'Engineer', company: 'Old Co', start: '2018-01', end: '2020-01' }] });
    expect(matchQuestion('Current company', past)).toEqual({ kind: 'unknown' });
    // A job with no end is the current one.
    const open = profileWith({ experience: [{ title: 'Engineer', company: 'Open Co', start: '2018-01' }] });
    expect(matchQuestion('Current company', open)).toEqual({ kind: 'path', path: 'currentJob.company' });
    // A profile that skipped the loader's defaults has no experience at all.
    expect(getProfileValue({ ...full, experience: undefined } as unknown as typeof full, 'currentJob.company')).toBeUndefined();
  });

  it('keeps the mobile rule for sentence-style phone labels', () => {
    const landline = profileWith({ phoneType: 'Landline' });
    expect(matchQuestion('Please provide your mobile number', landline)).toEqual({ kind: 'unknown' });
    expect(matchQuestion('Please provide your phone number', landline)).toEqual({ kind: 'path', path: 'contact.phone' });
  });

  it('finds a saved answer under the plain label for a sentence-style one, and the other way round', () => {
    const saved = profileWith({ answers: { 'how did you hear about us': 'A friend' } });
    expect(matchQuestion('Please tell us: how did you hear about us?', saved)).toEqual({ kind: 'answer', answerKey: 'how did you hear about us' });
    const sentence = profileWith({ answers: { [normalizeQuestionKey('Are you able to commute?')]: true } });
    expect(matchQuestion('Are you able to commute?', sentence)).toMatchObject({ kind: 'answer' });
    // A saved answer under the intent's second key is used too.
    const older = profileWith({ answers: { 'start date': '2027-02-01' } });
    expect(matchQuestion('When can you start?', older)).toEqual({ kind: 'answer', answerKey: 'start date' });
  });

  it('keeps exact labels first', () => {
    expect(matchQuestion('Phone number', full)).toEqual({ kind: 'path', path: 'contact.phone' });
    expect(matchQuestion('Email', full)).toEqual({ kind: 'path', path: 'contact.email' });
  });
});

describe('canonicalQuestionKey', () => {
  it.each([
    ['please provide your phone number', 'phone number'],
    ['what is your email address', 'email address'],
    ['whats your location', 'location'],
    ['could you please share with us your linkedin', 'linkedin'],
    ['linkedin profile optional', 'linkedin profile'],
    ['website if applicable', 'website'],
    ['are you authorized to work in the us', 'are you authorized to work in the united states'],
    ['can you work in usa', 'can you work in the united states'],
    ['tell us about yourself', 'about yourself'],
    ['please', 'please'],
  ])('%j -> %j', (key, canonical) => {
    expect(canonicalQuestionKey(key)).toBe(canonical);
  });
});

describe('intent table', () => {
  it('names every intent once', () => {
    expect(new Set(intents.map(({ name }) => name)).size).toBe(intents.length);
  });

  it('skips a label longer than an intent allows', () => {
    expect(intentsFor('phone number')).toHaveLength(1);
    expect(intentsFor('please tell us in a few words the phone number at which a recruiter may reach you')).toEqual([]);
  });
});

describe('sentence-style options', () => {
  const authorized = ['Yes, I am authorized to work in the U.S.', 'No, I am not authorized'];
  const sponsorship = ['No, I will not require sponsorship', 'Yes, I will require sponsorship now or later'];

  it('picks the option that opens with the answer', () => {
    expect(matchOption(true, authorized)).toMatchObject({ kind: 'option', index: 0 });
    expect(matchOption(false, authorized)).toMatchObject({ kind: 'option', index: 1 });
    expect(matchOption(false, sponsorship)).toMatchObject({ kind: 'option', index: 0 });
    expect(matchOption('Yes', sponsorship)).toMatchObject({ kind: 'option', index: 1 });
  });

  it('is ambiguous when two options open with it, and leaves other words alone', () => {
    expect(matchOption(true, ['Yes, a citizen', 'Yes, with a visa', 'No'])).toMatchObject({ kind: 'ambiguous' });
    expect(matchOption(false, ['Yes, I am', 'N/A'])).toEqual({ kind: 'none' });
    expect(matchOption(false, ['None of these', 'Yes'])).toEqual({ kind: 'none' });
    expect(matchOption('Maybe', ['Maybe later', 'Yes'])).toEqual({ kind: 'none' });
    expect(matchOption(true, ['Yes, I am'], { domain: 'country' })).toEqual({ kind: 'none' });
  });
});
