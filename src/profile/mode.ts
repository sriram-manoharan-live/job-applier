import type { Profile } from './schema.ts';

/** A dummy profile always runs in dry-run mode; no caller option can override this. */
export function isDryRun(profile: Pick<Profile, 'dummy'>): boolean {
  return profile.dummy === true;
}
