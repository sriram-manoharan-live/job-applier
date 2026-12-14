import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { aiReview, stateScope, usedAiAnswers } from '../../../src/ai/gate.ts';
import { companyScope, createLiveAnswerer } from '../../../src/ai/live.ts';
import { acceptAll, decideAiAnswer, listAiAnswers, ReviewError } from '../../../src/ai/review.ts';
import { reviewOnTerminal, shownValue } from '../../../src/ai/terminal.ts';
import { createLineAsker } from '../../../src/cli/prompt.ts';
import {
  AI_DRAFT_APPROVED, aiRecords, approvedKeys, clearApproved, markAiAnswer, markApproved, markReviewed, provenancePath, valueHash,
} from '../../../src/draft/provenance.ts';
import { removeAnswer, saveAnswer } from '../../../src/profile/answers.ts';
import { readRoleFiles } from '../../../src/profile/roles.ts';
import { fileSource } from '../../../src/profile/source.ts';
import type { PendingQuestion } from '../../../src/types.ts';
import { fakeModel, PROFILE, seedRole, SETTINGS, typed, type RoleSeed } from './fixture.ts';

let seed: RoleSeed | undefined;
afterEach(async () => {
  if (seed) await rm(seed.home.root, { recursive: true, force: true });
  seed = undefined;
});

const T0 = new Date('2026-12-13T10:00:00.000Z');
const T1 = new Date('2026-12-13T11:00:00.000Z');
const STACK: PendingQuestion = { key: 'which languages do you use', label: 'Which languages do you use?', type: 'text', required: true };
const LEAD: PendingQuestion = { key: 'have you led a team', label: 'Have you led a team?', type: 'radio', options: ['Yes', 'No'], required: true };
const WHY: PendingQuestion = { key: 'why do you want to work at acme', label: 'Why do you want to work at Acme?', type: 'textarea', required: false };

/** A role with three live AI answers: two in the bank, one for Acme only. */
async function seeded() {
  seed = await seedRole();
  const replies = [
    typed('Go, TypeScript', 'profile', 'skills: Go, TypeScript, Kubernetes'),
    typed('Yes', 'profile', 'led a team of 6 engineers'),
    typed('I like building Go services.', 'profile', 'skills: Go, TypeScript, Kubernetes'),
  ];
  const live = createLiveAnswerer({ home: seed.home, source: seed.source, provider: fakeModel(replies), settings: SETTINGS, now: () => T0 });
  const round = await live.answer({ questions: [STACK, LEAD, WHY], profile: seed.profile, company: 'acme' });
  expect(round.answered).toHaveLength(3);
  return { seed, round };
}

describe('[R56] provenance records', () => {
  it('upgrades a version 1 file, and keeps approved drafts and AI answers apart', async () => {
    seed = await seedRole();
    await writeFile(provenancePath(seed.home), JSON.stringify({ version: 1, scopes: { profile: { a: { source: AI_DRAFT_APPROVED, at: T0.toISOString() } } } }), { mode: 0o600 });
    expect(await approvedKeys(seed.home, 'profile')).toEqual(['a']);
    await markAiAnswer(seed.home, 'profile', 'B', { at: T0.toISOString(), model: 'm', via: 'setup', sources: [], question: { label: 'B', type: 'text' }, valueHash: valueHash('x') });
    expect(JSON.parse(await readFile(provenancePath(seed.home), 'utf8')).version).toBe(2);
    expect(Object.keys(await aiRecords(seed.home, 'profile'))).toEqual(['b']);
    expect(await approvedKeys(seed.home, 'profile')).toEqual(['a']);
    await markReviewed(seed.home, 'profile', 'b', T1);
    expect(await approvedKeys(seed.home, 'profile')).toEqual(['a', 'b']);
    // Reviewing something that is not an AI answer does nothing.
    await markReviewed(seed.home, 'profile', 'a', T1);
    await markReviewed(seed.home, 'nowhere', 'a', T1);
    await markApproved(seed.home, 'profile', 'c', T1);
    await clearApproved(seed.home, 'profile', 'c');
    await clearApproved(seed.home, 'profile', 'missing');
    expect(await approvedKeys(seed.home, 'profile')).toEqual(['a', 'b']);
    // A damaged file loses only labels.
    await writeFile(provenancePath(seed.home), '{', { mode: 0o600 });
    expect(await aiRecords(seed.home, 'profile')).toEqual({});
  });
});

