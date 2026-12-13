/* eslint-disable @typescript-eslint/no-explicit-any -- JSON replies are asserted on loosely */
import { spawn, type ChildProcess } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Tracker } from '../../src/tracker/index.ts';
import { call, PNG, QUESTIONS, seedHome, send, signIn, type Seeded, type Session } from '../unit/portal/helpers.ts';

const BIN = fileURLToPath(new URL('../../bin/apply.ts', import.meta.url));

let seeded: Seeded;
let child: ChildProcess;
let stderr = '';
let url: string;
let session: Session;

/** `apply portal --no-open`, as the candidate runs it, against a temp home. */
beforeAll(async () => {
  seeded = await seedHome(QUESTIONS);
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', BIN, 'portal', '--no-open', '--profile', seeded.profilePath], {
    env: { ...process.env, JOB_APPLIER_HOME: seeded.home.root }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr!.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
  await vi.waitFor(() => {
    const found = /Portal running at (\S+)/.exec(stderr);
    if (!found) throw new Error(`no URL yet: ${stderr}`);
    url = found[1]!;
  }, { timeout: 30_000, interval: 100 });
  session = await signIn(url);
});

afterAll(async () => {
  if (child.exitCode === null) {
    child.kill('SIGTERM');
    await new Promise((resolve) => child.once('exit', resolve));
  }
  await rm(seeded.home.root, { recursive: true, force: true });
});

const app = () => `/api/applications/${seeded.appId}`;

describe('apply portal over HTTP', () => {
  it('listens on 127.0.0.1 and accepts the link exactly once', async () => {
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/\?token=[\w-]{43}$/);
    const { port, pathname, search } = new URL(url);
    expect((await send(Number(port), { path: `${pathname}${search}` })).status).toBe(401);
  });

  it('rejects requests without the cookie, with a bad CSRF token, or from a foreign Host/Origin', async () => {
    expect((await send(session.port, { path: '/api/applications' })).status).toBe(401);
    expect((await call(session, 'POST', `${app()}/status`, { status: 'withdrawn' }, { 'x-csrf-token': 'bad' })).status).toBe(403);
    expect((await call(session, 'GET', '/api/applications', undefined, { host: `rebind.example:${session.port}` })).status).toBe(403);
    expect((await call(session, 'POST', `${app()}/status`, { status: 'withdrawn' }, { origin: 'http://evil.example' })).status).toBe(403);
    // Another server on 127.0.0.1 shares the cookie (cookies ignore ports) but not the origin.
    const otherPort = `http://127.0.0.1:${session.port === 65535 ? 1 : session.port + 1}`;
    expect((await call(session, 'POST', `${app()}/status`, { status: 'withdrawn' }, { origin: otherPort })).status).toBe(403);
    expect((await call(session, 'GET', '/api/applications', undefined, { 'sec-fetch-site': 'same-site' })).status).toBe(403);
    expect((await new Tracker(seeded.home).get(seeded.appId)).status).toBe('needs-input');
  });

  it('serves the page with the strict CSP', async () => {
    const page = await call(session, 'GET', '/');
    expect(page.status).toBe(200);
    expect(page.headers['content-security-policy']).toContain("default-src 'none'");
    expect((await call(session, 'GET', '/app.css')).status).toBe(200);
  });

  it('GET /api/applications and /api/applications/:id', async () => {
    const list = (await call(session, 'GET', '/api/applications?status=needs-input')).json() as any;
    expect(list.applications.map((entry: any) => entry.appId)).toEqual([seeded.appId]);
    const detail = (await call(session, 'GET', app())).json() as any;
    expect(detail.progress.pendingQuestions).toEqual(QUESTIONS);
    expect(detail.screenshots).toHaveLength(2);
  });

  it('GET /api/applications/:id/screenshots/:n, refusing traversal', async () => {
    const shot = await call(session, 'GET', `${app()}/screenshots/1`);
    expect(shot.headers['content-type']).toBe('image/png');
    expect(shot.body.equals(PNG)).toBe(true);
    for (const n of ['..%2f..%2f..%2fprofile.json', '%2e%2e', '3']) {
      expect((await call(session, 'GET', `${app()}/screenshots/${n}`)).status).toBe(404);
    }
    expect((await call(session, 'GET', '/api/applications/..%2f..%2ftracker.json/screenshots/1')).status).toBe(404);
  });

  it('GET/PUT /api/profile and /api/answers', async () => {
    const { profile } = (await call(session, 'GET', '/api/profile')).json() as any;
    profile.links = { github: 'https://github.example/taylor' };
    expect((await call(session, 'PUT', '/api/profile', { profile })).status).toBe(200);
    expect((await call(session, 'PUT', '/api/answers', { answers: { 'Start date': '2027-01-04' } })).json())
      .toEqual({ answers: { 'start date': '2027-01-04' } });
    expect((await call(session, 'GET', '/api/answers')).json()).toEqual({ answers: { 'start date': '2027-01-04' }, usedBy: {}, 'ai-draft-approved': [] });
    const stored = JSON.parse(await readFile(seeded.profilePath, 'utf8'));
    expect(stored.links).toEqual({ github: 'https://github.example/taylor' });
  });

  it('POST …/answers then …/resume runs `apply resume` in the background and reports how it ended', async () => {
    expect((await call(session, 'POST', `${app()}/resume`, {})).status).toBe(409);
    const answered = await call(session, 'POST', `${app()}/answers`, { answers: { years_experience: '7', relocate: 'Yes' } });
    expect(answered.json()).toEqual({ saved: ['years_experience', 'relocate'] });
    expect((await call(session, 'POST', `${app()}/resume`, {})).status).toBe(202);
    // The stored application was filled with another profile, so the real CLI refuses it before any browser starts.
    await vi.waitFor(async () => {
      expect((await call(session, 'GET', '/api/jobs/current')).json()).toMatchObject({
        job: { appId: seeded.appId, state: 'finished', status: 'error', exitCode: 1 },
      });
    }, { timeout: 30_000, interval: 200 });
  });

  it('POST …/status records the move in the tracker as a portal event', async () => {
    const moved = await call(session, 'POST', `${app()}/status`, { status: 'withdrawn', note: 'Took another offer' });
    expect((moved.json() as any).application.status).toBe('withdrawn');
    const tracker = JSON.parse(await readFile(`${seeded.home.root}/tracker.json`, 'utf8'));
    expect(tracker.applications[0].events.at(-1)).toMatchObject({ source: 'portal', status: 'withdrawn' });
  });

  it('logs routes and statuses only, never the token or any profile value', () => {
    expect(stderr).toContain('POST /api/applications/:id/status 200');
    const token = new URL(url).searchParams.get('token')!;
    const logLines = stderr.split('\n').filter((line) => line.startsWith('{'));
    expect(logLines.length).toBeGreaterThan(10);
    for (const secret of [token, seeded.appId, 'Taylor', 'taylor@example.com', 'Took another offer', '2027-01-04']) {
      expect(logLines.join('\n')).not.toContain(secret);
    }
  });

  it('stops on SIGTERM', async () => {
    child.kill('SIGTERM');
    const code = await new Promise((resolve) => child.once('exit', resolve));
    expect(code).toBe(0);
    await expect(send(session.port, { path: '/' })).rejects.toThrow();
  });
});
