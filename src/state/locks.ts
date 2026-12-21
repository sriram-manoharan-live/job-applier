import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readFile, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { domainToASCII } from 'node:url';
import { tryLock } from 'fs-native-extensions';
import { writeFileAtomic } from '../home/atomic.ts';
import type { HomePaths } from '../home/layout.ts';
import type { RunMode } from '../types.ts';
import { openPrivateFile, privateDirectory } from './files.ts';
import { appIdSchema, validate } from './schema.ts';

export type ReleaseLock = () => Promise<void>;

export class ApplicationLockBusy extends Error {}

function hostKey(hostname: string): string {
  const host = domainToASCII(hostname).replace(/\.$/, '');
  if (!host || /[/?#@\\]/.test(hostname)) throw new Error('Invalid application hostname');
  return createHash('sha256').update(host).digest('hex');
}

async function claim(filePath: string): Promise<ReleaseLock> {
  // The kernel lock alone decides ownership: it is dropped on close or process exit. The PID
  // record only says who holds it, so a leftover is overwritten even if the PID has been reused.
  // Keep the guard inode stable, including when a process dies.
  const guard = await openPrivateFile(`${filePath}.guard`, constants.O_CREAT | constants.O_RDWR);
  try {
    if (!tryLock(guard.fd)) throw new ApplicationLockBusy('Application lock is already held');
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

// JOB_APPLIER_HOME may differ between processes, so run locks live in the default home.
const runLocks = () => path.join(homedir(), '.job-applier', 'locks');

/**
 * Who holds the run lock for a host: `held` is false when nobody does. The kernel lock decides, so a holder that
 * died holds nothing. `pid` is the holder's own record, unset in the moment between taking the lock and writing it.
 * The check takes the lock for an instant when it is free; it never waits.
 */
export async function hostLockHolder(hostname: string): Promise<{ held: boolean; pid?: number }> {
  const file = path.join(runLocks(), `host-${hostKey(hostname)}.lock`);
  const guard = await open(`${file}.guard`, constants.O_RDWR).catch(() => undefined);
  if (!guard) return { held: false };
  try {
    if (tryLock(guard.fd)) return { held: false };
    const pid = await readFile(file, 'utf8').then((text) => (JSON.parse(text) as { pid?: unknown }).pid).catch(() => undefined);
    return { held: true, ...(Number.isInteger(pid) && (pid as number) > 0 && { pid: pid as number }) };
  } finally {
    await guard.close();
  }
}

/** Hold for the full run, including any open review session. Always release in finally. */
export async function acquireApplicationLock(hostname: string, mode: RunMode): Promise<ReleaseLock> {
  const defaultHome = path.join(homedir(), '.job-applier');
  const dir = runLocks();
  const hostFile = path.join(dir, `host-${hostKey(hostname)}.lock`);
  await privateDirectory(defaultHome, true);
  await privateDirectory(dir, true);
  if (mode === 'dry-run') return claim(hostFile);

  const releaseLive = await claim(path.join(dir, 'live.lock'));
  try {
    const releaseHost = await claim(hostFile);
    return () => releaseHost().finally(releaseLive);
  } catch (error) {
    await releaseLive();
    throw error;
  }
}