describe('[R56] reviewing AI answers', () => {
  it('lists the role\'s AI answers with their quotes, including company ones, and drops hand-edited ones', async () => {
    const { seed } = await seeded();
    const items = await listAiAnswers(seed.home, seed.source);
    expect(items.map(({ key, company }) => [key, company])).toEqual([
      ['have you led a team', undefined], ['which languages do you use', undefined], ['why do you want to work at company', 'acme'],
    ]);
    expect(items[0]).toMatchObject({ scope: 'role:lead', value: 'Yes', reviewed: false, via: 'live', sources: [{ kind: 'profile', quote: 'led a team of 6 engineers' }] });
    // Changed by hand in the editor: no longer the model's.
    await saveAnswer(seed.source, STACK.key, 'Go only');
    expect((await listAiAnswers(seed.home, seed.source)).map(({ key }) => key)).not.toContain(STACK.key);
  });

  it('accepts, edits (checked against the field) and rejects; reject removes the answer', async () => {
    const { seed } = await seeded();
    const decide = (key: string, action: 'accept' | 'edit' | 'reject', value?: unknown, scope = 'role:lead') =>
      decideAiAnswer({ home: seed.home, source: seed.source, scope, key, action, value, now: () => T1 });
    await decide(LEAD.key, 'accept');
    expect((await aiRecords(seed.home, 'role:lead'))[LEAD.key]).toMatchObject({ reviewed: true, reviewedAt: T1.toISOString() });
    await expect(decide(LEAD.key, 'edit', 'Maybe')).rejects.toThrow(ReviewError);
    await expect(decide(LEAD.key, 'edit', 'Maybe')).rejects.not.toThrow('Maybe');
    await decide(LEAD.key, 'edit', 'No');
    expect((await seed.reload()).answers[LEAD.key]).toBe('No');
    expect((await aiRecords(seed.home, 'role:lead'))[LEAD.key]).toMatchObject({ reviewed: true, edited: true, valueHash: valueHash('No') });
    await decide(STACK.key, 'reject');
    expect((await seed.reload()).answers[STACK.key]).toBeUndefined();
    expect((await aiRecords(seed.home, 'role:lead'))[STACK.key]).toBeUndefined();
    const acme = companyScope('role:lead', 'acme');
    await decide('why do you want to work at company', 'edit', 'Acme builds the tools I use.', acme);
    expect((await listAiAnswers(seed.home, seed.source)).find(({ scope }) => scope === acme)).toMatchObject({ value: 'Acme builds the tools I use.', reviewed: true });
    await decide('why do you want to work at company', 'reject', undefined, acme);
    expect((await listAiAnswers(seed.home, seed.source)).some(({ scope }) => scope === acme)).toBe(false);
    await expect(decide('nothing', 'accept')).rejects.toThrow('No AI answer');
  });

  it('accepts everything still open at once', async () => {
    const { seed } = await seeded();
    expect(await acceptAll(seed.home, seed.source, () => T1)).toBe(3);
    expect(await listAiAnswers(seed.home, seed.source, { unreviewedOnly: true })).toEqual([]);
    expect(await acceptAll(seed.home, seed.source)).toBe(0);
  });

  it('works on a single profile file too', async () => {
    seed = await seedRole();
    const file = path.join(seed.home.root, 'profile.json');
    await writeFile(file, JSON.stringify(PROFILE), { mode: 0o600 });
    const source = fileSource(file);
    await saveAnswer(source, STACK.key, 'Go');
    await markAiAnswer(seed.home, 'profile', STACK.key, { at: T0.toISOString(), model: 'm', via: 'live', sources: [], question: { label: STACK.label, type: 'text' }, valueHash: valueHash('Go') });
    expect(await listAiAnswers(seed.home, source)).toHaveLength(1);
    await decideAiAnswer({ home: seed.home, source, scope: 'profile', key: STACK.key, action: 'reject' });
    expect(JSON.parse(await readFile(file, 'utf8')).answers).toEqual({});
    await removeAnswer(source, 'not saved');
    await removeAnswer(seed.source, 'not saved');
    // A file with no answers at all, and an answer kept in the shared base.
    await writeFile(file, JSON.stringify({ ...PROFILE, answers: undefined }), { mode: 0o600 });
    await removeAnswer(source, 'anything');
    await saveAnswer(seed.source, 'do you require visa sponsorship', 'No');
    expect((await readRoleFiles(seed.home.root, 'lead')).baseAnswers).toHaveProperty('do you require visa sponsorship');
    await removeAnswer(seed.source, 'do you require visa sponsorship');
    expect((await readRoleFiles(seed.home.root, 'lead')).baseAnswers).toEqual({});
    // A damaged company file reads as none.
    await writeFile(path.join(seed.home.root, 'company-answers.json'), '{', { mode: 0o600 });
    expect(await listAiAnswers(seed.home, source)).toEqual([]);
  });

  it('walks the open answers on a terminal: accept, edit, reject, skip and quit', async () => {
    const { seed } = await seeded();
    const input = new PassThrough();
    const written: string[] = [];
    const io = { input, output: { write: (text: string) => written.push(text) }, isTTY: true };
    const asker = createLineAsker(io);
    const items = await listAiAnswers(seed.home, seed.source);
    // LEAD: edit with a bad value, then a good one; STACK: reject; WHY: skip.
    input.write('e\nMaybe\nNo\nr\ns\n');
    const tally = await reviewOnTerminal(items, { home: seed.home, source: seed.source, io, asker, now: () => T1 });
    expect(tally).toEqual({ accepted: 0, edited: 1, rejected: 1, skipped: 1 });
    expect(written.join('')).toContain('from your profile: "led a team of 6 engineers"');
    expect(written.join('')).toContain('(for acme)');
    // In a review window there is no reject: `r` skips. Then accept.
    const open = await listAiAnswers(seed.home, seed.source, { unreviewedOnly: true });
    expect(open).toHaveLength(1);
    input.write('r\n');
    expect(await reviewOnTerminal(open, { home: seed.home, source: seed.source, io, asker, allowReject: false })).toEqual({ accepted: 0, edited: 0, rejected: 0, skipped: 1 });
    input.write('a\n');
    expect(await reviewOnTerminal(open, { home: seed.home, source: seed.source, io, asker })).toMatchObject({ accepted: 1 });
    // Quit leaves the rest; three bad edits give up; then the input ends.
    input.write('q\n');
    expect(await reviewOnTerminal(open, { home: seed.home, source: seed.source, io, asker })).toMatchObject({ skipped: 1 });
    const more = await listAiAnswers(seed.home, seed.source);
    input.write('e\nMaybe\nMaybe\nMaybe\n');
    expect((await reviewOnTerminal([more[0]!], { home: seed.home, source: seed.source, io, asker })).skipped).toBe(1);
    input.write('e\n');
    input.end();
    expect((await reviewOnTerminal([more[0]!], { home: seed.home, source: seed.source, io, asker })).skipped).toBe(1);
    asker.close();
    // Anything but a refused value is not the candidate's to fix: it goes up.
    const typing = new PassThrough();
    const broken = createLineAsker({ ...io, input: typing });
    await writeFile(path.join(seed.home.root, 'profiles', 'lead', 'profile.json'), '{', { mode: 0o600 });
    typing.write('e\nNo\n');
    await expect(reviewOnTerminal([more[0]!], { home: seed.home, source: seed.source, io, asker: broken })).rejects.not.toBeInstanceOf(ReviewError);
    broken.close();
    expect(shownValue(['A', 'B'])).toBe('A, B');
    expect(shownValue(true)).toBe('yes');
    expect(shownValue(false)).toBe('no');
  });
});

