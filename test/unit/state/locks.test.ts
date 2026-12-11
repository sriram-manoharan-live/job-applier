import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ensureHome, homePaths } from '../../../src/home/layout.ts';
import type { HomePaths } from '../../../src/home/layout.ts';
import { acquireApplicationLock, ApplicationLockBusy } from '../../../src/state/index.ts';
import type { RunMode } from '../../../src/types.ts';

const run = promisify(execFile);
const moduleRoot = new URL('../../../src/', import.meta.url);
const lockUrl = new URL('state/index.ts', moduleRoot).href;
const homeUrl = new URL('home/layout.ts', moduleRoot).href;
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
  const { stdout } = await run(process.execPath, ['--input-type=module', '--eval', `
    import { existsSync, writeFileSync } from 'node:fs';
    import { setTimeout } from 'node:timers/promises';
    import { acquireApplicationLock, ApplicationLockBusy } from ${JSON.stringify(lockUrl)};
    import { homePaths } from ${JSON.stringify(homeUrl)};
    const [root, hostname, mode, contenderFinished] = process.argv.slice(1);
    try {
      await acquireApplicationLock(homePaths(root), hostname, mode);
      while (contenderFinished && !existsSync(contenderFinished)) await setTimeout(10);
      console.log(process.pid);
      process.exit(0);
    } catch (error) {
      if (!(error instanceof ApplicationLockBusy)) throw error;
      if (contenderFinished) writeFileSync(contenderFinished, '', { mode: 0o600 });
      console.log('busy');
    }
  `, '--', home.root, hostname, mode, contenderFinished], { cwd: fileURLToPath(moduleRoot), timeout: 10_000 });
  return stdout.trim();
}

it('excludes a second process on the same host and allows dry runs on other hosts', async () => {
  const release = await acquireApplicationLock(home, 'FIRST.EXAMPLE.TEST.', 'dry-run');
  try {
    expect(await otherProcess(firstHost, 'dry-run')).toBe('busy');
    const unrelated = await acquireApplicationLock(home, secondHost, 'dry-run');
    await unrelated();
    await expect(acquireApplicationLock(home, firstHost, 'dry-run')).rejects.toBeInstanceOf(ApplicationLockBusy);
  } finally {
    await release();
  }
  const next = await acquireApplicationLock(home, firstHost, 'dry-run');
  await release();
  await expect(acquireApplicationLock(home, firstHost, 'dry-run')).rejects.toBeInstanceOf(ApplicationLockBusy);
  await next();
});

it('refuses live runs across hosts and releases the global lock if the host claim fails', async () => {
  const livePath = path.join(home.root, 'locks', 'live.lock');
  const release = await acquireApplicationLock(home, firstHost, 'live');
  try {
    expect(JSON.parse(await readFile(livePath, 'utf8'))).toEqual({ pid: process.pid });
    expect((await stat(livePath)).mode & 0o777).toBe(0o600);
    expect(await otherProcess(secondHost, 'live')).toBe('busy');
    const dry = await acquireApplicationLock(home, secondHost, 'dry-run');
    await dry();
  } finally {
    await release();
  }
  await expect(stat(livePath)).rejects.toMatchObject({ code: 'ENOENT' });
  const dry = await acquireApplicationLock(home, firstHost, 'dry-run');
  try {
    await expect(acquireApplicationLock(home, firstHost, 'live')).rejects.toBeInstanceOf(ApplicationLockBusy);
    const live = await acquireApplicationLock(home, secondHost, 'live');
    await live();
  } finally {
    await dry();
  }
});

it('refuses a second live run that uses a different state directory', async () => {
  const other = await ensureHome(path.join(path.dirname(home.root), 'other'));
  const release = await acquireApplicationLock(other, firstHost, 'live');
  try {
    expect(await otherProcess(secondHost, 'live')).toBe('busy');
  } finally {
    await release();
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
    acquireApplicationLock(home, firstHost, 'live'),
    acquireApplicationLock(home, firstHost, 'live'),
  ]);
  expect(contenders.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
  for (const candidate of contenders) {
    if (candidate.status === 'fulfilled') {
      expect(await otherProcess(firstHost, 'live')).toBe('busy');
      await candidate.value();
    }
  }
});

it('fails closed for unreadable records and live or unprobeable PIDs', async () => {
  await expect(acquireApplicationLock(homePaths(path.join(home.root, 'missing')), firstHost, 'live'))
    .rejects.toMatchObject({ code: 'ENOENT' });
  const livePath = path.join(home.root, 'locks', 'live.lock');
  const release = await acquireApplicationLock(home, firstHost, 'live');
  await release();
  await writeFile(livePath, '{"pid":0}', { mode: 0o600 });
  await expect(acquireApplicationLock(home, firstHost, 'live')).rejects.toThrow('Invalid application lock owner');
  await writeFile(livePath, JSON.stringify({ pid: process.pid }));
  await (await acquireApplicationLock(home, firstHost, 'live'))();
  await writeFile(livePath, JSON.stringify({ pid: process.ppid }), { mode: 0o600 });
  await expect(acquireApplicationLock(home, firstHost, 'live')).rejects.toThrow('owner is still alive');
  const probe = vi.spyOn(process, 'kill');
  probe.mockImplementationOnce(() => { throw Object.assign(new Error('denied'), { code: 'EPERM' }); });
  await expect(acquireApplicationLock(home, firstHost, 'live')).rejects.toThrow('owner is still alive');
  probe.mockImplementationOnce(() => { throw Object.assign(new Error('probe failed'), { code: 'EINVAL' }); });
  await expect(acquireApplicationLock(home, firstHost, 'live')).rejects.toThrow('probe failed');
  await expect(acquireApplicationLock(home, 'bad/host', 'dry-run')).rejects.toThrow('Invalid application hostname');
  await expect(acquireApplicationLock(home, '', 'dry-run')).rejects.toThrow('Invalid application hostname');
});
