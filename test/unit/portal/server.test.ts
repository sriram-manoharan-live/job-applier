/* eslint-disable @typescript-eslint/no-explicit-any -- JSON replies are asserted on loosely */
import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { fileSource } from '../../../src/profile/index.ts';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, memorySink, stringLeaves } from '../../../src/log/index.ts';
import { CSP, JobRunner, startPortal, type Portal } from '../../../src/portal/index.ts';
import { HttpError } from '../../../src/portal/http.ts';
import type { Spawner } from '../../../src/portal/jobs.ts';
import { STATUSES, Tracker, TRANSITIONS } from '../../../src/tracker/index.ts';
import type { RunMode } from '../../../src/types.ts';
import { syntheticProfile } from '../profile/fixture.ts';
import { call, fakeChild, PNG, QUESTIONS, seedHome, send, signIn, type Seeded } from './helpers.ts';

const TOKEN = 'launch-token-for-tests-0123456789abcdefghijk';

let portal: Portal | undefined;
let seeded: Seeded;
afterEach(async () => {
  await portal?.close();
  portal = undefined;
  await rm(seeded.home.root, { recursive: true, force: true });
});

async function open(options: { questions?: typeof QUESTIONS; mode?: RunMode; headless?: boolean } = {}) {
  seeded = await seedHome(options.questions);
  const log = memorySink();
  const child = fakeChild();
  const spawn = vi.fn<Spawner>(() => child.child);
  const runner = new JobRunner({ spawn });
  portal = await startPortal({
    home: seeded.home, profileSource: fileSource(seeded.profilePath), mode: options.mode ?? 'dry-run', token: TOKEN,
    headless: options.headless ?? false,
    logger: createLogger({ sink: log, sensitiveValues: stringLeaves(syntheticProfile()) }),
    runner,
  });
  return { portal, log, child, spawn, runner, session: await signIn(portal.url) };
}

const profileOnDisk = async () => JSON.parse(await readFile(seeded.profilePath, 'utf8')) as Record<string, any>;

