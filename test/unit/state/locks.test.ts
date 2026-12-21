import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ensureHome } from '../../../src/home/layout.ts';
import type { HomePaths } from '../../../src/home/layout.ts';
import { acquireApplicationLock, ApplicationLockBusy, hostLockHolder } from '../../../src/state/index.ts';
import type { RunMode } from '../../../src/types.ts';

const run = promisify(execFile);
const moduleRoot = new URL('../../../src/', import.meta.url);
const lockUrl = new URL('state/locks.ts', moduleRoot).href;
const firstHost = 'first.example.test';
const secondHost = 'second.example.test';
let home: HomePaths;

beforeEach(async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ja-lock-'));
  // The live lock lives under the user's home directory: point it at the temp tree.
  vi.stubEnv('HOME', root);
  home = await ensureHome(path.join(root, '.job-applier'));
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(path.dirname(home.root), { recursive: true, force: true });
});

async function otherProcess(hostname: string, mode: RunMode, contenderFinished = '') {
  const { stdout } = await run(process.execPath, ['--expose-gc', '--input-type=module', '--eval', `
    import { existsSync, writeFileSync } from 'node:fs';
    import { setTimeout } from 'node:timers/promises';
    import { acquireApplicationLock, ApplicationLockBusy } from ${JSON.stringify(lockUrl)};
    const [hostname, mode, contenderFinished] = process.argv.slice(1);
    try {
      // Keep both handles alive until process.exit simulates a crash without releasing the lock.
      globalThis.releaseLock = await acquireApplicationLock(hostname, mode);
      globalThis.gc();
      while (contenderFinished && !existsSync(contenderFinished)) await setTimeout(10);
      console.log(process.pid);
      process.exit(0);
    } catch (error) {
      if (!(error instanceof ApplicationLockBusy)) throw error;
      if (contenderFinished) writeFileSync(contenderFinished, '', { mode: 0o600 });
      console.log('busy');
    }
  `, '--', hostname, mode, contenderFinished], { cwd: fileURLToPath(moduleRoot), timeout: 30_000 });
  return stdout.trim();
}

it('excludes a second process on the same host and allows dry runs on other hosts', async () => {
  const release = await acquireApplicationLock('FIRST.EXAMPLE.TEST.', 'dry-run');
  try {
    expect(await otherProcess(firstHost, 'dry-run')).toBe('busy');
    const unrelated = await acquireApplicationLock(secondHost, 'dry-run');
    await unrelated();
    await expect(acquireApplicationLock(firstHost, 'dry-run')).rejects.toBeInstanceOf(ApplicationLockBusy);
  } finally {
    await release();
  }
  const next = await acquireApplicationLock(firstHost, 'dry-run');
  await release();
  await expect(acquireApplicationLock(firstHost, 'dry-run')).rejects.toBeInstanceOf(ApplicationLockBusy);
  await next();
});

it('refuses live runs across hosts and releases the global lock if the host claim fails', async () => {
  const livePath = path.join(home.root, 'locks', 'live.lock');
  const release = await acquireApplicationLock(firstHost, 'live');
  try {
    expect(JSON.parse(await readFile(livePath, 'utf8'))).toEqual({ pid: process.pid });
    expect((await stat(livePath)).mode & 0o777).toBe(0o600);
    expect(await otherProcess(secondHost, 'live')).toBe('busy');
    const dry = await acquireApplicationLock(secondHost, 'dry-run');
    await dry();
  } finally {
    await release();
  }
  await expect(stat(livePath)).rejects.toMatchObject({ code: 'ENOENT' });
  const dry = await acquireApplicationLock(firstHost, 'dry-run');
  try {
    await expect(acquireApplicationLock(firstHost, 'live')).rejects.toBeInstanceOf(ApplicationLockBusy);
    const live = await acquireApplicationLock(secondHost, 'live');
    await live();
  } finally {
    await dry();
  }
});

it('reclaims a dead process owner and grants only one concurrent stale claim', async () => {
  const dead = Number(await otherProcess(firstHost, 'live'));
  expect(dead).toBeGreaterThan(0);
  const contenderFinished = path.join(home.root, 'contender-finished');
  const children = await Promise.all([
    otherProcess(firstHost, 'live', contenderFinished),
    otherProcess(firstHost, 'live', contenderFinished),
  ]);
  expect(children.filter((result) => result === 'busy')).toHaveLength(1);
  expect(Number(children.find((result) => result !== 'busy'))).toBeGreaterThan(0);

  const contenders = await Promise.allSettled([
    acquireApplicationLock(firstHost, 'live'),
    acquireApplicationLock(firstHost, 'live'),
  ]);
  expect(contenders.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
  for (const candidate of contenders) {
    if (candidate.status === 'fulfilled') {
      expect(await otherProcess(firstHost, 'live')).toBe('busy');
      await candidate.value();
    }
  }
});

it('lets the kernel guard decide ownership, whatever a leftover record says', async () => {
  const livePath = path.join(home.root, 'locks', 'live.lock');
  await (await acquireApplicationLock(firstHost, 'live'))();
  for (const record of ['{', JSON.stringify({ pid: process.ppid })]) {
    await writeFile(livePath, record, { mode: 0o600 });
    const release = await acquireApplicationLock(firstHost, 'live');
    expect(JSON.parse(await readFile(livePath, 'utf8'))).toEqual({ pid: process.pid });
    await release();
  }
});

it('releases the guard when the record cannot be written, and rejects invalid hosts', async () => {
  await (await acquireApplicationLock(firstHost, 'live'))();
  const livePath = path.join(home.root, 'locks', 'live.lock');
  await mkdir(livePath);
  await expect(acquireApplicationLock(firstHost, 'live')).rejects.toMatchObject({ code: expect.stringMatching(/^E/) });
  await rm(livePath, { recursive: true });
  await (await acquireApplicationLock(firstHost, 'live'))();
  vi.stubEnv('HOME', path.join(home.root, 'missing'));
  await expect(acquireApplicationLock(firstHost, 'live')).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(acquireApplicationLock('bad/host', 'dry-run')).rejects.toThrow('Invalid application hostname');
  await expect(acquireApplicationLock('', 'dry-run')).rejects.toThrow('Invalid application hostname');
});

it('says who holds a host lock: nobody before and after, this process while held, unknown before its record', async () => {
  expect(await hostLockHolder(firstHost)).toEqual({ held: false });
  const release = await acquireApplicationLock(firstHost, 'dry-run');
  expect(await hostLockHolder('FIRST.example.test')).toEqual({ held: true, pid: process.pid });
  // Checking never takes a held lock away.
  await expect(acquireApplicationLock(firstHost, 'dry-run')).rejects.toBeInstanceOf(ApplicationLockBusy);
  const record = (await readdir(path.join(home.root, 'locks'))).find((name) => name.startsWith('host-') && name.endsWith('.lock'))!;
  await writeFile(path.join(home.root, 'locks', record), '{', { mode: 0o600 });
  expect(await hostLockHolder(firstHost)).toEqual({ held: true });
  await writeFile(path.join(home.root, 'locks', record), JSON.stringify({ pid: -4 }), { mode: 0o600 });
  expect(await hostLockHolder(firstHost)).toEqual({ held: true });
  await release();
  expect(await hostLockHolder(firstHost)).toEqual({ held: false });
  // A free lock is still free after the check.
  await (await acquireApplicationLock(firstHost, 'dry-run'))();
});
