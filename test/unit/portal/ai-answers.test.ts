/* eslint-disable @typescript-eslint/no-explicit-any -- JSON replies are asserted on loosely */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { profileDraftPath } from '../../../src/ai/setup.ts';
import { configPath } from '../../../src/config/config.ts';
import { aiRecords, markAiAnswer, valueHash } from '../../../src/draft/provenance.ts';
import { createLogger, memorySink } from '../../../src/log/index.ts';
import { JobRunner, startPortal, type Portal } from '../../../src/portal/index.ts';
import type { Spawner } from '../../../src/portal/jobs.ts';
import { saveAnswer } from '../../../src/profile/answers.ts';
import { readRoleFiles } from '../../../src/profile/roles.ts';
import { fileSource } from '../../../src/profile/source.ts';
import { readAsset } from '../../../src/portal/static.ts';
import { seedRole, type RoleSeed } from '../ai/fixture.ts';
import { call, fakeChild, signIn } from './helpers.ts';
import { syntheticProfile } from '../profile/fixture.ts';

// R56: the portal's review of AI answers per role, the drafted role profile, and the Apply page's AI switch.

let portal: Portal | undefined;
let seed: RoleSeed;
afterEach(async () => {
  await portal?.close();
  portal = undefined;
  await rm(seed.home.root, { recursive: true, force: true });
});

const AT = '2026-12-13T10:00:00.000Z';
async function aiAnswer(key: string, value: unknown, type: 'text' | 'select' = 'text', options?: string[]) {
  await saveAnswer(seed.source, key, value);
  await markAiAnswer(seed.home, 'role:lead', key, {
    at: AT, model: 'claude-opus-5-5', via: 'setup', sources: [{ kind: 'profile', quote: 'skills: Go, TypeScript' }],
    question: { label: `${key}?`, type, ...(options && { options }) }, valueHash: valueHash(value),
  });
}

async function open(options: { config?: Record<string, unknown>; mode?: 'dry-run' | 'live' } = {}) {
  seed = await seedRole();
  if (options.config) await writeFile(configPath(seed.home.root), JSON.stringify(options.config), { mode: 0o600 });
  const child = fakeChild();
  const spawn = vi.fn<Spawner>(() => child.child);
  portal = await startPortal({
    home: seed.home, profileSource: seed.source, mode: options.mode ?? 'dry-run',
    token: 'ai-answers-test-token-0123456789abcdefghijkl',
    logger: createLogger({ sink: memorySink() }),
    runner: new JobRunner({ spawn }),
  });
  return { spawn, child, session: await signIn(portal.url) };
}

