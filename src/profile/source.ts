import path from 'node:path';
import { loadProfile, type LoadedProfile } from './load.ts';
import { readFile, realpath } from 'node:fs/promises';
import { writeProfile } from './save.ts';
import { deepMerge, inspectRole, loadRole, readRoleFiles, splitForRole, writeRoleFiles, type RoleState } from './roles.ts';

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

/**
 * The profile as stored, complete or not (first-run onboarding). A role profile may be unfinished; one profile file
 * (`--profile`, the layout before roles) is loaded as always.
 */
export async function inspectSource(source: ProfileSource): Promise<RoleState> {
  return source.kind === 'file' ? { complete: true, profile: await loadProfile(source.path) } : inspectRole(source.home, source.role);
}

/** The options a child `apply` needs to use the same profile. */
export const sourceArgs = (source: ProfileSource): string[] =>
  source.kind === 'file' ? ['--profile', source.path] : ['--role', source.role];

/** The role, or null for a single-file profile. */
export const sourceRole = (source: ProfileSource): string | null => source.kind === 'role' ? source.role : null;

/** The stored profile as one object to read and write back, whichever way it is kept. */
export interface ProfileStore {
  read(): Promise<Record<string, unknown>>;
  /** Validated like every profile save, the previous version kept as `.bak`. */
  write(profile: Record<string, unknown>): Promise<void>;
}

/**
 * One file as it is. A role profile as the whole profile the role runs with (the base under the role), split back
 * into the layers on a write (R55).
 */
export function profileStore(source: ProfileSource): ProfileStore {
  if (source.kind === 'file') {
    return {
      read: async () => JSON.parse(await readFile(await realpath(source.path), 'utf8')) as Record<string, unknown>,
      write: async (profile) => { await writeProfile(source.path, profile); },
    };
  }
  return {
    read: async () => {
      const { base, role } = await readRoleFiles(source.home, source.role);
      return deepMerge(base, role);
    },
    write: async (profile) => {
      await writeRoleFiles(source.home, source.role, splitForRole(await readRoleFiles(source.home, source.role), profile));
    },
  };
}