describe('the portal server', () => {
  it('listens on loopback only and prints a one-time link', async () => {
    const { portal } = await open();
    expect(portal.origin).toBe(`http://127.0.0.1:${portal.port}`);
    expect(portal.url).toBe(`${portal.origin}/?token=${TOKEN}`);
  });

  it('exchanges the launch token once for an HttpOnly, SameSite=Strict cookie', async () => {
    seeded = await seedHome();
    // The default request log is stderr.
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    portal = await startPortal({ home: seeded.home, profileSource: fileSource(seeded.profilePath), mode: 'dry-run', token: TOKEN });
    expect((await send(portal.port, { path: '/?token=wrong' })).status).toBe(401);
    const first = await send(portal.port, { path: `/?token=${TOKEN}` });
    expect(first.status).toBe(303);
    expect(first.headers.location).toBe('/');
    expect(first.headers['set-cookie']![0]).toMatch(/^ja_portal_[\da-f]{12}=[\w-]{43}; HttpOnly; SameSite=Strict; Path=\/$/);
    expect((await send(portal.port, { path: `/?token=${TOKEN}` })).status).toBe(401);
    expect(stderr.mock.calls.map(([line]) => String(line)).join('')).toContain('"msg":"GET /?token 303"');
    stderr.mockRestore();
  });

  it('refuses every request without the session cookie, assets included', async () => {
    const { portal, session } = await open();
    for (const target of ['/', '/app.ts', '/api/session', '/api/applications', `/api/applications/${seeded.appId}/screenshots/1`]) {
      const reply = await send(portal.port, { path: target });
      expect(reply.status, target).toBe(401);
      expect(reply.json()).toEqual({ error: 'Not signed in; open the address `apply portal` printed' });
    }
    const forged = await call({ ...session, cookie: `${session.cookie.split('=')[0]!}=forged` }, 'GET', '/api/applications');
    expect(forged.status).toBe(401);
    const post = await call({ ...session, cookie: '' }, 'POST', `/api/applications/${seeded.appId}/status`, { status: 'withdrawn' });
    expect(post.status).toBe(401);
  });

  it('refuses a foreign Host or Origin even with the cookie (DNS rebinding, cross-site)', async () => {
    const { session } = await open();
    for (const headers of [
      { host: `evil.example:${session.port}` }, { host: `localhost:${session.port}` },
      { origin: 'http://evil.example' }, { 'sec-fetch-site': 'cross-site' },
    ]) {
      expect((await call(session, 'GET', '/api/applications', undefined, headers)).status).toBe(403);
    }
    const noOrigin = await call(session, 'POST', `/api/applications/${seeded.appId}/status`, { status: 'withdrawn' }, { origin: undefined });
    expect(noOrigin.status).toBe(403);
    expect(noOrigin.json()).toEqual({ error: 'Forbidden origin' });
    expect((await new Tracker(seeded.home).get(seeded.appId)).status).toBe('draft');
  });

  it('refuses a write with a missing or wrong CSRF token, or not JSON', async () => {
    const { session } = await open();
    const target = `/api/applications/${seeded.appId}/status`;
    expect((await call(session, 'POST', target, { status: 'withdrawn' }, { 'x-csrf-token': undefined })).status).toBe(403);
    expect((await call(session, 'POST', target, { status: 'withdrawn' }, { 'x-csrf-token': 'x'.repeat(43) })).json())
      .toEqual({ error: 'Missing or wrong CSRF token' });
    expect((await call(session, 'POST', target, { status: 'withdrawn' }, { 'content-type': 'text/plain' })).status).toBe(415);
    expect((await call(session, 'POST', target, { status: 'withdrawn' }, { 'content-type': undefined })).status).toBe(415);
    expect((await new Tracker(seeded.home).get(seeded.appId)).status).toBe('draft');
  });

  it('sends the strict CSP and hardening headers on every response', async () => {
    const { portal, session } = await open();
    for (const reply of [
      await send(portal.port, { path: '/' }),
      await call(session, 'GET', '/'),
      await call(session, 'GET', '/api/nothing'),
      await send(portal.port, { path: '/', headers: { host: 'evil.example' } }),
    ]) {
      expect(reply.headers['content-security-policy']).toBe(CSP);
      expect(reply.headers).toMatchObject({
        'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer',
        'cache-control': 'no-store', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-resource-policy': 'same-origin',
      });
    }
    expect(CSP).toContain("default-src 'none'");
    expect(CSP).not.toMatch(/https?:|\*|unsafe/);
  });

  it('reports an unreadable profile as dummy in the session, so the page claims no real run [SRI-127]', async () => {
    const { session } = await open();
    await writeFile(seeded.profilePath, '{', { mode: 0o600 });
    expect((await call(session, 'GET', '/api/session')).json()['dummy']).toBe(true);
  });

  it('serves the page and its assets from the repository, and the session to the page', async () => {
    const { session } = await open();
    const page = await call(session, 'GET', '/');
    expect(page.headers['content-type']).toBe('text/html; charset=utf-8');
    expect(page.body.toString()).toContain('<script type="module" src="/app.ts">');
    expect((await call(session, 'GET', '/app.ts')).headers['content-type']).toBe('text/javascript; charset=utf-8');
    expect((await call(session, 'GET', '/api/session')).json()).toEqual({
      csrf: session.csrf, mode: 'dry-run', dryRun: true, dummy: false, liveAnswers: false, statuses: [...STATUSES], transitions: TRANSITIONS,
    });
  });

  it('answers 404 and 405, and bounds request bodies', async () => {
    const { session } = await open();
    expect((await call(session, 'GET', '/api/nothing')).status).toBe(404);
    expect((await call(session, 'POST', '/api/applications', {})).status).toBe(405);
    expect((await call(session, 'DELETE', `/api/applications/${seeded.appId}`)).status).toBe(405);
    // Only POST and PUT change anything: a HEAD without an Origin is not refused as cross-site.
    expect((await send(session.port, { method: 'HEAD', path: '/api/applications', headers: { cookie: session.cookie } })).status).toBe(405);
    expect((await send(session.port, {
      method: 'PUT', path: '/api/answers', body: Buffer.alloc(1024 * 1024 + 1, 0x20),
      headers: { cookie: session.cookie, origin: `http://127.0.0.1:${session.port}`, 'x-csrf-token': session.csrf, 'content-type': 'application/json' },
    })).status).toBe(413);
    const invalid = await send(session.port, {
      method: 'PUT', path: '/api/answers', body: '{',
      headers: { cookie: session.cookie, origin: `http://127.0.0.1:${session.port}`, 'x-csrf-token': session.csrf, 'content-type': 'application/json' },
    });
    expect(invalid.json()).toEqual({ error: 'Request body is not valid JSON' });
  });

  it('answers 500 without detail when something unexpected fails', async () => {
    const { session } = await open();
    await writeFile(path.join(seeded.home.root, 'tracker.json'), JSON.stringify({ schemaVersion: 9, applications: [] }), { mode: 0o600 });
    const reply = await call(session, 'GET', '/api/applications');
    expect(reply.status).toBe(500);
    expect(reply.json()).toEqual({ error: 'Internal error' });
    expect((await call(session, 'GET', `/api/applications/${seeded.appId}`)).json()).toEqual({ error: 'Internal error' });
  });

  it('logs the method, route pattern and status only (R24)', async () => {
    const { log, session } = await open();
    await call(session, 'GET', `/api/applications/${seeded.appId}`);
    await call(session, 'POST', `/api/applications/${seeded.appId}/answers`, { answers: { secret: 'Taylor' } });
    await call(session, 'GET', '/api/applications?status=draft');
    await call(session, 'DELETE', '/api/x');
    await call(session, 'GET', '/api/nothing');
    const messages = log.lines.map((line) => (JSON.parse(line) as { msg: string }).msg);
    expect(messages).toEqual([
      'GET /?token 303', 'GET /api/session 200',
      'GET /api/applications/:id 200', 'POST /api/applications/:id/answers 409', 'GET /api/applications 200',
      'OTHER unmatched 405', 'GET unmatched 404',
    ]);
    const all = log.lines.join('\n');
    for (const secret of [TOKEN, seeded.appId, session.csrf, session.cookie.split('=')[1]!, 'Taylor', 'draft']) {
      expect(all).not.toContain(secret);
    }
  });
});

