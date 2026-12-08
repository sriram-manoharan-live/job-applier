import { randomBytes } from 'node:crypto';
import { open, rename, rm } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';

export interface AtomicDeps {
  rename: (from: string, to: string) => Promise<void>;
}

/**
 * Write a temp file (0600) in the target's directory, fsync, then rename over the target.
 * The target is never opened for writing, so it keeps its old content or stays absent on failure.
 */
export async function writeFileAtomic(
  target: string,
  data: string | Uint8Array,
  deps: AtomicDeps = { rename },
): Promise<void> {
  const tmp = path.join(
    path.dirname(target),
    `.${path.basename(target)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`,
  );
  let fh: FileHandle | undefined;
  try {
    fh = await open(tmp, 'wx', 0o600);
    await fh.chmod(0o600);
    await fh.writeFile(data);
    await fh.sync();
    await fh.close();
    fh = undefined;
    await deps.rename(tmp, target);
  } catch (e) {
    await fh?.close();
    await rm(tmp, { force: true });
    throw e;
  }
}
