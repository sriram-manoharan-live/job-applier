/* eslint-disable @typescript-eslint/no-explicit-any -- JSON replies are asserted on loosely */
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { approvedKeys } from '../../../src/draft/provenance.ts';
import { draftsPath } from '../../../src/draft/store.ts';
import { createLogger, memorySink, stringLeaves } from '../../../src/log/index.ts';
import { LlmError, type LlmProvider } from '../../../src/llm/provider.ts';
import { JobRunner, startPortal, type Portal } from '../../../src/portal/index.ts';
import type { Spawner } from '../../../src/portal/jobs.ts';
import { fileSource, profilesRoot, roleSource, setDefaultRole, splitProfile } from '../../../src/profile/index.ts';
import { writeNewLayer } from '../../../src/profile/roles.ts';
import { fakeDrafter, grounded } from '../../support/llm.ts';
import { PROFILE, Q, seedDrafting, type DraftSeed } from '../draft/fixture.ts';
import { call, fakeChild, signIn } from './helpers.ts';

// AI-drafted answers in the portal (R46): the estimate first, drafting only on confirmation, and each draft decided
// by the candidate; only accepted or edited answers reach the answers bank.
const ANSWERS = {
  [Q.languages.label]: grounded('Go and TypeScript', 'profile', 'skills: Go, TypeScript'),
  [Q.kubernetes.label]: grounded('Yes', 'profile', 'Kubernetes', { option: 'Yes' }),
  [Q.why.label]: grounded('I build platform tooling', 'profile', 'Built Go services on Kubernetes', { confidence: 'medium' }),
};

let portal: Portal | undefined;
let seed: DraftSeed;
afterEach(async () => {
  await portal?.close();
  portal = undefined;
  await rm(seed.home.root, { recursive: true, force: true });
});

async function open(model: LlmProvider = fakeDrafter(ANSWERS, { usage: { input: 10, output: 5, cacheRead: 100, cacheWrite: 0 } }), options: { roles?: boolean } = {}) {
  seed = await seedDrafting();
  if (options.roles) {
    const root = seed.home.root;
    await writeNewLayer(path.join(profilesRoot(root), 'base'), splitProfile(PROFILE).base, {});
    await writeNewLayer(path.join(profilesRoot(root), 'lead'), { title: 'Lead', skills: ['Go', 'TypeScript', 'Kubernetes'] }, {});
    await setDefaultRole(root, 'lead');
  }
  const log = memorySink();
  const child = fakeChild();
  const spawn = vi.fn<Spawner>(() => child.child);
  portal = await startPortal({
    home: seed.home, profileSource: options.roles ? roleSource(seed.home.root, 'lead') : fileSource(seed.profilePath), mode: 'dry-run',
    token: 'drafts-test-token-0123456789abcdefghijklmn',
    logger: createLogger({ sink: log, sensitiveValues: stringLeaves(PROFILE) }),
    runner: new JobRunner({ spawn }),
    llm: () => model,
  });
  return { log, spawn, session: await signIn(portal.url) };
}
const api = (suffix = '') => `/api/applications/${seed.appId}/drafts${suffix}`;
const bank = async () => (JSON.parse(await readFile(seed.profilePath, 'utf8')) as { answers: Record<string, unknown> }).answers;

