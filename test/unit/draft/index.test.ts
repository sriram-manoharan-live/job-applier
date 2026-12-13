import { describe, expect, it } from 'vitest';
import { planDrafts, runDrafts, undrafted } from '../../../src/draft/index.ts';
import { PRICES } from '../../../src/draft/cost.ts';
import { DRAFT_INSTRUCTIONS } from '../../../src/draft/prompt.ts';
import { readDrafts, writeDrafts, questionHash } from '../../../src/draft/store.ts';
import { REASONS } from '../../../src/draft/verify.ts';
import { LlmError } from '../../../src/llm/provider.ts';
import { fakeDrafter, grounded } from '../../support/llm.ts';
import { Q, QUESTIONS, seedDrafting } from './fixture.ts';

const price = PRICES['claude-opus-5-5']!;
const now = () => new Date('2026-12-13T10:00:00.000Z');
const ANSWERS = {
  [Q.languages.label]: grounded('Go and TypeScript', 'profile', 'skills: Go, TypeScript'),
  [Q.kubernetes.label]: grounded('Yes', 'profile', 'Kubernetes', { option: 'Yes' }),
  [Q.why.label]: grounded('I build platform tooling', 'profile', 'Built Go services on Kubernetes', { confidence: 'medium' }),
};

describe('[R46] drafting a batch', () => {
  it('plans: never-draft questions are not sent, the rest are estimated', async () => {
    const seed = await seedDrafting();
    const plan = await planDrafts({ home: seed.home, profile: seed.profile, questions: QUESTIONS, price, help: { [Q.languages.key]: 'Comma separated' }, jobDescription: 'Platform role' });
    expect(plan.items.map(({ category }) => category)).toEqual([undefined, undefined, 'demographic', 'salary', undefined]);
    expect(plan.items[0]!.prompt).toContain('"help":"Comma separated"');
    expect(plan.items[0]!.prompt).toContain('"jobDescription":"Platform role"');
    expect(plan.items[2]!.prompt).toBeUndefined();
    expect(plan.estimate.questions).toBe(3);
    expect(plan.context).toContain('<source kind="profile">');
    expect(plan.context.length).toBeGreaterThan(DRAFT_INSTRUCTIONS.length / 10);
  });

  it('drafts each question over the same cached context, checks it, and stores the drafts with no answer saved', async () => {
    const seed = await seedDrafting();
    const before = JSON.parse(await (await import('node:fs/promises')).readFile(seed.profilePath, 'utf8')) as unknown;
    const plan = await planDrafts({ home: seed.home, profile: seed.profile, questions: QUESTIONS, price });
    const model = fakeDrafter(ANSWERS, { usage: { input: 100, output: 50, cacheRead: 1000, cacheWrite: 0 } });
    let tick = 0;
    const { drafts, stats } = await runDrafts({ plan, provider: model, store: seed.store, appId: seed.appId, pending: QUESTIONS, price, capUsd: 2, now, clock: () => (tick += 500) });
    expect(model.calls).toHaveLength(3);
    expect(new Set(model.calls.map(({ context }) => context)).size).toBe(1);
    expect(model.calls.every(({ instructions }) => instructions === DRAFT_INSTRUCTIONS)).toBe(true);
    expect(drafts.map(({ key, status }) => [key, status])).toEqual([
      [Q.languages.key, 'drafted'], [Q.kubernetes.key, 'drafted'], [Q.gender.key, 'never-draft'], [Q.salary.key, 'never-draft'], [Q.why.key, 'drafted'],
    ]);
    expect(stats).toEqual({ drafted: 3, needsCandidate: 0, neverDraft: 2, usage: { input: 300, output: 150, cacheRead: 3000, cacheWrite: 0 }, usd: expect.closeTo(3 * (100 * 4 + 50 * 20 + 1000 * 0.2) / 1e6, 10), durationMs: 500, capReached: false });
    expect((await readDrafts(seed.store, seed.appId))?.drafts).toEqual(drafts);
    expect(JSON.parse(await (await import('node:fs/promises')).readFile(seed.profilePath, 'utf8'))).toEqual(before);
  });

  it('stops sending once the cost cap is reached, and leaves the rest to the candidate', async () => {
    const seed = await seedDrafting();
    const plan = await planDrafts({ home: seed.home, profile: seed.profile, questions: QUESTIONS, price });
    const model = fakeDrafter(ANSWERS, { usage: { input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 } });
    const { drafts, stats } = await runDrafts({ plan, provider: model, store: seed.store, appId: seed.appId, pending: QUESTIONS, price, capUsd: 1, now });
    expect(model.calls).toHaveLength(1);
    expect(stats.capReached).toBe(true);
    expect(drafts.find(({ key }) => key === Q.kubernetes.key)).toMatchObject({ status: 'needs-candidate', reason: REASONS.capReached });
  });

  it('does not apply the dollar cap to Claude Code, which is billed to the plan', async () => {
    const seed = await seedDrafting();
    const plan = await planDrafts({ home: seed.home, profile: seed.profile, questions: QUESTIONS, price });
    const model = fakeDrafter(ANSWERS, { kind: 'claude-code' });
    const { stats } = await runDrafts({ plan, provider: model, store: seed.store, appId: seed.appId, pending: QUESTIONS, price, capUsd: 0, now });
    expect(model.calls).toHaveLength(3);
    expect(stats).toMatchObject({ usd: 0, capReached: false });
  });

  it('hands a refused or broken question to the candidate and goes on; stops the batch on an auth failure, keeping what it drafted', async () => {
    const seed = await seedDrafting();
    const plan = await planDrafts({ home: seed.home, profile: seed.profile, questions: QUESTIONS, price });
    const refusing = fakeDrafter(ANSWERS, { fail: ({ question }) => question.includes('Kubernetes') ? new LlmError('refused') : undefined });
    const { drafts } = await runDrafts({ plan, provider: refusing, store: seed.store, appId: seed.appId, pending: QUESTIONS, price, capUsd: 2, now });
    expect(drafts.map(({ status }) => status)).toEqual(['drafted', 'needs-candidate', 'never-draft', 'never-draft', 'drafted']);

    const other = await seedDrafting();
    const signedOut = fakeDrafter(ANSWERS, { fail: ({ question }) => question.includes('Kubernetes') ? new LlmError('auth') : undefined });
    await expect(runDrafts({ plan, provider: signedOut, store: other.store, appId: other.appId, pending: QUESTIONS, price, capUsd: 2, now })).rejects.toMatchObject({ kind: 'auth' });
    expect(signedOut.calls).toHaveLength(2);
    expect((await readDrafts(other.store, other.appId))?.drafts.map(({ status, reason }) => [status, reason === REASONS.failed])).toEqual([
      ['drafted', false], ['needs-candidate', true], ['never-draft', false], ['never-draft', false], ['needs-candidate', true],
    ]);

    const broken = fakeDrafter(ANSWERS, { fail: () => new Error('bug') });
    await expect(runDrafts({ plan, provider: broken, store: other.store, appId: other.appId, pending: QUESTIONS, price, capUsd: 2, now })).rejects.toThrow('bug');
  });

  it('replaces a damaged drafts file instead of failing the batch', async () => {
    const seed = await seedDrafting([Q.languages]);
    await (await import('node:fs/promises')).writeFile((await import('../../../src/draft/store.ts')).draftsPath(seed.store, seed.appId), '{', { mode: 0o600 });
    const plan = await planDrafts({ home: seed.home, profile: seed.profile, questions: [Q.languages], price });
    const { drafts } = await runDrafts({ plan, provider: fakeDrafter(ANSWERS), store: seed.store, appId: seed.appId, pending: [Q.languages], price, capUsd: 2, now });
    expect(drafts.map(({ status }) => status)).toEqual(['drafted']);
    expect((await readDrafts(seed.store, seed.appId))?.createdAt).toBe(now().toISOString());
  });

  it('keeps decided drafts, sends only undrafted questions, and drops drafts for questions no longer pending', async () => {
    const seed = await seedDrafting();
    const created = '2026-12-01T00:00:00.000Z';
    await writeDrafts(seed.store, {
      version: 1, appId: seed.appId, createdAt: created, updatedAt: created,
      drafts: [
        { key: Q.languages.key, questionHash: questionHash(Q.languages), status: 'accepted', value: 'Go', sources: [], reason: '' },
        { key: 'gone', questionHash: 'a'.repeat(64), status: 'drafted', answer: 'x', sources: [], reason: '' },
      ],
    });
    const todo = await undrafted(seed.store, seed.appId, QUESTIONS);
    expect(todo.map(({ key }) => key)).toEqual([Q.kubernetes.key, Q.gender.key, Q.salary.key, Q.why.key]);
    const plan = await planDrafts({ home: seed.home, profile: seed.profile, questions: todo, price });
    const { drafts } = await runDrafts({ plan, provider: fakeDrafter(ANSWERS), store: seed.store, appId: seed.appId, pending: QUESTIONS, price, capUsd: 2, now });
    expect(drafts.map(({ key }) => key)).toEqual(QUESTIONS.map(({ key }) => key));
    expect(drafts[0]).toMatchObject({ status: 'accepted', value: 'Go' });
    expect((await readDrafts(seed.store, seed.appId))?.createdAt).toBe(created);
  });
});