describe('GET /api/applications', () => {
  it('lists tracked applications without timelines, filtered by status', async () => {
    const { session } = await open();
    const { applications } = (await call(session, 'GET', '/api/applications')).json() as { applications: any[] };
    expect(applications).toEqual([expect.objectContaining({ appId: seeded.appId, status: 'draft', company: 'acme' })]);
    expect(applications[0]).not.toHaveProperty('events');
    expect((await call(session, 'GET', '/api/applications?status=offer')).json()).toEqual({ applications: [] });
    expect((await call(session, 'GET', '/api/applications?status=bogus')).json()).toEqual({ error: 'Unknown status' });
    // Everything after the first `?` is the query, a second `?` included.
    expect((await call(session, 'GET', '/api/applications?x=?&status=offer')).json()).toEqual({ applications: [] });
  });
});

describe('GET /api/applications/:id', () => {
  it('returns the timeline, progress and screenshots, by full ID or prefix', async () => {
    const { session } = await open({ questions: QUESTIONS });
    const detail = (await call(session, 'GET', `/api/applications/${seeded.appId.slice(0, 12)}`)).json() as any;
    expect(detail.application.appId).toBe(seeded.appId);
    expect(detail.application.events[0]).toMatchObject({ type: 'created' });
    expect(detail.progress).toMatchObject({ pendingQuestions: QUESTIONS, finished: false, mode: 'dry-run' });
    expect(detail.screenshots).toEqual([{ n: 1, step: 'start' }, { n: 2, step: 'review' }]);
  });

  it('shows no progress when the stored state is unreadable, and 404 for an unknown ID', async () => {
    const { session } = await open();
    await writeFile(seeded.store.paths(seeded.appId).state, '{', { mode: 0o600 });
    expect((await call(session, 'GET', `/api/applications/${seeded.appId}`)).json()).toMatchObject({ progress: null });
    const unknown = await call(session, 'GET', `/api/applications/${'f'.repeat(64)}`);
    expect(unknown.status).toBe(404);
    expect((await call(session, 'GET', '/api/applications/abc')).status).toBe(404);
  });
});

