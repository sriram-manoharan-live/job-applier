import { randomBytes } from 'node:crypto';
import { access, readFile, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { loadConfig, saveDefaultRole } from '../config/index.ts';
import { ifPresent } from '../state/files.ts';
import { parseProfile } from './load.ts';
import { BASE_LAYER, DEFAULT_ROLE } from './role-slug.ts';
import { mergeRole, profilesRoot, splitProfile, writeNewLayer, type AnswerBank, type RoleFiles } from './roles.ts';
import { isRoleIndependent } from './scope.ts';

export type Migration =
  /** Nothing to do: role profiles exist already, or there is no single profile. */
  | { status: 'none' }
  | { status: 'migrated' }
  /** The single profile is not valid: it is left as it was, and runs keep using it until it is fixed. */
  | { status: 'invalid'; legacy: string };

export const legacyProfilePath = (home: string): string => path.join(home, 'profile.json');
export const migratedPath = (home: string): string => path.join(home, 'profile.json.migrated');

/** Test seams: the step that moves the new layout into place, and what happens before the old file is retired. */
export interface MigrateDeps {
  rename?: (from: string, to: string) => Promise<void>;
  afterLayout?: () => Promise<void>;
}

/**
 * Turns a single `profile.json` into role profiles (R55): the shared keys become `profiles/base`, the rest the role
 * `default`, and its answers go to the base or the role by question. The result is validated before anything is
 * written; the layout is written into a temp directory and renamed into place in one step; the default role is
 * set; then the old file is renamed `profile.json.migrated` (never deleted). A dummy profile stays dummy in both
 * layers, so every run with it stays dry-run.
 */
export async function migrateLegacyProfile(home: string, deps: MigrateDeps = {}): Promise<Migration> {
  const legacy = legacyProfilePath(home);
  if (await access(profilesRoot(home)).then(() => true, () => false)) return { status: 'none' };
  const text = await ifPresent(readFile(legacy, 'utf8'));
  if (text === undefined) return { status: 'none' };
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(text) as Record<string, unknown>;
    parseProfile(raw, legacy);
  } catch {
    return { status: 'invalid', legacy };
  }
  const { base, role } = splitProfile(raw);
  // The résumé keeps pointing at the same file: relative to the old profile, or its `resume.pdf`.
  base['resume'] = path.resolve(home, typeof raw['resume'] === 'string' ? raw['resume'] : 'resume.pdf');
  role['title'] ??= 'Default';
  if (raw['dummy'] === true) role['dummy'] = true;
  const baseAnswers: AnswerBank = {};
  const roleAnswers: AnswerBank = {};
  for (const [key, value] of Object.entries((raw['answers'] ?? {}) as AnswerBank)) {
    (isRoleIndependent(key) ? baseAnswers : roleAnswers)[key] = value;
  }
  const files: RoleFiles = { base, role, baseAnswers, roleAnswers };
  const temp = path.join(home, `.profiles-${process.pid}-${randomBytes(4).toString('hex')}`);
  // Validated as it will be loaded, so a migration never leaves a profile the CLI then refuses.
  await mergeRole(home, DEFAULT_ROLE, files);
  try {
    await writeNewLayer(path.join(temp, BASE_LAYER), base, baseAnswers);
    await writeNewLayer(path.join(temp, DEFAULT_ROLE), role, roleAnswers);
    await (deps.rename ?? rename)(temp, profilesRoot(home));
  } catch (error) {
    await rm(temp, { recursive: true, force: true });
    throw error;
  }
  await deps.afterLayout?.();
  if ((await loadConfig(home)).defaultRole === undefined) await saveDefaultRole(home, DEFAULT_ROLE);
  await rename(legacy, migratedPath(home));
  return { status: 'migrated' };
}
