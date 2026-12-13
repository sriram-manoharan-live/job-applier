import { resolveHomeRoot } from '../../home/layout.ts';
import {
  copyRole, createRole, deleteRole, listRoles, migrateLegacyProfile, renameRole, setDefaultRole,
} from '../../profile/index.ts';
import type { CommandOutcome } from './types.ts';

/** Each `apply profile` subcommand and how many arguments it takes. */
export const PROFILE_SUBCOMMANDS: Readonly<Record<string, number>> = {
  list: 0, create: 1, copy: 2, rename: 2, delete: 1, default: 1,
};

export const validProfileArgs = (args: string[]): boolean =>
  args.length > 0 && Object.hasOwn(PROFILE_SUBCOMMANDS, args[0]!) && args.length === PROFILE_SUBCOMMANDS[args[0]!]! + 1;

/**
 * `apply profile list|create <name>|copy <from> <to>|rename <from> <to>|delete <role>|default <role>`: the role
 * profiles (R55). Works without a valid profile (it never loads one), and prints slugs and titles only.
 */
export async function profileCommand(args: string[], home: string = resolveHomeRoot()): Promise<CommandOutcome> {
  // A single profile from before roles becomes the role `default` first, so the list shows it.
  if ((await migrateLegacyProfile(home)).status === 'invalid') {
    throw new Error('profile.json is not valid, so it cannot become role profiles: fix it (or move it aside) first');
  }
  const [sub, first, second] = args as [string, string, string];
  let done = '';
  switch (sub) {
    case 'create': done = `Created role ${(await createRole(home, first)).slug}`; break;
    case 'copy': done = `Copied ${first} to ${(await copyRole(home, first, second)).slug}`; break;
    case 'rename': done = `Renamed ${first} to ${(await renameRole(home, first, second)).slug}`; break;
    case 'delete': await deleteRole(home, first); done = `Deleted role ${first}`; break;
    case 'default': await setDefaultRole(home, first); done = `Default role is now ${first}`; break;
  }
  const roles = await listRoles(home);
  const listing = roles.map((role) => `${role.default ? '*' : ' '} ${role.slug.padEnd(24)} ${role.title}`).join('\n')
    || 'No role profiles yet: create one with `apply profile create <name>`.';
  return { kind: 'review', step: 'profile', roles, message: [done, listing].filter(Boolean).join('\n') };
}
