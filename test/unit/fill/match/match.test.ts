import { describe, expect, it } from 'vitest';
import {
  buildOptionClasses, buildSynonymIndex, defaultTables, getProfileValue,
  matchOption, matchQuestion, mergeOptionClasses, mergeSynonyms, optionDomainFor,
} from '../../../../src/fill/match/index.ts';
import optionClasses from '../../../../src/fill/match/data/option-classes.json' with { type: 'json' };
import synonyms from '../../../../src/fill/match/data/synonyms.json' with { type: 'json' };
import { parseProfile } from '../../../../src/profile/load.ts';
import { normalizeQuestionKey } from '../../../../src/profile/normalize.ts';
import { syntheticProfile } from '../../profile/fixture.ts';

const profileWith = (overrides: Record<string, unknown> = {}) =>
  parseProfile(syntheticProfile(overrides), '/tmp/profile.json');

const full = profileWith({
  preferredName: 'Tay',
  pronouns: 'they/them',
  phoneType: 'Mobile',
  address: { line1: 'Unit 7', line2: 'Floor 2', city: 'Springfield', state: 'NY', postalCode: '00000', country: 'US' },
  links: { linkedin: 'example.com/in', github: 'example.com/gh', website: 'example.org' },
  location: 'Springfield',
  gpa: '3.5',
});

const domainFor = (kind: string) => (kind === 'country' || kind === 'state' ? ({ domain: kind } as const) : {});

const labelCases = synonyms.flatMap(({ path, labels }) => labels.map((label) => ({ path, label })));
const pairCases = optionClasses.flatMap(({ kind, members }) =>
  members.flatMap((a) => members.filter((b) => b !== a).map((b) => ({ kind, a, b }))),
);

describe('synonym table', () => {
  it.each(labelCases)('$label -> $path', ({ path, label }) => {
    for (const variant of [label, `${label} *`, `  ${label.toUpperCase()}: `]) {
      expect(matchQuestion(variant, full)).toEqual({ kind: 'path', path });
    }
  });

  it('covers every entry, with no label claimed by two paths', () => {
    expect(new Set(labelCases.map((c) => c.path)).size).toBe(synonyms.length);
    for (const paths of defaultTables.synonyms.values()) expect(paths.size).toBe(1);
  });
});

