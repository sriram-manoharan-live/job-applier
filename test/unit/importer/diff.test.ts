import { describe, expect, it } from 'vitest';
import { applyChanges, changeSchema, proposeProfileDiff as proposeFromFacts, type Change, type ProfileFacts } from '../../../src/importer/diff.ts';
import { factsFromExport } from '../../../src/importer/linkedin.ts';
import { parseExport, readExport } from '../../../src/importer/linkedin.ts';
import { parseProfile } from '../../../src/profile/load.ts';
import { syntheticProfile } from '../profile/fixture.ts';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { LinkedInExport } from '../../../src/importer/linkedin.ts';

const FULL = path.join(fileURLToPath(new URL('../../fixtures/linkedin/', import.meta.url)), 'full');
const exported = async () => parseExport(await readExport(FULL));
const empty = (over: Partial<LinkedInExport> = {}): LinkedInExport => ({
  profile: { websites: [] }, positions: [], education: [], skills: [], emails: [], phones: [], applications: [], savedJobs: [],
  files: { found: [], missing: [] }, ...over,
});
const all = (changes: Change[]) => new Set(changes.map(({ id }) => id));
const profile = (over: Record<string, unknown> = {}) => syntheticProfile(over);

const proposeProfileDiff = (profile: Parameters<typeof proposeFromFacts>[0], exported: Parameters<typeof factsFromExport>[0]) => proposeFromFacts(profile, factsFromExport(exported));

