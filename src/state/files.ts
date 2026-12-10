import { constants } from 'node:fs';
import { lstat, mkdir, open } from 'node:fs/promises';

export class UnsafeStatePath extends Error {}

export function hasCode(error: unknown, code: string): boolean {
  return (error as NodeJS.ErrnoException).code === code;
}

export async function privateDirectory(path: string, create = false): Promise<void> {
  if (create) await mkdir(path, { mode: 0o700 }).catch((error: unknown) => {
    if (!hasCode(error, 'EEXIST')) throw error;
  });
  const stat = await lstat(path);
  if (!stat.isDirectory() || (stat.mode & 0o777) !== 0o700) {
    throw new UnsafeStatePath('Expected a private application directory');
  }
}

export async function openPrivateFile(path: string, flags: number) {
  const file = await open(path, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || (stat.mode & 0o077) !== 0 || stat.nlink !== 1) {
      throw new UnsafeStatePath('Expected a private regular file');
    }
    return file;
  } catch (error) {
    await file.close();
    throw error;
  }
}

export async function readPrivateFile(path: string): Promise<string | undefined> {
  const file = await openPrivateFile(path, constants.O_RDONLY).catch((error: unknown) => {
    if (hasCode(error, 'ENOENT')) return undefined;
    throw error;
  });
  if (!file) return undefined;
  try {
    return await file.readFile('utf8');
  } finally {
    await file.close();
  }
}
