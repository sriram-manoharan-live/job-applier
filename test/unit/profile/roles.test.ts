/* eslint-disable @typescript-eslint/no-explicit-any -- profiles are asserted on loosely */
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../../src/config/index.ts';
import {
  answerLayer, BASE_KEYS, deepMerge, DUMMY_PROFILE, fileSource, isDryRun, isRoleIndependent, isRoleSlug, loadFromSource,
  loadRole, mergeRole, ProfileError, profilesRoot, readRoleFiles, roleExists, roleSource, saveAnswer, slugify, sourceArgs,
  sourceRole, splitProfile, writeRoleFiles, type RoleFiles,
} from '../../../src/profile/index.ts';
import { layerBackup, writeNewLayer } from '../../../src/profile/roles.ts';
import { syntheticProfile } from './fixture.ts';

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'ja-roles-'));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const json = async (file: string) => JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
const layer = (name: string, file = 'profile.json') => path.join(profilesRoot(home), name, file);

/** The synthetic profile as a base, and a role with its own emphasis. */
async function seed(role = 'software-engineer-lead', own: Record<string, unknown> = {}) {
  const { base } = splitProfile(syntheticProfile());
  await writeNewLayer(path.join(profilesRoot(home), 'base'), base, { 'email address': 'taylor@example.com' });
  await writeNewLayer(path.join(profilesRoot(home), role), {
    title: 'Software Engineer Lead', headline: 'Leads platform teams', skills: ['Leadership', 'TypeScript'], ...own,
  }, { 'why this role': 'Lead teams' });
}

describe('role slugs [R55]', () => {
  it('turns a name into a slug and refuses base and unusable names', () => {
    expect(slugify('Software Engineer Lead')).toBe('software-engineer-lead');
    expect(slugify('  Ingénieur — Données! ')).toBe('ingenieur-donnees');
    expect(slugify('!!!')).toBe('');
    expect(slugify(`${'a'.repeat(47)} b`)).toBe('a'.repeat(47));
    expect(isRoleSlug('default')).toBe(true);
    expect(isRoleSlug('base')).toBe(false);
    expect(isRoleSlug('Upper')).toBe(false);
    expect(isRoleSlug('-dash')).toBe(false);
  });
});

describe('merging a role over the base [R55]', () => {
  it('deep-merges objects, lets arrays and scalars of the role replace the base', () => {
    expect(deepMerge(
      { contact: { email: 'a@example.com', phone: '1' }, skills: ['A', 'B'], gpa: '3' },
      { contact: { phone: '2' }, skills: ['C'], gpa: '4', title: 'T' },
    )).toEqual({ contact: { email: 'a@example.com', phone: '2' }, skills: ['C'], gpa: '4', title: 'T' });
  });

  it('loads the merged profile with answers looked up in the role first, then the base', async () => {
    await seed('lead', { contact: { phone: '+1 555-0199' } });
    await writeFile(layer('lead', 'answers.json'), JSON.stringify({ 'why this role': 'Lead teams', 'email address': 'role@example.com' }));
    const profile = await loadRole(home, 'lead');
    expect(profile.person.firstName).toBe('Taylor');
    expect(profile.contact).toEqual({ email: 'taylor@example.com', phone: '+1 555-0199' });
    expect(profile.skills).toEqual(['Leadership', 'TypeScript']);
    expect(profile['headline']).toBe('Leads platform teams');
    expect(profile.answers).toEqual({ 'email address': 'role@example.com', 'why this role': 'Lead teams' });
    expect(Object.isFrozen(profile)).toBe(true);
  });

  it('is dummy (so dry-run) when either layer is', async () => {
    await seed('lead', { dummy: false });
    expect(isDryRun(await loadRole(home, 'lead'))).toBe(false);
    const files = await readRoleFiles(home, 'lead');
    expect(isDryRun(await mergeRole(home, 'lead', { ...files, base: { ...files.base, dummy: true } }))).toBe(true);
    expect(isDryRun(await mergeRole(home, 'lead', { ...files, role: { ...files.role, dummy: true } }))).toBe(true);
  });

  it('resolves the résumé and cover letter from the layer that names them, else the role\'s own resume.pdf, else the base\'s', async () => {
    await seed('lead');
    expect((await loadRole(home, 'lead')).resumePath).toBe(layer('base', 'resume.pdf'));
    await writeFile(layer('lead', 'resume.pdf'), '%PDF lead');
    expect((await loadRole(home, 'lead')).resumePath).toBe(layer('lead', 'resume.pdf'));
    const files = await readRoleFiles(home, 'lead');
    const shared = await mergeRole(home, 'lead', { ...files, base: { ...files.base, resume: 'cv.pdf', coverLetter: 'letter.txt' } });
    expect(shared.resumePath).toBe(layer('base', 'cv.pdf'));
    expect(shared['coverLetter']).toBe(layer('base', 'letter.txt'));
    const own = await mergeRole(home, 'lead', { ...files, role: { ...files.role, resume: 'lead.pdf', coverLetter: 'lead.txt' } });
    expect(own.resumePath).toBe(layer('lead', 'lead.pdf'));
    expect(own['coverLetter']).toBe(layer('lead', 'lead.txt'));
  });
});

