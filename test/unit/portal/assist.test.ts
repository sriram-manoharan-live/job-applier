/* eslint-disable @typescript-eslint/no-explicit-any -- JSON replies are asserted on loosely */
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { aiRecords } from '../../../src/draft/provenance.ts';
import { LlmError, type LlmProvider } from '../../../src/llm/provider.ts';
import { createLogger, memorySink } from '../../../src/log/index.ts';
import { JobRunner, startPortal, type Portal } from '../../../src/portal/index.ts';
import type { Spawner } from '../../../src/portal/jobs.ts';
import { readAsset } from '../../../src/portal/static.ts';
import { readRoleFiles } from '../../../src/profile/roles.ts';
import { fileSource } from '../../../src/profile/source.ts';
import { Tracker } from '../../../src/tracker/index.ts';
import { fakeModel, seedRole, typed, type RoleSeed } from '../ai/fixture.ts';
import { syntheticProfile } from '../profile/fixture.ts';
import { call, fakeChild, signIn } from './helpers.ts';

// [R52] The answer panel's API: the field map for a job board posting, correcting its company and title, AI drafts
// with the candidate's approval, and "I applied". Nothing here requests the board.

let portal: Portal | undefined;
let seed: RoleSeed;
afterEach(async () => {
  await portal?.close();
  portal = undefined;
  await rm(seed.home.root, { recursive: true, force: true });
});

const INDEED = 'https://www.indeed.com/viewjob?jk=abc';

async function open(options: { model?: LlmProvider; file?: boolean; llm?: () => LlmProvider } = {}) {
  seed = await seedRole({ 'Desired salary': '$150,000' });
  const profileSource = options.file ? fileSource(path.join(seed.home.root, 'profile.json')) : seed.source;
  if (options.file) await writeFile(path.join(seed.home.root, 'profile.json'), JSON.stringify(syntheticProfile()), { mode: 0o600 });
  const spawn = vi.fn<Spawner>(() => fakeChild().child);
  portal = await startPortal({
    home: seed.home, profileSource, mode: 'dry-run',
    token: 'assist-test-token-0123456789abcdefghijklmnop',
    logger: createLogger({ sink: memorySink() }),
    runner: new JobRunner({ spawn }),
    ...(options.model && { llm: () => options.model! }),
    ...(options.llm && { llm: options.llm }),
  });
  const tracker = new Tracker(seed.home);
  const entry = await tracker.startAssisted({ board: 'indeed', jobUrl: INDEED, company: 'Contoso Robotics' }, { role: options.file ? null : 'lead' });
  return { tracker, entry, session: await signIn(portal.url) };
}

describe('[R52] GET /api/applications/:id/assist', () => {
  it('gives the board, the role and every field with its value for an assisted application', async () => {
    const { session, entry } = await open();
    const reply = await call(session, 'GET', `/api/applications/${entry.appId}/assist`);
    expect(reply.status).toBe(200);
    const body = reply.json() as Record<string, any>;
    expect(body['board']).toEqual({ name: 'indeed', label: 'Indeed' });
    expect(body['role']).toBe('lead');
    expect(body['application']).toMatchObject({ appId: entry.appId, company: 'Contoso Robotics', status: 'at-review' });
    const fields = Object.fromEntries((body['fields'] as any[]).map((field) => [field.id, field.value]));
    expect(fields).toMatchObject({
      'profile.email': 'quinn@example.test', 'profile.phone': '+1 212 555-0177', 'profile.location': 'Brooklyn, NY',
      'profile.sponsorship': 'No', 'answer.Desired salary': '$150,000', 'profile.currentCompany': 'Northwind Example',
    });
    expect(fields['profile.resume']).toMatch(/resume\.pdf$/);
  });

  it('uses the portal\'s profile file for an application without a role', async () => {
    const { session, entry } = await open({ file: true });
    const body = (await call(session, 'GET', `/api/applications/${entry.appId}/assist`)).json() as Record<string, any>;
    expect(body['role']).toBeNull();
    expect((body['fields'] as any[]).find((field) => field.id === 'profile.email').value).toBe('taylor@example.com');
  });

  it('has no panel for an ATS application, an imported one, or an unknown one', async () => {
    const { session, tracker } = await open();
    await tracker.importApplied([{ company: 'Imported Co', title: 'Role', jobUrl: 'https://www.linkedin.com/jobs/view/5' }]);
    const imported = (await tracker.list()).find((application) => application.company === 'Imported Co')!;
    expect((await call(session, 'GET', `/api/applications/${imported.appId}/assist`)).status).toBe(404);
    expect((await call(session, 'GET', `/api/applications/${'f'.repeat(64)}/assist`)).status).toBe(404);
  });
});

describe('[R52] POST /api/applications/:id/assist/job', () => {
  it('corrects the company and title, and refuses what is not text', async () => {
    const { session, entry } = await open();
    const reply = await call(session, 'POST', `/api/applications/${entry.appId}/assist/job`, { company: 'Contoso Labs', title: 'Widget Specialist' });
    expect(reply.json()['application']).toMatchObject({ company: 'Contoso Labs', title: 'Widget Specialist' });
    expect((await call(session, 'POST', `/api/applications/${entry.appId}/assist/job`, { title: 'Lead' })).json()['application']).toMatchObject({ company: 'Contoso Labs', title: 'Lead' });
    expect((await call(session, 'POST', `/api/applications/${entry.appId}/assist/job`, { company: 7 })).status).toBe(400);
    expect((await call(session, 'POST', `/api/applications/${entry.appId}/assist/job`, { title: 'x'.repeat(501) })).status).toBe(400);
  });
});