describe('POST /api/applications/:id/status', () => {
  it('moves the application and records a portal event with the note', async () => {
    const { session } = await open();
    const reply = await call(session, 'POST', `/api/applications/${seeded.appId}/status`, { status: 'withdrawn', note: 'Found another role' });
    expect(reply.status).toBe(200);
    expect((reply.json() as any).application.status).toBe('withdrawn');
    const entry = await new Tracker(seeded.home).get(seeded.appId);
    expect(entry.events.at(-1)).toMatchObject({ type: 'mark', source: 'portal', status: 'withdrawn', note: 'Found another role' });
  });

  it.each([
    [{ status: 'offer' }, 409, /Cannot move/],
    [{ status: 'bogus' }, 400, /^Unknown status$/],
    [{ status: 3 }, 400, /status must be a string/],
    [{ status: 'withdrawn', note: 4 }, 400, /note must be a string/],
    [{ status: 'withdrawn', note: 'x'.repeat(501) }, 400, /A note must be/],
    [[], 400, /must be a JSON object/],
  ])('refuses %j', async (body, status, error) => {
    const { session } = await open();
    const reply = await call(session, 'POST', `/api/applications/${seeded.appId}/status`, body);
    expect(reply.status).toBe(status);
    expect((reply.json() as { error: string }).error).toMatch(error);
    expect((await new Tracker(seeded.home).get(seeded.appId)).status).toBe('draft');
  });

  it('404s for an unknown application', async () => {
    const { session } = await open();
    expect((await call(session, 'POST', `/api/applications/${'f'.repeat(64)}/status`, { status: 'withdrawn' })).status).toBe(404);
  });
});

describe('GET /api/applications/:id/screenshots/:n', () => {
  it('serves the PNG of that step', async () => {
    const { session } = await open();
    const reply = await call(session, 'GET', `/api/applications/${seeded.appId}/screenshots/2`);
    expect(reply.status).toBe(200);
    expect(reply.headers['content-type']).toBe('image/png');
    expect(reply.body.equals(PNG)).toBe(true);
  });

  it.each([
    '9', '..', '%2e%2e', '..%2f..%2fprofile.json', '%2F..%2F..%2Ftracker.json', '1%00', '..%5c..%5cprofile.json', '01-start.png', '-1',
  ])('refuses %s', async (n) => {
    const { session } = await open();
    const reply = await call(session, 'GET', `/api/applications/${seeded.appId}/screenshots/${n}`);
    expect(reply.status).toBe(404);
    expect(reply.headers['content-type']).toBe('application/json; charset=utf-8');
  });

  it('refuses a traversal through the application ID', async () => {
    const { session } = await open();
    for (const id of ['..%2F..', '..', `${seeded.appId}%2F..%2F..`, 'f'.repeat(64)]) {
      expect((await call(session, 'GET', `/api/applications/${id}/screenshots/1`)).status).toBe(404);
    }
  });
});