describe('role profile validation [R55]', () => {
  const failure = async (change: Partial<RoleFiles>) => {
    const files = await readRoleFiles(home, 'lead');
    return mergeRole(home, 'lead', { ...files, ...change }).then(() => undefined, (error: unknown) => error as ProfileError);
  };

  it('names the file and the path of each problem, never the value or the home directory', async () => {
    await seed('lead');
    const files = await readRoleFiles(home, 'lead');
    const base = await failure({ base: { ...files.base, contact: { email: 'not-an-email-Taylor', phone: '1' } } });
    expect(base).toBeInstanceOf(ProfileError);
    expect(base!.issues).toEqual([{ path: 'contact.email', message: 'expected an email address', file: 'base/profile.json' }]);
    expect(base!.message).toBe('Invalid profile lead:\n  base/profile.json contact.email: expected an email address');
    expect(base!.message).not.toContain(home);
    expect(base!.message).not.toContain('Taylor');
    const role = await failure({ role: { ...files.role, contact: { email: 'still-not-an-email', phone: '1' } } });
    expect(role!.issues[0]).toMatchObject({ path: 'contact.email', file: 'lead/profile.json' });
    const missing = await failure({ base: {} });
    expect(missing!.issues.map(({ file }) => file)).toEqual(expect.arrayContaining(['base/profile.json']));
    expect(missing!.issues.find(({ path: where }) => where === 'person')).toMatchObject({ message: 'required' });
  });

  it('requires a role title, keeps answers out of profile files, and checks answer values', async () => {
    await seed('lead');
    const files = await readRoleFiles(home, 'lead');
    const untitled = await failure({ role: { headline: 'x' } });
    expect(untitled!.issues).toEqual([{ path: 'title', message: 'required', file: 'lead/profile.json' }]);
    const blank = await failure({ role: { title: 42 } });
    expect(blank!.issues).toEqual([{ path: 'title', message: 'invalid value', file: 'lead/profile.json' }]);
    const answers = await failure({ base: { ...files.base, answers: {} }, roleAnswers: { q: 3 } as never });
    expect(answers!.issues).toEqual([
      { path: 'answers', message: 'answers belong in answers.json', file: 'base/profile.json' },
      { path: 'q', message: 'invalid value', file: 'lead/answers.json' },
    ]);
  });

  it('reports a missing role, an invalid name, and files that are not JSON objects', async () => {
    await seed('lead');
    await expect(loadRole(home, 'other')).rejects.toThrow('No role profile "other"');
    await expect(loadRole(home, 'Bad Name')).rejects.toThrow('A role name is lowercase letters, digits and dashes');
    await expect(mergeRole(home, 'base', {} as RoleFiles)).rejects.toThrow(ProfileError);
    expect(await roleExists(home, 'lead')).toBe(true);
    expect(await roleExists(home, 'base')).toBe(false);
    await writeFile(layer('base'), '{ nope');
    await expect(loadRole(home, 'lead')).rejects.toThrow('Invalid profile: base/profile.json is not valid JSON');
    await writeFile(layer('base'), '[]');
    await expect(loadRole(home, 'lead')).rejects.toThrow('base/profile.json is not a JSON object');
  });

  it('reads a role whose base does not exist yet as an empty base', async () => {
    await writeNewLayer(path.join(profilesRoot(home), 'solo'), { title: 'Solo' }, {});
    expect(await readRoleFiles(home, 'solo')).toEqual({ base: {}, role: { title: 'Solo' }, baseAnswers: {}, roleAnswers: {} });
  });

});

