import { describe, expect, it } from 'vitest';
import { REDACTED, createRedactor, stringLeaves } from '../../../src/log/redact.ts';

// Built at run time so no SSN-like literal sits in the repo.
const ssn = ['123', '45', '6789'].join('-');

describe('stringLeaves', () => {
  it('collects nested string leaves and ignores other types', () => {
    const value = { a: 'x1', b: [{ c: 'y2' }, 3, null, true], d: { e: 'z3' } };
    expect(stringLeaves(value)).toEqual(['x1', 'y2', 'z3']);
  });

  it('survives cycles and shared references', () => {
    const shared = { s: 'once' };
    const root: Record<string, unknown> = { a: shared, b: shared };
    root.self = root;
    expect(stringLeaves(root)).toEqual(['once']);
  });
});

describe('createRedactor', () => {
  it('replaces emails, SSN-like strings and phone numbers', () => {
    const redact = createRedactor([]);
    expect(redact('mail a.b+c@mail.example.com now')).toBe(`mail ${REDACTED} now`);
    expect(redact(`ssn ${ssn}`)).toBe(`ssn ${REDACTED}`);
    expect(redact('ssn 123456789')).toBe(`ssn ${REDACTED}`);
    for (const phone of [
      '212-555-0123',
      '(212) 555-0123',
      '212.555.0123',
      '+1 212 555 0123',
      '2125550123',
      '555-0123',
    ]) {
      expect(redact(`call ${phone} ok`)).toBe(`call ${REDACTED} ok`);
    }
  });

  it('leaves ordinary numbers alone', () => {
    const redact = createRedactor([]);
    expect(redact('step 3 took 1234 ms in 2026')).toBe('step 3 took 1234 ms in 2026');
  });

  it('scrubs sensitive values case-insensitively, longest first', () => {
    const redact = createRedactor(['Jane', 'Jane Doe', 'Jane Doe']);
    expect(redact('hello JANE  DOE and jane')).toBe(`hello ${REDACTED} and ${REDACTED}`);
  });

  it('escapes regex metacharacters and trims values', () => {
    const redact = createRedactor(['  C++ (senior)  ']);
    expect(redact('role: c++ (senior).')).toBe(`role: ${REDACTED}.`);
  });

  it('ignores short and empty sensitive values', () => {
    const redact = createRedactor(['', 'Y', 'NY']);
    expect(redact('NY yes Y')).toBe('NY yes Y');
  });
});
