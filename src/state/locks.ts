import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { domainToASCII } from 'node:url';
import { tryLock } from 'fs-native-extensions';
import { z } from 'zod';
import { writeFileAtomic } from '../home/atomic.ts';
import type { HomePaths } from '../home/layout.ts';
import type { RunMode } from '../types.ts';
import { hasCode, openPrivateFile, privateDirectory, readPrivateFile } from './files.ts';
import { appIdSchema, parseJson, validate } from './schema.ts';

export type ReleaseLock = () => Promise<void>;

export class ApplicationLockBusy extends Error {}

const ownerSchema = z.object({ pid: z.number().int().min(1).max(2 ** 31 - 1) });

function lockOwner(record: string): number {
  try {
    return validate(ownerSchema, parseJson(record), 'application lock owner').pid;
  } catch {
    throw new ApplicationLockBusy('Invalid application lock owner');
  }
}

function hostKey(hostname: string): string {
  const host = domainToASCII(hostname).replace(/\.$/, '');
  if (!host || /[/?#@\\]/.test(hostname)) throw new Error('Invalid application hostname');
  return createHash('sha256').update(host).digest('hex');
}

function pidIsAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (hasCode(error, 'ESRCH')) return false;
    if (hasCode(error, 'EPERM')) return true;
    throw error;
  }
}

async function claim(filePath: string): Promise<ReleaseLock> {
  // Keep the guard inode stable, including when a process dies. The kernel drops
  // its lock on close or exit, serializing PID checks and replacement across processes.
  const guard = await openPrivateFile(`${filePath}.guard`, constants.O_CREAT | constants.O_RDWR);
  try {
    if (!tryLock(guard.fd)) throw new ApplicationLockBusy('Application lock is already held');
    const previous = await readPrivateFile(filePath);
    if (previous !== undefined) {
      const pid = lockOwner(previous);
      // We already hold the guard. A record with our PID cannot belong to an active claim.
      if (pid !== process.pid && pidIsAlive(pid)) {
        throw new ApplicationLockBusy('Application lock owner is still alive');
      }
    }
    await writeFileAtomic(filePath, JSON.stringify({ pid: process.pid }));
  } catch (error) {
    await guard.close();
    throw error;
  }
  let released: Promise<void> | undefined;
  return () => released ??= rm(filePath, { force: true }).finally(() => guard.close());
}

/** Two hosts can supply the same ATS/job ID, so creation also needs an ID-scoped lock. */
export async function acquireCreationLock(home: HomePaths, appId: string): Promise<ReleaseLock> {
  const id = validate(appIdSchema, appId, 'application ID');
  const dir = path.join(home.root, 'locks');
  await privateDirectory(dir, true);
  return claim(path.join(dir, `create-${id}.lock`));
}

/** Hold for the full run, including any open review session. Always release in finally. */
export async function acquireApplicationLock(
  home: HomePaths,
  hostname: string,
  mode: RunMode,
): Promise<ReleaseLock> {
  const dir = path.join(home.root, 'locks');
  const hostFile = path.join(dir, `host-${hostKey(hostname)}.lock`);
  await privateDirectory(dir, true);
  if (mode === 'dry-run') return claim(hostFile);

  // JOB_APPLIER_HOME may point at a different state store in each process.
  const defaultHome = path.join(homedir(), '.job-applier');
  await privateDirectory(defaultHome, true);
  const sharedLocks = path.join(defaultHome, 'locks');
  await privateDirectory(sharedLocks, true);
  const releaseLive = await claim(path.join(sharedLocks, 'live.lock'));
  try {
    const releaseHost = await claim(hostFile);
    return () => releaseHost().finally(releaseLive);
  } catch (error) {
    await releaseLive();
    throw error;
  }
}
