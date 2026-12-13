import { appendFileSync, closeSync, constants, fstatSync, openSync } from 'node:fs';
import type { Stats } from 'node:fs';
import { lstat, mkdir, open } from 'node:fs/promises';
import { setTimeout } from 'node:timers/promises';
import { tryLock } from 'fs-native-extensions';

export class UnsafeStatePath extends Error {}

export function hasCode(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException).code === code;
}

export function ifPresent<T>(operation: Promise<T>): Promise<T | undefined> {
  return operation.catch((error: unknown) => {
    if (hasCode(error, 'ENOENT')) return undefined;
    throw error;
  });
}

export async function privateDirectory(path: string, create = false) {
  if (create) await mkdir(path, { mode: 0o700 }).catch((error: unknown) => {
    if (!hasCode(error, 'EEXIST')) throw error;
  });
  const stat = await lstat(path);
  if (!stat.isDirectory() || (stat.mode & 0o777) !== 0o700) {
    throw new UnsafeStatePath('Expected a private application directory');
  }
  return stat;
}

const privateFileFlags = constants.O_NOFOLLOW | constants.O_NONBLOCK;

function assertPrivateFile(stat: Stats): void {
  if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.nlink !== 1) {
    throw new UnsafeStatePath('Expected a private regular file');
  }
}

export async function openPrivateFile(path: string, flags: number) {
  const file = await open(path, flags | privateFileFlags, 0o600);
  try {
    assertPrivateFile(await file.stat());
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

// The logger's sink is synchronous. Validate the descriptor used for each append.
export function appendPrivateFileSync(path: string, contents: string): void {
  const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | privateFileFlags);
  try {
    assertPrivateFile(fstatSync(fd));
    appendFileSync(fd, contents);
  } finally {
    closeSync(fd);
  }
}

export async function readPrivateFile(path: string): Promise<string | undefined> {
  const file = await ifPresent(openPrivateFile(path, constants.O_RDONLY));
  if (!file) return undefined;
  try {
    return await file.readFile('utf8');
  } finally {
    await file.close();
  }
}

/**
 * Run `operation` while holding the exclusive lock on `<path>.guard`, so writers in different processes
 * take turns. It polls: a blocking lock wait would occupy the threadpool the holder needs for its I/O.
 */
export async function withFileLock<T>(path: string, operation: () => Promise<T>): Promise<T> {
  const guard = await openPrivateFile(`${path}.guard`, constants.O_CREAT | constants.O_RDWR);
  try {
    while (!tryLock(guard.fd)) await setTimeout(10);
    return await operation();
  } finally {
    await guard.close();
  }
}
