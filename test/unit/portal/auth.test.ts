import { describe, expect, it } from 'vitest';
import {
  COOKIE, foreignRequest, newToken, readCookie, safeEqual, sessionCookie, Sessions,
} from '../../../src/portal/auth.ts';

const ORIGIN = 'http://127.0.0.1:4100';
const HOST = '127.0.0.1:4100';

describe('tokens', () => {
  it('are 256 random bits, URL-safe and never repeat', () => {
    const token = newToken();
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newToken()).not.toBe(token);
  });

  it('compare only equal strings as equal', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abd', 'abc')).toBe(false);
    expect(safeEqual('ab', 'abc')).toBe(false);
    expect(safeEqual(undefined, 'abc')).toBe(false);
    expect(safeEqual(['abc'], 'abc')).toBe(false);
  });
});

describe('cookies', () => {
  it('are HttpOnly, SameSite=Strict and site-wide', () => {
    expect(sessionCookie('n', 'v')).toBe('n=v; HttpOnly; SameSite=Strict; Path=/');
  });

  it('are read by name; a missing or repeated one reads as none', () => {
    expect(readCookie(`other=1; ${COOKIE}=a=b`, COOKIE)).toBe('a=b');
    expect(readCookie(undefined, COOKIE)).toBeUndefined();
    expect(readCookie(`${COOKIE}=a; ${COOKIE}=b`, COOKIE)).toBeUndefined();
  });
});

describe('Sessions', () => {
  it('exchanges the launch token once for a session with its own CSRF token', () => {
    const sessions = new Sessions('launch');
    const name = sessions.cookieName;
    expect(name).toMatch(/^ja_portal_[\da-f]{12}$/);
    expect(new Sessions('launch').cookieName).not.toBe(name);
    expect(sessions.launchToken).toBe('launch');
    expect(sessions.exchange('wrong')).toBeUndefined();
    const id = sessions.exchange('launch')!;
    expect(id).toMatch(/^[\w-]{43}$/);
    expect(sessions.launchToken).toBeUndefined();
    expect(sessions.exchange('launch')).toBeUndefined();
    const csrf = sessions.csrfFor(`${name}=${id}`)!;
    expect(csrf).toMatch(/^[\w-]{43}$/);
    expect(csrf).not.toBe(id);
    expect(sessions.csrfFor(`${name}=forged`)).toBeUndefined();
    // The shared base name, as another portal or another server on 127.0.0.1 would set it, is not ours.
    expect(sessions.csrfFor(`ja_portal=${id}`)).toBeUndefined();
    expect(sessions.csrfFor(undefined)).toBeUndefined();
  });

  it('has no session before the exchange, and a random launch token by default', () => {
    const sessions = new Sessions();
    expect(sessions.launchToken).toMatch(/^[\w-]{43}$/);
    expect(sessions.csrfFor(`${sessions.cookieName}=anything`)).toBeUndefined();
  });
});

describe('foreignRequest', () => {
  it('accepts the portal page on its own origin', () => {
    expect(foreignRequest({ host: HOST }, ORIGIN, false)).toBeUndefined();
    expect(foreignRequest({ host: HOST, origin: ORIGIN, 'sec-fetch-site': 'same-origin' }, ORIGIN, true)).toBeUndefined();
    expect(foreignRequest({ host: HOST, 'sec-fetch-site': 'none' }, ORIGIN, false)).toBeUndefined();
  });

  it.each([
    ['a rebound hostname', { host: 'evil.example:4100' }],
    ['localhost', { host: 'localhost:4100' }],
    ['another port', { host: '127.0.0.1:4101' }],
    ['no host', {}],
  ])('refuses %s as the Host', (_name, headers) => {
    expect(foreignRequest(headers, ORIGIN, false)).toBe('Forbidden host');
  });

  it.each([
    ['a foreign Origin on a read', { origin: 'http://evil.example' }, false],
    ['a null Origin', { origin: 'null' }, false],
    ['a write with no Origin', {}, true],
    ['a write from another port', { origin: 'http://127.0.0.1:4101' }, true],
    ['a cross-site fetch', { 'sec-fetch-site': 'cross-site' }, false],
    ['a same-site fetch (another loopback port)', { 'sec-fetch-site': 'same-site' }, false],
  ])('refuses %s', (_name, headers, mutating) => {
    expect(foreignRequest({ host: HOST, ...headers }, ORIGIN, mutating)).toBe('Forbidden origin');
  });
});
