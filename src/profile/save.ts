import { chmod, readFile, realpath } from 'node:fs/promises';
import { writeFileAtomic } from '../home/atomic.ts';
import { parseProfile } from './load.ts';

/** Where the previous version of a profile is kept: next to it, one edit back. */
export const backupPath = (file: string): string => `${file}.bak`;

/** The profile without its answers bank, or undefined when the text is not a JSON object. */
function withoutAnswers(text: string): string | undefined {
  try {
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
    return JSON.stringify({ ...parsed, answers: undefined });
  } catch {
    return undefined;
  }
}

/**
 * The one way a profile file is rewritten (CLI answers and the portal alike): validated with the CLI's schema
 * (a `ProfileError` names paths and reasons, never values), the current version copied to `<file>.bak`, then the
 * new one written atomically. Both files are 0600. A symlinked profile is written at its target.
 *
 * The backup is the version before the last edit of anything but the answers bank: saving answers, which happens
 * on every resume, keeps it, so it still holds the profile from before the last real edit. Writing the content
 * already stored changes nothing.
 */
export async function writeProfile(profilePath: string, raw: unknown): Promise<string> {
  const file = await realpath(profilePath);
  parseProfile(raw, file);
  const previous = await readFile(file, 'utf8');
  const next = `${JSON.stringify(raw, null, 2)}\n`;
  // Nothing to write, but a file that was ever left readable by others is made private again.
  if (next === previous) {
    await chmod(file, 0o600);
    return file;
  }
  const kept = withoutAnswers(previous);
  if (kept === undefined || kept !== withoutAnswers(next)) await writeFileAtomic(backupPath(file), previous);
  await writeFileAtomic(file, next);
  return file;
}
