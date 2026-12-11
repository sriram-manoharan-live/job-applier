import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { LoadedProfile } from './load.ts';
import type { Profile } from './schema.ts';

function canonical(value: unknown, excludeProfileFields = false): unknown {
  if (Array.isArray(value)) return value.map((item) => canonical(item));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !excludeProfileFields || (key !== 'answers' && key !== 'resumePath'))
      .sort(([a], [b]) => a < b ? -1 : 1)
      .map(([key, item]) => [key, canonical(item)]));
  }
  return value;
}

export function profileFingerprint(profile: Profile & { resumePath?: string }): string {
  return `p1:${createHash('sha256').update(JSON.stringify(canonical(profile, true))).digest('hex').slice(0, 16)}`;
}

/** Fingerprint the material used by an application, including the uploaded résumé. */
export async function applicationProfileFingerprint(profile: LoadedProfile): Promise<string> {
  const resume = await readFile(profile.resumePath).catch(() => {
    throw new Error('Cannot read résumé for the application fingerprint');
  });
  return `p2:${createHash('sha256').update(profileFingerprint(profile)).update(resume).digest('hex')}`;
}
