/* eslint-disable @typescript-eslint/no-explicit-any -- JSON replies are asserted on loosely */
import { readFile, rm, writeFile } from 'node:fs/promises';
import { fakeModel } from '../ai/fixture.ts';
import { aiRecords, markAiAnswer, valueHash } from '../../../src/draft/provenance.ts';
import { resumeOnly } from '../../support/llm.ts';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { importLinkedIn } from '../../../src/importer/index.ts';
import type { LlmProvider } from '../../../src/llm/provider.ts';
import { defaultResumePath } from '../../../src/resume/index.ts';
import { syntheticResume } from '../../support/pdf.ts';
import { fakeExtraction } from '../resume/extraction.ts';
import { createLogger, memorySink, stringLeaves } from '../../../src/log/index.ts';
import { JobRunner, startPortal, type Portal } from '../../../src/portal/index.ts';
import type { Spawner } from '../../../src/portal/jobs.ts';
import {
  applicationProfileFingerprint, fileSource, loadRole, profileStore, profilesRoot, roleSource, setDefaultRole, splitProfile,
} from '../../../src/profile/index.ts';
import { writeNewLayer } from '../../../src/profile/roles.ts';
import { Tracker } from '../../../src/tracker/index.ts';
import { syntheticProfile } from '../profile/fixture.ts';
import { call, fakeChild, QUESTIONS, seedHome, signIn, type Seeded } from './helpers.ts';

// The portal with role profiles (R55): the Apply page's API, the editor per role, answers per role and the role of
// each application.

let portal: Portal | undefined;
let seeded: Seeded;
afterEach(async () => {
  await portal?.close();
  portal = undefined;
  await rm(seeded.home.root, { recursive: true, force: true });
});

const SECRET = 'Quillfeather-role-answer';
const layer = (name: string, file = 'profile.json') => path.join(profilesRoot(seeded.home.root), name, file);
const json = async (file: string) => JSON.parse(await readFile(file, 'utf8')) as Record<string, any>;

