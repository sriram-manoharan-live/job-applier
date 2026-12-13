import { describe, expect, it } from 'vitest';
import { normalizeCompany, normalizeTitle } from '../../../src/tracker/company.ts';

describe('normalizeCompany', () => {
  it.each([
    ['Globex Corp.', 'globex'], ['GLOBEX, Inc', 'globex'], ['Société Générale S.A.', 'societe generale sa'], ['Acme Co Ltd', 'acme'],
    ['Inc', 'inc'], ['Hooli  Example', 'hooli example'],
  ])('%s is %s', (name, normalized) => expect(normalizeCompany(name)).toBe(normalized));
  it('normalizes titles like question keys', () => expect(normalizeTitle(' Sr. Engineer (Backend) ')).toBe('sr engineer backend'));
});
