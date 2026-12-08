import { execFile } from 'node:child_process';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const run = promisify(execFile);
const HOOKS = fileURLToPath(new URL('../../.githooks', import.meta.url));
// Built at runtime so the repo-wide scan does not flag this file.
const badEmail = ['jane', 'gmail.com'].join('@');

describe('.githooks/pre-commit', () => {
  let repo: string;
  let env: NodeJS.ProcessEnv;
  const git = (...args: string[]) => run('git', args, { cwd: repo, env });

  beforeEach(async () => {
    repo = await mkdtemp(join(tmpdir(), 'hook-'));
    const emptyHome = await mkdtemp(join(tmpdir(), 'hook-home-'));
    env = {
      ...process.env,
      JOB_APPLIER_HOME: emptyHome,
      // The hook runs `node`, and `gitleaks` is not required: it is skipped when absent.
      PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ''}`,
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.com',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.com',
    };
    await git('init', '-q');
    await git('config', 'core.hooksPath', HOOKS);
  });
  afterEach(async () => {
    await rm(repo, { recursive: true, force: true });
    await rm(env['JOB_APPLIER_HOME'] as string, { recursive: true, force: true });
  });

  it('blocks a staged file with a non-RFC-2606 email, naming file and line but not the value', async () => {
    await writeFile(join(repo, 'leak.txt'), `ok\n${badEmail}\n`);
    await git('add', 'leak.txt');
    const failure = await git('commit', '-q', '-m', 'x').then(
      () => null,
      (e: { code: number; stderr: string }) => e,
    );
    expect(failure).not.toBeNull();
    expect(failure?.stderr).toContain('leak.txt:2  email');
    expect(failure?.stderr).not.toContain('jane');
  });

  it('blocks the commit with a clear message when Node is too old', async () => {
    const fake = await mkdtemp(join(tmpdir(), 'hook-oldnode-'));
    await writeFile(join(fake, 'node'), '#!/bin/sh\n[ "$1" = "--version" ] && echo v12.18.3\nexit 1\n');
    await chmod(join(fake, 'node'), 0o755);
    env = { ...env, PATH: `${fake}${delimiter}${env['PATH'] ?? ''}` };
    await writeFile(join(repo, 'ok.txt'), 'fine\n');
    await git('add', 'ok.txt');
    const failure = await git('commit', '-q', '-m', 'x').then(
      () => null,
      (e: { stderr: string }) => e,
    );
    await rm(fake, { recursive: true, force: true });
    expect(failure?.stderr).toContain('Node >= 23.6 is required');
    expect(failure?.stderr).toContain('v12.18.3');
  });

  it('checks the staged content, not the working tree', async () => {
    await writeFile(join(repo, 'leak.txt'), badEmail);
    await git('add', 'leak.txt');
    await writeFile(join(repo, 'leak.txt'), 'cleaned afterwards');
    await expect(git('commit', '-q', '-m', 'x')).rejects.toMatchObject({
      code: 1,
      stderr: expect.stringContaining('leak.txt:1  email'),
    });
  });

  it('allows a staged file that only uses reserved domains and numbers', async () => {
    await writeFile(join(repo, 'ok.txt'), 'someone@example.com 555-0142\n');
    await git('add', 'ok.txt');
    await git('commit', '-q', '-m', 'x');
    expect((await git('log', '--oneline')).stdout).toContain('x');
  });
});
