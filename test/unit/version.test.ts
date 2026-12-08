import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { VERSION, formatVersion } from '../../src/version.ts';

describe('version', () => {
  it('matches package.json', () => {
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
    expect(VERSION).toBe(pkg.version);
  });

  it('formats the version line', () => {
    expect(formatVersion()).toBe(`apply ${VERSION}`);
  });
});