describe('POST /api/applications/:id/answers', () => {
  it('checks the answers against the pending questions and saves them to the answers bank', async () => {
    const { session } = await open({ questions: QUESTIONS });
    const reply = await call(session, 'POST', `/api/applications/${seeded.appId}/answers`, { answers: { years_experience: 7, relocate: 'no' } });
    expect(reply.json()).toEqual({ saved: ['years_experience', 'relocate'] });
    expect((await profileOnDisk())['answers']).toEqual({ 'years experience': '7', relocate: 'No' });
    expect((await stat(seeded.profilePath)).mode & 0o777).toBe(0o600);
  });

  it.each([
    [{ answers: { relocate: 'No' } }, /"years_experience" is required/],
    [{ answers: { years_experience: '3', relocate: 'Maybe' } }, /must be one of the listed options/],
    [{ answers: { unknown: 'x' } }, /not a pending question/],
    [{ answers: [] }, /must be a JSON object/],
  ])('refuses %j and saves nothing', async (body, error) => {
    const { session } = await open({ questions: QUESTIONS });
    const reply = await call(session, 'POST', `/api/applications/${seeded.appId}/answers`, body);
    expect(reply.status).toBe(400);
    expect((reply.json() as { error: string }).error).toMatch(error);
    expect((await profileOnDisk())['answers']).toBeUndefined();
  });

  it('refuses a body that is not an object', async () => {
    const { session } = await open({ questions: QUESTIONS });
    expect((await call(session, 'POST', `/api/applications/${seeded.appId}/answers`, 'x')).status).toBe(400);
  });

  it('refuses when nothing is pending, the application is finished, or it has no stored progress', async () => {
    const { session } = await open();
    const target = `/api/applications/${seeded.appId}/answers`;
    expect((await call(session, 'POST', target, { answers: {} })).json()).toEqual({ error: 'No questions are pending' });
    await seeded.store.update(seeded.appId, { finished: true, lastResult: { status: 'submitted', step: 'submit' } });
    expect((await call(session, 'POST', target, { answers: {} })).json()).toEqual({ error: 'This application is finished' });
    await rm(seeded.store.paths(seeded.appId).state);
    expect((await call(session, 'POST', target, { answers: {} })).status).toBe(404);
  });

  it('refuses answers and Resume for an application marked submitted by hand while its progress is unfinished', async () => {
    const { session, spawn } = await open({ questions: QUESTIONS });
    await new Tracker(seeded.home).mark(seeded.appId, 'submitted', { source: 'cli' });
    for (const [target, body] of [['answers', { answers: { years_experience: 7, relocate: 'no' } }], ['resume', {}]] as const) {
      const reply = await call(session, 'POST', `/api/applications/${seeded.appId}/${target}`, body);
      expect(reply.status).toBe(409);
      expect(reply.json()).toEqual({ error: 'This application is finished' });
    }
    expect(spawn).not.toHaveBeenCalled();
    expect(((await profileOnDisk())['answers'] ?? {})).toEqual({});
  });
});

describe('POST /api/applications/:id/resume and GET /api/jobs/current', () => {
  it('starts `apply resume` in the background with the profile, one job at a time', async () => {
    const { session, spawn, child } = await open();
    expect((await call(session, 'GET', '/api/jobs/current')).json()).toEqual({ job: null });
    const reply = await call(session, 'POST', `/api/applications/${seeded.appId}/resume`, {});
    expect(reply.status).toBe(202);
    expect(reply.json()).toEqual({ job: { id: expect.stringMatching(/^[a-f0-9]{32}$/), queuedAt: expect.any(String), startedAt: expect.any(String), appId: seeded.appId, kind: 'resume', mode: 'dry-run', state: 'running', host: 'boards.jobhost.test' } });
    expect(spawn).toHaveBeenCalledWith(process.execPath, expect.arrayContaining([
      'resume', seeded.appId, '--json', '--profile', path.resolve(seeded.profilePath),
    ]));
    expect(spawn.mock.calls[0]).not.toContain('--live');
    expect((await call(session, 'POST', `/api/applications/${seeded.appId}/resume`, {})).status).toBe(409);
    child.finish(0, '{"status":"review"}\n');
    expect((await call(session, 'GET', '/api/jobs/current')).json()).toEqual({
      job: { id: expect.stringMatching(/^[a-f0-9]{32}$/), queuedAt: expect.any(String), startedAt: expect.any(String), appId: seeded.appId, kind: 'resume', mode: 'dry-run', state: 'finished', exitCode: 0, status: 'review', host: 'boards.jobhost.test' },
    });
  });

  it('passes --headless when asked, and --live only for an application recorded as real, whatever the portal\'s own mode', async () => {
    const { session, spawn } = await open({ mode: 'live', headless: true });
    await call(session, 'POST', `/api/applications/${seeded.appId}/resume`, {});
    expect(spawn.mock.calls[0]![1]).toEqual(expect.arrayContaining(['--headless']));
    expect(spawn.mock.calls[0]![1]).not.toContain('--live');
  });

  it('resumes a real application with --live and reports its mode', async () => {
    const { session, spawn } = await open();
    const file = seeded.store.paths(seeded.appId).state;
    await writeFile(file, JSON.stringify({ ...JSON.parse(await readFile(file, 'utf8')), mode: 'live' }), { mode: 0o600 });
    const reply = await call(session, 'POST', `/api/applications/${seeded.appId}/resume`, {});
    expect(reply.json()['job']).toMatchObject({ mode: 'live' });
    expect(spawn.mock.calls[0]![1]).toContain('--live');
  });

  it('needs the pending questions answered, then hands the answers to the run in a private file removed afterwards', async () => {
    const { session, spawn, child } = await open({ questions: QUESTIONS });
    const target = `/api/applications/${seeded.appId}/resume`;
    expect((await call(session, 'POST', target, {})).json()).toEqual({ error: 'Answer the pending questions first' });
    await call(session, 'POST', `/api/applications/${seeded.appId}/answers`, { answers: { years_experience: '7' } });
    expect((await call(session, 'POST', target, {})).status).toBe(202);
    const args = spawn.mock.calls[0]![1] as string[];
    const file = args[args.indexOf('--answers') + 1]!;
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ years_experience: '7' });
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await stat(path.dirname(file))).mode & 0o777).toBe(0o700);
    child.finish(0);
    await vi.waitFor(async () => expect(await stat(path.dirname(file)).catch(() => undefined)).toBeUndefined(), { timeout: 10_000 });
  });
});


