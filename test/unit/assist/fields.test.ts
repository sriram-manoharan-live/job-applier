import { describe, expect, it } from 'vitest';
import { answerText, assistFields, yearsOfExperience } from '../../../src/assist/fields.ts';
import { parseProfile } from '../../../src/profile/load.ts';
import { syntheticProfile } from '../profile/fixture.ts';

const now = new Date('2026-12-14T12:00:00.000Z');
const profile = (overrides: Record<string, unknown> = {}) => parseProfile(syntheticProfile(overrides), '/home/taylor/.job-applier/profile.json');
const byId = (fields: ReturnType<typeof assistFields>) => Object.fromEntries(fields.map((field) => [field.id, field]));

describe('[R52] answer panel field map', () => {
  it('maps every profile field a board usually asks, in form order, with saved answers last', () => {
    const fields = assistFields(profile({
      preferredName: 'Tay',
      location: 'Remote, US',
      address: { line1: 'Example Building', line2: 'Apt 2', city: 'Springfield', state: 'IL', postalCode: '62701', country: 'US' },
      links: { linkedin: 'https://www.linkedin.com/in/example', github: 'https://github.com/example', website: 'https://example.test' },
      experience: [
        { title: 'Engineer', company: 'Past Co', start: '2016-01', end: '2019-01' },
        { title: 'Senior Engineer', company: 'Now Co', start: '2019-01', current: true },
      ],
      education: [{ school: 'Example University', degree: 'BS', field: 'Computer Science' }],
      answers: {
        'Desired salary': '$150,000',
        'Cover letter': 'Dear hiring team, …',
        'Why do you want to work here?': 'Because of the mission.',
        'Willing to relocate': false,
        'Notice period': '2 weeks',
        'Preferred stacks': ['TypeScript', 'Go'],
      },
    }), now);
    const map = byId(fields);
    expect(fields.map((field) => field.group)).toEqual([...fields.map((field) => field.group)].sort((a, b) =>
      ['contact', 'links', 'work', 'documents', 'answers'].indexOf(a) - ['contact', 'links', 'work', 'documents', 'answers'].indexOf(b)));
    expect(map['profile.fullName']!.value).toBe('Tay Example');
    expect(map['profile.email']).toEqual({ id: 'profile.email', group: 'contact', label: 'Email', value: 'taylor@example.com', source: 'profile' });
    expect(map['profile.location']!.value).toBe('Remote, US');
    expect(map['profile.address']!.value).toBe('Example Building, Apt 2');
    expect(map['profile.postalCode']!.value).toBe('62701');
    expect(map['profile.github']!.value).toBe('https://github.com/example');
    expect(map['profile.authorized']!.value).toBe('Yes');
    expect(map['profile.sponsorship']!.value).toBe('No');
    expect(map['profile.currentTitle']!.value).toBe('Senior Engineer');
    expect(map['profile.currentCompany']!.value).toBe('Now Co');
    expect(map['profile.education']!.value).toBe('BS, Computer Science, Example University');
    expect(map['answer.Desired salary']).toMatchObject({ group: 'work', label: 'Desired salary', value: '$150,000', source: 'answers' });
    expect(map['answer.Cover letter']).toMatchObject({ group: 'documents', label: 'Cover letter', multiline: true });
    expect(map['answer.Willing to relocate']).toMatchObject({ group: 'work', value: 'No' });
    expect(map['answer.Notice period']).toMatchObject({ group: 'work', label: 'Notice period / start date' });
    expect(map['computed.years']).toMatchObject({ value: '10', source: 'computed' });
    expect(map['profile.resume']).toMatchObject({ group: 'documents', value: '/home/taylor/.job-applier/resume.pdf' });
    expect(map['answer.Why do you want to work here?']).toMatchObject({ group: 'answers', value: 'Because of the mission.' });
    expect(map['answer.Preferred stacks']!.value).toBe('TypeScript, Go');
    // Each saved answer shows once.
    expect(fields.filter((field) => field.id === 'answer.Desired salary')).toHaveLength(1);
  });

  it('leaves out what is not saved: no salary, no cover letter, no links, no experience', () => {
    const fields = assistFields(profile(), now);
    const ids = fields.map((field) => field.id);
    expect(ids).toEqual([
      'profile.firstName', 'profile.lastName', 'profile.fullName', 'profile.email', 'profile.phone',
      'profile.authorized', 'profile.sponsorship', 'profile.resume',
    ]);
  });

  it('prefers a saved years-of-experience answer, and builds the location from the address', () => {
    const map = byId(assistFields(profile({
      address: { line1: 'Example Building', city: 'Springfield', state: 'IL', postalCode: '62701', country: 'US' },
      experience: [{ title: 'Engineer', company: 'Co', start: '2020' }],
      answers: { 'How many years of experience do you have?': '7', 'Long story': 'x'.repeat(121) },
      workAuthorization: { authorizedUS: false, requiresSponsorship: true },
    }), now));
    expect(map['answer.How many years of experience do you have?']).toMatchObject({ label: 'Years of experience', value: '7', group: 'work' });
    expect(map['computed.years']).toBeUndefined();
    expect(map['profile.location']!.value).toBe('Springfield, IL, US');
    expect(map['profile.address']!.value).toBe('Example Building');
    expect(map['profile.authorized']!.value).toBe('No');
    expect(map['profile.sponsorship']!.value).toBe('Yes');
    expect(map['answer.Long story']!.multiline).toBe(true);
    expect(map['profile.currentTitle']!.value).toBe('Engineer');
  });

  it('counts years of experience once over overlaps, from year or month dates, ignoring unusable ones', () => {
    expect(yearsOfExperience([], now)).toBeUndefined();
    expect(yearsOfExperience([{ title: 't', company: 'c', start: 'sometime', end: '2020' }], now)).toBeUndefined();
    expect(yearsOfExperience([{ title: 't', company: 'c', start: '2020-06', end: '2019-01' }], now)).toBeUndefined();
    expect(yearsOfExperience([
      { title: 't', company: 'c', start: '2010-01', end: '2014-01' },
      { title: 't', company: 'c', start: '2012-01', end: '2015-01' },
      { title: 't', company: 'c', start: '2020-01', end: 'Present' },
      { title: 't', company: 'c', start: '2021', end: null },
    ], now)).toBe(11);
  });

  it('writes saved answers as a form takes them', () => {
    expect(answerText(true)).toBe('Yes');
    expect(answerText(false)).toBe('No');
    expect(answerText(['a', 'b'])).toBe('a, b');
    expect(answerText('text')).toBe('text');
  });
});