describe('proposeProfileDiff', () => {
  it('proposes everything the export has that a bare profile lacks', async () => {
    const changes = proposeProfileDiff(profile(), await exported());
    expect(changes.map(({ section, op, path: at }) => `${section} ${op} ${at}`)).toEqual([
      'person change person.firstName', 'contact change contact.email', 'contact change contact.phone',
      'location change location', 'person change description', 'links change links.website', 'links change links.github',
      'experience add experience', 'experience add experience', 'education add education',
      'skills add skills', 'skills add skills', 'skills add skills',
    ]);
    const added = changes.filter(({ section, op }) => op === 'add' && section === 'experience').map(({ after }) => after);
    expect(added).toEqual([
      { title: 'Staff Engineer', company: 'Globex Example Corp', location: 'Testville, Nowhere', start: '2021-03', current: true, description: 'Leads the fictional platform team.' },
      { title: 'Software Engineer', company: 'Initech Example LLC', location: 'Testville', start: '2017-06', end: '2021-02', description: 'Wrote fictional services.' },
    ]);
    expect(new Set(changes.map(({ id }) => id)).size).toBe(changes.length);
    for (const change of changes) expect(changeSchema.parse(change)).toEqual(change);
  });

  it('is empty when the profile already says the same', async () => {
    const applied = applyChanges(profile(), proposeProfileDiff(profile(), await exported()), all(proposeProfileDiff(profile(), await exported())));
    expect(proposeProfileDiff(applied.profile, await exported())).toEqual([]);
    expect(proposeProfileDiff(profile(), empty())).toEqual([]);
  });

  it('proposes only the fields that differ on a matching experience, matched by company and title', () => {
    const stored = profile({
      experience: [
        { title: 'staff engineer', company: 'GLOBEX Example', start: '2020-01', current: true, location: 'Elsewhere', description: 'Old text' },
        { title: 'Software Engineer', company: 'Initech Example', start: '2017-06', end: '2021-01', current: true },
      ],
    });
    const found = proposeProfileDiff(stored, empty({
      positions: [
        { title: 'Staff Engineer', company: 'Globex Example Corp', location: 'Testville', start: '2021-03', description: 'New text' },
        { title: 'Software Engineer', company: 'Initech Example LLC', start: '2017-06', end: '2021-02' },
      ],
    }));
    expect(found.map(({ op, path: at, before, after }) => [op, at, before, after])).toEqual([
      ['change', 'experience.0.location', 'Elsewhere', 'Testville'],
      ['change', 'experience.0.start', '2020-01', '2021-03'],
      ['change', 'experience.0.description', 'Old text', 'New text'],
      ['change', 'experience.1.end', '2021-01', '2021-02'],
      ['change', 'experience.1.current', true, false],
    ]);
  });

  it('sets current on a position that is no longer marked so, and matches each profile entry once', () => {
    const stored = profile({ experience: [{ title: 'Dev', company: 'Acme', start: '2020-01', end: '2021-01', current: true }, { title: 'Dev', company: 'Acme', start: '2022-01' }] });
    const found = proposeProfileDiff(stored, empty({
      positions: [{ title: 'Dev', company: 'Acme', start: '2022-01' }, { title: 'Dev', company: 'Acme', start: '2020-01', end: '2021-01' }, { title: 'Dev', company: 'Acme', start: '2024-01' }],
    }));
    expect(found.map(({ op, path: at, after }) => [op, at, after])).toEqual([
      ['change', 'experience.1.current', true],
      ['change', 'experience.0.current', false],
      ['add', 'experience', { title: 'Dev', company: 'Acme', start: '2024-01', current: true }],
    ]);
  });

  it('matches education by school and degree, proposing changed or new fields', () => {
    const stored = profile({ education: [{ school: 'Example State University', degree: 'BS Computer Science', start: '2012' }, { school: 'Other College' }] });
    const found = proposeProfileDiff(stored, empty({
      education: [
        { school: 'example state university', degree: 'bs computer science', start: '2013', end: '2017', field: 'CS' },
        { school: 'Other College', degree: 'MA' },
        { school: 'Other College', degree: 'PhD', field: 'Math' },
        { school: 'Third School' },
      ],
    }));
    expect(found.map(({ op, path: at, after }) => [op, at, after])).toEqual([
      ['change', 'education.0.field', 'CS'],
      ['change', 'education.0.start', '2013'],
      ['change', 'education.0.end', '2017'],
      ['change', 'education.1.degree', 'MA'],
      ['add', 'education', { school: 'Other College', degree: 'PhD', field: 'Math' }],
      ['add', 'education', { school: 'Third School' }],
    ]);
  });

  it('compares skills, email, phone and links the way a person would', () => {
    const stored = profile({
      skills: ['typescript'], links: { website: 'https://AVERY.example.test/', github: 'https://github.com/old' },
      contact: { email: 'AVERY@mail.example.test', phone: '(212) 555-0142' },
    });
    const found = proposeProfileDiff(stored, empty({
      skills: ['TypeScript', 'Go', 'go'],
      emails: [{ address: 'avery@mail.example.test', primary: false }],
      phones: [{ number: '+1 212 555-0142', type: 'Home' }, { number: '+1 646 555-0100', type: 'Home' }],
      profile: { websites: ['https://avery.example.test', 'https://www.github.com/new', 'https://other.example.test'] },
    }));
    expect(found.map(({ path: at, label }) => [at, label])).toEqual([
      ['links.github', 'GitHub: https://github.com/old → https://www.github.com/new'],
      ['skills', 'Add skill: Go'],
    ]);
  });

  it('prefers the primary email and the mobile phone, and clips long values in labels', () => {
    const long = 'x'.repeat(100);
    const found = proposeProfileDiff(profile({ description: long }), empty({
      emails: [{ address: 'a@mail.example.test', primary: false }, { address: 'b@mail.example.test', primary: true }],
      phones: [{ number: '+1 212 555-0101', type: 'Home' }, { number: '+1 212 555-0102', type: 'Mobile' }],
      profile: { summary: `${long}y`, websites: [] },
    }));
    expect(found.map(({ path: at, after }) => [at, after])).toEqual([
      ['contact.email', 'b@mail.example.test'], ['contact.phone', '+1 212 555-0102'], ['description', `${long}y`],
    ]);
    expect(found[2]!.label).toBe(`Summary: ${'x'.repeat(59)}… → ${'x'.repeat(59)}…`);
  });

  it('copes with a profile that has no lists and odd values', () => {
    const found = proposeProfileDiff({ experience: 'nope', education: [null], skills: [5] }, empty({
      skills: ['Go'], education: [{ school: 'S' }],
    }));
    expect(found.map(({ path: at }) => at)).toEqual(['education', 'skills']);
  });
});

