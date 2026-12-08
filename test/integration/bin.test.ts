import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { formatVersion } from '../../src/version.ts';

const run = promisify(execFile);

describe('bin/apply.ts', () => {
  it('runs without a build step and prints the version', async () => {
    // Node < 24 prints an ExperimentalWarning for type stripping on stderr; stdout stays clean.
    const { stdout } = await run(process.execPath, ['bin/apply.ts', '--version']);
    expect(stdout).toBe(`${formatVersion()}\n`);
  });

  it('exits non-zero without arguments', async () => {
    await expect(run(process.execPath, ['bin/apply.ts'])).rejects.toMatchObject({ code: 1 });
  });
});
