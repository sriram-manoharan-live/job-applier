import { applicationProfileFingerprint, loadFromSource, type ProfileSource } from '../profile/index.ts';
import type { ApplicationState } from '../state/index.ts';
import { BEFORE_SUBMIT, type Status } from '../tracker/index.ts';

/** Whether nothing has been sent for an application yet: the only ones a re-fill or resume may touch. */
export const isOpen = (status: Status): boolean => (BEFORE_SUBMIT as readonly Status[]).includes(status);

/**
 * The fingerprint an application filled now would carry (profile and résumé), or `undefined` when the profile or
 * the résumé cannot be read: then nothing is flagged, rather than everything.
 */
export async function currentFingerprint(source: ProfileSource): Promise<string | undefined> {
  try {
    return await applicationProfileFingerprint(await loadFromSource(source));
  } catch {
    return undefined;
  }
}

/** True when an application still open was filled from a profile that has changed since. Submitted ones never are. */
export function profileChanged(status: Status, state: ApplicationState | undefined, fingerprint: string | undefined): boolean {
  if (!state || state.finished || fingerprint === undefined || !isOpen(status)) return false;
  return state.profileFingerprint !== fingerprint;
}
