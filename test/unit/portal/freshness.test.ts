import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { currentFingerprint, profileChanged } from '../../../src/portal/freshness.ts';
import { applicationProfileFingerprint, fileSource, loadProfile } from '../../../src/profile/index.ts';
import type { ApplicationState } from '../../../src/state/index.ts';
import { syntheticProfile } from '../profile/fixture.ts';

let dir: string;
let profilePath: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ja-fresh-'));
  profilePath = path.join(dir, 'profile.json');
  await writeFile(profilePath, JSON.stringify(syntheticProfile()), { mode: 0o600 });
  await writeFile(path.join(dir, 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const state = (profileFingerprint: string, finished = false) => ({ profileFingerprint, finished }) as ApplicationState;

describe('profile freshness', () => {
  it('is the fingerprint a fill would carry now, or undefined when the profile or résumé cannot be read', async () => {
    const now = await currentFingerprint(fileSource(profilePath));
    expect(now).toBe(await applicationProfileFingerprint(await loadProfile(profilePath)));
    await rm(path.join(dir, 'resume.pdf'));
    expect(await currentFingerprint(fileSource(profilePath))).toBeUndefined();
    expect(await currentFingerprint(fileSource(path.join(dir, 'missing.json')))).toBeUndefined();
  });

  it('flags only open, unfinished applications filled from another profile', async () => {
    const now = (await currentFingerprint(fileSource(profilePath)))!;
    const old = `p2:${'1'.repeat(64)}`;
    for (const status of ['draft', 'needs-input', 'blocked', 'at-review'] as const) {
      expect(profileChanged(status, state(old), now), status).toBe(true);
      expect(profileChanged(status, state(now), now), status).toBe(false);
    }
    for (const status of ['submitted', 'confirmed', 'interview', 'rejected', 'withdrawn', 'applied-elsewhere'] as const) {
      expect(profileChanged(status, state(old), now), status).toBe(false);
    }
    expect(profileChanged('draft', state(old, true), now)).toBe(false);
    expect(profileChanged('draft', undefined, now)).toBe(false);
    expect(profileChanged('draft', state(old), undefined)).toBe(false);
  });
});
