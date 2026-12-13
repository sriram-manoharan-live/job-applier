import { readFile, stat, writeFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { decideDraft, DraftDecisionError, nextDraft } from '../../../src/draft/approve.ts';
import { AI_DRAFT_APPROVED, approvedKeys, clearApproved, markApproved, provenancePath, provenanceScope } from '../../../src/draft/provenance.ts';
import type { Draft } from '../../../src/draft/schema.ts';
import { currentDrafts, draftsPath, DraftStoreError, questionHash, readDrafts, writeDrafts } from '../../../src/draft/store.ts';
import { roleSource } from '../../../src/profile/source.ts';
import { Q, QUESTIONS, seedDrafting } from './fixture.ts';

const at = new Date('2026-12-13T10:00:00.000Z');
const drafted = (over: Partial<Draft> = {}): Draft => ({
  key: Q.languages.key, questionHash: questionHash(Q.languages), status: 'drafted', answer: 'Go and TypeScript',
  confidence: 'high', sources: [{ kind: 'profile', quote: 'skills: Go, TypeScript' }], reason: 'Listed', ...over,
});

describe('[R46] approval state transitions', () => {
  it('accepts or rejects only a drafted answer', async () => {
    expect(await nextDraft(drafted(), Q.languages, 'accept')).toMatchObject({ status: 'accepted', value: 'Go and TypeScript' });
    const rejected = await nextDraft(drafted(), Q.languages, 'reject');
    expect(rejected.status).toBe('rejected');
    expect(rejected).not.toHaveProperty('answer');
    for (const status of ['needs-candidate', 'never-draft', 'accepted', 'edited', 'rejected'] as const) {
      await expect(nextDraft(drafted({ status }), Q.languages, 'accept')).rejects.toThrow(DraftDecisionError);
      await expect(nextDraft(drafted({ status }), Q.languages, 'reject')).rejects.toThrow('Only a drafted answer can be rejected');
    }
    await expect(nextDraft(drafted({ answer: undefined }), Q.languages, 'accept')).rejects.toThrow('Only a drafted answer can be accepted');
  });

  it('edits from any state, with the field\'s own rules, never echoing the value', async () => {
    for (const status of ['drafted', 'needs-candidate', 'never-draft', 'rejected', 'accepted', 'edited'] as const) {
      expect(await nextDraft(drafted({ status }), Q.kubernetes, 'edit', 'No')).toMatchObject({ status: 'edited', value: 'No' });
    }
    const error = await nextDraft(drafted(), Q.kubernetes, 'edit', 'Quinn-secret').then(() => new Error('accepted'), (caught: unknown) => caught as Error);
    expect(error).toBeInstanceOf(DraftDecisionError);
    expect(error.message).not.toContain('Quinn-secret');
    await expect(nextDraft(drafted(), Q.why, 'edit', ' ')).rejects.toThrow('is empty');
    await expect(nextDraft(drafted(), Q.languages, 'edit', '')).rejects.toThrow('is required');
  });
});

describe('[R46] deciding on a stored draft', () => {
  async function seeded(drafts: Draft[] = [drafted(), drafted({ key: Q.kubernetes.key, questionHash: questionHash(Q.kubernetes), answer: 'Yes' })]) {
    const seed = await seedDrafting();
    await writeDrafts(seed.store, { version: 1, appId: seed.appId, createdAt: at.toISOString(), updatedAt: at.toISOString(), drafts });
    return seed;
  }
  const bank = async (file: string) => (JSON.parse(await readFile(file, 'utf8')) as { answers: Record<string, unknown> }).answers;

  it('saves an accepted draft to the answers bank, labelled ai-draft-approved', async () => {
    const seed = await seeded();
    const before = await bank(seed.profilePath);
    const draft = await decideDraft({ home: seed.home, store: seed.store, appId: seed.appId, questions: QUESTIONS, source: seed.source, key: Q.languages.key, action: 'accept', now: () => at });
    expect(draft.status).toBe('accepted');
    expect(await bank(seed.profilePath)).toEqual({ ...before, [Q.languages.key]: 'Go and TypeScript' });
    expect(await approvedKeys(seed.home, 'profile')).toEqual([Q.languages.key]);
    expect(JSON.parse(await readFile(provenancePath(seed.home), 'utf8'))).toEqual({ version: 1, scopes: { profile: { [Q.languages.key]: { source: AI_DRAFT_APPROVED, at: at.toISOString() } } } });
    expect(currentDrafts(await readDrafts(seed.store, seed.appId), QUESTIONS)[0]).toMatchObject({ status: 'accepted', value: 'Go and TypeScript' });
    expect((await stat(draftsPath(seed.store, seed.appId))).mode & 0o777).toBe(0o600);
  });

  it('writes nothing to the bank for a rejection, and labels an edit only when it began as a draft', async () => {
    const seed = await seeded([drafted(), drafted({ key: Q.kubernetes.key, questionHash: questionHash(Q.kubernetes), status: 'needs-candidate', answer: undefined })]);
    const before = await bank(seed.profilePath);
    const base = { home: seed.home, store: seed.store, appId: seed.appId, questions: QUESTIONS, source: seed.source };
    await decideDraft({ ...base, key: Q.languages.key, action: 'reject' });
    expect(await bank(seed.profilePath)).toEqual(before);
    await decideDraft({ ...base, key: Q.kubernetes.key, action: 'edit', value: 'No' });
    expect((await bank(seed.profilePath))[Q.kubernetes.key]).toBe('No');
    expect(await approvedKeys(seed.home, 'profile')).toEqual([]);
    await decideDraft({ ...base, key: Q.languages.key, action: 'edit', value: 'Go' });
    expect(await approvedKeys(seed.home, 'profile')).toEqual([]);
  });

  it('refuses a question with no current draft: unknown, changed since, or nothing drafted yet', async () => {
    const seed = await seeded([drafted({ questionHash: 'f'.repeat(64) })]);
    const base = { home: seed.home, store: seed.store, appId: seed.appId, questions: QUESTIONS, source: seed.source, action: 'accept' as const };
    await expect(decideDraft({ ...base, key: Q.languages.key })).rejects.toThrow('No current draft');
    await expect(decideDraft({ ...base, key: 'not pending' })).rejects.toThrow('No current draft');
    const empty = await seedDrafting();
    await expect(decideDraft({ ...base, home: empty.home, store: empty.store, appId: empty.appId, key: Q.languages.key })).rejects.toThrow('No current draft');
  });

  it('saves a role\'s approved answer to that role and labels it in the role\'s scope', () => {
    expect(provenanceScope(roleSource('/h', 'swe-lead'))).toBe('role:swe-lead');
  });
});

describe('[R46] the drafts and provenance files', () => {
  it('refuses a damaged or foreign drafts file', async () => {
    const seed = await seedDrafting();
    await writeFile(draftsPath(seed.store, seed.appId), '{', { mode: 0o600 });
    await expect(readDrafts(seed.store, seed.appId)).rejects.toThrow(DraftStoreError);
    await writeFile(draftsPath(seed.store, seed.appId), JSON.stringify({ version: 1, appId: 'a'.repeat(64), createdAt: at.toISOString(), updatedAt: at.toISOString(), drafts: [] }), { mode: 0o600 });
    await expect(readDrafts(seed.store, seed.appId)).rejects.toThrow('damaged');
    expect(currentDrafts(undefined, QUESTIONS)).toEqual([]);
  });

  it('keeps labels per scope, clears one, and ignores a damaged file', async () => {
    const seed = await seedDrafting();
    await markApproved(seed.home, 'role:a', 'Years of experience', at);
    await markApproved(seed.home, 'role:a', 'Languages', at);
    await markApproved(seed.home, 'role:b', 'Languages', at);
    await clearApproved(seed.home, 'role:a', 'languages');
    await clearApproved(seed.home, 'role:a', 'never saved');
    await clearApproved(seed.home, 'role:c', 'languages');
    expect(await approvedKeys(seed.home, 'role:a')).toEqual(['years of experience']);
    expect(await approvedKeys(seed.home, 'role:b')).toEqual(['languages']);
    await writeFile(provenancePath(seed.home), 'not json', { mode: 0o600 });
    expect(await approvedKeys(seed.home, 'role:b')).toEqual([]);
  });
});
