/* eslint-disable @typescript-eslint/no-explicit-any -- JSON replies are asserted on loosely */
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { fileSource } from '../../../src/profile/index.ts';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, memorySink, stringLeaves } from '../../../src/log/index.ts';
import { JobRunner, startPortal, type Portal } from '../../../src/portal/index.ts';
import type { Spawner } from '../../../src/portal/jobs.ts';
import { applicationProfileFingerprint, DUMMY_PROFILE, loadFromSource, loadProfile } from '../../../src/profile/index.ts';
import { Tracker } from '../../../src/tracker/index.ts';
import { main } from '../../../src/cli/main.ts';
import { syntheticProfile } from '../profile/fixture.ts';
import { call, fakeChild, QUESTIONS, seedHome, signIn, type Seeded } from './helpers.ts';

// The profile editor, the answers bank and the re-fill of applications filled from an older profile (R39).

let portal: Portal | undefined;
let seeded: Seeded;
afterEach(async () => {
  await portal?.close();
  portal = undefined;
  await rm(seeded.home.root, { recursive: true, force: true });
});

const SECRET_ANSWER = 'Quillfeather-answer-value';

async function open(options: { questions?: typeof QUESTIONS; profile?: Record<string, unknown>; resume?: boolean } = {}) {
  seeded = await seedHome(options.questions);
  if (options.profile) await writeFile(seeded.profilePath, JSON.stringify(options.profile), { mode: 0o600 });
  // With the résumé present the profile has a fingerprint, and the seeded application (filled from another) is stale.
  if (options.resume !== false) await writeFile(path.join(seeded.home.root, 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
  const log = memorySink();
  const child = fakeChild();
  const spawn = vi.fn<Spawner>(() => child.child);
  portal = await startPortal({
    home: seeded.home, profileSource: fileSource(seeded.profilePath), mode: 'dry-run', token: 'editor-test-token-0123456789abcdefghijklmn',
    logger: createLogger({ sink: log, sensitiveValues: stringLeaves(syntheticProfile()) }),
    runner: new JobRunner({ spawn }),
  });
  return { log, child, spawn, session: await signIn(portal.url) };
}

const onDisk = async () => JSON.parse(await readFile(seeded.profilePath, 'utf8')) as Record<string, any>;
const mode = async (file: string) => (await stat(file)).mode & 0o777;
const fresh = async () => applicationProfileFingerprint(await loadProfile(seeded.profilePath));
/** The fingerprint the application was filled with (the store keeps it fixed; a test rewrites the file). */
async function filledWith(fingerprint: string) {
  const file = seeded.store.paths(seeded.appId).state;
  const state = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  await writeFile(file, JSON.stringify({ ...state, profileFingerprint: fingerprint }), { mode: 0o600 });
}

describe('PUT /api/profile', () => {
  it('keeps the previous version as a 0600 backup', async () => {
    const { session } = await open();
    const before = await readFile(seeded.profilePath, 'utf8');
    expect((await call(session, 'PUT', '/api/profile', { profile: syntheticProfile({ pronouns: 'they/them' }) })).status).toBe(200);
    expect(await readFile(`${seeded.profilePath}.bak`, 'utf8')).toBe(before);
    expect(await mode(`${seeded.profilePath}.bak`)).toBe(0o600);
    expect(await mode(seeded.profilePath)).toBe(0o600);
  });

  it('keeps the stored answers bank, so a page loaded before an answer was saved cannot drop it', async () => {
    const { session } = await open({ profile: syntheticProfile({ answers: { kept: 'yes' } }) });
    const stale = (await call(session, 'GET', '/api/profile')).json() as { profile: Record<string, unknown> };
    await call(session, 'POST', '/api/answers/edit', { key: 'Start date', value: 'soon' });
    const reply = await call(session, 'PUT', '/api/profile', { profile: { ...stale.profile, pronouns: 'they/them', answers: { injected: 'x' } } });
    expect(reply.status).toBe(200);
    expect(await onDisk()).toMatchObject({ pronouns: 'they/them', answers: { kept: 'yes', 'start date': 'soon' } });
    expect((await onDisk())['answers']).not.toHaveProperty('injected');
  });

  it('leaves the answers out when the stored profile has none', async () => {
    const { session } = await open();
    await call(session, 'PUT', '/api/profile', { profile: syntheticProfile({ pronouns: 'they/them', answers: { injected: 'x' } }) });
    expect(await onDisk()).toEqual(syntheticProfile({ pronouns: 'they/them' }));
  });

  it('replaces a stored profile that is not JSON, keeping the damaged file as the backup', async () => {
    const { session } = await open();
    await writeFile(seeded.profilePath, '{"person": ', { mode: 0o600 });
    const reply = await call(session, 'PUT', '/api/profile', { profile: syntheticProfile({ pronouns: 'they/them' }) });
    expect(reply.status).toBe(200);
    expect(await onDisk()).toEqual(syntheticProfile({ pronouns: 'they/them' }));
    expect(await readFile(`${seeded.profilePath}.bak`, 'utf8')).toBe('{"person": ');
    // A profile that is gone altogether is an error, not something to create.
    await rm(seeded.profilePath);
    expect((await call(session, 'PUT', '/api/profile', { profile: syntheticProfile() })).status).toBe(500);
  });

  it('answers 500 without detail when the write itself fails', async () => {
    const { session } = await open();
    await mkdir(`${seeded.profilePath}.bak`);
    const reply = await call(session, 'PUT', '/api/profile', { profile: syntheticProfile({ pronouns: 'they/them' }) });
    expect(reply.status).toBe(500);
    expect(reply.json()).toEqual({ error: 'Internal error' });
  });
});

describe('GET /api/profile/dummy', () => {
  it('returns the dummy profile without writing it', async () => {
    const { session } = await open();
    expect((await call(session, 'GET', '/api/profile/dummy')).json()).toEqual({ profile: DUMMY_PROFILE });
    expect(await onDisk()).toEqual(syntheticProfile());
  });
});

describe('the answers bank', () => {
  it('lists answers with the applications that asked each question', async () => {
    const { session } = await open({
      questions: QUESTIONS,
      profile: syntheticProfile({ answers: { 'notice period': '2 weeks', 'years experience': '7', 'willing to relocate': true, unused: 'x', salary: '1', 'start date': 'soon' } }),
    });
    await seeded.store.update(seeded.appId, {
      fields: [
        { key: 'q_notice', step: 'questions', label: 'Notice period?', status: 'filled' },
        { key: 'salary', step: 'questions', status: 'skipped' },
        // A field without a label is matched by its key.
        { key: 'Start date', step: 'questions', status: 'filled' },
      ],
    });
    // A stored application the tracker does not know, and one whose state cannot be read: neither is listed.
    const untracked = await seeded.store.create({
      target: { ats: 'greenhouse', jobId: '43', boardToken: 'acme', applyUrl: 'https://boards.jobhost.test/acme/jobs/43' },
      mode: 'dry-run', profileFingerprint: `p2:${'1'.repeat(64)}`, currentStep: 'start',
    });
    await seeded.store.update(untracked.appId, { fields: [{ key: 'notice', step: 'questions', label: 'Notice period', status: 'filled' }] });
    const broken = path.join(seeded.home.applications, 'b'.repeat(64));
    await mkdir(broken, { mode: 0o700 });
    await writeFile(path.join(broken, 'state.json'), '{', { mode: 0o600 });

    const reply = (await call(session, 'GET', '/api/answers')).json() as any;
    const used = [{ appId: seeded.appId, company: 'acme', title: null, status: 'needs-input' }];
    expect(reply.answers).toEqual({ 'notice period': '2 weeks', 'years experience': '7', 'willing to relocate': true, unused: 'x', salary: '1', 'start date': 'soon' });
    expect(reply.usedBy).toEqual({ 'notice period': used, 'years experience': used, 'willing to relocate': used, 'start date': used });
  });

  it('adds and edits one answer at a time, normalizing the key and keeping the rest of the bank', async () => {
    const { session, log } = await open({ profile: syntheticProfile({ answers: { kept: 'yes' } }) });
    const reply = await call(session, 'POST', '/api/answers/edit', { key: 'Notice Period?', value: SECRET_ANSWER });
    expect(reply.json()).toEqual({ answers: { kept: 'yes', 'notice period': SECRET_ANSWER } });
    await call(session, 'POST', '/api/answers/edit', { key: 'notice period', value: ['a', 'b'] });
    expect((await onDisk())['answers']).toEqual({ kept: 'yes', 'notice period': ['a', 'b'] });
    expect(await mode(seeded.profilePath)).toBe(0o600);
    // Answer edits keep the backup of the last real edit; there was none here.
    await expect(stat(`${seeded.profilePath}.bak`)).rejects.toThrow();
    expect(log.lines.map((line) => (JSON.parse(line) as { msg: string }).msg)).toContain('POST /api/answers/edit 200');
    expect(log.lines.join('\n')).not.toContain(SECRET_ANSWER);
    expect(log.lines.join('\n')).not.toContain('notice');
  });

  it('creates the bank when the profile has none', async () => {
    const { session } = await open();
    await call(session, 'POST', '/api/answers/edit', { key: 'Start date', value: true });
    expect((await onDisk())['answers']).toEqual({ 'start date': true });
  });

  it('refuses to add an answer the bank already holds, under any spelling', async () => {
    const { session } = await open({ profile: syntheticProfile({ answers: { 'years of experience': '7', noticePeriod: '1 month' } }) });
    for (const key of ['Years of experience?', 'Notice period']) {
      const reply = await call(session, 'POST', '/api/answers/edit', { key, value: '5', create: true });
      expect(reply.status).toBe(409);
      expect(reply.json()).toEqual({ error: 'An answer is already saved for that question: edit it instead' });
    }
    expect((await call(session, 'POST', '/api/answers/edit', { key: 'Start date', value: 'soon', create: true })).status).toBe(200);
    expect((await onDisk())['answers']).toEqual({ 'years of experience': '7', noticePeriod: '1 month', 'start date': 'soon' });
  });

  it('lists an answer whose key is an inherited property name, and keeps line breaks of a long answer', async () => {
    const { session } = await open({
      questions: QUESTIONS, profile: syntheticProfile({ answers: { constructor: 'x', 'years experience': 'line one\nline two' } }),
    });
    await seeded.store.update(seeded.appId, { fields: [{ key: 'constructor', step: 'questions', label: 'Constructor', status: 'filled' }] });
    const reply = await call(session, 'GET', '/api/answers');
    expect(reply.status).toBe(200);
    expect((reply.json() as any).usedBy.constructor).toHaveLength(1);
    expect((reply.json() as any).answers['years experience']).toBe('line one\nline two');
  });

  it('does not bring back an answer deleted elsewhere when a stale editor saves it', async () => {
    const { session } = await open({ profile: syntheticProfile({ answers: { other: 'w' } }) });
    const reply = await call(session, 'POST', '/api/answers/edit', { previousKey: 'gone', key: 'gone', value: 'x' });
    expect(reply.status).toBe(404);
    expect((await onDisk())['answers']).toEqual({ other: 'w' });
  });

  it('refuses a rename onto a question the bank holds under another spelling', async () => {
    const { session } = await open({ profile: syntheticProfile({ answers: { noticePeriod: '1 month', 'old question': 'v' } }) });
    const reply = await call(session, 'POST', '/api/answers/edit', { previousKey: 'old question', key: 'notice period', value: 'v' });
    expect(reply.status).toBe(409);
    expect((await onDisk())['answers']).toEqual({ noticePeriod: '1 month', 'old question': 'v' });
    // Renaming an answer to another spelling of its own question is allowed.
    expect((await call(session, 'POST', '/api/answers/edit', { previousKey: 'noticePeriod', key: 'notice period', value: '2 months' })).status).toBe(200);
  });

  it('renames an answer, refusing a name already taken or an answer that is not there', async () => {
    const { session } = await open({ profile: syntheticProfile({ answers: { 'old question': 'v', other: 'w' } }) });
    expect((await call(session, 'POST', '/api/answers/edit', { previousKey: 'Old question', key: 'New Question', value: 'v2' })).json())
      .toEqual({ answers: { other: 'w', 'new question': 'v2' } });
    const taken = await call(session, 'POST', '/api/answers/edit', { previousKey: 'new question', key: 'other', value: 'x' });
    expect(taken.status).toBe(409);
    expect(taken.json()).toEqual({ error: 'Another answer is already saved for that question' });
    const missing = await call(session, 'POST', '/api/answers/edit', { previousKey: 'gone', key: 'fresh', value: 'x' });
    expect(missing.status).toBe(404);
    expect((await onDisk())['answers']).toEqual({ other: 'w', 'new question': 'v2' });
  });

  it.each([
    [{ key: '???', value: 'x' }, 400, 'An answer has an empty key'],
    [{ key: 4, value: 'x' }, 400, 'An answer has an empty key'],
    [{ key: 'q', previousKey: '', value: 'x' }, 400, 'An answer has an empty key'],
    [{ key: 'q', value: { nested: SECRET_ANSWER } }, 400, 'An answer is invalid'],
    [{ key: 'q' }, 400, 'An answer is invalid'],
  ])('refuses the edit %j without echoing it', async (body, status, error) => {
    const { session } = await open();
    const reply = await call(session, 'POST', '/api/answers/edit', body);
    expect(reply.status).toBe(status);
    expect(reply.json()).toEqual({ error });
    expect(await onDisk()).toEqual(syntheticProfile());
  });

  it('edits, renames and deletes an answer stored under an older spelling by that exact key, and shows where it was used', async () => {
    const { session } = await open({
      profile: syntheticProfile({ answers: { noticePeriod: '2 weeks', 'Start Date?': 'soon', other: 'w' } }),
      questions: [{ key: 'notice period', label: 'Notice period', required: true, type: 'text' }],
    });
    const listed = (await call(session, 'GET', '/api/answers')).json() as any;
    expect(Object.keys(listed.usedBy)).toEqual(['noticePeriod']);
    expect((await call(session, 'POST', '/api/answers/edit', { key: 'noticePeriod', value: '1 month' })).json())
      .toEqual({ answers: { noticePeriod: '1 month', 'Start Date?': 'soon', other: 'w' } });
    expect((await call(session, 'POST', '/api/answers/edit', { previousKey: 'noticePeriod', key: 'Notice period', value: '1 month' })).json())
      .toEqual({ answers: { 'Start Date?': 'soon', other: 'w', 'notice period': '1 month' } });
    expect((await call(session, 'POST', '/api/answers/remove', { key: 'Start Date?' })).json())
      .toEqual({ answers: { other: 'w', 'notice period': '1 month' } });
  });

  it('deletes an answer by its normalized key', async () => {
    const { session } = await open({ profile: syntheticProfile({ answers: { 'notice period': '2 weeks', other: 'w' } }) });
    expect((await call(session, 'POST', '/api/answers/remove', { key: 'Notice Period' })).json()).toEqual({ answers: { other: 'w' } });
    expect((await onDisk())['answers']).toEqual({ other: 'w' });
    const again = await call(session, 'POST', '/api/answers/remove', { key: 'notice period' });
    expect(again.status).toBe(404);
    expect(again.json()).toEqual({ error: 'No answer is saved for that question' });
    expect((await call(session, 'POST', '/api/answers/remove', {})).status).toBe(400);
  });
});

describe('profile changed since fill', () => {
  it('flags open applications filled from an older profile, in the list and the detail', async () => {
    const { session } = await open();
    expect(((await call(session, 'GET', '/api/applications')).json() as any).applications[0].profileChanged).toBe(true);
    expect(((await call(session, 'GET', `/api/applications/${seeded.appId}`)).json() as any).profileChanged).toBe(true);
    await filledWith(await fresh());
    expect(((await call(session, 'GET', '/api/applications')).json() as any).applications[0].profileChanged).toBe(false);
    // Editing the profile in the portal makes it stale again.
    await call(session, 'PUT', '/api/profile', { profile: syntheticProfile({ pronouns: 'they/them' }) });
    expect(((await call(session, 'GET', `/api/applications/${seeded.appId}`)).json() as any).profileChanged).toBe(true);
  });

  it('reads the current profile once for a list of several open applications filled from it', async () => {
    const { session } = await open();
    const other = await seeded.store.create({
      target: { ats: 'greenhouse', jobId: '43', boardToken: 'acme', applyUrl: 'https://boards.jobhost.test/acme/jobs/43' },
      mode: 'dry-run', profileFingerprint: `p2:${'1'.repeat(64)}`, currentStep: 'start',
    });
    await new Tracker(seeded.home).upsert((await seeded.store.load(other.appId))!);
    const listed = ((await call(session, 'GET', '/api/applications')).json() as any).applications;
    expect(listed.map(({ profileChanged }: { profileChanged: boolean }) => profileChanged)).toEqual([true, true]);
  });

  it('never flags a submitted application, nor any when the résumé cannot be read', async () => {
    const { session } = await open();
    await new Tracker(seeded.home).mark(seeded.appId, 'submitted', { source: 'cli' });
    expect(((await call(session, 'GET', '/api/applications')).json() as any).applications[0].profileChanged).toBe(false);
    await rm(seeded.home.root, { recursive: true, force: true });
    const second = await open({ resume: false });
    expect(((await call(second.session, 'GET', `/api/applications/${seeded.appId}`)).json() as any).profileChanged).toBe(false);
  });

  it('re-fills a flagged application with `apply <its URL>` in the background, one job at a time', async () => {
    const { session, spawn, child } = await open();
    const target = `/api/applications/${seeded.appId.slice(0, 10)}/refill`;
    const reply = await call(session, 'POST', target, {});
    expect(reply.status).toBe(202);
    expect(reply.json()).toEqual({ job: { id: expect.stringMatching(/^[a-f0-9]{32}$/), queuedAt: expect.any(String), startedAt: expect.any(String), appId: seeded.appId, kind: 'refill', mode: 'dry-run', state: 'running', host: 'boards.jobhost.test' } });
    const argv = spawn.mock.calls[0]![1].slice(spawn.mock.calls[0]![1].indexOf('--json') - 1);
    const { applyUrl } = (await seeded.store.load(seeded.appId))!.target;
    expect(argv.slice(0, 2)).toEqual([applyUrl, '--json']);
    expect(argv).toEqual(expect.arrayContaining(['--profile', path.resolve(seeded.profilePath)]));
    // The real CLI accepts that argv as `apply <url>` (an appId there would be refused as not a URL).
    const apply = vi.fn(async () => ({ kind: 'review' as const, appId: seeded.appId, step: 'review' }));
    const out = { write: vi.fn() };
    expect(await main(argv, out, { write: vi.fn() }, {
      start: async () => undefined, load: loadFromSource, registry: { apply },
    })).toBe(0);
    expect(apply).toHaveBeenCalledWith(expect.objectContaining({ args: [applyUrl] }));
    expect(spawn.mock.calls[0]![1]).not.toContain('resume');
    expect(spawn.mock.calls[0]![1]).not.toContain('submit');
    const busy = await call(session, 'POST', target, {});
    expect(busy.status).toBe(409);
    // SRI-126: the refusal names the run, so the page can offer Cancel there.
    expect(busy.json()).toMatchObject({ error: 'This application is already running or queued', runs: [{ appId: seeded.appId, kind: 'refill', state: 'running' }] });
    child.finish(0, '{"status":"review"}\n');
    expect((await call(session, 'GET', '/api/jobs/current')).json()).toMatchObject({ job: { kind: 'refill', state: 'finished', status: 'review' } });
  });

  it('refuses to re-fill an application that is current, submitted or unknown', async () => {
    const { session, spawn } = await open();
    const target = `/api/applications/${seeded.appId}/refill`;
    await filledWith(await fresh());
    const current = await call(session, 'POST', target, {});
    expect(current.status).toBe(409);
    expect(current.json()).toEqual({ error: 'Only an open application filled from an older profile can be filled again' });
    await filledWith(`p2:${'1'.repeat(64)}`);
    await new Tracker(seeded.home).mark(seeded.appId, 'submitted', { source: 'cli' });
    expect((await call(session, 'POST', target, {})).status).toBe(409);
    expect((await call(session, 'POST', `/api/applications/${'f'.repeat(64)}/refill`, {})).status).toBe(404);
    expect(spawn).not.toHaveBeenCalled();
  });
});
