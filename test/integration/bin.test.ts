import { execFile } from 'node:child_process';
import { delimiter, dirname } from 'node:path';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { formatVersion } from '../../src/version.ts';

const run = promisify(execFile);
const BIN = fileURLToPath(new URL('../../bin/apply.ts', import.meta.url));

describe('bin/apply.ts', () => {
  it('runs without a build step and prints the version', async () => {
    // Node < 24 prints an ExperimentalWarning for type stripping on stderr; stdout stays clean.
    const home = await mkdtemp(`${tmpdir()}/ja-bin-`);
    try {
      const { stdout } = await run(process.execPath, [BIN, '--version'], { env: { ...process.env, JOB_APPLIER_HOME: `${home}/home` } });
      expect(stdout).toBe(`${formatVersion()}\n`);
    } finally { await rm(home, { recursive: true, force: true }); }
  });

  it('runs through its shebang with no warnings on stderr', async () => {
    const home = await mkdtemp(`${tmpdir()}/ja-bin-`);
    try {
    const { stdout, stderr } = await run(BIN, ['--version'], {
      // The shebang resolves `node` through PATH; put the Node running this test first.
      env: { ...process.env, JOB_APPLIER_HOME: `${home}/home`, PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ''}` },
    });
    expect(stdout).toBe(`${formatVersion()}\n`);
    expect(stderr).toBe('');
    } finally { await rm(home, { recursive: true, force: true }); }
  });

  it('exits non-zero without arguments', async () => {
    const home = await mkdtemp(`${tmpdir()}/ja-bin-`);
    try {
      await expect(run(process.execPath, [BIN], { env: { ...process.env, JOB_APPLIER_HOME: `${home}/home` } })).rejects.toMatchObject({ code: 1 });
    } finally { await rm(home, { recursive: true, force: true }); }
  });

  it('dispatches the documented nested command from executable argv', async () => {
    const temp = await mkdtemp(`${tmpdir()}/ja-bin-`);
    const home = path.join(temp, 'home');
    try {
      await mkdir(home, { mode: 0o700 });
      const profilePath = path.join(home, 'profile.json');
      await writeFile(profilePath, JSON.stringify({
        person: { firstName: 'Taylor', lastName: 'Example' },
        contact: { email: 'taylor@example.com', phone: '+1 555-0142' },
        workAuthorization: { authorizedUS: true, requiresSponsorship: false },
        voluntary: { gender: 'Decline', race: 'Decline', hispanicLatino: 'Decline', veteran: 'Decline', disability: 'Decline' },
      }), { mode: 0o600 });
      await expect(run(process.execPath, [BIN, 'submit', 'app-1'], {
        env: { ...process.env, JOB_APPLIER_HOME: home },
      })).rejects.toMatchObject({ code: 1, stderr: expect.stringContaining('No stored application has that ID') });
    } finally { await rm(temp, { recursive: true, force: true }); }
  });
});
