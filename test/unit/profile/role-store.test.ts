import { access, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../../src/config/index.ts';
import {
  copyRole, createRole, defaultRole, deleteRole, DUMMY_PROFILE, isDryRun, legacyProfilePath, listRoles, loadRole,
  migrateLegacyProfile, migratedPath, profilesRoot, renameRole, setDefaultRole,
} from '../../../src/profile/index.ts';
import { syntheticProfile } from './fixture.ts';

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'ja-role-store-'));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const json = async (file: string) => JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
const layer = (name: string, file = 'profile.json') => path.join(profilesRoot(home), name, file);
const exists = (file: string) => access(file).then(() => true, () => false);
const mode = async (file: string) => (await stat(file)).mode & 0o777;

describe('managing role profiles [R55]', () => {
  it('creates, copies, renames, defaults and deletes roles, listing slugs and titles only', async () => {
    expect(await listRoles(home)).toEqual([]);
    expect(await defaultRole(home)).toBe('default');
    expect(await createRole(home, 'Software Engineer Lead')).toEqual({ slug: 'software-engineer-lead', title: 'Software Engineer Lead', default: false });
    expect(await json(layer('software-engineer-lead'))).toEqual({ title: 'Software Engineer Lead' });
    expect(await json(layer('software-engineer-lead', 'answers.json'))).toEqual({});
    expect(await mode(path.join(profilesRoot(home), 'software-engineer-lead'))).toBe(0o700);
    expect(await mode(layer('software-engineer-lead'))).toBe(0o600);

    await writeFile(layer('software-engineer-lead', 'answers.json'), JSON.stringify({ 'why lead': 'Teams' }));
    const copy = await copyRole(home, 'software-engineer-lead', 'Staff Engineer');
    expect(copy).toEqual({ slug: 'staff-engineer', title: 'Staff Engineer', default: false });
    expect(await json(layer('staff-engineer', 'answers.json'))).toEqual({ 'why lead': 'Teams' });
    expect((await json(layer('staff-engineer')))['title']).toBe('Staff Engineer');

    await setDefaultRole(home, 'staff-engineer');
    expect((await loadConfig(home)).defaultRole).toBe('staff-engineer');
    expect(await listRoles(home)).toEqual([
      { slug: 'software-engineer-lead', title: 'Software Engineer Lead', default: false },
      { slug: 'staff-engineer', title: 'Staff Engineer', default: true },
    ]);

    // Renaming the default keeps it the default.
    expect(await renameRole(home, 'staff-engineer', 'Principal Engineer')).toEqual({ slug: 'principal-engineer', title: 'Principal Engineer', default: true });
    expect(await defaultRole(home)).toBe('principal-engineer');
    expect(await renameRole(home, 'software-engineer-lead', 'Eng Lead')).toMatchObject({ slug: 'eng-lead', default: false });
    expect(await defaultRole(home)).toBe('principal-engineer');

    await expect(deleteRole(home, 'principal-engineer')).rejects.toThrow('The default role cannot be deleted');
    await deleteRole(home, 'eng-lead');
    expect(await exists(path.join(profilesRoot(home), 'eng-lead'))).toBe(false);
    await expect(createRole(home, 'Other')).resolves.toMatchObject({ slug: 'other' });
    await setDefaultRole(home, 'other');
    await deleteRole(home, 'principal-engineer');
    await expect(deleteRole(home, 'other')).rejects.toThrow('The default role cannot be deleted');
  });

  it('refuses bad names, taken names, unknown roles and deleting the last role', async () => {
    await createRole(home, 'Lead');
    await expect(createRole(home, 'lead')).rejects.toThrow('A role "lead" already exists');
    await expect(createRole(home, '!!!')).rejects.toThrow('Give the role a name');
    await expect(createRole(home, 'Base')).rejects.toThrow('Give the role a name');
    await expect(copyRole(home, 'nope', 'x')).rejects.toThrow('No role "nope"');
    await expect(renameRole(home, 'Bad Name', 'x')).rejects.toThrow('No role "?"');
    await expect(setDefaultRole(home, 'nope')).rejects.toThrow('No role "nope"');
    await setDefaultRole(home, 'lead');
    await writeFile(path.join(home, 'config.json'), JSON.stringify({ defaultRole: 'ghost' }));
    await expect(deleteRole(home, 'lead')).rejects.toThrow('The last role cannot be deleted');
  });

  it('lists a role with an unreadable or untitled profile by its slug, and skips what is not a role', async () => {
    await createRole(home, 'Lead');
    await writeFile(layer('lead'), '{ broken');
    await mkdir(path.join(profilesRoot(home), 'base'));
    await mkdir(path.join(profilesRoot(home), 'empty'));
    await writeFile(path.join(profilesRoot(home), 'notes.txt'), 'x');
    await mkdir(path.join(profilesRoot(home), 'untitled'));
    await writeFile(layer('untitled'), JSON.stringify({ title: ' ' }));
    expect(await listRoles(home)).toEqual([
      { slug: 'lead', title: 'lead', default: false },
      { slug: 'untitled', title: 'untitled', default: false },
    ]);
  });
});

