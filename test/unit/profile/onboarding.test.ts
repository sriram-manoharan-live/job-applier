/**
 * First-run onboarding (SRI-122, R55): a role profile is filled in steps. Until its required sections are there it is
 * incomplete: it can be read and written, but every run still refuses it, naming the missing paths and never a value.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  createRole, fileSource, finishProfileHint, inspectRole, inspectSource, isMissing, loadRole, missingSections, onlyMissing,
  ProfileError, profilesRoot, profileStore, REQUIRED_SECTIONS, roleSource, splitProfile, writeRoleFiles,
} from '../../../src/profile/index.ts';
import { syntheticProfile } from './fixture.ts';

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'ja-onboarding-'));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const layer = (name: string) => path.join(profilesRoot(home), name, 'profile.json');
const json = async (file: string) => JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;

describe('profile completeness', () => {
  it('takes the required sections from the schema', () => {
    expect(REQUIRED_SECTIONS).toEqual(['person', 'contact', 'workAuthorization', 'voluntary']);
  });

  it('counts only absent values inside a required section as missing', () => {
    expect(isMissing({ path: 'person', message: 'required' })).toBe(true);
    expect(isMissing({ path: 'workAuthorization.requiresSponsorship', message: 'required' })).toBe(true);
    expect(isMissing({ path: 'contact.email', message: 'expected an email address' })).toBe(false);
    // An experience row without a company is a mistake in a row, not an unfinished profile.
    expect(isMissing({ path: 'experience[0].company', message: 'required' })).toBe(false);
    expect(onlyMissing([])).toBe(false);
    expect(onlyMissing([{ path: 'person', message: 'required' }, { path: 'voluntary', message: 'required' }])).toBe(true);
    expect(onlyMissing([{ path: 'person', message: 'required' }, { path: 'contact.email', message: 'invalid format' }])).toBe(false);
  });

  it('lists the missing sections in the schema order and hints where to fill them, paths only', () => {
    const issues = [
      { path: 'voluntary', message: 'required' }, { path: 'person.lastName', message: 'required' },
      { path: 'person.firstName', message: 'required' }, { path: 'experience[1].title', message: 'required' },
    ];
    expect(missingSections(issues)).toEqual(['person', 'voluntary']);
    const hint = finishProfileHint(issues);
    expect(hint).toBe('Finish your profile first: voluntary, person.lastName, person.firstName still missing. '
      + 'Fill them on the Profile page of `apply portal` (import your resume or LinkedIn export there, or with `apply import`).');
  });
});

describe('an incomplete role profile', () => {
  it('reads a new empty role as incomplete, with the schema defaults for what is absent', async () => {
    await createRole(home, 'Software Engineer');
    const state = await inspectRole(home, 'software-engineer');
    expect(state.complete).toBe(false);
    if (state.complete) return;
    expect(missingSections(state.missing)).toEqual(['person', 'contact', 'workAuthorization', 'voluntary']);
    expect(state.missing.every(({ file }) => file === 'base/profile.json')).toBe(true);
    expect(state.partial).toMatchObject({ title: 'Software Engineer', experience: [], education: [], skills: [], answers: {} });
    expect(state.partial.resumePath).toBe(path.join(profilesRoot(home), 'base', 'resume.pdf'));
    // Every run still refuses it, naming the paths.
    await expect(loadRole(home, 'software-engineer')).rejects.toThrow(/base\/profile.json person: required/);
  });

  it('is complete once every section is there, and refuses wrong values and broken files as before', async () => {
    await createRole(home, 'Lead');
    const { base } = splitProfile(syntheticProfile());
    expect((await writeRoleFiles(home, 'lead', { base })).complete).toBe(true);
    expect((await inspectRole(home, 'lead')).complete).toBe(true);
    await writeFile(layer('base'), JSON.stringify({ person: { firstName: 'Taylor' }, contact: { email: 'not-an-email-SECRET', phone: '1' } }));
    const wrong = await inspectRole(home, 'lead').then(() => undefined, (error: unknown) => error as ProfileError);
    expect(wrong).toBeInstanceOf(ProfileError);
    expect(wrong!.message).toContain('contact.email: expected an email address');
    expect(wrong!.message).not.toContain('SECRET');
    await writeFile(layer('lead'), JSON.stringify({ headline: 'no title' }));
    await expect(inspectRole(home, 'lead')).rejects.toThrow(/lead\/profile.json title: required/);
  });

  it('stores a partial profile written in steps, but never a wrong value', async () => {
    await createRole(home, 'Lead');
    const store = profileStore(roleSource(home, 'lead'));
    await store.write({ ...(await store.read()), person: { firstName: 'Taylor', lastName: 'Example' }, skills: ['Go'] });
    expect(await json(layer('base'))).toEqual({ person: { firstName: 'Taylor', lastName: 'Example' } });
    expect(await json(layer('lead'))).toEqual({ title: 'Lead', skills: ['Go'] });
    const after = await writeRoleFiles(home, 'lead', { base: { ...(await json(layer('base'))), contact: { email: 'taylor@example.com' } } });
    expect(after.complete === false && after.missing.map(({ path: where }) => where)).toEqual(['contact.phone', 'workAuthorization', 'voluntary']);
    await expect(writeRoleFiles(home, 'lead', { base: { contact: { email: 'bad', phone: '1' } } })).rejects.toThrow(ProfileError);
    expect(await json(layer('base'))).toMatchObject({ contact: { email: 'taylor@example.com' } });
  });

  it('runs with the resume `apply import resume` read when neither layer has its own', async () => {
    await createRole(home, 'Lead');
    const { base } = splitProfile(syntheticProfile());
    await writeRoleFiles(home, 'lead', { base });
    const shared = path.join(profilesRoot(home), 'base', 'resume.pdf');
    expect((await loadRole(home, 'lead')).resumePath).toBe(shared);
    await writeFile(path.join(home, 'resume.pdf'), '%PDF home');
    expect((await loadRole(home, 'lead')).resumePath).toBe(path.join(home, 'resume.pdf'));
    // A layer's own resume always wins.
    await writeFile(shared, '%PDF base');
    expect((await loadRole(home, 'lead')).resumePath).toBe(shared);
  });

  it('reads one profile file as it always did: complete, or an error', async () => {
    const file = path.join(home, 'profile.json');
    await writeFile(file, JSON.stringify(syntheticProfile()));
    expect((await inspectSource(fileSource(file))).complete).toBe(true);
    await writeFile(file, JSON.stringify({ person: { firstName: 'Taylor', lastName: 'Example' } }));
    await expect(inspectSource(fileSource(file))).rejects.toThrow(ProfileError);
    expect((await inspectSource(roleSource(home, 'lead')).catch((error: Error) => error.message)))
      .toMatch(/No role profile "lead".*`apply portal`/);
  });
});
