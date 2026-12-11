import { randomInt } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { generateTenantPassword } from '../../../src/secrets/index.ts';

vi.mock('node:crypto', { spy: true });

it('meets the tenant password policy across 1,000 samples', () => {
  for (let sample = 0; sample < 1000; sample++) {
    const password = generateTenantPassword();
    expect(password.length).toBeGreaterThanOrEqual(16);
    expect(password).toMatch(/[A-Z]/);
    expect(password).toMatch(/[a-z]/);
    expect(password).toMatch(/[0-9]/);
    expect(password).toMatch(/[^A-Za-z0-9]/);
  }
});

it('retries when a candidate is missing character classes', () => {
  let calls = 0;
  const random = vi.mocked<(max: number) => number>(randomInt);
  const validDraws = [0, 26, 52, 62] as const;
  random.mockImplementation(() => {
    const draw = calls++;
    return draw < 20 ? 0 : validDraws[(draw - 20) % validDraws.length]!;
  });
  try {
    expect(generateTenantPassword()).toBe('Aa0!'.repeat(5));
    expect(calls).toBe(40);
  } finally {
    random.mockRestore();
  }
});
