import { execFile } from 'node:child_process';
import { delimiter, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { formatVersion } from '../../src/version.ts';

const run = promisify(execFile);
const BIN = fileURLToPath(new URL('../../bin/apply.ts', import.meta.url));

describe('bin/apply.ts', () => {
  it('runs without a build step and prints the version', async () => {
    // Node < 24 prints an ExperimentalWarning for type stripping on stderr; stdout stays clean.
    const { stdout } = await run(process.execPath, [BIN, '--version']);
    expect(stdout).toBe(`${formatVersion()}\n`);
  });

  it('runs through its shebang with no warnings on stderr', async () => {
    const { stdout, stderr } = await run(BIN, ['--version'], {
      // The shebang resolves `node` through PATH; put the Node running this test first.
      env: { ...process.env, PATH: `${dirname(process.execPath)}${delimiter}${process.env.PATH ?? ''}` },
    });
    expect(stdout).toBe(`${formatVersion()}\n`);
    expect(stderr).toBe('');
  });

  it('exits non-zero without arguments', async () => {
    await expect(run(process.execPath, [BIN])).rejects.toMatchObject({ code: 1 });
  });
});
