/* eslint-disable @typescript-eslint/no-explicit-any -- JSON replies are asserted on loosely */
/**
 * First-run onboarding in the portal's API (SRI-122, R55): on an empty home the portal creates the first role, the
 * profile is saved in steps while it is unfinished, and the Apply route refuses until it is complete. Replies name
 * missing paths and sections, never a value.
 */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../../../src/config/index.ts';
import { ensureHome, type HomePaths } from '../../../src/home/layout.ts';
import { createLogger, memorySink } from '../../../src/log/index.ts';
import { JobRunner, startPortal, type Portal } from '../../../src/portal/index.ts';
import type { Spawner } from '../../../src/portal/jobs.ts';
import { createRole, fileSource, profilesRoot, roleSource } from '../../../src/profile/index.ts';
import { writeNewLayer } from '../../../src/profile/roles.ts';
import { syntheticProfile } from '../profile/fixture.ts';
import { call, fakeChild, signIn } from './helpers.ts';

let portal: Portal | undefined;
let home: HomePaths;
afterEach(async () => {
  await portal?.close();
  portal = undefined;
  await rm(home.root, { recursive: true, force: true });
});

const layer = (name: string) => path.join(profilesRoot(home.root), name, 'profile.json');
const json = async (file: string) => JSON.parse(await readFile(file, 'utf8')) as Record<string, any>;
const ALL = ['person', 'contact', 'workAuthorization', 'voluntary'];

async function open(role = 'default', profileFile?: string) {
  home = await ensureHome(await mkdtemp(path.join(tmpdir(), 'ja-portal-onboarding-')));
  const spawn = vi.fn<Spawner>(() => fakeChild().child);
  portal = await startPortal({
    home, profileSource: profileFile ? fileSource(profileFile) : roleSource(home.root, role), mode: 'dry-run',
    logger: createLogger({ sink: memorySink() }), runner: new JobRunner({ spawn }),
  });
  return { spawn, session: await signIn(portal.url) };
}

describe('the portal on an empty home', () => {
  it('starts, says a first role is needed, and refuses profile routes with a clear reason', async () => {
    const { session } = await open();
    expect((await call(session, 'GET', '/api/onboarding')).json()).toEqual({
      layered: true, needsRole: true, role: null, complete: false, missing: [], sections: [],
    });
    expect((await call(session, 'GET', '/api/roles')).json()).toEqual({ layered: true, roles: [], defaultRole: null });
    const profile = await call(session, 'GET', '/api/profile');
    expect(profile.status).toBe(409);
    expect(profile.json()['error']).toBe('No role profile yet: create your first role on the Profile page');
    const apply = await call(session, 'POST', '/api/apply', { url: 'https://boards.jobhost.test/acme/jobs/1' });
    expect(apply.status).toBe(409);
  });

  it('creates the first role as the default, then shows its profile as unfinished', async () => {
    const { session } = await open();
    const created = await call(session, 'POST', '/api/roles', { name: 'Software Engineer', makeDefault: false });
    expect(created.status).toBe(201);
    // The first role is the default whatever the box said: a run needs one.
    expect(created.json()).toMatchObject({
      role: { slug: 'software-engineer', title: 'Software Engineer', default: true }, defaultRole: 'software-engineer',
      roles: [{ slug: 'software-engineer', title: 'Software Engineer', default: true }],
    });
    expect((await loadConfig(home.root)).defaultRole).toBe('software-engineer');
    const onboarding = (await call(session, 'GET', '/api/onboarding')).json();
    expect(onboarding).toMatchObject({ needsRole: false, role: 'software-engineer', complete: false, sections: ALL });
    expect((onboarding['missing'] as any[]).map(({ path: where }) => where)).toEqual(ALL);
    expect((await call(session, 'GET', '/api/profile')).json()).toMatchObject({
      profile: { title: 'Software Engineer' }, role: 'software-engineer', complete: false, sections: ALL,
    });
    // Another role is not the default unless asked.
    expect((await call(session, 'POST', '/api/roles', { name: 'Lead' })).json()['role']).toMatchObject({ slug: 'lead', default: false });
    expect((await call(session, 'POST', '/api/roles', { name: 'Staff', makeDefault: true })).json()).toMatchObject({ defaultRole: 'staff' });
    expect((await call(session, 'GET', '/api/onboarding')).json()['role']).toBe('staff');
    expect((await call(session, 'GET', '/api/onboarding?role=lead')).json()['role']).toBe('lead');
  });

  it('refuses a role name that is empty, unusable or taken, without echoing it', async () => {
    const { session } = await open();
    for (const name of ['', '   ', 42, 'x'.repeat(101)]) {
      const reply = await call(session, 'POST', '/api/roles', { name });
      expect(reply.status).toBe(400);
      expect(reply.json()['error']).toBe('Give the role a name (up to 100 characters)');
    }
    expect((await call(session, 'POST', '/api/roles', { name: '!!!' })).json()['error']).toBe('Give the role a name with letters or digits (not "base")');
    await call(session, 'POST', '/api/roles', { name: 'Taken-SECRET' });
    const taken = await call(session, 'POST', '/api/roles', { name: 'Taken-SECRET' });
    expect(taken.json()['error']).toBe('A role with that name already exists');
    expect(taken.body.toString()).not.toContain('secret');
  });

  it('reports a store failure while creating a role as a server error, not a refusal', async () => {
    const { session } = await open();
    // A file where the role's directory would go.
    await mkdir(profilesRoot(home.root), { recursive: true });
    await writeFile(path.join(profilesRoot(home.root), 'lead'), 'not a directory');
    const reply = await call(session, 'POST', '/api/roles', { name: 'Lead' });
    expect(reply.status).toBe(500);
    expect(reply.json()).toEqual({ error: 'Internal error' });
  });

  it('falls back to the configured default role, or the first role, when the portal\'s own role does not exist', async () => {
    const { session } = await open('missing');
    await createRole(home.root, 'Zeta');
    await createRole(home.root, 'Alpha');
    expect((await call(session, 'GET', '/api/roles')).json()['defaultRole']).toBe('alpha');
    await call(session, 'POST', '/api/roles', { name: 'Default' });
    // `default` is config's default role (none is set), so it is the portal's now.
    expect((await call(session, 'GET', '/api/onboarding')).json()['role']).toBe('default');
  });
});