describe('migrating a single profile [R55]', () => {
  it('splits it into base and the default role, answers by question, and keeps the old file aside', async () => {
    const legacy = syntheticProfile({
      skills: ['Go'], experience: [{ title: 'Engineer', company: 'Example Co', start: '2020' }], description: 'Builds things',
      answers: { 'why this company': 'Mission', 'veteran status': 'No' },
    });
    await writeFile(legacyProfilePath(home), JSON.stringify(legacy), { mode: 0o600 });
    await writeFile(path.join(home, 'resume.pdf'), '%PDF', { mode: 0o600 });
    expect(await migrateLegacyProfile(home)).toEqual({ status: 'migrated' });
    expect(await exists(legacyProfilePath(home))).toBe(false);
    expect(await json(migratedPath(home))).toEqual(legacy);
    expect(await json(layer('base'))).toEqual({
      person: legacy['person'], contact: legacy['contact'], workAuthorization: legacy['workAuthorization'],
      voluntary: legacy['voluntary'], resume: path.join(home, 'resume.pdf'),
    });
    expect(await json(layer('default'))).toEqual({
      title: 'Default', skills: ['Go'], experience: legacy['experience'], description: 'Builds things',
    });
    expect(await json(layer('base', 'answers.json'))).toEqual({ 'veteran status': 'No' });
    expect(await json(layer('default', 'answers.json'))).toEqual({ 'why this company': 'Mission' });
    expect((await loadConfig(home)).defaultRole).toBe('default');
    expect(await mode(profilesRoot(home))).toBe(0o700);
    expect(await mode(layer('default'))).toBe(0o600);
    // The run uses the same profile and résumé as before.
    const profile = await loadRole(home, 'default');
    expect(profile.resumePath).toBe(path.join(home, 'resume.pdf'));
    expect(profile.answers).toEqual(legacy['answers']);
    expect(profile.skills).toEqual(['Go']);
    expect(await readdir(home)).not.toContainEqual(expect.stringMatching(/^\.profiles-/));
    // Once is enough.
    expect(await migrateLegacyProfile(home)).toEqual({ status: 'none' });
  });

  it('keeps a relative résumé pointing at the same file, and an existing default role setting', async () => {
    await writeFile(legacyProfilePath(home), JSON.stringify(syntheticProfile({ resume: 'docs/cv.pdf' })), { mode: 0o600 });
    await writeFile(path.join(home, 'config.json'), JSON.stringify({ defaultRole: 'lead' }));
    expect(await migrateLegacyProfile(home)).toEqual({ status: 'migrated' });
    expect((await json(layer('base')))['resume']).toBe(path.join(home, 'docs', 'cv.pdf'));
    expect((await loadConfig(home)).defaultRole).toBe('lead');
  });

  it('turns the dummy profile into a dummy base and role, so every run with it stays dry-run', async () => {
    await writeFile(legacyProfilePath(home), JSON.stringify(DUMMY_PROFILE), { mode: 0o600 });
    expect(await migrateLegacyProfile(home)).toEqual({ status: 'migrated' });
    expect((await json(layer('base')))['dummy']).toBe(true);
    expect((await json(layer('default')))['dummy']).toBe(true);
    expect(isDryRun(await loadRole(home, 'default'))).toBe(true);
  });

  it('leaves an invalid profile, or none, untouched', async () => {
    expect(await migrateLegacyProfile(home)).toEqual({ status: 'none' });
    await writeFile(legacyProfilePath(home), JSON.stringify({ person: {} }), { mode: 0o600 });
    expect(await migrateLegacyProfile(home)).toEqual({ status: 'invalid', legacy: legacyProfilePath(home) });
    await writeFile(legacyProfilePath(home), '{ not json');
    expect(await migrateLegacyProfile(home)).toEqual({ status: 'invalid', legacy: legacyProfilePath(home) });
    expect(await exists(profilesRoot(home))).toBe(false);
    expect(await readFile(legacyProfilePath(home), 'utf8')).toBe('{ not json');
  });

  it('writes nothing in place when moving the new layout fails, and never loses the old file after it', async () => {
    await writeFile(legacyProfilePath(home), JSON.stringify(syntheticProfile()), { mode: 0o600 });
    await expect(migrateLegacyProfile(home, { rename: async () => { throw new Error('disk full'); } })).rejects.toThrow('disk full');
    expect(await exists(profilesRoot(home))).toBe(false);
    expect(await readdir(home)).toEqual(['profile.json']);

    // A crash after the layout is in place: the old file stays, and the roles are used from then on.
    await expect(migrateLegacyProfile(home, { afterLayout: async () => { throw new Error('crash'); } })).rejects.toThrow('crash');
    expect(await exists(legacyProfilePath(home))).toBe(true);
    expect(await migrateLegacyProfile(home)).toEqual({ status: 'none' });
    expect((await loadRole(home, 'default')).person.firstName).toBe('Taylor');
  });
});
