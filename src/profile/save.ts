import { readFile, realpath } from 'node:fs/promises';
import { writeFileAtomic } from '../home/atomic.ts';
import { parseProfile } from './load.ts';

/** Where the previous version of a profile is kept: next to it, one version back. */
export const backupPath = (file: string): string => `${file}.bak`;

/**
 * The one way a profile file is rewritten (CLI answers and the portal alike): validated with the CLI's schema
 * (a `ProfileError` names paths and reasons, never values), the current version copied to `<file>.bak`, then the
 * new one written atomically. Both files are 0600. A symlinked profile is written at its target.
 */
export async function writeProfile(profilePath: string, raw: unknown): Promise<string> {
  const file = await realpath(profilePath);
  parseProfile(raw, file);
  const previous = await readFile(file);
  await writeFileAtomic(backupPath(file), previous);
  await writeFileAtomic(file, `${JSON.stringify(raw, null, 2)}\n`);
  return file;
}
