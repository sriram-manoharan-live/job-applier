import { randomBytes } from 'node:crypto';
import { open, rename, rm } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';

/** Longest slice of the target's name kept in the temp name, so it stays under NAME_MAX. */
const TEMP_BASE_MAX = 64;

/** @internal Test seams for simulating a crash before rename and a failing directory fsync. */
export interface AtomicDeps {
  rename: (from: string, to: string) => Promise<void>;
  syncDir: (dir: string) => Promise<void>;
}

export async function syncDir(dir: string): Promise<void> {
  const dirHandle = await open(dir, 'r');
  try {
    await dirHandle.sync();
  } finally {
    await dirHandle.close();
  }
}

/**
 * Write a temp file (0600) in the target's directory, fsync, then rename over the target.
 * The target is never opened for writing, so it keeps its old content or stays absent on failure.
 * If the target is a symlink, the link itself is replaced (the write does not go through it).
 * Resolving means the rename happened. The directory is then fsynced so the new entry survives
 * power loss; that step is best-effort (some filesystems reject directory fsync) and never turns
 * a completed write into a rejection.
 */
export async function writeFileAtomic(
  target: string,
  data: string | Uint8Array,
  deps: Partial<AtomicDeps> = {},
): Promise<void> {
  const { rename: doRename = rename, syncDir: doSyncDir = syncDir } = deps;
  const dir = path.dirname(target);
  const base = path.basename(target).slice(0, TEMP_BASE_MAX);
  const tmp = path.join(dir, `.${base}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`);
  let fh: FileHandle | undefined;
  try {
    fh = await open(tmp, 'wx', 0o600);
    await fh.chmod(0o600);
    await fh.writeFile(data);
    await fh.sync();
    await fh.close();
    fh = undefined;
    await doRename(tmp, target);
  } catch (e) {
    // allSettled: a failing close or cleanup must not mask the original error.
    await Promise.allSettled([fh?.close()]);
    await Promise.allSettled([rm(tmp, { force: true })]);
    throw e;
  }
  await doSyncDir(dir).catch(() => undefined);
}