describe('an unfinished profile in the portal', () => {
  it('is saved in steps, reports what is still missing, and opens Apply once complete', async () => {
    const { session, spawn } = await open();
    await call(session, 'POST', '/api/roles', { name: 'Default' });
    const person = { title: 'Default', person: { firstName: 'Avery', lastName: 'Example' }, skills: ['Go'] };
    const saved = await call(session, 'PUT', '/api/profile', { profile: person });
    expect(saved.status).toBe(200);
    expect(saved.json()).toMatchObject({ complete: false, sections: ['contact', 'workAuthorization', 'voluntary'] });
    expect(await json(layer('base'))).toEqual({ person: person.person });

    // A wrong value is still refused, and nothing is written.
    const wrong = await call(session, 'PUT', '/api/profile', { profile: { ...person, contact: { email: 'not-an-email', phone: '1' } } });
    expect(wrong.status).toBe(400);
    // The wrong value is named first; what is still missing is listed with it, for the form to mark.
    expect(wrong.json()['issues']).toEqual([
      { path: 'contact.email', message: 'expected an email address', file: 'base/profile.json' },
      { path: 'workAuthorization', message: 'required', file: 'base/profile.json' },
      { path: 'voluntary', message: 'required', file: 'base/profile.json' },
    ]);
    expect(await json(layer('base'))).toEqual({ person: person.person });

    const blocked = await call(session, 'POST', '/api/apply', { url: 'https://boards.jobhost.test/acme/jobs/1' });
    expect(blocked.status).toBe(409);
    expect(blocked.json()).toMatchObject({
      error: expect.stringContaining('Finish your profile first: contact, workAuthorization, voluntary still missing.'),
      sections: ['contact', 'workAuthorization', 'voluntary'],
    });
    expect(spawn).not.toHaveBeenCalled();

    const done = await call(session, 'PUT', '/api/profile', { profile: { ...syntheticProfile(), title: 'Default' } });
    expect(done.json()).toMatchObject({ complete: true, missing: [], sections: [] });
    expect((await call(session, 'GET', '/api/onboarding')).json()).toMatchObject({ complete: true, needsRole: false });
    const started = await call(session, 'POST', '/api/apply', { url: 'https://boards.jobhost.test/acme/jobs/1' });
    expect(started.status).toBe(202);
    expect(spawn).toHaveBeenCalledOnce();
  });

  it('reports a stored profile with a wrong value as not complete, with its issues, so the editor can still open it', async () => {
    const { session } = await open();
    await call(session, 'POST', '/api/roles', { name: 'Default' });
    await writeNewLayer(path.dirname(layer('base')), { ...syntheticProfile(), contact: { email: 'broken-SECRET', phone: '1' } }, {});
    const reply = await call(session, 'GET', '/api/onboarding');
    expect(reply.json()).toMatchObject({ complete: false, issues: [{ path: 'contact.email', message: 'expected an email address' }] });
    expect(reply.body.toString()).not.toContain('SECRET');
    expect((await call(session, 'GET', '/api/profile')).status).toBe(200);
  });
});

describe('the portal with one profile file', () => {
  it('reports the file\'s profile complete, has no roles to create, and refuses Apply on an invalid one', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'ja-portal-onboarding-file-'));
    const file = path.join(dir, 'profile.json');
    await writeFile(file, JSON.stringify(syntheticProfile()), { mode: 0o600 });
    try {
      const { session } = await open('default', file);
      expect((await call(session, 'GET', '/api/onboarding')).json()).toEqual({
        layered: false, needsRole: false, role: null, complete: true, missing: [], sections: [],
      });
      expect((await call(session, 'POST', '/api/roles', { name: 'Lead' })).status).toBe(409);
      await writeFile(file, JSON.stringify({ person: { firstName: 'Avery', lastName: 'Example' } }), { mode: 0o600 });
      expect((await call(session, 'GET', '/api/onboarding')).json()).toMatchObject({ complete: false, issues: expect.any(Array) });
      const apply = await call(session, 'POST', '/api/apply', { url: 'https://boards.jobhost.test/acme/jobs/1' });
      expect(apply.status).toBe(400);
      expect(apply.json()['error']).toBe('Invalid profile');
      // A profile that cannot be read at all is a server error, with nothing of the path in it.
      await rm(file);
      const gone = await call(session, 'GET', '/api/onboarding');
      expect(gone.status).toBe(500);
      expect(gone.json()).toEqual({ error: 'Internal error' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