describe('[R56] GET /api/ai-answers and decisions', () => {
  it('lists the role\'s AI answers with quotes and the drafted profile; accept, edit, reject and accept all', async () => {
    const { session } = await open();
    await aiAnswer('preferred stack', 'Go');
    await aiAnswer('remote preference', 'Remote', 'select', ['Remote', 'Hybrid']);
    await aiAnswer('notice period', 'Two weeks');
    await writeFile(profileDraftPath(seed.source), JSON.stringify({ version: 1, createdAt: AT, model: 'm', headline: 'Platform lead', skills: ['Go'], sources: [] }), { mode: 0o600 });
    const listed = (await call(session, 'GET', '/api/ai-answers?role=lead')).json() as Record<string, any>;
    expect(listed.role).toBe('lead');
    expect(listed.items.map((item: any) => item.key)).toEqual(['notice period', 'preferred stack', 'remote preference']);
    expect(listed.items[0]).toMatchObject({ scope: 'role:lead', value: 'Two weeks', reviewed: false, via: 'setup', sources: [{ kind: 'profile', quote: 'skills: Go, TypeScript' }] });
    expect(listed.profileDraft).toMatchObject({ headline: 'Platform lead' });

    const decide = (body: Record<string, unknown>) => call(session, 'POST', '/api/ai-answers/decide', { role: 'lead', scope: 'role:lead', ...body });
    expect((await decide({ key: 'preferred stack', action: 'accept' })).status).toBe(200);
    const bad = await decide({ key: 'remote preference', action: 'edit', value: 'On the moon' });
    expect(bad.status).toBe(400);
    expect(bad.json()['error']).not.toContain('moon');
    expect(((await decide({ key: 'remote preference', action: 'edit', value: 'Hybrid' })).json()['items'] as any[]).find((item: any) => item.key === 'remote preference')).toMatchObject({ value: 'Hybrid', reviewed: true });
    expect((await decide({ key: 'notice period', action: 'reject' })).status).toBe(200);
    expect((await readRoleFiles(seed.home.root, 'lead')).roleAnswers).not.toHaveProperty('notice period');
    expect((await decide({ key: 'nothing', action: 'accept' })).status).toBe(404);
    expect((await decide({ key: 'x', action: 'delete' })).status).toBe(400);
    expect((await decide({ key: 7, action: 'accept' })).status).toBe(400);

    await aiAnswer('travel', 'Yes');
    const all = (await call(session, 'POST', '/api/ai-answers/accept-all', { role: 'lead' })).json() as Record<string, any>;
    expect(all.accepted).toBe(1);
    expect(Object.values(await aiRecords(seed.home, 'role:lead')).every(({ reviewed }) => reviewed)).toBe(true);
    // A role profile that does not validate is reported like on the answers list; anything else is a server error.
    const roleFile = path.join(seed.home.root, 'profiles', 'lead', 'profile.json');
    await writeFile(roleFile, JSON.stringify({ title: 'Engineering Lead', contact: { email: 'not-an-email', phone: '1' } }), { mode: 0o600 });
    expect((await decide({ key: 'travel', action: 'accept' })).status).toBe(400);
    expect((await call(session, 'GET', '/api/ai-answers?role=lead')).status).toBe(400);
    await writeFile(roleFile, '{', { mode: 0o600 });
    expect((await decide({ key: 'travel', action: 'accept' })).status).toBeGreaterThanOrEqual(400);
  });

  it('uses or discards the drafted role profile, with the candidate\'s edits', async () => {
    const { session } = await open();
    const draft = { version: 1, createdAt: AT, model: 'm', headline: 'Platform lead', summary: 'I build Go services.', skills: ['Go'], sources: [] };
    await writeFile(profileDraftPath(seed.source), JSON.stringify(draft), { mode: 0o600 });
    const profile = (body: Record<string, unknown>) => call(session, 'POST', '/api/ai-answers/profile', { role: 'lead', ...body });
    expect((await profile({ action: 'maybe' })).status).toBe(400);
    expect((await profile({ action: 'accept', edits: { summary: 'Mine.', skills: ['Go', 'Kubernetes'], headline: 7 } })).status).toBe(200);
    expect((await readRoleFiles(seed.home.root, 'lead')).role).toMatchObject({ headline: 'Platform lead', summary: 'Mine.', skills: ['Go', 'Kubernetes'] });
    expect((await profile({ action: 'accept' })).status).toBe(404);
    await writeFile(profileDraftPath(seed.source), JSON.stringify(draft), { mode: 0o600 });
    expect((await profile({ action: 'reject', edits: { skills: [1], headline: 'Mine' } })).status).toBe(200);
    expect((await call(session, 'GET', '/api/ai-answers')).json()['profileDraft']).toBeNull();
    expect((await profile({ action: 'accept', role: 'ghost' })).status).toBe(400);
  });

  it('works with a single profile file (no drafted profile there)', async () => {
    seed = await seedRole();
    const file = path.join(await mkdtemp(path.join(tmpdir(), 'ja-ai-file-')), 'profile.json');
    await writeFile(file, JSON.stringify(syntheticProfile()), { mode: 0o600 });
    portal = await startPortal({
      home: seed.home, profileSource: fileSource(file), mode: 'dry-run', token: 'ai-answers-test-token-0123456789abcdefghijkl',
      logger: createLogger({ sink: memorySink() }), runner: new JobRunner({ spawn: vi.fn<Spawner>(() => fakeChild().child) }),
    });
    const session = await signIn(portal.url);
    expect((await call(session, 'GET', '/api/ai-answers')).json()).toEqual({ items: [], profileDraft: null });
    expect((await call(session, 'POST', '/api/ai-answers/profile', { action: 'accept' })).status).toBe(409);
    await rm(path.dirname(file), { recursive: true, force: true });
  });
});

describe('[R56] the Apply page\'s AI answers switch', () => {
  it('passes --ai or --no-ai as chosen, nothing when unset, and tells the page the config default', async () => {
    const { session, spawn } = await open({ config: { llm: { liveAnswers: true } } });
    expect((await call(session, 'GET', '/api/session')).json()['liveAnswers']).toBe(true);
    await call(session, 'POST', '/api/apply', { url: 'https://jobs.jobhost.test/1', role: 'lead', ai: true });
    expect(spawn.mock.calls[0]![1].slice(-5)).toEqual(['https://jobs.jobhost.test/1', '--json', '--role', 'lead', '--ai']);
  });

  it('turns live answers off on request, and reads an unreadable config as off', async () => {
    const { session, spawn, child } = await open();
    await writeFile(configPath(seed.home.root), '{', { mode: 0o600 });
    expect((await call(session, 'GET', '/api/session')).json()['liveAnswers']).toBe(false);
    await call(session, 'POST', '/api/apply', { url: 'https://jobs.jobhost.test/2', role: 'lead', ai: false });
    expect(spawn.mock.calls[0]![1]).toContain('--no-ai');
    child.finish(0, '{"status":"review"}\n');
    await vi.waitFor(async () => expect((await call(session, 'GET', '/api/jobs/current')).json()['job']).toMatchObject({ state: 'finished' }));
    await call(session, 'POST', '/api/apply', { url: 'https://jobs.jobhost.test/3', role: 'lead' });
    expect(spawn.mock.calls[1]![1].filter((arg: string) => arg.includes('ai'))).toEqual([]);
  });

  it('serves the review panel script', async () => {
    seed = await seedRole();
    expect((await readAsset('/ai-review.js'))?.type).toBe('text/javascript; charset=utf-8');
  });
});
