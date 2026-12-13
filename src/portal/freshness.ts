import { applicationProfileFingerprint, loadProfile } from '../profile/index.ts';
import type { ApplicationState } from '../state/index.ts';
import type { Status } from '../tracker/index.ts';

/** The statuses of an application nothing has been sent for yet: the only ones a re-fill may touch. */
const OPEN: readonly Status[] = ['draft', 'needs-input', 'blocked', 'at-review'];

/**
 * The fingerprint an application filled now would carry (profile and résumé), or `undefined` when the profile or
 * the résumé cannot be read: then nothing is flagged, rather than everything.
 */
export async function currentFingerprint(profilePath: string): Promise<string | undefined> {
  try {
    return await applicationProfileFingerprint(await loadProfile(profilePath));
  } catch {
    return undefined;
  }
}

/** True when an application still open was filled from a profile that has changed since. Submitted ones never are. */
export function profileChanged(status: Status, state: ApplicationState | undefined, fingerprint: string | undefined): boolean {
  if (!state || state.finished || fingerprint === undefined || !OPEN.includes(status)) return false;
  return state.profileFingerprint !== fingerprint;
}
