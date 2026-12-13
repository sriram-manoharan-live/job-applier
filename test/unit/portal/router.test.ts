import { describe, expect, it } from 'vitest';
import { match, type Route } from '../../../src/portal/router.ts';

const routes: Route<string>[] = [
  { method: 'GET', pattern: '/api/applications', handler: 'list' },
  { method: 'GET', pattern: '/api/applications/:id', handler: 'get' },
  { method: 'GET', pattern: '/api/applications/:id/screenshots/:n', handler: 'shot' },
];
const id = 'a'.repeat(64);

describe('match', () => {
  it('finds the route and its parameters', () => {
    expect(match(routes, 'GET', '/api/applications')).toMatchObject({ route: { handler: 'list' }, params: {} });
    expect(match(routes, 'GET', `/api/applications/${id}/screenshots/2`)).toMatchObject({
      route: { handler: 'shot' }, params: { id, n: '2' },
    });
    expect(match(routes, 'GET', '/api/applications/abcdef12')).toMatchObject({ params: { id: 'abcdef12' } });
  });

  it('says when only the method is wrong', () => {
    expect(match(routes, 'POST', '/api/applications')).toEqual({ route: undefined, methodNotAllowed: true });
    expect(match(routes, 'GET', '/api/nothing')).toEqual({ route: undefined, methodNotAllowed: false });
  });

  it.each([
    `/api/applications/${id}/screenshots/..`,
    `/api/applications/${id}/screenshots/%2e%2e`,
    `/api/applications/${id}/screenshots/..%2f..%2fprofile.json`,
    `/api/applications/${id}/screenshots/1%00`,
    `/api/applications/${id}/screenshots/1234`,
    `/api/applications/${id}/screenshots/-1`,
    `/api/applications/${id}/screenshots/%2Fetc%2Fpasswd`,
    `/api/applications/${id}/screenshots/..\\..\\x`,
    `/api/applications/..%2F..%2F/screenshots/1`,
    `/api/applications/${'A'.repeat(64)}/screenshots/1`,
    `/api/applications/${id}/screenshots/1/extra`,
    '/api/applications/abc',
  ])('refuses %s', (path) => {
    expect(match(routes, 'GET', path).route).toBeUndefined();
  });
});