describe('writing role files [R55]', () => {
  it('validates the merged result first, then writes each changed file 0600 with a .bak of the previous one', async () => {
    await seed('lead');
    const before = await readFile(layer('base'), 'utf8');
    const files = await readRoleFiles(home, 'lead');
    await expect(writeRoleFiles(home, 'lead', { base: { ...files.base, contact: { email: 'bad', phone: '1' } } })).rejects.toThrow(ProfileError);
    expect(await readFile(layer('base'), 'utf8')).toBe(before);

    const merged = await writeRoleFiles(home, 'lead', { base: { ...files.base, pronouns: 'they/them' }, roleAnswers: { 'why this role': 'Teams' } });
    expect(merged.complete && merged.profile.pronouns).toBe('they/them');
    expect((await json(layer('base')))['pronouns']).toBe('they/them');
    expect(await readFile(layerBackup(layer('base')), 'utf8')).toBe(before);
    expect((await stat(layer('base'))).mode & 0o777).toBe(0o600);
    expect((await stat(layerBackup(layer('base')))).mode & 0o777).toBe(0o600);
    expect(await json(layer('lead', 'answers.json'))).toEqual({ 'why this role': 'Teams' });

    // Writing what is stored changes nothing, not even the backup.
    await writeFile(layerBackup(layer('base')), 'kept');
    await writeRoleFiles(home, 'lead', { base: (await readRoleFiles(home, 'lead')).base });
    expect(await readFile(layerBackup(layer('base')), 'utf8')).toBe('kept');
  });

  it('creates the base on its first save, in a 0700 directory', async () => {
    await writeNewLayer(path.join(profilesRoot(home), 'solo'), { title: 'Solo' }, {});
    const { base } = splitProfile(syntheticProfile());
    await writeRoleFiles(home, 'solo', { base });
    expect(await json(layer('base'))).toEqual(base);
    expect((await stat(path.join(profilesRoot(home), 'base'))).mode & 0o777).toBe(0o700);
  });

  it('splits a whole profile: shared keys to the base unless the role overrides them; answers to neither', () => {
    const profile: Record<string, any> = { ...syntheticProfile(), skills: ['A'], title: 'Lead', answers: { q: 'a' }, contact: { email: 'x@example.com', phone: '1' } };
    expect(splitProfile(profile)).toEqual({
      base: { person: profile.person, contact: profile.contact, workAuthorization: profile.workAuthorization, voluntary: profile.voluntary },
      role: { skills: ['A'], title: 'Lead' },
    });
    expect(splitProfile(profile, new Set(['contact'])).role).toEqual({ contact: profile.contact, skills: ['A'], title: 'Lead' });
    expect(BASE_KEYS.has('education')).toBe(true);
    expect(BASE_KEYS.has('experience')).toBe(false);
  });
});

