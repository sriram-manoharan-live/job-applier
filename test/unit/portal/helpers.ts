import { EventEmitter } from 'node:events';
import { request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { vi } from 'vitest';
import { ensureHome, type HomePaths } from '../../../src/home/layout.ts';
import { ApplicationStore } from '../../../src/state/index.ts';
import { Tracker } from '../../../src/tracker/index.ts';
import type { PendingQuestion } from '../../../src/types.ts';
import { syntheticProfile } from '../profile/fixture.ts';

export const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001', 'hex');

export interface Seeded {
  home: HomePaths;
  profilePath: string;
  appId: string;
  store: ApplicationStore;
}

/** A temp home with the synthetic profile and one tracked Greenhouse application with two screenshots. */
export async function seedHome(questions: PendingQuestion[] = []): Promise<Seeded> {
  const home = await ensureHome(await mkdtemp(path.join(tmpdir(), 'ja-portal-')));
  const profilePath = path.join(home.root, 'profile.json');
  await writeFile(profilePath, JSON.stringify(syntheticProfile()), { mode: 0o600 });
  const store = new ApplicationStore(home);
  const state = await store.create({
    target: { ats: 'greenhouse', jobId: '42', boardToken: 'acme', applyUrl: 'https://boards.jobhost.test/acme/jobs/42' },
    mode: 'dry-run', profileFingerprint: `p2:${'1'.repeat(64)}`, currentStep: 'start',
  });
  if (questions.length) {
    await store.update(state.appId, { pendingQuestions: questions, lastResult: { status: 'needs-input', step: 'fill' } });
  }
  const shots = store.paths(state.appId).screenshots;
  await writeFile(path.join(shots, '01-start.png'), PNG, { mode: 0o600 });
  await writeFile(path.join(shots, '02-review.png'), PNG, { mode: 0o600 });
  await new Tracker(home).upsert((await store.load(state.appId))!);
  return { home, profilePath, appId: state.appId, store };
}

export const QUESTIONS: PendingQuestion[] = [
  { key: 'years_experience', label: 'Years of experience', type: 'text', required: true },
  { key: 'relocate', label: 'Willing to relocate?', type: 'select', options: ['Yes', 'No'], required: false },
];

/** A child process the test finishes by hand. */
export function fakeChild() {
  const finish = (code: number | null, output = '') => {
    child.stdout.end(output);
    child.emit('close', code);
  };
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    /** A killed child ends at once, like one that exits on SIGTERM. */
    kill: vi.fn<(signal?: NodeJS.Signals) => boolean>(() => { setImmediate(() => finish(null)); return true; }),
  });
  return { child, finish };
}

export interface Reply {
  status: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
  json: () => Record<string, unknown>;
}

/** A raw HTTP request, so Host and Origin can be anything (fetch would not allow it). */
export function send(port: number, options: {
  method?: string; path: string; headers?: Record<string, string | undefined>; body?: string | Buffer;
}): Promise<Reply> {
  const headers: Record<string, string> = { host: `127.0.0.1:${port}` };
  for (const [name, value] of Object.entries(options.headers ?? {})) {
    if (value === undefined) delete headers[name];
    else headers[name] = value;
  }
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method: options.method ?? 'GET', path: options.path, headers, setHost: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (chunk: Buffer) => chunks.push(chunk));
      res.on('end', () => {
        const body = Buffer.concat(chunks);
        resolve({ status: res.statusCode!, headers: res.headers, body, json: () => JSON.parse(body.toString('utf8')) as Record<string, unknown> });
      });
    });
    req.on('error', reject);
    req.end(options.body);
  });
}

export interface Session {
  port: number;
  cookie: string;
  csrf: string;
}

/** Exchanges the launch token for the cookie, then fetches the CSRF token as the page does. */
export async function signIn(url: string): Promise<Session> {
  const { port, pathname, search } = new URL(url);
  const exchanged = await send(Number(port), { path: `${pathname}${search}`, headers: { 'sec-fetch-site': 'none' } });
  const cookie = String(exchanged.headers['set-cookie']![0]).split(';')[0]!;
  const session = await send(Number(port), { path: '/api/session', headers: { cookie } });
  return { port: Number(port), cookie, csrf: session.json()['csrf'] as string };
}

/** An API call from the portal's own page. */
export function call(session: Session, method: string, apiPath: string, body?: unknown, headers: Record<string, string | undefined> = {}) {
  const origin = `http://127.0.0.1:${session.port}`;
  return send(session.port, {
    method, path: apiPath,
    headers: {
      cookie: session.cookie, origin,
      ...(method !== 'GET' && { 'x-csrf-token': session.csrf, 'content-type': 'application/json' }),
      ...headers,
    },
    ...(body !== undefined && { body: JSON.stringify(body) }),
  });
}
