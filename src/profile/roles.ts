import { access, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { writeFileAtomic } from '../home/atomic.ts';
import { ifPresent } from '../state/files.ts';
import { parseProfile, ProfileError, type LoadedProfile, type ProfileIssue } from './load.ts';
import { onlyMissing } from './completeness.ts';
import { BASE_LAYER, isRoleSlug } from './role-slug.ts';
import { AnswerValueSchema } from './schema.ts';

/**
 * Role profiles (R55): `profiles/base/` holds what is true of the candidate whatever the job, and each role
 * (`profiles/<slug>/`) what changes with it. Each layer is a `profile.json` and an `answers.json`. The profile a run
 * uses is the base deep-merged with the role, validated as a whole with the CLI's schema.
 */
export const PROFILES_DIR = 'profiles';
export const PROFILE_FILE = 'profile.json';
export const ANSWERS_FILE = 'answers.json';

/** The keys that live in the base layer: the person, how to reach them, and what does not depend on the role. */
export const BASE_KEYS: ReadonlySet<string> = new Set([
  'schemaVersion', 'dummy', 'person', 'preferredName', 'pronouns', 'contact', 'phoneType', 'address', 'links',
  'workAuthorization', 'education', 'voluntary', 'gpa', 'resume',
]);

/** What a role file itself must hold; everything else in it overrides or adds to the base. */
const RoleFileSchema = z.looseObject({
  title: z.string().trim().min(1).max(100),
  headline: z.string().optional(),
  summary: z.string().optional(),
  salary: z.string().optional(),
  preferredLocation: z.string().optional(),
  coverLetter: z.string().min(1).optional(),
  resume: z.string().min(1).optional(),
  dummy: z.boolean().optional(),
});
const AnswersFileSchema = z.record(z.string(), AnswerValueSchema);

export type Layer = Record<string, unknown>;
export type AnswerBank = Record<string, unknown>;

/** The four files of one role, as stored. A missing file reads as empty. */
export interface RoleFiles {
  base: Layer;
  role: Layer;
  baseAnswers: AnswerBank;
  roleAnswers: AnswerBank;
}

export type LayerName = 'base' | 'role';

export const profilesRoot = (home: string): string => path.join(home, PROFILES_DIR);
export const layerDir = (home: string, layer: string): string => path.join(profilesRoot(home), layer);

/** The file's name as messages give it: relative to `profiles/`, never a full path (it can hold the user's name). */
const shown = (layer: string, file: string): string => `${layer}/${file}`;

function assertRole(role: string): void {
  if (!isRoleSlug(role)) throw new ProfileError('A role name is lowercase letters, digits and dashes');
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

async function readJson(file: string, name: string): Promise<Layer | undefined> {
  const text = await ifPresent(readFile(file, 'utf8'));
  if (text === undefined) return undefined;
  let data: unknown;
  try {
    data = JSON.parse(text) as unknown;
  } catch {
    throw new ProfileError(`Invalid profile: ${name} is not valid JSON`, [{ path: '(root)', message: 'not valid JSON', file: name }]);
  }
  if (!isObject(data)) {
    throw new ProfileError(`Invalid profile: ${name} is not a JSON object`, [{ path: '(root)', message: 'expected an object', file: name }]);
  }
  return data;
}

export async function roleExists(home: string, role: string): Promise<boolean> {
  return isRoleSlug(role) && await access(path.join(layerDir(home, role), PROFILE_FILE)).then(() => true, () => false);
}

export async function readBase(home: string) {
  return {
    base: await readJson(path.join(layerDir(home, BASE_LAYER), PROFILE_FILE), shown(BASE_LAYER, PROFILE_FILE)) ?? {},
    baseAnswers: await readJson(path.join(layerDir(home, BASE_LAYER), ANSWERS_FILE), shown(BASE_LAYER, ANSWERS_FILE)) ?? {},
  };
}

/** The stored layers of a role. The role must exist; the base may not yet. */
export async function readRoleFiles(home: string, role: string): Promise<RoleFiles> {
  assertRole(role);
  const roleProfile = await readJson(path.join(layerDir(home, role), PROFILE_FILE), shown(role, PROFILE_FILE));
  if (!roleProfile) {
    throw new ProfileError(`No role profile "${role}": list them with \`apply profile list\`, create one with \`apply profile create <name>\`, or open \`apply portal\` to create your first role`);
  }
  return {
    ...await readBase(home),
    role: roleProfile,
    roleAnswers: await readJson(path.join(layerDir(home, role), ANSWERS_FILE), shown(role, ANSWERS_FILE)) ?? {},
  };
}

/** Plain objects merge key by key; anything else (arrays included) from `over` replaces what `under` had. */
export function deepMerge(under: Layer, over: Layer): Layer {
  const merged: Layer = { ...under };
  for (const [key, value] of Object.entries(over)) {
    const below = merged[key];
    merged[key] = isObject(below) && isObject(value) ? deepMerge(below, value) : value;
  }
  return merged;
}

/** A path a layer gives, made absolute from that layer's directory; the role's wins over the base's. */
function layerPath(home: string, role: string, files: RoleFiles, key: 'resume' | 'coverLetter'): string | undefined {
  const own = files.role[key];
  if (typeof own === 'string' && own) return path.resolve(layerDir(home, role), own);
  const shared = files.base[key];
  if (typeof shared === 'string' && shared) return path.resolve(layerDir(home, BASE_LAYER), shared);
  return undefined;
}

/**
 * Without a `resume` anywhere: the role's own `resume.pdf` when it has one, else the base's, else the one in the home
 * directory that `apply import resume` reads (a first run's only resume); a missing file is reported as the base's.
 */
async function defaultResume(home: string, role: string): Promise<string> {
  const exists = (file: string) => access(file).then(() => true, () => false);
  const own = path.join(layerDir(home, role), 'resume.pdf');
  const shared = path.join(layerDir(home, BASE_LAYER), 'resume.pdf');
  const imported = path.join(home, 'resume.pdf');
  if (await exists(own)) return own;
  if (!await exists(shared) && await exists(imported)) return imported;
  return shared;
}

function layerIssues(files: RoleFiles, role: string): ProfileIssue[] {
  const issues: ProfileIssue[] = [];
  const check = (schema: z.ZodType, data: unknown, file: string) => {
    const result = schema.safeParse(data);
    if (result.success) return;
    for (const issue of result.error.issues) {
      // Every layer is a JSON object (readJson checks), so an issue always has a path.
      const where = issue.path.map(String).join('.');
      const missing = issue.path.length === 1 && !Object.hasOwn(data as Layer, issue.path[0]!);
      issues.push({ path: where, message: missing ? 'required' : 'invalid value', file });
    }
  };
  check(RoleFileSchema, files.role, shown(role, PROFILE_FILE));
  for (const [layer, data] of [[BASE_LAYER, files.base], [role, files.role]] as const) {
    if (Object.hasOwn(data, 'answers')) issues.push({ path: 'answers', message: `answers belong in ${ANSWERS_FILE}`, file: shown(layer, PROFILE_FILE) });
  }
  check(AnswersFileSchema, files.baseAnswers, shown(BASE_LAYER, ANSWERS_FILE));
  check(AnswersFileSchema, files.roleAnswers, shown(role, ANSWERS_FILE));
  return issues;
}

/** The issue's top-level key decides the file: the role's when the role sets that key, else the base's. */
function attribute(issue: ProfileIssue, files: RoleFiles, role: string): ProfileIssue {
  const top = issue.path.split(/[.[]/)[0]!;
  const layer = top !== '(root)' && Object.hasOwn(files.role, top) ? role : BASE_LAYER;
  return { ...issue, file: shown(layer, PROFILE_FILE) };
}

/** A role's profile as stored: usable, or not finished yet (R55 onboarding) with the missing paths and what is there. */
export type RoleState =
  | { complete: true; profile: LoadedProfile }
  | { complete: false; missing: ProfileIssue[]; partial: LoadedProfile };

const failure = (role: string, issues: ProfileIssue[]) => new ProfileError(
  `Invalid profile ${role}:\n${issues.map((item) => `  ${item.file} ${item.path}: ${item.message}`).join('\n')}`, issues,
);

/**
 * The profile a run with this role uses, or the paths it still lacks: base deep-merged with the role, answers looked up
 * in the role first and then the base, dummy when either layer is (so a dummy part keeps the whole run dry). A
 * `ProfileError` names each problem's file and path, never its value; a profile whose only problems are missing
 * required values is `complete: false` instead.
 */
export async function roleState(home: string, role: string, files: RoleFiles): Promise<RoleState> {
  assertRole(role);
  const issues = layerIssues(files, role);
  if (issues.length) throw failure(role, issues);
  const merged = deepMerge(files.base, files.role);
  merged['answers'] = { ...files.baseAnswers, ...files.roleAnswers };
  if (files.base['dummy'] === true || files.role['dummy'] === true) merged['dummy'] = true;
  merged['resume'] = layerPath(home, role, files, 'resume') ?? await defaultResume(home, role);
  const coverLetter = layerPath(home, role, files, 'coverLetter');
  if (coverLetter) merged['coverLetter'] = coverLetter;
  try {
    return { complete: true, profile: parseProfile(merged, path.join(layerDir(home, role), PROFILE_FILE)) };
  } catch (error) {
    // parseProfile throws only a ProfileError.
    const found = (error as ProfileError).issues.map((issue) => attribute(issue, files, role));
    if (!onlyMissing(found)) throw failure(role, found);
    // Every present value checked out; what is absent reads as the schema's empty defaults.
    const partial = {
      schemaVersion: 1, experience: [], education: [], skills: [], ...merged, resumePath: merged['resume'],
    } as unknown as LoadedProfile;
    return { complete: false, missing: found, partial };
  }
}

/** The profile a run with this role uses; an incomplete one is refused like any invalid profile. */
export async function mergeRole(home: string, role: string, files: RoleFiles): Promise<LoadedProfile> {
  const state = await roleState(home, role, files);
  if (!state.complete) throw failure(role, state.missing);
  return state.profile;
}

export async function loadRole(home: string, role: string): Promise<LoadedProfile> {
  return mergeRole(home, role, await readRoleFiles(home, role));
}

/** A stored role's state, complete or not. */
export async function inspectRole(home: string, role: string): Promise<RoleState> {
  return roleState(home, role, await readRoleFiles(home, role));
}

/**
 * A whole profile split into its layers: the base keys to the base, the rest to the role; `answers` to neither. Keys
 * in `roleKeys` (what a role already overrides) stay the role's.
 */
export function splitProfile(profile: Layer, roleKeys: ReadonlySet<string> = new Set()): { base: Layer; role: Layer } {
  const base: Layer = {};
  const role: Layer = {};
  for (const [key, value] of Object.entries(profile)) {
    if (key === 'answers') continue;
    (BASE_KEYS.has(key) && !roleKeys.has(key) ? base : role)[key] = value;
  }
  return { base, role };
}

/**
 * A whole profile (as an editor or an import hands it back) split for saving a role. What the role already sets stays
 * the role's (an override), and the base keeps its own value for it, so the other roles are unchanged; every other
 * shared key goes to the base, for every role.
 */
export function splitForRole(stored: Pick<RoleFiles, 'base' | 'role'>, given: Layer): { base: Layer; role: Layer } {
  const { base, role } = splitProfile(given, new Set(Object.keys(stored.role)));
  for (const key of Object.keys(stored.base)) {
    if (Object.hasOwn(stored.role, key)) base[key] = stored.base[key];
    else if (Object.hasOwn(role, key)) {
      // Batch resume imports can also share experience, location and skills.
      base[key] = role[key];
      delete role[key];
    }
  }
  return { base, role };
}

/** Where the previous version of a layer file is kept: next to it, one edit back. */
export const layerBackup = (file: string): string => `${file}.bak`;

async function writeLayerFile(file: string, data: Layer): Promise<void> {
  const next = `${JSON.stringify(data, null, 2)}\n`;
  const previous = await ifPresent(readFile(file, 'utf8'));
  if (previous === next) return;
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  if (previous !== undefined) await writeFileAtomic(layerBackup(file), previous);
  await writeFileAtomic(file, next);
}

/**
 * Replaces some of a role's files. The result is validated as the merged profile first (nothing is written when it
 * is invalid; a profile that only lacks required values is written, since onboarding fills it in steps); then each
 * changed file keeps its previous version as `.bak` and is written atomically, 0600, in a 0700 directory. Returns the
 * role's state after the write.
 */
export async function writeRoleFiles(home: string, role: string, change: Partial<RoleFiles>): Promise<RoleState> {
  const current = await readRoleFiles(home, role);
  const next = { ...current, ...change };
  const merged = await roleState(home, role, next);
  await mkdir(profilesRoot(home), { recursive: true, mode: 0o700 });
  const targets: [keyof RoleFiles, string][] = [
    ['base', path.join(layerDir(home, BASE_LAYER), PROFILE_FILE)],
    ['role', path.join(layerDir(home, role), PROFILE_FILE)],
    ['baseAnswers', path.join(layerDir(home, BASE_LAYER), ANSWERS_FILE)],
    ['roleAnswers', path.join(layerDir(home, role), ANSWERS_FILE)],
  ];
  for (const [key, file] of targets) if (change[key]) await writeLayerFile(file, next[key]);
  return merged;
}

/** Writes a new layer directory's files (0700 directory, 0600 files) without validating them. */
export async function writeNewLayer(dir: string, profile: Layer, answers: AnswerBank): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFileAtomic(path.join(dir, PROFILE_FILE), `${JSON.stringify(profile, null, 2)}\n`);
  await writeFileAtomic(path.join(dir, ANSWERS_FILE), `${JSON.stringify(answers, null, 2)}\n`);
}