describe('option classes', () => {
  it.each(pairCases)('$kind: $a matches $b', ({ kind, a, b }) => {
    expect(matchOption(a, ['Something else', b], domainFor(kind))).toEqual({ kind: 'option', option: b, index: 1 });
  });

  it('covers every class, and no member sits in two classes of one kind', () => {
    expect(defaultTables.optionClasses).toHaveLength(optionClasses.length);
    for (const { kind, members } of optionClasses) expect(members.length, kind).toBeGreaterThan(1);
    const keys = optionClasses.flatMap((c) => c.members.map((m) => `${c.kind}:${normalizeQuestionKey(m)}`));
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('matchOption', () => {
  it('folds a decline value to the decline option', () => {
    const options = ['Male', 'Female', "I don't wish to answer"];
    expect(matchOption('Decline to self-identify', options)).toEqual({ kind: 'option', option: options[2], index: 2 });
  });

  it('folds booleans', () => {
    expect(matchOption(true, ['Yes', 'No'])).toMatchObject({ index: 0 });
    expect(matchOption(false, ['Yes', 'No'])).toMatchObject({ index: 1 });
    expect(matchOption('Y', ['No', 'Yes'])).toMatchObject({ index: 1 });
  });

  it('prefers an exact option over a class member', () => {
    expect(matchOption('Male', ['Man', 'Male'])).toMatchObject({ index: 1 });
  });

  it.each([
    ['C++', 'C'], ['C#', 'C'], ['1.5 years', '15 years'], ['.5', '5'], ['<1 year', '1 year'], ['<5', '>5'], ['>=5 years', '>5 years'],
    ['\u22655', '>5'], ['-5', '5'], ['\uff0b1', '1'],
  ])('does not read %j as %j', (value, option) => {
    expect(matchOption(value, [option])).toEqual({ kind: 'none' });
    expect(matchOption(value, [option, value])).toMatchObject({ index: 1 });
  });

  it.each(['country', 'state'] as const)('keeps exact precedence for a shared code in the %s domain', (domain) => {
    const name = domain === 'country' ? 'Canada' : 'California';
    expect(matchOption('CA', ['CA', name], { domain })).toMatchObject({ index: 0 });
  });

  it('does not treat Great Britain as the United Kingdom', () => {
    expect(matchOption('UK', ['Great Britain'], { domain: 'country' })).toEqual({ kind: 'none' });
  });

  it('never reads a yes/no answer as a country or state', () => {
    expect(matchOption(false, ['Norway'], { domain: 'country' })).toEqual({ kind: 'none' });
    expect(matchOption(true, ['Yes'], { domain: 'state' })).toEqual({ kind: 'none' });
  });

  it('is ambiguous when a code that is also a word has both readings on offer', () => {
    expect(matchOption('NO', ['No', 'Norway'], { domain: 'country' })).toMatchObject({ kind: 'ambiguous' });
    expect(matchOption('NO', ['Yes', 'Norway'], { domain: 'country' })).toMatchObject({ index: 1 });
    expect(matchOption('NO', ['No'], { domain: 'country' })).toMatchObject({ index: 0 });
  });

  it('is ambiguous when two options are equally good', () => {
    const declines = ['Prefer not to say', "I don't wish to answer"];
    expect(matchOption('Decline to self-identify', declines)).toEqual({
      kind: 'ambiguous', candidates: [{ option: declines[0], index: 0 }, { option: declines[1], index: 1 }],
    });
    expect(matchOption('Male', ['Male', 'Male'])).toEqual({
      kind: 'ambiguous', candidates: [{ option: 'Male', index: 0 }, { option: 'Male', index: 1 }],
    });
  });

  it.each([
    ['Purple', ['Male', 'Female']],
    ['', ['', 'Yes']],
    ['Yes', []],
    ['Norway', ['Yes', 'No']],
    ['Indiana', ['In', 'Out']],
  ])('returns none for %j', (value, options) => {
    expect(matchOption(value, options)).toEqual({ kind: 'none' });
  });

  it('reads codes only as codes inside a domain', () => {
    expect(matchOption('NO', ['False', 'Norway'], { domain: 'country' })).toMatchObject({ option: 'Norway' });
    expect(matchOption('CA', ['Canada', 'California'], { domain: 'state' })).toMatchObject({ option: 'California' });
    expect(matchOption('Male', ['Man'], { domain: 'state' })).toEqual({ kind: 'none' });
  });

  it('uses merged option classes without changing the defaults', () => {
    const tables = mergeOptionClasses(defaultTables, [
      { kind: 'gender', members: ['Male', 'Cis man'] },
      { kind: 'country', members: ['Iceland', 'IS'] },
    ]);
    expect(matchOption('Man', ['Cis man'], { tables })).toMatchObject({ index: 0 });
    expect(matchOption('IS', ['Iceland'], { tables, domain: 'country' })).toMatchObject({ index: 0 });
    expect(matchOption('Man', ['Cis man'])).toEqual({ kind: 'none' });
  });

  it('rejects a class that joins two classes, and invalid data', () => {
    expect(() => mergeOptionClasses(defaultTables, [{ kind: 'boolean', members: ['Yes', 'No'] }])).toThrow(/join/);
    expect(() => buildOptionClasses([{ kind: 'nope', members: ['a'] }])).toThrow();
    expect(() => buildSynonymIndex([{ path: 'gpa', labels: ['?'] }])).toThrow();
  });

  it.each(['', 'links.linkedIn', 'gpa.value', 'address.nope', 'toString', 'answers', 'person', 'links', 'skills'])('rejects synonym path %j', (path) => {
    expect(() => mergeSynonyms(defaultTables, [{ path, labels: ['Some label'] }])).toThrow(/not a profile path/);
  });

  it('rejects a class that overlaps another kind active at the same time', () => {
    expect(() => mergeOptionClasses(defaultTables, [{ kind: 'decline', members: ['N/A', 'No'] }])).toThrow(
      /overlap boolean with decline/,
    );
    expect(() => mergeOptionClasses(defaultTables, [{ kind: 'gender', members: ['Man', 'Decline'] }])).toThrow(
      /overlap decline with gender/,
    );
    expect(() => mergeOptionClasses(defaultTables, [{ kind: 'country', members: ['Nowhere', 'Decline'] }])).toThrow(
      /overlap decline with country/,
    );
    const tables = mergeOptionClasses(defaultTables, [{ kind: 'country', members: ['Norway', 'NO', 'Nor'] }]);
    expect(matchOption(false, ['Yes', 'Norway'], { tables })).toEqual({ kind: 'none' });
  });

  it('names the domain a profile path needs', () => {
    expect(optionDomainFor('address.country')).toBe('country');
    expect(optionDomainFor('address.state')).toBe('state');
    expect(optionDomainFor('voluntary.gender')).toBeUndefined();
  });

  it.each(['Mobile number', 'Mobile phone number'])('only gives a mobile to %j', (label) => {
    expect(matchQuestion(label, profileWith({ phoneType: 'Landline' }))).toEqual({ kind: 'unknown' });
    expect(matchQuestion(label, profileWith({ phoneType: 'Cell' }))).toMatchObject({ path: 'contact.phone' });
    for (const phoneType of [undefined, '', 'Non-mobile']) {
      expect(matchQuestion(label, profileWith({ phoneType }))).toEqual({ kind: 'unknown' });
    }
    expect(matchQuestion('Phone number', profileWith({ phoneType: 'Home' }))).toMatchObject({ kind: 'path' });
  });

  it('lets a driver map an extra work-authorization field', () => {
    const path = 'workAuthorization.authorizedIndia';
    const tables = mergeSynonyms(defaultTables, [{ path, labels: ['Authorized in India?'] }]);
    const profile = profileWith({
      workAuthorization: { authorizedUS: true, requiresSponsorship: false, authorizedIndia: false },
    });
    expect(matchQuestion('Authorized in India?', profile, tables)).toEqual({ kind: 'path', path });
  });

  it('leaves a bare "Address" label to needs-input', () => {
    expect(matchQuestion('Address', full)).toEqual({ kind: 'unknown' });
  });
});

describe('matchQuestion answers fallback', () => {
  const label = 'How did you hear about us?';

  it('uses the answer stored under the normalized key', () => {
    const key = normalizeQuestionKey(label);
    const profile = profileWith({ answers: { [key]: 'A friend', howDidYouHearAboutUs: 'old' } });
    expect(matchQuestion(label, profile)).toEqual({ kind: 'answer', answerKey: key });
  });

  it.each(['howDidYouHearAboutUs', 'How did you hear about us?'])('finds the stored key %j', (stored) => {
    const profile = profileWith({ answers: { [stored]: 'A friend' } });
    expect(matchQuestion(label, profile)).toEqual({ kind: 'answer', answerKey: stored });
  });

  it('splits acronyms in camelCase keys', () => {
    const profile = profileWith({ answers: { isUSCitizen: false } });
    expect(matchQuestion('Is US citizen', profile)).toEqual({ kind: 'answer', answerKey: 'isUSCitizen' });
  });

  it('splits a trailing number from a camelCase key', () => {
    const profile = profileWith({ answers: { referenceName2: 'Pat' } });
    expect(matchQuestion('Reference name 2', profile)).toEqual({ kind: 'answer', answerKey: 'referenceName2' });
  });

  it('is ambiguous when two stored keys normalize alike', () => {
    const profile = profileWith({ answers: { howDidYouHearAboutUs: 'a', 'How did you hear about us': 'b' } });
    expect(matchQuestion(label, profile)).toEqual({
      kind: 'ambiguous', candidates: ['howDidYouHearAboutUs', 'How did you hear about us'],
    });
  });

  it.each(['Favourite colour', '', ' * ', 'constructor'])('returns unknown for %j', (unknown) => {
    expect(matchQuestion(unknown, full)).toEqual({ kind: 'unknown' });
  });

  it('treats blank and empty answers as missing', () => {
    const profile = profileWith({ answers: { 'favourite colour': ' ', 'favourite food': [] } });
    expect(matchQuestion('Favourite colour', profile)).toEqual({ kind: 'unknown' });
    expect(matchQuestion('Favourite food', profile)).toEqual({ kind: 'unknown' });
  });

  it('falls back to answers when a synonym path has no value', () => {
    expect(matchQuestion('GitHub', profileWith())).toEqual({ kind: 'unknown' });
    expect(matchQuestion('GitHub', profileWith({ links: { github: '' } }))).toEqual({ kind: 'unknown' });
    const answered = profileWith({ answers: { github: 'example.com/gh' } });
    expect(matchQuestion('GitHub', answered)).toEqual({ kind: 'answer', answerKey: 'github' });
  });

  it('is ambiguous when a label is claimed by two paths', () => {
    const tables = mergeSynonyms(defaultTables, [{ path: 'address.city', labels: ['Location'] }]);
    expect(matchQuestion('Location', full, tables)).toEqual({
      kind: 'ambiguous', candidates: ['location', 'address.city'],
    });
    expect(matchQuestion('Location', full)).toEqual({ kind: 'path', path: 'location' });
  });
});

describe('getProfileValue', () => {
  it('reads own properties only', () => {
    expect(getProfileValue(full, 'workAuthorization.requiresSponsorship')).toBe(false);
    expect(getProfileValue(full, 'person.constructor')).toBeUndefined();
    expect(getProfileValue(full, 'gpa.length.x')).toBeUndefined();
  });
});