describe('[R46] drafting in the portal', () => {
  it('shows the estimate, drafts only on confirmation, and saves nothing to the bank', async () => {
    const model = fakeDrafter(ANSWERS, { usage: { input: 10, output: 5, cacheRead: 100, cacheWrite: 0 } });
    const { session, log } = await open(model);
    expect((await call(session, 'GET', api())).json()).toEqual({ drafts: [] });
    const estimate = (await call(session, 'GET', api('/estimate'))).json() as any;
    expect(estimate).toMatchObject({ provider: 'Fake model (test)', billed: true, questions: 3, neverDraft: 2, outputTokens: 6000, capUsd: 2, sources: ['profile', 'answers'] });
    expect(estimate.usd).toBeGreaterThan(0);
    expect(model.calls).toHaveLength(0);
    expect((await call(session, 'POST', api(), {})).status).toBe(400);
    const before = await bank();
    const drafted = await call(session, 'POST', api(), { confirm: true });
    expect(drafted.status).toBe(200);
    const { drafts, stats } = drafted.json() as any;
    expect(drafts.map(({ status }: any) => status)).toEqual(['drafted', 'drafted', 'never-draft', 'never-draft', 'drafted']);
    expect(drafts[0]).toMatchObject({ answer: 'Go and TypeScript', sources: [{ kind: 'profile', quote: 'skills: Go, TypeScript' }] });
    expect(stats).toMatchObject({ drafted: 3, neverDraft: 2, usage: { input: 30, output: 15, cacheRead: 300, cacheWrite: 0 } });
    expect(await bank()).toEqual(before);
    expect(((await call(session, 'GET', api())).json() as any).drafts).toEqual(drafts);
    // Neither the drafted answers nor the quotes reach the log.
    expect(log.lines.join('\n')).not.toMatch(/Go and TypeScript|skills: Go|platform tooling/);
  });

  it('refuses a second batch while one runs, and one over the cost cap', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let started!: () => void;
    const running = new Promise<void>((resolve) => { started = resolve; });
    const slow = fakeDrafter(ANSWERS);
    const draftAnswer = slow.draftAnswer.bind(slow);
    slow.draftAnswer = async (input) => { started(); await gate; return draftAnswer(input); };
    const { session } = await open(slow);
    const first = call(session, 'POST', api(), { confirm: true });
    await running;
    expect((await call(session, 'POST', api(), { confirm: true })).status).toBe(409);
    release();
    expect((await first).status).toBe(200);

    // Drafted already: start over, so the next batch has questions to send.
    await rm(draftsPath(seed.store, seed.appId));
    await writeFile(path.join(seed.home.root, 'config.json'), JSON.stringify({ llm: { maxDraftCostUsd: 0 } }));
    const capped = await call(session, 'POST', api(), { confirm: true });
    expect(capped.status).toBe(409);
    expect((capped.json() as any).error).toContain('llm.maxDraftCostUsd');
  });

  it('maps a model failure to 502 with its fixed message', async () => {
    const { session } = await open(fakeDrafter(ANSWERS, { fail: () => new LlmError('auth') }));
    const reply = await call(session, 'POST', api(), { confirm: true });
    expect(reply.status).toBe(502);
    expect((reply.json() as any).error).toContain('ant auth login');
  });

  it('refuses drafting when nothing is pending', async () => {
    const { session } = await open();
    await seed.store.update(seed.appId, { pendingQuestions: [] });
    expect((await call(session, 'GET', api('/estimate'))).status).toBe(409);
    expect((await call(session, 'POST', api(), { confirm: true })).status).toBe(409);
  });

  it('accept and edit save to the bank (accept labelled ai-draft-approved) and count as answered for the resume; reject saves nothing', async () => {
    const { session, spawn } = await open();
    await call(session, 'POST', api(), { confirm: true });
    const decide = (body: Record<string, unknown>) => call(session, 'POST', api('/decide'), body);
    expect((await decide({ key: Q.languages.key, action: 'accept' })).json()).toMatchObject({ draft: { status: 'accepted', value: 'Go and TypeScript' } });
    expect((await decide({ key: Q.kubernetes.key, action: 'reject' })).json()).toMatchObject({ draft: { status: 'rejected' } });
    expect((await decide({ key: Q.kubernetes.key, action: 'edit', value: 'No' })).status).toBe(200);
    expect((await decide({ key: Q.salary.key, action: 'edit', value: '150000' })).status).toBe(200);
    expect(await bank()).toMatchObject({ [Q.languages.key]: 'Go and TypeScript', [Q.kubernetes.key]: 'No', [Q.salary.key]: '150000' });
    expect((await bank())[Q.why.key]).toBeUndefined();
    expect(await approvedKeys(seed.home, 'profile')).toEqual([Q.languages.key]);
    const answers = (await call(session, 'GET', '/api/answers')).json() as any;
    expect(answers['ai-draft-approved']).toEqual([Q.languages.key]);
    // Every required question is now answered: the resume starts, with the approved answers in its answers file.
    expect((await call(session, 'POST', `/api/applications/${seed.appId}/resume`)).status).toBe(202);
    const argv = spawn.mock.calls[0]![1];
    const file = argv[argv.indexOf('--answers') + 1]!;
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ [Q.languages.key]: 'Go and TypeScript', [Q.kubernetes.key]: 'No', [Q.salary.key]: '150000' });
  });

  it('refuses a bad decision: unknown action or key, a value the field does not take, one not allowed in this state', async () => {
    const { session } = await open();
    await call(session, 'POST', api(), { confirm: true });
    const decide = (body: Record<string, unknown>) => call(session, 'POST', api('/decide'), body);
    expect((await decide({ key: Q.languages.key, action: 'approve' })).status).toBe(400);
    expect((await decide({ key: 3, action: 'accept' })).status).toBe(400);
    expect((await decide({ key: 'not pending', action: 'accept' })).status).toBe(409);
    expect((await decide({ key: Q.gender.key, action: 'accept' })).status).toBe(409);
    const bad = await decide({ key: Q.kubernetes.key, action: 'edit', value: 'Quinn-secret' });
    expect(bad.status).toBe(409);
    expect(bad.body.toString()).not.toContain('Quinn-secret');
    await writeFile(draftsPath(seed.store, seed.appId), '{', { mode: 0o600 });
    expect((await decide({ key: Q.languages.key, action: 'accept' })).status).toBe(409);
    expect((await call(session, 'GET', api())).status).toBe(409);
  });

  it('estimates over a damaged drafts file, and treats an unsafe one as a server error', async () => {
    const { session } = await open();
    await writeFile(draftsPath(seed.store, seed.appId), '{', { mode: 0o600 });
    expect(((await call(session, 'GET', api('/estimate'))).json() as any).questions).toBe(3);
    await rm(draftsPath(seed.store, seed.appId));
    await writeFile(draftsPath(seed.store, seed.appId), '{}', { mode: 0o644 });
    expect((await call(session, 'GET', api())).status).toBe(500);
  });

  it('reports a profile that is no longer valid when an approved answer is saved', async () => {
    const { session } = await open();
    await call(session, 'POST', api(), { confirm: true });
    await writeFile(seed.profilePath, JSON.stringify({ answers: {} }), { mode: 0o600 });
    const reply = await call(session, 'POST', api('/decide'), { key: Q.languages.key, action: 'accept' });
    expect(reply.status).toBe(400);
  });

  it('a hand edit or removal in the answers editor drops the ai-draft-approved label', async () => {
    const { session } = await open();
    await call(session, 'POST', api(), { confirm: true });
    await call(session, 'POST', api('/decide'), { key: Q.languages.key, action: 'accept' });
    await call(session, 'POST', api('/decide'), { key: Q.kubernetes.key, action: 'accept' });
    expect(await approvedKeys(seed.home, 'profile')).toEqual([Q.kubernetes.key, Q.languages.key].sort());
    expect((await call(session, 'POST', '/api/answers/edit', { key: Q.languages.key, value: 'Go', previousKey: Q.languages.key })).status).toBe(200);
    expect((await call(session, 'POST', '/api/answers/remove', { key: Q.kubernetes.key })).status).toBe(200);
    expect(await approvedKeys(seed.home, 'profile')).toEqual([]);
  });

  it('with role profiles: an accepted answer goes to the application\'s role, labelled in that role', async () => {
    const { session } = await open(undefined, { roles: true });
    const state = JSON.parse(await readFile(seed.store.paths(seed.appId).state, 'utf8')) as Record<string, unknown>;
    await writeFile(seed.store.paths(seed.appId).state, JSON.stringify({ ...state, role: 'lead' }), { mode: 0o600 });
    await call(session, 'POST', api(), { confirm: true });
    expect((await call(session, 'POST', api('/decide'), { key: Q.languages.key, action: 'accept' })).status).toBe(200);
    const roleAnswers = JSON.parse(await readFile(path.join(profilesRoot(seed.home.root), 'lead', 'answers.json'), 'utf8')) as Record<string, unknown>;
    expect(roleAnswers[Q.languages.key]).toBe('Go and TypeScript');
    expect(await approvedKeys(seed.home, 'role:lead')).toEqual([Q.languages.key]);
    expect(((await call(session, 'GET', '/api/answers?role=lead')).json() as any)['ai-draft-approved']).toEqual([Q.languages.key]);
  });
});