describe('resume clean-up', () => {
  const answersDirs = async () => (await readdir(seeded.home.root)).filter((name) => name.startsWith('portal-answers-'));

  it('removes the answers file and keeps the answers when another run started first', async () => {
    const { session, runner, spawn } = await open({ questions: QUESTIONS });
    await call(session, 'POST', `/api/applications/${seeded.appId}/answers`, { answers: { years_experience: '7' } });
    // A second resume that won the race while this one wrote its file.
    vi.spyOn(runner, 'start').mockImplementationOnce(() => { throw new HttpError(409, 'Another application is already running'); });
    const target = `/api/applications/${seeded.appId}/resume`;
    expect((await call(session, 'POST', target, {})).status).toBe(409);
    expect(await answersDirs()).toEqual([]);
    expect((await call(session, 'POST', target, {})).status).toBe(202);
    expect(spawn).toHaveBeenCalledOnce();
  });

  it('stops a running resume and removes its answers file when the portal closes', async () => {
    const { session, child } = await open({ questions: QUESTIONS });
    await call(session, 'POST', `/api/applications/${seeded.appId}/answers`, { answers: { years_experience: '7' } });
    expect((await call(session, 'POST', `/api/applications/${seeded.appId}/resume`, {})).status).toBe(202);
    expect(await answersDirs()).toHaveLength(1);
    await portal!.close();
    portal = undefined;
    expect(child.child.kill).toHaveBeenCalledWith('SIGTERM');
    expect(await answersDirs()).toEqual([]);
  });

  it('starts no run for a resume still in flight when the portal closes', async () => {
    const { session, runner, spawn } = await open({ questions: QUESTIONS });
    await call(session, 'POST', `/api/applications/${seeded.appId}/answers`, { answers: { years_experience: '7' } });
    // The portal closes while the request writes its answers file: the start that follows is refused.
    const start = runner.start.bind(runner);
    vi.spyOn(runner, 'start').mockImplementationOnce((...args) => { void runner.stop(); return start(...args); });
    expect((await call(session, 'POST', `/api/applications/${seeded.appId}/resume`, {})).json()).toEqual({ error: 'The portal is closing' });
    expect(spawn).not.toHaveBeenCalled();
    expect(await answersDirs()).toEqual([]);
  });

  it('asks again when the pending questions changed after they were answered', async () => {
    const { session, spawn } = await open({ questions: QUESTIONS });
    await call(session, 'POST', `/api/applications/${seeded.appId}/answers`, { answers: { years_experience: '7' } });
    // A resume from the terminal stopped at a different question.
    await seeded.store.update(seeded.appId, { pendingQuestions: [{ ...QUESTIONS[0]!, key: 'start_date', label: 'Start date' }] });
    const target = `/api/applications/${seeded.appId}/resume`;
    expect((await call(session, 'POST', target, {})).json()).toEqual({ error: 'The pending questions have changed; answer them again' });
    expect((await call(session, 'POST', target, {})).json()).toEqual({ error: 'Answer the pending questions first' });
    expect(spawn).not.toHaveBeenCalled();
    expect(await answersDirs()).toEqual([]);
  });
});

