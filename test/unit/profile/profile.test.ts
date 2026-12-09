import { mkdtemp, readFile, rm, symlink, mkdir, stat, writeFile, lstat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { saveAnswer, profileFingerprint, defaultProfilePath, formatIssue, loadProfile, parseProfile, ProfileError, isDryRun, normalizeQuestionKey, AnswerValueSchema, ProfileSchema } from '../../../src/profile/index.ts';
import { syntheticProfile } from './fixture.ts';

const dirs: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'profile-test-'));
  dirs.push(dir);
  return dir;
}
afterEach(async () => { await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true }))); });

describe('profile schema, loading, and mode', () => {
  it('loads defaults, preserves loose keys, and freezes the result', async () => {
    const dir = await tempDir();
    const file = path.join(dir, 'profile.json');
    await writeFile(file, JSON.stringify(syntheticProfile({ _note: 'kept', workAuthorization: { authorizedUS: true, requiresSponsorship: false, authorizedIndia: true }, experience: [{ title: 'Engineer', company: 'Example', start: '2020', end: null }] })), { mode: 0o600 });
    const profile = await loadProfile(file);
    expect(profile.schemaVersion).toBe(1);
    expect(profile.experience[0]?.end).toBeNull();
    expect(profile['_note']).toBe('kept');
    expect(profile.resumePath).toBe(path.join(dir, 'resume.pdf'));
    expect(Object.isFrozen(profile)).toBe(true);
    expect(Object.isFrozen(profile.person)).toBe(true);
    const nested = { child: {} };
    Object.freeze(nested);
    const withFrozenExtra = parseProfile(syntheticProfile({ _note: nested }), 'profile');
    expect(Object.isFrozen((withFrozenExtra['_note'] as { child: object }).child)).toBe(true);
    const cyclic: Record<string, unknown> = {};
    cyclic['self'] = cyclic;
    const withCycle = parseProfile(syntheticProfile({ _note: cyclic }), 'profile');
    expect(Object.isFrozen(withCycle['_note'])).toBe(true);
    expect(isDryRun(profile)).toBe(false);
    expect(isDryRun({ dummy: true })).toBe(true);
    expect(isDryRun({ dummy: false })).toBe(false);
    expect(isDryRun.length).toBe(1);
    expect((isDryRun as (...args: unknown[]) => boolean)({ dummy: true }, false)).toBe(true);
    expect(ProfileSchema.parse(syntheticProfile({ dummy: true })).dummy).toBe(true);
    expect(AnswerValueSchema.safeParse(['a', 'b']).success).toBe(true);
  });

  it('formats safe validation errors without exposing supplied values', () => {
    const missing = syntheticProfile();
    delete (missing['contact'] as Record<string, unknown>)['email'];
    expect(() => parseProfile(missing, '/safe/profile.json')).toThrow(/contact.email: required/);
    expect(() => parseProfile(syntheticProfile({ contact: { email: 42, phone: 'x' } }), 'profile')).toThrow(/contact.email: expected string, received number/);
    for (const invalidParent of [null, 42]) {
      const changingProfile = syntheticProfile({ person: { firstName: null, lastName: 'Example' } });
      let personReads = 0;
      const unstableProfile = new Proxy(changingProfile, {
        get(target, key, receiver) {
          if (key === 'person' && personReads++ > 0) return invalidParent;
          return Reflect.get(target, key, receiver);
        },
      });
      expect(() => parseProfile(unstableProfile, 'profile')).toThrow(/person.firstName: required/);
    }
    const sentinel = 'private-sentinel-8921';
    expect(() => parseProfile(syntheticProfile({ contact: { email: sentinel, phone: 'x' } }), 'profile')).toThrow('contact.email: expected an email address');
    expect(() => parseProfile(syntheticProfile({ schemaVersion: 9 }), 'profile')).toThrow('schemaVersion: unsupported schemaVersion');
    for (const data of [syntheticProfile({ experience: [{ title: 'x', company: 'y', start: sentinel }] })]) {
      try { parseProfile(data, 'profile'); throw new Error('expected invalid profile'); } catch (error) { expect(String(error)).not.toContain(sentinel); }
    }
    const cases = [
      { code: 'invalid_format', path: ['a'], input: sentinel },
      { code: 'invalid_value', path: [], input: sentinel },
      { code: 'invalid_union', path: ['a'], input: sentinel },
      { code: 'too_small', path: ['a'], input: sentinel },
      { code: 'unrecognized_keys', path: ['a'], keys: ['keyName'] },
    ];
    for (const issue of cases) expect(formatIssue({ ...issue, message: sentinel } as never).message).not.toContain(sentinel);
    expect(formatIssue({ code: 'invalid_type', path: ['experience', 0, 'title'], expected: 'string', input: 42, message: 'x' } as never)).toEqual({ path: 'experience[0].title', message: 'expected string, received number' });
    expect(formatIssue({ code: 'invalid_type', path: ['x'], expected: 'string', input: null, message: 'x' } as never).message).toBe('expected string, received null');
    expect(formatIssue({ code: 'invalid_type', path: ['x'], expected: 'string', input: [], message: 'x' } as never).message).toBe('expected string, received array');
    expect(formatIssue({ code: 'invalid_type', path: ['x'], expected: 'string', input: undefined, message: 'x' } as never).message).toBe('required');
    expect(formatIssue({ code: 'other', path: [], message: 'x' } as never)).toEqual({ path: '(root)', message: 'invalid value' });
  });

  it('handles JSON, missing files, and non-missing I/O errors', async () => {
    const dir = await tempDir();
    const malformed = path.join(dir, 'bad.json');
    await writeFile(malformed, '{"secret":"json-sentinel"');
    try { await loadProfile(malformed); throw new Error('expected parse failure'); } catch (error) {
      expect(error).toBeInstanceOf(ProfileError);
      expect((error as Error).message).toContain('not valid JSON');
      expect((error as Error).message).not.toContain('json-sentinel');
      expect((error as Error & { cause?: unknown }).cause).toBeUndefined();
    }
    await expect(loadProfile(path.join(dir, 'missing'))).rejects.toThrow('profile not found:');
    const directory = path.join(dir, 'directory');
    await mkdir(directory);
    await expect(loadProfile(directory)).rejects.toMatchObject({ code: 'EISDIR' });
  });

  it('resolves the default file from the home override', () => {
    expect(defaultProfilePath({ JOB_APPLIER_HOME: '/tmp/custom-home' } as NodeJS.ProcessEnv)).toBe('/tmp/custom-home/profile.json');
  });
});