describe('applyChanges', () => {
  it('applies only the accepted changes, and the result is a valid profile', async () => {
    const changes = proposeProfileDiff(profile(), await exported());
    const accepted = new Set(changes.filter(({ section }) => section === 'experience' || section === 'skills').map(({ id }) => id));
    const stored = profile();
    const result = applyChanges(stored, changes, accepted);
    expect(result.applied.sort()).toEqual([...accepted].sort());
    expect(result.stale).toEqual([]);
    expect((result.profile['experience'] as unknown[]).length).toBe(2);
    expect(result.profile['skills']).toEqual(['TypeScript', 'Distributed Systems', 'Testing']);
    expect(result.profile['person']).toEqual({ firstName: 'Taylor', lastName: 'Example' });
    expect(result.profile['links']).toBeUndefined();
    expect(stored['experience']).toBeUndefined();
    expect(() => parseProfile(result.profile, 'profile.json')).not.toThrow();
  });

  it('creates the links object and applies scalar and indexed changes', async () => {
    const stored = profile({ experience: [{ title: 'Dev', company: 'Acme', start: '2020-01' }] });
    const changes = proposeProfileDiff(stored, empty({
      profile: { websites: ['https://avery.example.test'], firstName: 'Avery' }, positions: [{ title: 'Dev', company: 'Acme', start: '2020-01', end: '2021-01' }],
    }));
    const result = applyChanges(stored, changes, all(changes));
    expect(result.profile['links']).toEqual({ website: 'https://avery.example.test' });
    expect(result.profile['person']).toEqual({ firstName: 'Avery', lastName: 'Example' });
    expect((result.profile['experience'] as Record<string, unknown>[])[0]).toMatchObject({ end: '2021-01' });
  });

  it('skips as stale a change whose starting point moved, or whose target is gone, or that is already there', async () => {
    const stored = profile({ experience: [{ title: 'Dev', company: 'Acme', start: '2020-01' }], education: [{ school: 'Test College' }], skills: ['Go'] });
    const changes = proposeProfileDiff(stored, empty({
      profile: { firstName: 'Avery', websites: [] }, skills: ['Rust'], positions: [{ title: 'Dev', company: 'Acme', start: '2021-01' }, { title: 'Ops', company: 'Acme', start: '2019-01' }],
      education: [{ school: 'New College' }, { school: 'Test College', field: 'Art' }],
    }));
    const edited = profile({
      person: { firstName: 'Changed', lastName: 'Example' }, experience: [{ title: 'Ops', company: 'ACME', start: '2019-01', current: false }],
      education: [{ school: 'new college', field: 'Other' }], skills: ['rust'],
    });
    const result = applyChanges(edited, changes, all(changes));
    expect(result.applied).toEqual([]);
    expect(result.stale).toHaveLength(changes.length);
    // A path that leads nowhere is stale too.
    const lost = applyChanges({ ...profile(), person: 5 }, changes.filter(({ path: at }) => at === 'person.firstName'), all(changes));
    expect(lost.stale).toHaveLength(1);
  });

  it('fills a first-run profile with no person or contact yet, and never work authorization or voluntary answers', () => {
    const facts: ProfileFacts = { firstName: { value: 'Avery' }, lastName: { value: 'Example' }, email: { value: 'avery@example.test' }, phone: { value: '212-555-0188' }, links: {}, positions: [], education: [], skills: [] };
    const changes = proposeFromFacts({ title: 'Lead' }, facts);
    const result = applyChanges({ title: 'Lead' }, changes, all(changes));
    expect(result.stale).toEqual([]);
    expect(result.profile).toEqual({
      title: 'Lead', person: { firstName: 'Avery', lastName: 'Example' }, contact: { email: 'avery@example.test', phone: '212-555-0188' },
    });
    expect(changes.map(({ path: at }) => at.split('.')[0])).not.toEqual(expect.arrayContaining(['workAuthorization']));
    expect(changes.map(({ path: at }) => at.split('.')[0])).not.toEqual(expect.arrayContaining(['voluntary']));
  });

  it('adds to a list a profile lacks, and recognizes an experience already added by hand', () => {
    const changes = proposeProfileDiff({}, empty({ skills: ['Go'], positions: [{ title: 'Dev', company: 'Acme', start: '2020-01' }] }));
    const result = applyChanges({}, changes, all(changes));
    expect(result.profile).toEqual({ skills: ['Go'], experience: [{ title: 'Dev', company: 'Acme', start: '2020-01', current: true }] });
    const again = applyChanges(result.profile, changes, all(changes));
    expect(again.stale).toHaveLength(2);
  });
});

