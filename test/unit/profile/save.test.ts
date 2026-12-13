import { mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  answersQuestion, backupPath, DUMMY_PROFILE, isDryRun, normalizeQuestionKey, parseProfile, ProfileError, saveAnswer, writeProfile,
} from '../../../src/profile/index.ts';
import { scanText } from '../../../src/hygiene/pii.ts';
import { syntheticProfile } from './fixture.ts';

let dir: string;
let file: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ja-save-'));
  file = path.join(dir, 'profile.json');
  await writeFile(file, JSON.stringify(syntheticProfile()), { mode: 0o644 });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const mode = async (target: string) => (await stat(target)).mode & 0o777;

describe('writeProfile', () => {
  it('writes a valid profile atomically with 0600 and keeps the previous version as .bak (0600)', async () => {
    const before = await readFile(file, 'utf8');
    const next = syntheticProfile({ pronouns: 'they/them' });
    expect(await writeProfile(file, next)).toBe(await realpath(file));
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(next);
    expect(await readFile(backupPath(file), 'utf8')).toBe(before);
    expect(await mode(file)).toBe(0o600);
    expect(await mode(backupPath(file))).toBe(0o600);
    // Only one version back: a second save replaces the backup.
    await writeProfile(file, syntheticProfile({ pronouns: 'she/her' }));
    expect(JSON.parse(await readFile(backupPath(file), 'utf8'))).toEqual(next);
  });

  it('refuses an invalid profile with paths and reasons only, writing nothing', async () => {
    const before = await readFile(file, 'utf8');
    const error = await writeProfile(file, syntheticProfile({ contact: { email: 'SECRET-not-an-email', phone: '1' } })).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProfileError);
    expect((error as ProfileError).issues).toEqual([{ path: 'contact.email', message: 'expected an email address' }]);
    expect(JSON.stringify((error as ProfileError).issues)).not.toContain('SECRET');
    expect(await readFile(file, 'utf8')).toBe(before);
    await expect(stat(backupPath(file))).rejects.toThrow();
  });

  it('writes a symlinked profile at its target and keeps the link', async () => {
    const link = path.join(dir, 'link.json');
    await symlink(file, link);
    await writeProfile(link, syntheticProfile({ pronouns: 'they/them' }));
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ pronouns: 'they/them' });
    expect(await stat(backupPath(file))).toBeTruthy();
  });

  it('is what saveAnswer writes through; answer saves keep the backup from before the last real edit', async () => {
    const original = await readFile(file, 'utf8');
    await writeProfile(file, syntheticProfile({ pronouns: 'they/them' }));
    await saveAnswer(file, 'Notice period?', '2 weeks');
    await saveAnswer(file, 'Start date', 'soon');
    expect(await readFile(backupPath(file), 'utf8')).toBe(original);
    expect(JSON.parse(await readFile(file, 'utf8')).answers).toEqual({ 'notice period': '2 weeks', 'start date': 'soon' });
    expect(await mode(file)).toBe(0o600);
  });

  it('writes nothing when the content is already stored, but makes a readable file private again', async () => {
    const same = syntheticProfile();
    await writeFile(file, `${JSON.stringify(same, null, 2)}\n`, { mode: 0o644 });
    await writeProfile(file, same);
    await expect(stat(backupPath(file))).rejects.toThrow();
    expect(await mode(file)).toBe(0o600);
  });

  it.each([['[]'], ['{']])('keeps a backup of a stored file that is not a JSON object (%s)', async (text) => {
    await writeFile(file, text);
    await writeProfile(file, syntheticProfile());
    expect(await readFile(backupPath(file), 'utf8')).toBe(text);
  });
});

describe('answer-key normalization', () => {
  it.each([
    ['Years of Experience?', 'years of experience'],
    ['  How did   you HEAR about us?? ', 'how did you hear about us'],
    ['Café résumé', 'cafe resume'],
    ["Candidate's pronouns", 'candidates pronouns'],
    ['U.S. citizen', 'us citizen'],
    ['years_experience', 'years experience'],
    ['***', ''],
    ['', ''],
  ])('%j → %j', (label, key) => {
    expect(normalizeQuestionKey(label)).toBe(key);
  });
});

describe('answersQuestion', () => {
  it.each([
    ['notice period', 'notice period', true],
    ['Notice Period?', 'notice period', true],
    ['workAuthorizedUS', 'work authorized us', true],
    ['noticePeriod', 'notice period', true],
    ['notice', 'notice period', false],
  ])('%j answers %j: %s', (stored, key, expected) => {
    expect(answersQuestion(stored, key)).toBe(expected);
  });
});

describe('the dummy profile', () => {
  it('is a valid dry-run profile with no PII-like value', () => {
    const profile = parseProfile(DUMMY_PROFILE, path.join(dir, 'profile.json'));
    expect(isDryRun(profile)).toBe(true);
    expect(scanText(JSON.stringify(DUMMY_PROFILE, null, 1), { file: 'dummy.json' })).toEqual([]);
  });
});
