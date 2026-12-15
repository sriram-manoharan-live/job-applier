import type { ProfileIssue } from './load.ts';
import { ProfileSchema } from './schema.ts';

/**
 * First-run onboarding (R39/R45/R55/R56): a new role profile starts empty and is filled in steps (an import, the
 * portal's Profile page). Until every required section is there the profile is *incomplete*: it can be stored and
 * edited, but no application runs with it. Wrong values are never "incomplete": they stay errors.
 */

/** The top-level sections a usable profile must have, as the schema says (the ones without a default). */
export const REQUIRED_SECTIONS: readonly string[] = Object.entries(ProfileSchema.shape)
  .filter(([, schema]) => !schema.safeParse(undefined).success)
  .map(([key]) => key);

/** The section a profile issue's path starts in (`person.firstName` → `person`). */
export const sectionOf = (issue: Pick<ProfileIssue, 'path'>): string => issue.path.split(/[.[]/)[0]!;

/** A value that is not there yet, inside a required section: something to fill in, not something wrong. */
export const isMissing = (issue: ProfileIssue): boolean =>
  issue.message === 'required' && REQUIRED_SECTIONS.includes(sectionOf(issue));

/** True when the profile has problems and every one of them is only a missing required value. */
export const onlyMissing = (issues: readonly ProfileIssue[]): boolean => issues.length > 0 && issues.every(isMissing);

/** The required sections the issues name, in the schema's order. Paths only, never a value. */
export function missingSections(issues: readonly ProfileIssue[]): string[] {
  const named = new Set(issues.filter(isMissing).map(sectionOf));
  return REQUIRED_SECTIONS.filter((section) => named.has(section));
}

/** The line an error gives for an unfinished profile: the missing paths and where to fill them. */
export function finishProfileHint(issues: readonly ProfileIssue[]): string {
  return `Finish your profile first: ${issues.filter(isMissing).map(({ path }) => path).join(', ')} still missing. `
    + 'Fill them on the Profile page of `apply portal` (import your resume or LinkedIn export there, or with `apply import`).';
}
