import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';

export const COOKIE = 'ja_portal';
export const CSRF_HEADER = 'x-csrf-token';

/** 256 random bits, URL-safe. */
export const newToken = (): string => randomBytes(32).toString('base64url');

/** Constant-time comparison of a presented secret with the expected one. */
export function safeEqual(given: unknown, expected: string): boolean {
  if (typeof given !== 'string') return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The value of one cookie, or undefined. A repeated name is refused, so a planted cookie cannot shadow ours. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  const values = (header ?? '').split(';')
    .map((part) => part.trim().split('='))
    .filter(([key]) => key === name)
    .map(([, ...rest]) => rest.join('='));
  return values.length === 1 ? values[0] : undefined;
}

/**
 * HttpOnly so page script never sees it; Strict so no other site's request carries it. Plain http: loopback.
 * Browsers do not scope cookies by port, so each portal's cookie has its own name: another server on 127.0.0.1, or a
 * second portal, cannot overwrite or shadow it without first learning that name.
 */
export const sessionCookie = (name: string, value: string): string =>
  `${name}=${value}; HttpOnly; SameSite=Strict; Path=/`;

/**
 * The portal's one session. The launch token in the printed URL is exchanged once for a cookie holding a
 * different random session id; the CSRF token is a third secret, handed to the page by `GET /api/session`.
 */
export class Sessions {
  private launch: string | undefined;
  private session: { id: string; csrf: string } | undefined;
  /** This portal's cookie name: `ja_portal_` and 48 random bits. */
  readonly cookieName = `${COOKIE}_${randomBytes(6).toString('hex')}`;

  constructor(launchToken: string = newToken()) {
    this.launch = launchToken;
  }

  get launchToken(): string | undefined {
    return this.launch;
  }

  /** The new session id, or undefined when the token is wrong or already used. */
  exchange(token: unknown): string | undefined {
    if (this.launch === undefined || !safeEqual(token, this.launch)) return undefined;
    this.launch = undefined;
    this.session = { id: newToken(), csrf: newToken() };
    return this.session.id;
  }

  /** The CSRF token of the session the request's cookie names, or undefined when it names none. */
  csrfFor(cookieHeader: string | undefined): string | undefined {
    const id = readCookie(cookieHeader, this.cookieName);
    return this.session && safeEqual(id, this.session.id) ? this.session.csrf : undefined;
  }
}

/**
 * Why the request is not from the portal's own page on its own loopback origin, or undefined when it is.
 * `Host` defends against DNS rebinding (a hostile name re-pointed at 127.0.0.1 still sends its own name);
 * `Origin` and fetch metadata refuse cross-site requests, and `Origin` is required on anything that changes data.
 */
export function foreignRequest(headers: IncomingHttpHeaders, origin: string, mutating: boolean): string | undefined {
  if (headers.host !== new URL(origin).host) return 'Forbidden host';
  const from = headers.origin;
  if (from !== undefined ? from !== origin : mutating) return 'Forbidden origin';
  const site = headers['sec-fetch-site'];
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return 'Forbidden origin';
  return undefined;
}
