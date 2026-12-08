import { lstat, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

export const SUBDIRS = ['applications', 'browser', 'captures', 'debug'] as const;

export interface HomePaths {
  root: string;
  applications: string;
  browser: string;
  captures: string;
  debug: string;
}

/**
 * `JOB_APPLIER_HOME` (tests) or `~/.job-applier`. A leading `~` in the override is expanded, since
 * it may come from a config file the shell never expanded; otherwise `./~` would depend on cwd.
 */
export function resolveHomeRoot(env: NodeJS.ProcessEnv = process.env): string {
  const override = env['JOB_APPLIER_HOME'];
  if (override === '~' || override?.startsWith('~/')) return path.join(homedir(), override.slice(1));
  if (override) return path.resolve(override);
  return path.join(homedir(), '.job-applier');
}

export function homePaths(root: string): HomePaths {
  return {
    root,
    applications: path.join(root, 'applications'),
    browser: path.join(root, 'browser'),
    captures: path.join(root, 'captures'),
    debug: path.join(root, 'debug'),
  };
}

/**
 * Create the home tree with mode 0700. Existing directories are left alone: a loose one is
 * reported by assertSecureModes rather than silently fixed. A subdirectory that is a symlink is
 * rejected: the mode walk skips symlinks, so its contents would escape enforcement.
 */
export async function ensureHome(root: string): Promise<HomePaths> {
  const paths = homePaths(root);
  await mkdir(root, { recursive: true, mode: 0o700 });
  for (const name of SUBDIRS) {
    await mkdir(paths[name], { recursive: true, mode: 0o700 });
    if (!(await lstat(paths[name])).isDirectory()) {
      throw new Error(`${paths[name]} must be a real directory, not a symlink`);
    }
  }
  return paths;
}
