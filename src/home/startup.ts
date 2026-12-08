import { ensureHome, resolveHomeRoot } from './layout.ts';
import type { HomePaths } from './layout.ts';
import { assertSecureModes } from './modes.ts';

export interface StartOptions {
  env?: NodeJS.ProcessEnv;
  umask?: (mask: number) => number;
}

/**
 * Startup check the CLI calls first: umask 077 (so screenshots, Chromium profile files and logs
 * are 0600/0700), create the tree, then refuse to continue if any mode is too loose.
 * Must run on the main thread: process.umask(mask) throws inside worker threads.
 */
export async function startHome(options: StartOptions = {}): Promise<HomePaths> {
  const { env = process.env, umask = process.umask } = options;
  umask(0o077);
  const paths = await ensureHome(resolveHomeRoot(env));
  await assertSecureModes(paths.root);
  return paths;
}