describe('resume answers', () => {
  it('forgets answered questions when the answer bank or the profile is replaced', async () => {
    const { session, spawn } = await open({ questions: QUESTIONS });
    const target = `/api/applications/${seeded.appId}/resume`;
    for (const change of [['/api/answers', { answers: {} }], ['/api/profile', { profile: syntheticProfile() }]] as const) {
      await call(session, 'POST', `/api/applications/${seeded.appId}/answers`, { answers: { years_experience: '7' } });
      expect((await call(session, 'PUT', change[0], change[1])).status).toBe(200);
      expect((await call(session, 'POST', target, {})).json()).toEqual({ error: 'Answer the pending questions first' });
    }
    expect(spawn).not.toHaveBeenCalled();
  });

  it('resumes without answers when every pending question is optional', async () => {
    const { session, spawn } = await open({ questions: [QUESTIONS[1]!] });
    expect((await call(session, 'POST', `/api/applications/${seeded.appId}/resume`, {})).status).toBe(202);
    const args = spawn.mock.calls[0]![1] as string[];
    expect(args).toContain('--answers');
  });
});

describe('GET/PUT /api/profile', () => {
  it('returns the stored profile and saves a valid one atomically with mode 0600', async () => {
    const { session } = await open();
    expect((await call(session, 'GET', '/api/profile')).json()).toEqual({ profile: syntheticProfile() });
    const next = syntheticProfile({ links: { github: 'https://github.example/taylor' } });
    expect((await call(session, 'PUT', '/api/profile', { profile: next })).json()).toEqual({ profile: next });
    expect(await profileOnDisk()).toEqual(next);
    expect((await stat(seeded.profilePath)).mode & 0o777).toBe(0o600);
  });

  it('refuses an invalid profile with paths and reasons only, and keeps the old one', async () => {
    const { session } = await open();
    const invalid = syntheticProfile({ contact: { email: 'not-an-email-SECRET', phone: '1' } });
    const reply = await call(session, 'PUT', '/api/profile', { profile: invalid });
    expect(reply.status).toBe(400);
    expect(reply.json()).toEqual({ error: 'Invalid profile', issues: [{ path: 'contact.email', message: 'expected an email address' }] });
    expect(reply.body.toString()).not.toContain('SECRET');
    expect(await profileOnDisk()).toEqual(syntheticProfile());
    expect((await call(session, 'PUT', '/api/profile', { profile: 'x' })).status).toBe(400);
  });

  it('reports a stored profile that is not JSON', async () => {
    const { session } = await open();
    await writeFile(seeded.profilePath, 'nope');
    expect((await call(session, 'GET', '/api/profile')).json()).toEqual({ error: 'The stored profile is not a JSON object' });
  });
});

describe('GET/PUT /api/answers', () => {
  it('replaces the answers bank with normalized keys', async () => {
    const { session } = await open();
    expect((await call(session, 'GET', '/api/answers')).json()).toEqual({ answers: {}, usedBy: {}, 'ai-draft-approved': [] });
    const reply = await call(session, 'PUT', '/api/answers', { answers: { 'Years of Experience?': '7', relocate: true, langs: ['Go', 'TS'] } });
    const answers = { 'years of experience': '7', relocate: true, langs: ['Go', 'TS'] };
    expect(reply.json()).toEqual({ answers });
    expect((await call(session, 'GET', '/api/answers')).json()).toEqual({ answers, usedBy: {}, 'ai-draft-approved': [] });
    expect((await profileOnDisk())['person']).toEqual(syntheticProfile()['person']);
  });

  it.each([
    [{ answers: { '???': 'x' } }, 'An answer has an empty key'],
    [{ answers: { 'a b': 'x', a_b: 'y' } }, 'Two answers are for the same question'],
    [{ answers: { a: { nested: 1 } } }, 'An answer is invalid'],
    [{ answers: 'x' }, 'Request body must be a JSON object'],
  ])('refuses %j', async (body, error) => {
    const { session } = await open();
    expect((await call(session, 'PUT', '/api/answers', body)).json()).toEqual({ error });
    expect(await profileOnDisk()).toEqual(syntheticProfile());
  });
});
