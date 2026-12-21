import { randomInt } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { generateTenantPassword } from '../../../src/secrets/index.ts';

vi.mock('node:crypto', { spy: true });

it('meets the tenant password policy across 1,000 samples', () => {
  for (let sample = 0; sample < 1000; sample++) {
    const password = generateTenantPassword();
    expect(password).toMatch(/^[A-Za-z0-9!#$&*+\-=?_]{20}$/);
    expect(password).toMatch(/[A-Z]/);
    expect(password).toMatch(/[a-z]/);
    expect(password).toMatch(/[0-9]/);
    expect(password).toMatch(/[^A-Za-z0-9]/);
  }
});

it('retries when a candidate is missing character classes', () => {
  const random = vi.mocked<(max: number) => number>(randomInt);
  const draws = [
    ...Array<number>(20).fill(0),
    ...Array.from({ length: 5 }, () => [0, 26, 52, 62]).flat(),
  ].values();
  random.mockImplementation(() => {
    const next = draws.next();
    if (next.done) throw new Error('Unexpected additional password draw');
    return next.value;
  });
  try {
    expect(generateTenantPassword()).toBe('Aa0!'.repeat(5));
    expect(draws.next().done).toBe(true);
  } finally {
    random.mockRestore();
  }
});

it('[R49] makes a shorter password for an ATS that caps the length, never under 12', () => {
  expect(generateTenantPassword(18)).toMatch(/^[A-Za-z0-9!#$&*+\-=?_]{18}$/);
  expect(() => generateTenantPassword(11)).toThrow(RangeError);
  expect(() => generateTenantPassword(12.5)).toThrow(RangeError);
});
