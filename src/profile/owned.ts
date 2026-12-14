import { realpath } from 'node:fs/promises';
import path from 'node:path';
import type { Profile } from './schema.ts';
import type { ProfileSource } from './source.ts';

/** `<home>/test-owned/`: a profile file kept here is the test identity even without the flag. */
export const TEST_OWNED_DIR = 'test-owned';

/** The path with symlinks resolved; the part that is not there yet is kept as written under the deepest folder that is. */
async function real(file: string): Promise<string> {
  const absolute = path.resolve(file);
  const missing: string[] = [];
  for (let current = absolute; ; current = path.dirname(current)) {
    const found = await realpath(current).catch(() => undefined);
    if (found !== undefined) return path.join(found, ...missing);
    missing.unshift(path.basename(current));
  }
}

/**
 * R33: whether this run uses the candidate's test identity. Either marker is enough, so dropping one does not free
 * the profile: `"testOwned": true` in the file, or the file living (after symlinks) in `<home>/test-owned/`.
 */
export async function isTestOwned(profile: Pick<Profile, 'testOwned'>, source: ProfileSource | undefined, home: string): Promise<boolean> {
  if (profile.testOwned === true) return true;
  if (source?.kind !== 'file') return false;
  const inside = path.relative(await real(path.join(home, TEST_OWNED_DIR)), await real(source.path));
  return inside !== '' && !inside.startsWith('..') && !path.isAbsolute(inside);
}
