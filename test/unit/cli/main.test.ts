import { describe, expect, it, vi } from 'vitest';
import { main } from '../../../src/cli/main.ts';
import { formatVersion } from '../../../src/version.ts';

function sinks() {
  return { out: { write: vi.fn() }, err: { write: vi.fn() } };
}

describe('main', () => {
  it('prints the version for --version', async () => {
    const { out, err } = sinks();
    expect(await main(['--version'], out, err)).toBe(0);
    expect(out.write).toHaveBeenCalledWith(`${formatVersion()}\n`);
    expect(err.write).not.toHaveBeenCalled();
  });

  it('prints usage and fails with no arguments', async () => {
    const { out, err } = sinks();
    expect(await main([], out, err)).toBe(1);
    expect(err.write).toHaveBeenCalledWith(expect.stringContaining('usage: apply'));
    expect(out.write).not.toHaveBeenCalled();
  });

  it('reports unknown options', async () => {
    const { out, err } = sinks();
    expect(await main(['--nope'], out, err)).toBe(1);
    expect(err.write).toHaveBeenCalledWith(expect.stringContaining('--nope'));
  });

  it('writes to the process streams by default', async () => {
    const spy = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    try {
      expect(await main(['--version'])).toBe(0);
      expect(spy).toHaveBeenCalledWith(`${formatVersion()}\n`);
    } finally {
      spy.mockRestore();
    }
  });

  it('writes errors to stderr by default', async () => {
    const spy = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      expect(await main([])).toBe(1);
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});