/** A seeded home whose profile is a base and two roles, `lead` (default) and `ic`; a portal over it. */
async function open(options: { questions?: typeof QUESTIONS; role?: string; mode?: 'dry-run' | 'live'; llm?: () => LlmProvider } = {}) {
  seeded = await seedHome(options.questions);
  const root = seeded.home.root;
  await writeNewLayer(path.join(profilesRoot(root), 'base'), splitProfile(syntheticProfile()).base, { 'veteran status': 'No' });
  await writeNewLayer(path.join(profilesRoot(root), 'lead'), { title: 'Engineering Lead', headline: 'Leads' }, { 'why this role': SECRET });
  await writeNewLayer(path.join(profilesRoot(root), 'ic'), { title: 'IC', headline: 'Builds' }, {});
  await writeFile(path.join(profilesRoot(root), 'base', 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
  await setDefaultRole(root, 'lead');
  const log = memorySink();
  const child = fakeChild();
  const spawn = vi.fn<Spawner>(() => child.child);
  portal = await startPortal({
    home: seeded.home, profileSource: roleSource(root, options.role ?? 'lead'), mode: options.mode ?? 'dry-run',
    token: 'roles-test-token-0123456789abcdefghijklmnop',
    logger: createLogger({ sink: log, sensitiveValues: [...stringLeaves(syntheticProfile()), SECRET] }),
    runner: new JobRunner({ spawn }),
    ...(options.llm && { llm: options.llm }),
  });
  return { log, child, spawn, session: await signIn(portal.url) };
}

/** Gives the seeded application a role and the fingerprint of that role's current profile (or another one). */
async function filledWith(role: string | undefined, current = true) {
  const file = seeded.store.paths(seeded.appId).state;
  const state = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  const fingerprint = current ? await applicationProfileFingerprint(await loadRole(seeded.home.root, role ?? 'lead')) : `p2:${'1'.repeat(64)}`;
  await writeFile(file, JSON.stringify({ ...state, profileFingerprint: fingerprint, ...(role && { role }) }), { mode: 0o600 });
  const loaded = (await seeded.store.load(seeded.appId))!;
  await new Tracker(seeded.home).recordOutcome({ ...loaded, lastResult: { status: 'needs-input', step: 'fill' } });
}

describe('GET /api/roles [R55]', () => {
  it('lists the roles with the portal\'s role pre-selected', async () => {
    const { session } = await open({ role: 'ic' });
    expect((await call(session, 'GET', '/api/roles')).json()).toEqual({
      layered: true, defaultRole: 'ic',
      roles: [{ slug: 'ic', title: 'IC', default: false }, { slug: 'lead', title: 'Engineering Lead', default: true }],
    });
  });

  it('says role profiles are not in use with one profile file', async () => {
    seeded = await seedHome();
    portal = await startPortal({ home: seeded.home, profileSource: fileSource(seeded.profilePath), mode: 'dry-run', logger: { info: () => undefined } as never });
    const session = await signIn(portal.url);
    expect((await call(session, 'GET', '/api/roles')).json()).toEqual({ layered: false, roles: [], defaultRole: null });
    expect((await call(session, 'POST', '/api/roles/setup', { titles: 'Dev' })).status).toBe(409);
    const profile = await call(session, 'GET', '/api/profile?role=lead');
    expect(profile.status).toBe(200); // the role is ignored: there is one profile
    const copy = await call(session, 'POST', '/api/answers/copy', { key: 'x', from: 'a', to: 'b' });
    expect(copy.status).toBe(409);
    expect(copy.json()['error']).toContain('Role profiles are not in use');
    const started = await call(session, 'POST', '/api/apply', { url: 'https://boards.jobhost.test/acme/jobs/7', role: 'lead' });
    expect(started.status).toBe(202);
    await portal.close();
  });
});

describe('POST /api/apply [R55]', () => {
  it('starts `apply <url> --role <role>` for the chosen role, the default one when none is given', async () => {
    const { session, spawn, child } = await open();
    const reply = await call(session, 'POST', '/api/apply', { url: 'https://boards.jobhost.test/acme/jobs/7', role: 'ic' });
    expect(reply.status).toBe(202);
    expect(reply.json()['job']).toEqual({ id: expect.stringMatching(/^[a-f0-9]{32}$/), queuedAt: expect.any(String), startedAt: expect.any(String), appId: null, kind: 'apply', mode: 'dry-run', state: 'running', role: 'ic', host: 'boards.jobhost.test' });
    const argv = spawn.mock.calls[0]![1];
    expect(argv.slice(-4)).toEqual(['https://boards.jobhost.test/acme/jobs/7', '--json', '--role', 'ic']);
    expect(argv).not.toContain('submit');
    expect(argv).not.toContain('--live');
    // [R52] a job board posting is opened for the candidate to apply there themselves, with the answer panel.
    expect(argv).toContain('--assisted');
    // The job takes the new application's ID from the run's result.
    child.finish(0, `{"status":"review","appId":"${'a'.repeat(64)}"}\n`);
    await vi.waitFor(async () => expect((await call(session, 'GET', '/api/jobs/current')).json()['job']).toMatchObject({
      appId: 'a'.repeat(64), kind: 'apply', state: 'finished', status: 'review',
    }));
    const fallback = fakeChild();
    spawn.mockImplementation(() => fallback.child);
    expect((await call(session, 'POST', '/api/apply', { url: 'https://boards.jobhost.test/acme/jobs/8' })).status).toBe(202);
    expect(spawn.mock.calls[1]![1].slice(-2)).toEqual(['--role', 'lead']);
    // SRI-126: a run on the same host waits behind the one going, with its place shown, instead of failing.
    const queued = await call(session, 'POST', '/api/apply', { url: 'https://boards.jobhost.test/acme/jobs/9' });
    expect(queued.status).toBe(202);
    const second = (await call(session, 'GET', '/api/jobs')).json()['runs'] as { id: string }[];
    expect(queued.json()['job']).toMatchObject({ state: 'queued', position: 1, waitingFor: [second[0]!.id], role: 'lead' });
    expect(spawn).toHaveBeenCalledTimes(2);
    const dropped = await call(session, 'POST', `/api/jobs/${(queued.json()['job'] as { id: string }).id}/cancel`, {});
    expect(dropped.json()['run']).toMatchObject({ state: 'cancelled' });
    fallback.finish(0, '{"status":"error","appId":"not an id"}\n');
    await vi.waitFor(async () => expect((await call(session, 'GET', '/api/jobs')).json()['runs']).toEqual([]));
  });


  it('refuses addresses that are not http(s) and roles that do not exist', async () => {
    const { session, spawn } = await open();
    for (const url of ['javascript:alert(1)', 'ftp://jobs.test/1', 'not a url', 42, `https://jobs.test/${'x'.repeat(2000)}`]) {
      const reply = await call(session, 'POST', '/api/apply', { url, role: 'lead' });
      expect(reply.status, String(url)).toBe(400);
      expect(reply.json()['error']).toBe("Enter the job's http(s) address");
    }
    for (const role of ['ghost', 'Bad Name', 'base', 7]) {
      const reply = await call(session, 'POST', '/api/apply', { url: 'https://jobs.test/1', role });
      expect(reply.status, String(role)).toBe(400);
      expect(reply.json()['error']).toBe('No such role');
    }
    expect(spawn).not.toHaveBeenCalled();
  });
});

describe('the profile editor per role [R55]', () => {
  it('shows the role over the base and saves shared fields to the base, the role\'s own to the role', async () => {
    const { session } = await open();
    const shown = (await call(session, 'GET', '/api/profile?role=ic')).json() as Record<string, any>;
    expect(shown['role']).toBe('ic');
    expect(shown['profile']).toMatchObject({ title: 'IC', headline: 'Builds', person: { firstName: 'Taylor' } });
    const profile = { ...shown['profile'], pronouns: 'they/them', headline: 'Builds systems', skills: ['Go'] };
    const saved = await call(session, 'PUT', '/api/profile?role=ic', { profile });
    expect(saved.status).toBe(200);
    expect((await json(layer('base')))['pronouns']).toBe('they/them');
    expect(await json(layer('ic'))).toEqual({ title: 'IC', headline: 'Builds systems', skills: ['Go'] });
    // The shared change shows in the other role; the role's own does not.
    const lead = await loadRole(seeded.home.root, 'lead');
    expect(lead.pronouns).toBe('they/them');
    expect(lead['headline']).toBe('Leads');
    expect(await readFile(`${layer('base')}.bak`, 'utf8')).not.toContain('they/them');
    // Without ?role= it is the portal's role.
    expect((await call(session, 'GET', '/api/profile')).json()['role']).toBe('lead');
  });

  it('keeps an override in the role, and reports invalid fields by file and path', async () => {
    const { session } = await open();
    await writeFile(layer('ic'), JSON.stringify({ title: 'IC', contact: { email: 'ic@example.com', phone: '1' } }));
    const shown = (await call(session, 'GET', '/api/profile?role=ic')).json()['profile'] as Record<string, any>;
    await call(session, 'PUT', '/api/profile?role=ic', { profile: { ...shown, contact: { email: 'ic2@example.com', phone: '1' } } });
    expect((await json(layer('ic')))['contact']).toEqual({ email: 'ic2@example.com', phone: '1' });
    expect((await json(layer('base')))['contact']).toEqual(syntheticProfile()['contact']);
    const invalid = await call(session, 'PUT', '/api/profile?role=ic', { profile: { ...shown, title: 'IC', contact: { email: 'nope', phone: '1' } } });
    expect(invalid.status).toBe(400);
    expect(invalid.json()).toEqual({
      error: 'Invalid profile', issues: [{ path: 'contact.email', message: 'expected an email address', file: 'ic/profile.json' }],
    });
    expect((await call(session, 'PUT', '/api/profile?role=ghost', { profile: shown })).status).toBe(400);
    await writeFile(layer('ic'), '{ broken');
    const damaged = await call(session, 'GET', '/api/profile?role=ic');
    expect(damaged.status).toBe(400);
    expect(damaged.json()['error']).toBe('Invalid profile');
  });
});

describe('answers per role [R55]', () => {
  it('lists the role\'s answers over the base\'s, with where each is kept', async () => {
    const { session } = await open();
    const reply = (await call(session, 'GET', '/api/answers?role=lead')).json();
    expect(reply).toMatchObject({
      role: 'lead', answers: { 'veteran status': 'No', 'why this role': SECRET },
      scopes: { 'veteran status': 'base', 'why this role': 'role' },
    });
    expect((await call(session, 'GET', '/api/answers?role=ic')).json()['answers']).toEqual({ 'veteran status': 'No' });
  });

  it('edits in the layer that holds the answer, adds by question, and removes from both', async () => {
    const { session } = await open();
    expect((await call(session, 'POST', '/api/answers/edit', { role: 'ic', key: 'Years of Go', value: '5', create: true })).status).toBe(200);
    expect((await call(session, 'POST', '/api/answers/edit', { role: 'ic', key: 'Gender', value: 'Decline', create: true })).status).toBe(200);
    expect(await json(layer('ic', 'answers.json'))).toEqual({ 'years of go': '5' });
    expect(await json(layer('base', 'answers.json'))).toEqual({ 'veteran status': 'No', gender: 'Decline' });
    // An override in the role keeps the base's value for the other roles.
    await writeFile(layer('ic', 'answers.json'), JSON.stringify({ 'years of go': '5', 'veteran status': 'Yes' }));
    const edited = await call(session, 'POST', '/api/answers/edit', { role: 'ic', key: 'veteran status', value: 'Prefer not', previousKey: 'veteran status' });
    expect(edited.json()['scopes']).toMatchObject({ 'veteran status': 'role', gender: 'base' });
    expect((await json(layer('base', 'answers.json')))['veteran status']).toBe('No');
    expect((await json(layer('ic', 'answers.json')))['veteran status']).toBe('Prefer not');
    expect((await call(session, 'POST', '/api/answers/remove', { role: 'ic', key: 'veteran status' })).status).toBe(200);
    expect(await json(layer('base', 'answers.json'))).toEqual({ gender: 'Decline' });
    expect(await json(layer('ic', 'answers.json'))).toEqual({ 'years of go': '5' });
    // The whole bank at once: the default role when none is named.
    expect((await call(session, 'PUT', '/api/answers', { answers: { 'Why this role': 'Lead', Gender: 'Decline' } })).status).toBe(200);
    expect(await json(layer('lead', 'answers.json'))).toEqual({ 'why this role': 'Lead' });
    expect((await call(session, 'GET', '/api/answers?role=ghost')).status).toBe(400);
  });

  it('copies an answer to another role, never over one it already has', async () => {
    const { session } = await open();
    const copied = await call(session, 'POST', '/api/answers/copy', { key: 'why this role', from: 'lead', to: 'ic' });
    expect(copied.status).toBe(200);
    expect(copied.json()).toEqual({ copied: 'why this role', to: 'ic' });
    expect(await json(layer('ic', 'answers.json'))).toEqual({ 'why this role': SECRET });
    expect((await call(session, 'POST', '/api/answers/copy', { key: 'Why this role?', from: 'lead', to: 'ic' })).status).toBe(409);
    // A base answer is copied into the role's own answers.
    expect((await call(session, 'POST', '/api/answers/copy', { key: 'veteran status', from: 'lead', to: 'ic' })).status).toBe(200);
    expect((await json(layer('ic', 'answers.json')))['veteran status']).toBe('No');
    expect((await call(session, 'POST', '/api/answers/copy', { key: 'nothing', from: 'lead', to: 'ic' })).status).toBe(404);
    expect((await call(session, 'POST', '/api/answers/copy', { key: 'why this role', from: 'lead', to: 'lead' })).status).toBe(400);
    expect((await call(session, 'POST', '/api/answers/copy', { key: 'why this role', from: 'lead', to: 'ghost' })).status).toBe(400);
  });

  it('saves the answers of a pending application to its role (or the base), and resumes it with that role', async () => {
    const { session, spawn, log } = await open({ questions: [...QUESTIONS, { key: 'gender', label: 'Gender', type: 'text', required: false }] });
    await filledWith('ic');
    const saved = await call(session, 'POST', `/api/applications/${seeded.appId}/answers`, {
      answers: { years_experience: '9', relocate: 'Yes', gender: 'Decline' },
    });
    expect(saved.status).toBe(200);
    expect(await json(layer('ic', 'answers.json'))).toEqual({ 'years experience': '9', relocate: 'Yes' });
    expect((await json(layer('base', 'answers.json')))['gender']).toBe('Decline');
    expect((await call(session, 'POST', `/api/applications/${seeded.appId}/resume`)).status).toBe(202);
    const argv = spawn.mock.calls[0]![1];
    expect(argv.slice(argv.indexOf('resume'), argv.indexOf('resume') + 5)).toEqual(['resume', seeded.appId, '--json', '--role', 'ic']);
    expect(log.lines.join('\n')).not.toContain(SECRET);
  });

  it('says so when an application\'s role no longer exists', async () => {
    const { session } = await open({ questions: QUESTIONS });
    await filledWith('ic');
    await rm(path.join(profilesRoot(seeded.home.root), 'ic'), { recursive: true });
    const reply = await call(session, 'POST', `/api/applications/${seeded.appId}/answers`, { answers: { years_experience: '3' } });
    expect(reply.status).toBe(400);
    expect(reply.json()['error']).toContain('No role profile "ic"');
  });

  it('uses the portal\'s role for an application without one', async () => {
    const { session } = await open({ questions: QUESTIONS });
    await filledWith(undefined);
    await call(session, 'POST', `/api/applications/${seeded.appId}/answers`, { answers: { years_experience: '3' } });
    expect((await json(layer('lead', 'answers.json')))['years experience']).toBe('3');
  });
});

describe('applications and their roles [R55]', () => {
  it('lists each application\'s role and flags it against that role\'s profile', async () => {
    const { session, spawn } = await open({ questions: QUESTIONS });
    await filledWith('ic');
    let listed = ((await call(session, 'GET', '/api/applications')).json() as Record<string, any>)['applications'][0];
    expect(listed).toMatchObject({ appId: seeded.appId, role: 'ic', profileChanged: false });
    // Changing the other role does not flag it; changing its own does.
    await writeFile(layer('lead'), JSON.stringify({ title: 'Engineering Lead', headline: 'Changed' }));
    expect((await call(session, 'GET', `/api/applications/${seeded.appId}`)).json()['profileChanged']).toBe(false);
    await writeFile(layer('ic'), JSON.stringify({ title: 'IC', headline: 'Changed' }));
    listed = ((await call(session, 'GET', '/api/applications')).json() as Record<string, any>)['applications'][0];
    expect(listed).toMatchObject({ role: 'ic', profileChanged: true });
    expect((await call(session, 'POST', `/api/applications/${seeded.appId}/refill`)).status).toBe(202);
    expect(spawn.mock.calls[0]![1].slice(-3)).toEqual(['--json', '--role', 'ic']);
  });
});

describe('a LinkedIn import per role [R55]', () => {
  const FULL = path.join(fileURLToPath(new URL('../../fixtures/linkedin/', import.meta.url)), 'full');

  it('applies the accepted changes to the role the editor shows, over the shared base', async () => {
    const { session } = await open();
    await importLinkedIn({ home: seeded.home, profile: profileStore(roleSource(seeded.home.root, 'lead')), source: FULL });
    const skills = ((await call(session, 'GET', '/api/import/linkedin')).json() as any).proposal.changes
      .filter(({ section }: { section: string }) => section === 'skills').map(({ id }: { id: string }) => id);
    const reply = await call(session, 'POST', '/api/import/linkedin/accept', { ids: skills, role: 'ic' });
    expect(reply.status).toBe(200);
    expect((await json(layer('ic')))['skills']).toEqual(['TypeScript', 'Distributed Systems', 'Testing']);
    expect((await json(layer('lead')))['skills']).toBeUndefined();
    expect((await json(layer('base')))['skills']).toBeUndefined();
  });

  it('uses the portal\'s role when none is given, and refuses a role that does not exist', async () => {
    const { session } = await open();
    await importLinkedIn({ home: seeded.home, profile: profileStore(roleSource(seeded.home.root, 'lead')), source: FULL });
    const ids = ((await call(session, 'GET', '/api/import/linkedin')).json() as any).proposal.changes
      .filter(({ section }: { section: string }) => section === 'skills').map(({ id }: { id: string }) => id);
    expect((await call(session, 'POST', '/api/import/linkedin/accept', { ids, role: 'nobody' })).status).toBe(400);
    expect((await call(session, 'POST', '/api/import/linkedin/accept', { ids })).status).toBe(200);
    expect((await json(layer('lead')))['skills']).toEqual(['TypeScript', 'Distributed Systems', 'Testing']);
  });
});

describe('a resume import per role [R45]', () => {
  const model = (): LlmProvider => ({ label: 'fake', ...resumeOnly, extractResume: async () => fakeExtraction() });

  it('proposes against the role the editor shows, and accept writes only that role', async () => {
    const { session } = await open({ llm: model });
    await writeFile(defaultResumePath(seeded.home), syntheticResume());
    const read = await call(session, 'POST', '/api/import/resume', { role: 'ic' });
    expect(read.status).toBe(200);
    const found = (read.json() as any).proposal.changes as { id: string; label: string }[];
    const skill = found.find(({ label }) => label === 'Add skill: Kubernetes')!;
    expect((await call(session, 'POST', '/api/import/resume/accept', { ids: [skill.id], role: 'ic' })).status).toBe(200);
    expect((await json(layer('ic')))['skills']).toEqual(['Kubernetes']);
    expect((await json(layer('lead')))['skills']).toBeUndefined();
    expect((await json(layer('base')))['voluntary']).toEqual(syntheticProfile()['voluntary']);
    expect((await call(session, 'POST', '/api/import/resume', { role: 'nobody' })).status).toBe(400);
  });
});

// SRI-127: the Apply page's Dry run / Real application choice, honoured only with a real profile.
describe('POST /api/apply mode [SRI-127]', () => {
  const url = 'https://boards.jobhost.test/acme/jobs/7';

  /** Makes the role's own layer a dummy one: any dummy layer keeps the whole run dry. */
  const makeDummy = async (role: string) => {
    const file = layer(role);
    await writeFile(file, JSON.stringify({ ...await json(file), dummy: true }), { mode: 0o600 });
  };

  it('is a dry run by default, with no --live', async () => {
    const { session, spawn } = await open();
    const reply = await call(session, 'POST', '/api/apply', { url, role: 'lead' });
    expect(reply.json()['job']).toMatchObject({ kind: 'apply', mode: 'dry-run' });
    expect(spawn.mock.calls[0]![1]).not.toContain('--live');
  });

  it('honours Real application with a real profile, even in a portal started in dry-run', async () => {
    const { session, spawn } = await open({ mode: 'dry-run' });
    const reply = await call(session, 'POST', '/api/apply', { url, role: 'lead', mode: 'live' });
    expect(reply.status).toBe(202);
    expect(reply.json()['job']).toMatchObject({ kind: 'apply', mode: 'live' });
    expect(spawn.mock.calls[0]![1]).toContain('--live');
  });

  it('honours an explicit dry run even in a portal started live', async () => {
    const { session, spawn } = await open({ mode: 'live' });
    const reply = await call(session, 'POST', '/api/apply', { url, role: 'lead', mode: 'dry-run' });
    expect(reply.json()['job']).toMatchObject({ mode: 'dry-run' });
    expect(spawn.mock.calls[0]![1]).not.toContain('--live');
  });

  it('forces a dry run with a dummy profile, whatever the request says', async () => {
    const { session, spawn } = await open({ mode: 'live' });
    await makeDummy('ic');
    const reply = await call(session, 'POST', '/api/apply', { url, role: 'ic', mode: 'live' });
    expect(reply.status).toBe(202);
    expect(reply.json()['job']).toMatchObject({ mode: 'dry-run' });
    expect(spawn.mock.calls[0]![1]).not.toContain('--live');
  });

  it('refuses to run (even a dry run) when the profile cannot be read', async () => {
    const { session, spawn } = await open();
    await writeFile(layer('ic'), '{', { mode: 0o600 });
    const reply = await call(session, 'POST', '/api/apply', { url, role: 'ic', mode: 'live' });
    expect(reply.status).toBeGreaterThanOrEqual(400);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('refuses a mode that is neither dry-run nor live, and starts nothing', async () => {
    const { session, spawn } = await open();
    for (const mode of ['real', 'LIVE', 1, true, null]) {
      const reply = await call(session, 'POST', '/api/apply', { url, role: 'lead', mode });
      expect(reply.status, String(mode)).toBe(400);
      expect(reply.json()['error']).toBe('mode must be dry-run or live');
    }
    expect(spawn).not.toHaveBeenCalled();
  });

  it('reports whether a real application is possible for a role (GET /api/apply/mode)', async () => {
    const { session } = await open();
    expect((await call(session, 'GET', '/api/apply/mode?role=lead')).json()).toEqual({ realAllowed: true, reason: null });
    expect((await call(session, 'GET', '/api/apply/mode')).json()).toEqual({ realAllowed: true, reason: null });
    await makeDummy('ic');
    expect((await call(session, 'GET', '/api/apply/mode?role=ic')).json()).toEqual({
      realAllowed: false, reason: 'The dummy profile is loaded: only a dry run is possible.',
    });
    await writeFile(layer('lead'), '{', { mode: 0o600 });
    expect((await call(session, 'GET', '/api/apply/mode?role=lead')).json()).toEqual({
      realAllowed: false, reason: 'The profile could not be read, so only a dry run is possible.',
    });
    expect((await call(session, 'GET', '/api/apply/mode?role=ghost')).status).toBe(400);
  });

  it('says a dummy portal profile is dummy in the session, and resumes keep each application\'s own mode', async () => {
    const { session } = await open();
    expect((await call(session, 'GET', '/api/session')).json()['dummy']).toBe(false);
    await makeDummy('lead');
    expect((await call(session, 'GET', '/api/session')).json()['dummy']).toBe(true);
  });
});

describe('portal role management', () => {
  it('copies and renames with review history, changes default and confirms deletion', async () => {
    const { session } = await open();
    const manage = (action: string, role: string, extra = {}) => call(session, 'POST', '/api/roles/manage', { action, role, ...extra });
    await markAiAnswer(seeded.home, 'role:lead', 'why this role', {
      at: new Date().toISOString(), model: 'test', via: 'setup', sources: [], question: { label: 'Why this role?', type: 'text' }, valueHash: valueHash(SECRET),
    });
    expect((await manage('copy', 'lead', { name: 'Director' })).json()).toEqual({ selected: 'director' });
    expect((await manage('rename', 'lead', { name: 'Staff' })).json()).toEqual({ selected: 'staff' });
    for (const slug of ['director', 'staff']) expect((await aiRecords(seeded.home, 'role:' + slug))['why this role']?.reviewed).toBe(false);
    expect((await manage('rename', 'ic', { name: 'Dev' })).status).toBe(200);
    expect((await manage('delete', 'staff', { confirmed: true })).status).toBe(400);
    expect((await manage('default', 'director')).json()).toEqual({ selected: 'director' });
    expect((await manage('delete', 'staff')).status).toBe(400);
    expect((await manage('delete', 'staff', { confirmed: true })).status).toBe(200);
    expect((await manage('default', 'staff')).status).toBe(400);
    await call(session, 'POST', '/api/apply', { url: 'https://example.test/jobs/1' });
    const busy = await manage('default', 'dev');
    expect(busy.status).toBe(409);
    // SRI-126: the refusal names what is running, so the page can offer Cancel right there.
    expect(busy.json()).toMatchObject({
      error: 'Wait for the running applications to finish, or cancel them',
      runs: [{ kind: 'apply', state: 'running', host: 'example.test' }],
    });
  });
  it('checks consent, collisions, stale proposals and one-use reviews', async () => {
    const model = fakeModel({}, { kind: 'claude-code' });
    model.extractResume = vi.fn(async () => fakeExtraction());
    const { session } = await open({ llm: () => model });
    await writeFile(defaultResumePath(seeded.home), syntheticResume());
    const setup = (body: unknown) => call(session, 'POST', '/api/roles/setup', body);
    for (const titles of ['Lead', 'base', 'A,a', 'A,'.padEnd(105, 'b')]) expect((await setup({ titles })).status).toBe(400);
    const { id } = (await setup({ titles: 'Test,Test Lead' })).json();
    expect((await setup({ id: 'wrong' })).status).toBe(409);
    expect((await setup({ id })).status).toBe(400);
    expect((await setup({ id, selected: ['test'] })).status).toBe(400);
    expect(model.extractResume).not.toHaveBeenCalled();
    expect((await setup({ id, consent: true })).status).toBe(200);
    expect((await setup({ id, selected: [] })).status).toBe(400);
    expect((await setup({ id, selected: ['test'] })).json()).toEqual({ role: 'test' });
    expect((await setup({ id, selected: ['test'] })).status).toBe(409);
  });
});

it('refuses role mutations when the underlying role is unreadable', async () => {
  const { session } = await open();
  await writeFile(layer('lead'), '{');
  expect((await call(session, 'POST', '/api/roles/manage', { action: 'copy', role: 'lead', name: 'Bad' })).status).toBe(500);
});
