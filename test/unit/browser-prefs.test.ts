import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { autofillOff, disableAutofill, mergePrefs } from '../../src/browser/prefs.ts';

let dir: string;
const file = () => path.join(dir, 'Default', 'Preferences');
const read = async () => JSON.parse(await readFile(file(), 'utf8')) as Record<string, unknown>;

beforeEach(async () => { dir = await mkdtemp(path.join(tmpdir(), 'job-applier-prefs-')); });
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

it('creates the Preferences file, private to the user, with autofill and passwords off', async () => {
  await disableAutofill(dir);
  expect(await read()).toEqual(autofillOff);
  expect((await stat(file())).mode & 0o777).toBe(0o600);
});

it('keeps every other preference and overrides what Chromium turned back on', async () => {
  await mkdir(path.join(dir, 'Default'), { recursive: true });
  await writeFile(file(), JSON.stringify({
    autofill: { profile_enabled: true, last_version: 5 }, credentials_enable_service: true,
    profile: { name: 'Person 1', password_manager_enabled: true }, session: { restore: 1 },
  }));
  await disableAutofill(dir);
  expect(await read()).toEqual({
    autofill: { profile_enabled: false, credit_card_enabled: false, last_version: 5 },
    credentials_enable_service: false,
    profile: { name: 'Person 1', password_manager_enabled: false },
    session: { restore: 1 },
  });
});

it.each(['{not json', '[1, 2]', 'null'])('replaces an unreadable or non-object file (%s)', async (text) => {
  await mkdir(path.join(dir, 'Default'), { recursive: true });
  await writeFile(file(), text);
  await disableAutofill(dir);
  expect(await read()).toEqual(autofillOff);
});

it('reports a Preferences path it cannot read', async () => {
  await mkdir(file(), { recursive: true });
  await expect(disableAutofill(dir)).rejects.toThrow();
});

it('merges nested objects and replaces anything else', () => {
  expect(mergePrefs({ a: { b: 1, c: [1] }, d: 'x' }, { a: { c: { e: 2 } }, d: { f: 3 } }))
    .toEqual({ a: { b: 1, c: { e: 2 } }, d: { f: 3 } });
});
