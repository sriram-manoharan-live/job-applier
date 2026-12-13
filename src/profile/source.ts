import path from 'node:path';
import { loadProfile, type LoadedProfile } from './load.ts';
import { loadRole } from './roles.ts';

/**
 * Where a run's profile comes from: one file (`--profile <file>`, the layout before roles), or a role profile layered
 * on the shared base under the home directory.
 */
export type ProfileSource =
  | { kind: 'file'; path: string }
  | { kind: 'role'; home: string; role: string };

export const fileSource = (file: string): ProfileSource => ({ kind: 'file', path: path.resolve(file) });
export const roleSource = (home: string, role: string): ProfileSource => ({ kind: 'role', home: path.resolve(home), role });

export function loadFromSource(source: ProfileSource): Promise<LoadedProfile> {
  return source.kind === 'file' ? loadProfile(source.path) : loadRole(source.home, source.role);
}

/** The options a child `apply` needs to use the same profile. */
export const sourceArgs = (source: ProfileSource): string[] =>
  source.kind === 'file' ? ['--profile', source.path] : ['--role', source.role];

/** The role, or null for a single-file profile. */
export const sourceRole = (source: ProfileSource): string | null => source.kind === 'role' ? source.role : null;