describe('question keys, fingerprints, and saved answers', () => {
  it('normalizes punctuation, accents, whitespace, and idempotently', () => {
    expect(normalizeQuestionKey('Are you legally authorized to work in the U.S.?')).toBe(normalizeQuestionKey('are you legally authorized to work in the us'));
    expect(normalizeQuestionKey('Do you have a résumé?*')).toBe('do you have a resume');
    expect(normalizeQuestionKey('Don’t use U.S. forms.')).toBe('dont use us forms');
    expect(normalizeQuestionKey("What's your company's, name?")).toBe('whats your companys name');
    expect(normalizeQuestionKey('  A\t  B  ')).toBe('a b');
    expect(normalizeQuestionKey('***')).toBe('');
    const normalized = normalizeQuestionKey('Why?');
    expect(normalizeQuestionKey(normalized)).toBe(normalized);
  });

  it('hashes canonical profile data, excluding answers and resume path', () => {
    const a = syntheticProfile({ person: { firstName: 'Taylor', lastName: 'Example' }, skills: ['TypeScript'], answers: { x: 'a' }, resumePath: '/resume-a.pdf', metadata: { answers: 'left', resumePath: 'nested' } });
    const b = { ...a, answers: { x: 'b' }, resumePath: '/resume-b.pdf', person: { lastName: 'Example', firstName: 'Taylor' } };
    const fa = profileFingerprint(a as never);
    expect(fa).toMatch(/^p1:[a-f0-9]{16}$/);
    expect(profileFingerprint(b as never)).toBe(fa);
    expect(profileFingerprint(syntheticProfile({ person: { firstName: 'Other', lastName: 'Example' } }) as never)).not.toBe(fa);
    expect(profileFingerprint({ ...a, metadata: { answers: 'right', resumePath: 'nested' } } as never)).not.toBe(fa);
    expect(fa).not.toContain('Taylor');
    expect(profileFingerprint({ z: 1, 'é': 2, A: 3 } as never)).toBe(profileFingerprint({ A: 3, 'é': 2, z: 1 } as never));
  });

  it('saves validated answers atomically while preserving unknown keys and symlinks', async () => {
    const dir = await tempDir();
    const target = path.join(dir, 'profile.json');
    const withoutAnswers = path.join(dir, 'without-answers.json');
    await writeFile(withoutAnswers, JSON.stringify(syntheticProfile()));
    await saveAnswer(withoutAnswers, 'First answer', 'added');
    expect(JSON.parse(await readFile(withoutAnswers, 'utf8'))).toMatchObject({ answers: { 'first answer': 'added' } });
    const link = path.join(dir, 'linked.json');
    const raw = syntheticProfile({ _note: 'preserve', answers: { oldKey: 'old' } });
    await writeFile(target, JSON.stringify(raw), { mode: 0o600 });
    await symlink(target, link);
    await saveAnswer(link, 'How Did You Hear?', 'Referral');
    await saveAnswer(target, 'Do you agree?', true);
    await saveAnswer(target, 'List skills', ['one', 'two']);
    await saveAnswer(target, 'old key', 'updated');
    const saved = JSON.parse(await readFile(target, 'utf8')) as Record<string, unknown>;
    expect(saved['_note']).toBe('preserve');
    expect(saved['answers']).toEqual({ oldKey: 'old', 'how did you hear': 'Referral', 'do you agree': true, 'list skills': ['one', 'two'], 'old key': 'updated' });
    expect((await stat(target)).mode & 0o777).toBe(0o600);
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    const before = await readFile(target, 'utf8');
    await expect(saveAnswer(target, 'key', { secret: 'not-string' })).rejects.toThrow('invalid answer value');
    await expect(saveAnswer(target, '***', 'value')).rejects.toThrow('answer key is empty');
    expect(await readFile(target, 'utf8')).toBe(before);
    const invalid = path.join(dir, 'invalid.json');
    await writeFile(invalid, JSON.stringify(syntheticProfile({ contact: { email: 'bad', phone: 'x' } })));
    await expect(saveAnswer(invalid, 'key', 'value')).rejects.toBeInstanceOf(ProfileError);
    expect(await readFile(invalid, 'utf8')).toContain('"email":"bad"');
    const malformed = path.join(dir, 'malformed.json');
    await writeFile(malformed, '{broken');
    await expect(saveAnswer(malformed, 'key', 'value')).rejects.toThrow('not valid JSON');
  });
});
