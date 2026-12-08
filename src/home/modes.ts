import { lstat, readdir, stat } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import path from 'node:path';

const MAX_LISTED = 20;

export interface Offender {
  path: string;
  kind: 'dir' | 'file';
  mode: number;
}

export class InsecureHomeError extends Error {
  readonly offenders: Offender[];
  constructor(message: string, offenders: Offender[]) {
    super(message);
    this.name = 'InsecureHomeError';
    this.offenders = offenders;
  }
}

function quote(p: string): string {
  return `'${p.replaceAll("'", "'\\''")}'`;
}

function fixCommand(o: Offender): string {
  return `chmod ${o.kind === 'dir' ? '700' : '600'} ${quote(o.path)}`;
}

function check(p: string, st: Stats, found: Offender[]): void {
  if ((st.mode & 0o077) === 0) return;
  found.push({ path: p, kind: st.isDirectory() ? 'dir' : 'file', mode: st.mode & 0o777 });
}

/** @internal Test seam: lets tests mutate the tree between listing and lstat. */
export interface ModesDeps {
  lstat: (p: string) => Promise<Stats>;
}

/** Resolve to undefined if the path vanished (a live Chromium profile churns while we walk). */
async function ifPresent<T>(p: Promise<T>): Promise<T | undefined> {
  try {
    return await p;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw e;
  }
}

async function walk(dir: string, found: Offender[], deps: ModesDeps): Promise<void> {
  const entries = (await ifPresent(readdir(dir, { withFileTypes: true }))) ?? [];
  for (const entry of entries) {
    // Symlinks, sockets and FIFOs (Chromium's Singleton* entries) carry no meaningful mode.
    if (!entry.isDirectory() && !entry.isFile()) continue;
    const full = path.join(dir, entry.name);
    const st = await ifPresent(deps.lstat(full));
    if (st === undefined) continue;
    check(full, st, found);
    if (entry.isDirectory()) await walk(full, found, deps);
  }
}

/** Throws InsecureHomeError if any dir is looser than 0700 or any file looser than 0600. */
export async function assertSecureModes(
  root: string,
  deps: ModesDeps = { lstat },
): Promise<void> {
  const found: Offender[] = [];
  check(root, await stat(root), found);
  await walk(root, found, deps);
  if (found.length === 0) return;

  const lines = found.slice(0, MAX_LISTED).map((o) => `  ${fixCommand(o)}`);
  if (found.length > MAX_LISTED) lines.push(`  ...and ${found.length - MAX_LISTED} more`);
  throw new InsecureHomeError(
    `Refusing to run: ${found.length} path(s) under ${root} are accessible to other users.\n` +
      `Fix with:\n${lines.join('\n')}\n` +
      `Or fix everything at once: chmod -R go-rwx ${quote(root)}`,
    found,
  );
}
