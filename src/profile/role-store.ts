import { cp, readdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { loadConfig, saveDefaultRole } from '../config/index.ts';
import { writeFileAtomic } from '../home/atomic.ts';
import { ifPresent } from '../state/files.ts';
import { DEFAULT_ROLE, isRoleSlug, slugify } from './role-slug.ts';
import {
  layerDir, PROFILE_FILE, profilesRoot, readRoleFiles, roleExists, writeNewLayer,
} from './roles.ts';

export interface RoleSummary { slug: string; title: string; default: boolean }

export class RoleError extends Error {}

/** The role a run uses when none is chosen: `config.defaultRole`, else `default`. */
export async function defaultRole(home: string): Promise<string> {
  return (await loadConfig(home)).defaultRole ?? DEFAULT_ROLE;
}

/** Every role profile, by slug, with its title. Never a profile value. */
export async function listRoles(home: string): Promise<RoleSummary[]> {
  const fallback = await defaultRole(home);
  const names = (await ifPresent(readdir(profilesRoot(home), { withFileTypes: true }))) ?? [];
  const roles: RoleSummary[] = [];
  for (const entry of names) {
    if (!entry.isDirectory() || !isRoleSlug(entry.name) || !await roleExists(home, entry.name)) continue;
    const title = await readRoleFiles(home, entry.name).then(({ role }) => role['title'], () => undefined);
    roles.push({ slug: entry.name, title: typeof title === 'string' && title.trim() ? title : entry.name, default: entry.name === fallback });
  }
  return roles.sort((a, b) => a.slug.localeCompare(b.slug));
}

/** The slug for a new role's name, refused when unusable or taken. */
async function newSlug(home: string, name: string): Promise<string> {
  const slug = slugify(name);
  if (!isRoleSlug(slug)) throw new RoleError('Give the role a name with letters or digits (not "base")');
  if (await roleExists(home, slug)) throw new RoleError(`A role "${slug}" already exists`);
  return slug;
}

async function existing(home: string, role: string): Promise<string> {
  if (!await roleExists(home, role)) throw new RoleError(`No role "${isRoleSlug(role) ? role : '?'}": see \`apply profile list\``);
  return role;
}

/** A new, empty role (its title the name given; answers empty), or a copy of `from` under the new name. */
export async function createRole(home: string, name: string, from?: string): Promise<RoleSummary> {
  const slug = await newSlug(home, name);
  const title = name.trim();
  if (from === undefined) {
    await writeNewLayer(layerDir(home, slug), { title }, {});
  } else {
    await cp(layerDir(home, await existing(home, from)), layerDir(home, slug), { recursive: true, errorOnExist: true, force: false });
    await retitle(home, slug, title);
  }
  return { slug, title, default: slug === await defaultRole(home) };
}

/** Sets a role's title, leaving the rest as it is: a copied or renamed role keeps whatever state its source was in. */
async function retitle(home: string, slug: string, title: string): Promise<void> {
  const { role } = await readRoleFiles(home, slug);
  await writeFileAtomic(path.join(layerDir(home, slug), PROFILE_FILE), `${JSON.stringify({ ...role, title }, null, 2)}\n`);
}

export const copyRole = (home: string, from: string, to: string): Promise<RoleSummary> => createRole(home, to, from);

/** Moves the role to a new name (and title); the default follows it. */
export async function renameRole(home: string, from: string, to: string): Promise<RoleSummary> {
  await existing(home, from);
  const slug = await newSlug(home, to);
  const wasDefault = from === await defaultRole(home);
  await rename(layerDir(home, from), layerDir(home, slug));
  await retitle(home, slug, to.trim());
  if (wasDefault) await saveDefaultRole(home, slug);
  return { slug, title: to.trim(), default: wasDefault };
}

/** Removes one role directory under `profiles/`. The default role and the last role are kept. */
export async function deleteRole(home: string, role: string): Promise<void> {
  await existing(home, role);
  if (role === await defaultRole(home)) throw new RoleError('The default role cannot be deleted: make another the default first');
  if ((await listRoles(home)).length <= 1) throw new RoleError('The last role cannot be deleted');
  await rm(layerDir(home, role), { recursive: true });
}

export async function setDefaultRole(home: string, role: string): Promise<void> {
  await saveDefaultRole(home, await existing(home, role));
}
