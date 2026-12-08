import { describe, expect, it } from 'vitest';
import { safeDecode, sanitizeUrl } from '../../../src/log/url.ts';

describe('sanitizeUrl', () => {
  it('strips query and fragment', () => {
    expect(sanitizeUrl('https://x.example/a?email=a@example.com#f')).toBe('https://x.example/a');
  });

  it('strips userinfo', () => {
    expect(sanitizeUrl('https://user:pw@x.example/p')).toBe('https://x.example/p');
  });

  it('never echoes unparseable or origin-less input', () => {
    expect(sanitizeUrl('not a url jane@example.com')).toBe('[invalid-url]');
    expect(sanitizeUrl('data:text/plain,hello')).toBe('[invalid-url]');
  });
});

describe('safeDecode', () => {
  it('decodes percent escapes and tolerates malformed ones', () => {
    expect(safeDecode('a%20b')).toBe('a b');
    expect(safeDecode('100%')).toBe('100%');
  });
});