describe('[R45] resume facts', () => {
  const facts = (over: Partial<ProfileFacts> = {}): ProfileFacts => ({ links: {}, positions: [], education: [], skills: [], ...over });

  it('proposes changes from facts, carrying the source quote of each (not part of the id)', () => {
    const found = proposeFromFacts(profile(), facts({
      firstName: { value: 'Avery', quote: 'Avery Example' }, email: { value: 'avery@example.test', quote: 'avery@example.test' },
      links: { linkedin: { value: 'linkedin.com/in/avery', quote: 'linkedin.com/in/avery' } },
      positions: [{ title: 'Dev', company: 'Acme Example', start: '2020-01', quote: 'Dev, Acme Example - Jan 2020' }],
      education: [{ school: 'Example College', quote: 'Example College' }],
      skills: [{ value: 'Go', quote: 'Go' }],
    }));
    expect(found.map(({ path: at, quote }) => [at, quote])).toEqual([
      ['person.firstName', 'Avery Example'], ['contact.email', 'avery@example.test'], ['links.linkedin', 'linkedin.com/in/avery'],
      ['experience', 'Dev, Acme Example - Jan 2020'], ['education', 'Example College'], ['skills', 'Go'],
    ]);
    const plain = proposeFromFacts(profile(), facts({ skills: [{ value: 'Go' }] }));
    expect(plain[0]!.id).toBe(found.at(-1)!.id);
    expect(plain[0]).not.toHaveProperty('quote');
    for (const change of found) expect(changeSchema.parse(change)).toEqual(change);
  });

  it('carries the quote onto field changes of a matching experience and school', () => {
    const stored = profile({
      experience: [{ title: 'Dev', company: 'Acme Example', start: '2019-01', current: false, end: '2020-01' }],
      education: [{ school: 'Example College', degree: 'BA' }],
    });
    const found = proposeFromFacts(stored, facts({
      positions: [{ title: 'Dev', company: 'Acme Example', start: '2020-02', quote: 'Dev at Acme Example' }],
      education: [{ school: 'Example College', degree: 'BA', field: 'Math', quote: 'BA Math, Example College' }],
    }));
    expect(found.map(({ path: at, quote }) => [at, quote])).toEqual([
      ['experience.0.start', 'Dev at Acme Example'],
      ['experience.0.current', 'Dev at Acme Example'], ['education.0.field', 'BA Math, Example College'],
    ]);
  });

  it('never applies a change under voluntary, workAuthorization, answers, dummy or resume, even when asked', () => {
    const forged: Change[] = ['voluntary.gender', 'voluntary.race', 'workAuthorization.authorizedUS', 'answers', 'dummy', 'resume'].map((at, index) => ({
      id: `${String(index).repeat(12)}`, section: 'person', op: 'change', path: at, label: 'forged', before: undefined, after: 'x',
    }));
    const stored = profile();
    const result = applyChanges(stored, forged, all(forged));
    expect(result.applied).toEqual([]);
    expect(result.stale).toHaveLength(forged.length);
    expect(result.profile).toEqual(stored);
  });

  it('applies nothing that was not accepted', async () => {
    const found = proposeFromFacts(profile(), facts({ skills: [{ value: 'Go' }, { value: 'Rust' }] }));
    const result = applyChanges(profile(), found, new Set([found[0]!.id]));
    expect(result.profile['skills']).toContain('Go');
    expect(result.profile['skills']).not.toContain('Rust');
    expect(applyChanges(profile(), found, new Set()).applied).toEqual([]);
  });
});
