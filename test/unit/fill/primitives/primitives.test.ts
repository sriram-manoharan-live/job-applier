import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { normalize, settles } from '../../../../src/fill/primitives/core.ts';
import { parseMonthYear } from '../../../../src/fill/primitives/date.ts';

describe('primitive helpers', () => {
  it('parses month and year, rejecting anything else', () => {
    expect(parseMonthYear('2031-04')).toEqual({ month: '04', year: '2031' });
    expect(parseMonthYear('2031-04-15')).toEqual({ month: '04', year: '2031' });
    expect(parseMonthYear(' 4/2031 ')).toEqual({ month: '04', year: '2031' });
    for (const value of ['13/2031', '0/2031', '2031', 'April 2031']) expect(parseMonthYear(value)).toBeUndefined();
  });

  it('normalizes whitespace and gives up when a check never holds', async () => {
    expect(normalize('  a \n b ')).toBe('a b');
    const ctx = { guard: async () => {}, step: 's' };
    expect(await settles({ ...ctx, timeoutMs: 1 }, async () => false)).toBe(false);
    expect(await settles(ctx, async () => true)).toBe(true);
    let calls = 0;
    expect(await settles(ctx, async () => {
      calls += 1;
      if (calls === 1) throw new Error('detached');
      return true;
    })).toBe(true);
  });

  it('never assigns .value from the primitives', () => {
    const directory = 'src/fill/primitives';
    for (const file of readdirSync(directory)) {
      expect(readFileSync(`${directory}/${file}`, 'utf8')).not.toMatch(/\.value\s*=(?!=)/);
    }
  });
});