describe('[R52] POST /api/applications/:id/assist/draft', () => {
  it('drafts an unknown question as an unreviewed AI answer of the role, which the candidate then accepts', async () => {
    const model = fakeModel(typed('I enjoy building Go services.', 'profile', 'skills: Go, TypeScript, Kubernetes'));
    const { session, entry } = await open({ model });
    const reply = await call(session, 'POST', `/api/applications/${entry.appId}/assist/draft`, { question: 'Why do you want this job?' });
    expect(reply.status).toBe(200);
    const draft = reply.json()['draft'] as Record<string, any>;
    expect(draft).toMatchObject({ key: 'why do you want this job', value: 'I enjoy building Go services.', role: 'lead' });
    expect((await aiRecords(seed.home, draft['scope']))[draft['recordKey']]).toMatchObject({ reviewed: false, via: 'live' });
    const decided = await call(session, 'POST', '/api/ai-answers/decide', { role: 'lead', scope: draft['scope'], key: draft['recordKey'], action: 'accept' });
    expect(decided.status).toBe(200);
    expect((await aiRecords(seed.home, draft['scope']))[draft['recordKey']]).toMatchObject({ reviewed: true });
    // The model saw the candidate's sources and the question, never the board's page.
    expect(JSON.stringify(model.calls)).not.toContain('indeed.com');
  });

  it('says when the sources do not answer the question, refuses bad questions, and reports a model failure', async () => {
    const { session, entry } = await open({ model: fakeModel({ answer: null, confidence: 'low', sources: [], needsCandidate: true, reason: 'Not in the sources' }) });
    expect((await call(session, 'POST', `/api/applications/${entry.appId}/assist/draft`, { question: 'Favourite colour?' })).status).toBe(422);
    for (const question of [undefined, '   ', '???', 'x'.repeat(501)]) {
      expect((await call(session, 'POST', `/api/applications/${entry.appId}/assist/draft`, { question })).status, String(question)).toBe(400);
    }
    await portal!.close();
    await rm(seed.home.root, { recursive: true, force: true });
    const failing = await open({ model: fakeModel(new LlmError('auth')) });
    const reply = await call(failing.session, 'POST', `/api/applications/${failing.entry.appId}/assist/draft`, { question: 'Why us?' });
    expect(reply.status).toBe(502);
    expect(reply.json()['error']).toContain('The model is not available');
  });

  it('reports a model that cannot be set up (no credentials) as unavailable', async () => {
    const { session, entry } = await open({ llm: () => { throw new LlmError('auth'); } });
    const reply = await call(session, 'POST', `/api/applications/${entry.appId}/assist/draft`, { question: 'Why us?' });
    expect(reply.status).toBe(502);
    // A failed attempt does not block the next one.
    expect((await call(session, 'POST', `/api/applications/${entry.appId}/assist/draft`, { question: 'Why us?' })).status).toBe(502);
  });

  it('drafts into the profile file when the portal runs without role profiles', async () => {
    const model = fakeModel(typed('Yes', 'profile', 'person.firstName: Taylor'));
    const { session, entry } = await open({ file: true, model });
    const reply = await call(session, 'POST', `/api/applications/${entry.appId}/assist/draft`, { question: 'Is your first name Taylor?' });
    expect(reply.json()['draft']).toMatchObject({ value: 'Yes', role: null });
  });

  it('drafts one question at a time', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const answering = fakeModel(typed('Go', 'profile', 'skills: Go, TypeScript, Kubernetes'));
    let started = 0;
    const slow: LlmProvider = { ...answering, structured: async (input) => { started += 1; await gate; return answering.structured(input); } };
    const { session, entry } = await open({ model: slow });
    const first = call(session, 'POST', `/api/applications/${entry.appId}/assist/draft`, { question: 'Main language?' });
    await vi.waitFor(() => expect(started).toBe(1));
    expect((await call(session, 'POST', `/api/applications/${entry.appId}/assist/draft`, { question: 'Second?' })).status).toBe(409);
    release();
    expect((await first).status).toBe(200);
  });
});

describe('[R52] the panel\'s other actions use the existing API', () => {
  it('"I applied" records the submission; a new answer is saved to the role', async () => {
    const { session, entry } = await open();
    const applied = await call(session, 'POST', `/api/applications/${entry.appId}/status`, { status: 'applied' });
    expect(applied.json()['application']).toMatchObject({ status: 'submitted' });
    const saved = await call(session, 'POST', '/api/answers/edit', { role: 'lead', key: 'Years of Rust?', value: '3', create: true });
    expect(saved.status).toBe(200);
    expect((await readRoleFiles(seed.home.root, 'lead')).roleAnswers).toMatchObject({ 'years of rust': '3' });
  });

  it('serves the panel script', async () => {
    expect((await readAsset('/assist.js'))!.body.toString('utf8')).toContain('export function assistPanel');
    expect(await readFile(new URL('../../../src/portal/public/assist.js', import.meta.url), 'utf8')).not.toMatch(/innerHTML|insertAdjacentHTML/);
  });
});
