import { loadConfig, type OwnedBoard } from '../config/index.ts';
import type { HomePaths } from '../home/layout.ts';
import { isTestOwned } from '../profile/owned.ts';
import type { Profile } from '../profile/schema.ts';
import type { ProfileSource } from '../profile/source.ts';
import type { AtsTarget } from '../types.ts';

/** Present only for the test identity (R33). `binding` is absent until the candidate has bound a board. */
export interface OwnedLimit {
  binding: OwnedBoard | undefined;
}

/** The limit a run is under, or `undefined` for a normal profile. An unreadable config binds nothing: it fails closed. */
export async function ownedLimitFor(
  profile: Pick<Profile, 'testOwned'>, source: ProfileSource | undefined, home: HomePaths,
): Promise<OwnedLimit | undefined> {
  if (!(await isTestOwned(profile, source, home.root))) return undefined;
  const config = await loadConfig(home.root).catch(() => undefined);
  return { binding: config?.ownedBoard };
}

/**
 * R33: why the test identity may not act on this target, or `undefined` when it is the bound board. The board must
 * match exactly (same ATS, same token, no prefix or suffix); a target without a board token never matches. Checked in
 * every mode: the identity never touches an employer posting, not even to fill a form.
 */
export function ownedTargetRefusal(limit: OwnedLimit | undefined, target: AtsTarget): string | undefined {
  if (!limit) return undefined;
  const { binding } = limit;
  if (!binding) return 'The test-owned profile has no board bound yet. Run `apply owned bind <your test job URL>` first.';
  if (target.ats === binding.ats && target.boardToken?.toLowerCase() === binding.board) return undefined;
  return 'The test-owned profile only acts on the board you bound with `apply owned bind`. This is a different target, so nothing was opened.';
}