describe('answers per role [R55]', () => {
  it('classifies questions about the person as role-independent', () => {
    for (const question of ['Email address', 'Phone number', 'LinkedIn profile', 'Are you authorized to work in the US?',
      'Will you require visa sponsorship?', 'Gender', 'Race / ethnicity', 'Are you Hispanic or Latino?', 'Veteran status',
      'Disability status', 'Pronouns', 'City', 'GPA']) {
      expect(isRoleIndependent(question), question).toBe(true);
    }
    for (const question of ['Why do you want this role?', 'Years of Kubernetes experience', 'Salary expectations', '', '!!!']) {
      expect(isRoleIndependent(question), question).toBe(false);
    }
  });

  it('keeps an answer where it is stored, else sends it to the base or the role by question', () => {
    expect(answerLayer('why us', { 'why us': 'a' }, { 'why us': 'b' })).toBe('role');
    expect(answerLayer('gender', {}, { gender: 'x' })).toBe('base');
    expect(answerLayer('veteran status', {}, {})).toBe('base');
    expect(answerLayer('years of go', {}, {})).toBe('role');
  });

  it('saves role answers to the role and person answers to the base, and finds both (role first)', async () => {
    await seed('lead');
    await seed('ic', { title: 'Individual Contributor' });
    const lead = roleSource(home, 'lead');
    await saveAnswer(lead, 'Why do you want this role?', 'To lead');
    await saveAnswer(lead, 'Veteran status', 'No');
    expect(await json(layer('lead', 'answers.json'))).toMatchObject({ 'why do you want this role': 'To lead' });
    expect(await json(layer('base', 'answers.json'))).toMatchObject({ 'veteran status': 'No' });
    // The other role shares the base answer but not the role one.
    const ic = await loadRole(home, 'ic');
    expect(ic.answers['veteran status']).toBe('No');
    expect(ic.answers['why do you want this role']).toBeUndefined();
    // An answer the role already holds is updated there, even for a question about the person.
    await writeRoleFiles(home, 'ic', { roleAnswers: { 'veteran status': 'Prefer not to say' } });
    await saveAnswer(roleSource(home, 'ic'), 'Veteran status', 'Decline');
    expect((await loadRole(home, 'ic')).answers['veteran status']).toBe('Decline');
    expect((await loadRole(home, 'lead')).answers['veteran status']).toBe('No');
    await expect(saveAnswer(lead, 'q', 3)).rejects.toThrow('invalid answer value');
    await expect(saveAnswer(lead, '!!', 'x')).rejects.toThrow('answer key is empty');
  });

  it('still saves into a single profile file given as a source', async () => {
    const file = path.join(home, 'profile.json');
    await writeFile(file, JSON.stringify(syntheticProfile()), { mode: 0o600 });
    await saveAnswer(fileSource(file), 'Why us?', 'Because');
    expect((await json(file))['answers']).toEqual({ 'why us': 'Because' });
  });
});

describe('profile sources [R55]', () => {
  it('loads from a file or a role and gives a child the same profile', async () => {
    await seed('lead');
    const file = path.join(home, 'profile.json');
    await writeFile(file, JSON.stringify(DUMMY_PROFILE), { mode: 0o600 });
    expect((await loadFromSource(fileSource(file))).dummy).toBe(true);
    expect((await loadFromSource(roleSource(home, 'lead')))['headline']).toBe('Leads platform teams');
    expect(sourceArgs(fileSource(file))).toEqual(['--profile', file]);
    expect(sourceArgs(roleSource(home, 'lead'))).toEqual(['--role', 'lead']);
    expect(sourceRole(fileSource(file))).toBeNull();
    expect(sourceRole(roleSource(home, 'lead'))).toBe('lead');
  });

  it('keeps the config default role key and refuses a bad one', async () => {
    await writeFile(path.join(home, 'config.json'), JSON.stringify({ defaultRole: 'Not A Slug' }));
    await expect(loadConfig(home)).rejects.toThrow('config.json is invalid at defaultRole');
  });
});
