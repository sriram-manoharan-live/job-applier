import { open } from 'node:fs/promises';
import { ProfileError, type ProfileIssue } from './load.ts';
import { isDryRun } from './mode.ts';
import { loadFromSource, type ProfileSource } from './source.ts';

/** What `apply profile check` knows about a profile. Statuses, counts and field paths only: never a value. */
export interface ProfileCheck {
  /** `unreadable`: the profile could not be read at all (missing, not JSON, unknown role). */
  profile: 'valid' | 'invalid' | 'unreadable';
  /** Absent unless the profile validated. */
  kind?: 'real' | 'dummy';
  /** Each issue is a field path and a fixed message; the schema's messages never quote the value. */
  issues: ProfileIssue[];
  resume?: 'ok' | 'missing' | 'not-a-pdf';
  /** How many saved answers the profile holds. */
  answers?: number;
}

/** A PDF starts with this; the file's content is read for these five bytes and never kept. */
async function resumeStatus(file: string): Promise<NonNullable<ProfileCheck['resume']>> {
  let handle;
  try {
    handle = await open(file, 'r');
  } catch {
    return 'missing';
  }
  try {
    if (!(await handle.stat()).isFile()) return 'missing';
    const head = Buffer.alloc(5);
    const { bytesRead } = await handle.read(head, 0, 5, 0);
    return bytesRead === 5 && head.toString('latin1') === '%PDF-' ? 'ok' : 'not-a-pdf';
  } finally {
    await handle.close();
  }
}

/** Loads the profile the way every command does and reports whether it can be used (R34). */
export async function checkProfile(source: ProfileSource): Promise<ProfileCheck> {
  let profile;
  try {
    profile = await loadFromSource(source);
  } catch (error) {
    // Only a validation failure has issues worth printing; any other message may quote a path or a value.
    return error instanceof ProfileError && error.issues.length
      ? { profile: 'invalid', issues: error.issues }
      : { profile: 'unreadable', issues: [] };
  }
  return {
    profile: 'valid', issues: [], kind: isDryRun(profile) ? 'dummy' : 'real',
    resume: await resumeStatus(profile.resumePath), answers: Object.keys(profile.answers).length,
  };
}

/** True when the profile can be used for a real application. */
export const usable = (check: ProfileCheck): boolean => check.profile === 'valid' && check.kind === 'real' && check.resume === 'ok';

/** The lines `apply profile check` prints. */
export function describeCheck(check: ProfileCheck): string {
  return [
    `profile: ${check.profile}`,
    ...(check.kind ? [`kind: ${check.kind}`] : []),
    ...check.issues.map((issue) => `  ${issue.file ? `${issue.file}: ` : ''}${issue.path}: ${issue.message}`),
    ...(check.resume ? [`resume: ${check.resume}`] : []),
    ...(check.answers === undefined ? [] : [`answers: ${check.answers} saved`]),
    ...(check.kind === 'dummy' ? ['A dummy profile never submits: put your real profile in place.'] : []),
  ].join('\n');
}
