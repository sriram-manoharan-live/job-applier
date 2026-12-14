/* eslint-disable @typescript-eslint/no-explicit-any -- profiles are asserted on loosely */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { acceptChanges, importLinkedIn } from '../../../src/importer/index.ts';
import { ensureHome, type HomePaths } from '../../../src/home/layout.ts';
import {
  fileSource, ProfileError, profileStore, profilesRoot, roleSource, splitForRole, splitProfile,
} from '../../../src/profile/index.ts';
import { writeNewLayer } from '../../../src/profile/roles.ts';
import { syntheticProfile } from './fixture.ts';

const FULL = path.join(fileURLToPath(new URL('../../fixtures/linkedin/', import.meta.url)), 'full');

let home: HomePaths;
beforeEach(async () => {
  home = await ensureHome(await mkdtemp(path.join(tmpdir(), 'ja-store-')));
});
afterEach(async () => {
  await rm(home.root, { recursive: true, force: true });
});

const layer = (name: string) => path.join(profilesRoot(home.root), name, 'profile.json');
const json = async (file: string) => JSON.parse(await readFile(file, 'utf8')) as Record<string, any>;

/** The synthetic profile as a base and one role, `lead`, with its own headline. */
async function seed(own: Record<string, unknown> = {}) {
  await writeNewLayer(path.join(profilesRoot(home.root), 'base'), splitProfile(syntheticProfile()).base, {});
  await writeNewLayer(path.join(profilesRoot(home.root), 'lead'), { title: 'Lead', headline: 'Leads teams', ...own }, {});
}

describe('splitForRole [R55]', () => {
  it('sends shared keys to the base and the rest to the role, and keeps what the role overrides its own', () => {
    const stored = { base: { contact: { email: 'a@example.com' } }, role: { title: 'Lead', contact: { email: 'lead@example.com' } } };
    const given = { contact: { email: 'new@example.com' }, title: 'Lead', skills: ['Go'], preferredName: 'Tay' };
    const { base, role } = splitForRole(stored, given);
    // The role overrides contact, so the edit stays the role's and the base keeps its own value.
    expect(base).toEqual({ contact: { email: 'a@example.com' }, preferredName: 'Tay' });
    expect(role).toEqual({ contact: { email: 'new@example.com' }, title: 'Lead', skills: ['Go'] });
  });

  it('leaves the base without a key it never had when the role overrides it', () => {
    const { base } = splitForRole({ base: {}, role: { contact: { email: 'x@example.com' } } }, { contact: { email: 'y@example.com' } });
    expect(base).toEqual({});
  });
});

describe('profileStore [R55]', () => {
  it('reads and writes one profile file, validated, with a backup', async () => {
    const file = path.join(home.root, 'profile.json');
    await writeFile(file, JSON.stringify(syntheticProfile()), { mode: 0o600 });
    const store = profileStore(fileSource(file));
    const stored = await store.read();
    expect(stored['skills']).toEqual(syntheticProfile()['skills']);
    await store.write({ ...stored, skills: ['Go'] });
    expect((await json(file))['skills']).toEqual(['Go']);
    expect((await json(`${file}.bak`))['skills']).toEqual(syntheticProfile()['skills']);
    await expect(store.write({ ...stored, contact: { email: 'not-an-email' } })).rejects.toBeInstanceOf(ProfileError);
  });

  it('reads a role as the base under the role, and splits a write back into the layers', async () => {
    await seed();
    const store = profileStore(roleSource(home.root, 'lead'));
    const whole = await store.read();
    expect(whole).toMatchObject({ title: 'Lead', headline: 'Leads teams', person: syntheticProfile()['person'] });
    await store.write({ ...whole, skills: ['Go'], preferredName: 'Tay' });
    expect(await json(layer('lead'))).toMatchObject({ skills: ['Go'], headline: 'Leads teams' });
    expect((await json(layer('lead')))['preferredName']).toBeUndefined();
    expect((await json(layer('base')))['preferredName']).toBe('Tay');
    await expect(store.write({ ...whole, contact: { email: 'not-an-email' } })).rejects.toBeInstanceOf(ProfileError);
  });

  it('takes a LinkedIn import into a role: skills to the role, the rest of the shared profile to the base', async () => {
    await seed();
    const store = profileStore(roleSource(home.root, 'lead'));
    const { proposal } = await importLinkedIn({ home, profile: store, source: FULL });
    const skills = proposal.changes.filter(({ section }) => section === 'skills');
    expect(skills.length).toBeGreaterThan(0);
    const result = await acceptChanges(home, store, new Set(skills.map(({ id }) => id)));
    expect(result.applied).toHaveLength(skills.length);
    expect((await json(layer('lead')))['skills']).toEqual(['TypeScript', 'Distributed Systems', 'Testing']);
    expect((await json(layer('base')))['skills']).toBeUndefined();
  });
});