describe('[R56] the submit gate\'s view of an application\'s AI answers', () => {
  it('finds the answers a run wrote and fields filled from unreviewed bank answers; stale after an edit in the session', async () => {
    const { seed, round } = await seeded();
    const session = { id: '00000000-0000-4000-8000-000000000000', pid: 1, startedAt: T0.toISOString(), reviewReachedAt: null };
    const state = {
      role: 'lead', session,
      aiAnswers: round.answered.map(({ key, scope, recordKey }) => ({ key, scope, recordKey })),
      fields: [
        { key: 'x', step: 's', label: 'Which languages do you use?', status: 'filled' as const },
        { key: '!!!', step: 's', status: 'filled' as const }, { key: 'skipped', step: 's', status: 'skipped' as const },
      ],
    };
    expect(stateScope({ role: undefined })).toBe('profile');
    expect((await usedAiAnswers(seed.home, state)).map(({ key }) => key).sort()).toEqual([LEAD.key, STACK.key, 'why do you want to work at company']);
    const review = await aiReview(seed.home, state);
    expect(review.unreviewed.sort()).toEqual([LEAD.label, STACK.label, WHY.label].sort());
    expect(review.stale).toEqual([]);
    // A setup answer filled from the bank counts too, without being in aiAnswers.
    expect((await aiReview(seed.home, { ...state, aiAnswers: [] })).unreviewed).toEqual([STACK.label]);
    await acceptAll(seed.home, seed.source, () => T1);
    expect(await aiReview(seed.home, state)).toEqual({ unreviewed: [], stale: [] });
    await decideAiAnswer({ home: seed.home, source: seed.source, scope: 'role:lead', key: LEAD.key, action: 'edit', value: 'No', now: () => T1 });
    expect(await aiReview(seed.home, state)).toEqual({ unreviewed: [], stale: [LEAD.label] });
    // Edited before this session started: the form was filled with the new value.
    expect(await aiReview(seed.home, { ...state, session: { ...session, startedAt: new Date(T1.getTime() + 1000).toISOString() } })).toEqual({ unreviewed: [], stale: [] });
    expect(await aiReview(seed.home, { ...state, session: undefined })).toEqual({ unreviewed: [], stale: [LEAD.label] });
  });
});
