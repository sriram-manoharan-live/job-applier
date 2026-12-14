import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A local stand-in for Microsoft identity (device code, token, refresh) and Graph `/me/messages`.
 * Only synthetic data; it never talks to Microsoft. `fetch` rewrites the real origins to it.
 */

export const FAKE_CLIENT_ID = '00000000-0000-4000-8000-000000000067';
const TENANT_ID = '00000000-0000-4000-8000-0000000000aa';
const USER_ID = '00000000-0000-4000-8000-0000000000bb';
export const FAKE_ACCOUNT = 'candidate@example.test';

export interface FakeGraphMessage {
  id: string;
  from: string;
  subject: string;
  receivedDateTime: string;
  body: string;
  contentType?: 'text' | 'html';
  /** HTML rendering served when the client does not ask for text; default: `body`. */
  html?: string;
  /** Top Authentication-Results header; default: dmarc=pass for the sender's domain. */
  authenticationResults?: string | null;
  /** X-MS-Exchange-Organization-AuthAs; default `Anonymous` (external mail Exchange stamped). */
  authAs?: string | null;
  extraHeaders?: { name: string; value: string }[];
}

export interface RecordedRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: IncomingMessage['headers'];
  form?: URLSearchParams;
}

export interface FakeMicrosoftOptions {
  /** Graph answers at most this many messages per page and links the rest with `@odata.nextLink`. */
  pageSize?: number;
  /** Scope string the token endpoint grants. */
  grantedScope?: string;
  /** Access-token lifetime in seconds (MSAL treats < 5 minutes as already expired). */
  expiresIn?: number;
  /** Refresh grants answer `invalid_grant`. */
  refreshRevoked?: boolean;
  /** Device-code polls answer `authorization_pending` this many times first. */
  pendingPolls?: number;
  /** Device-code polls answer `access_denied`. */
  denyDeviceCode?: boolean;
  /** `/me/messages` with a sender filter answers 400 (InefficientFilter). */
  rejectSenderFilter?: boolean;
  /** Next Graph request answers this status. */
  failNextGraph?: number;
  /** Next Graph request answers 200 with this raw body. */
  rawNextGraph?: string;
  /** Next Graph request answers 401 even with a valid token. */
  expireNextToken?: boolean;
  /** Account tokens are issued for; default FAKE_ACCOUNT. */
  signInAs?: { username: string; oid: string };
}

const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

export class FakeMicrosoft {
  readonly requests: RecordedRequest[] = [];
  messages: FakeGraphMessage[] = [];
  options: FakeMicrosoftOptions;
  url = '';
  private readonly server = createServer((req, res) => void this.handle(req, res));
  private readonly validTokens = new Set<string>();
  private issued = 0;
  private polls = 0;

  constructor(options: FakeMicrosoftOptions = {}) {
    this.options = options;
  }

  async start(): Promise<this> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  /** `fetch` that sends Microsoft's login and Graph origins to this server. */
  readonly fetch: typeof globalThis.fetch = (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const prefix = url.hostname === 'login.microsoftonline.com' ? '/login' : url.hostname === 'graph.microsoft.com' ? '/graph' : undefined;
    if (!prefix) return Promise.reject(new Error(`unexpected host ${url.hostname}`));
    return globalThis.fetch(`${this.url}${prefix}${url.pathname}${url.search}`, init);
  };

  grants(type: string): RecordedRequest[] {
    return this.requests.filter((request) => request.form?.get('grant_type') === type);
  }

  graphRequests(): RecordedRequest[] {
    return this.requests.filter((request) => request.path.startsWith('/graph/'));
  }

  revokeAccessTokens(): void {
    this.validTokens.clear();
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.url);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    const form = req.method === 'POST' ? new URLSearchParams(raw) : undefined;
    this.requests.push({ method: req.method ?? 'GET', path: url.pathname, query: url.searchParams, headers: req.headers, ...(form ? { form } : {}) });
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    if (url.pathname.startsWith('/login/')) return this.login(url, form, send);
    if (url.pathname.startsWith('/graph/')) return this.graph(req, url, send, res);
    send(404, { error: 'not_found' });
  }

  private login(url: URL, form: URLSearchParams | undefined, send: (status: number, body: unknown) => void): void {
    const path = url.pathname.slice('/login'.length);
    const tenant = path.split('/')[1];
    const authority = `https://login.microsoftonline.com/${tenant}`;
    if (path.endsWith('/discovery/instance')) {
      send(200, {
        tenant_discovery_endpoint: `${authority}/v2.0/.well-known/openid-configuration`,
        metadata: [{ preferred_network: 'login.microsoftonline.com', preferred_cache: 'login.windows.net', aliases: ['login.microsoftonline.com', 'login.windows.net'] }],
      });
      return;
    }
    if (path.endsWith('/.well-known/openid-configuration')) {
      send(200, {
        token_endpoint: `${authority}/oauth2/v2.0/token`,
        authorization_endpoint: `${authority}/oauth2/v2.0/authorize`,
        device_authorization_endpoint: `${authority}/oauth2/v2.0/devicecode`,
        end_session_endpoint: `${authority}/oauth2/v2.0/logout`,
        issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0',
        jwks_uri: `${authority}/discovery/v2.0/keys`,
      });
      return;
    }
    if (path.endsWith('/oauth2/v2.0/devicecode')) {
      send(200, {
        user_code: 'FAKE-CODE', device_code: 'fake-device-code', verification_uri: 'https://microsoft.com/devicelogin',
        expires_in: 900, interval: 0, message: 'To sign in, open https://microsoft.com/devicelogin and enter FAKE-CODE.',
      });
      return;
    }
    if (path.endsWith('/oauth2/v2.0/token')) {
      const grant = form?.get('grant_type') ?? '';
      if (grant.endsWith('device_code')) {
        if (this.options.denyDeviceCode) return send(400, { error: 'access_denied', error_description: 'denied' });
        if (this.polls++ < (this.options.pendingPolls ?? 0)) {
          return send(400, { error: 'authorization_pending', error_description: 'pending' });
        }
      } else if (grant === 'refresh_token' && this.options.refreshRevoked) {
        return send(400, { error: 'invalid_grant', error_description: 'AADSTS70008: revoked', suberror: 'bad_token' });
      }
      return send(200, this.tokens());
    }
    send(404, { error: 'not_found' });
  }

  private tokens() {
    this.issued += 1;
    const accessToken = `fake-access-token-${this.issued}`;
    this.validTokens.add(accessToken);
    const now = Math.floor(Date.now() / 1000);
    const { username, oid } = this.options.signInAs ?? { username: FAKE_ACCOUNT, oid: USER_ID };
    const idToken = `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url({
      aud: FAKE_CLIENT_ID, iss: `https://login.microsoftonline.com/${TENANT_ID}/v2.0`, iat: now, nbf: now, exp: now + 3600,
      name: 'Synthetic Candidate', preferred_username: username, oid, sub: 'synthetic-subject', tid: TENANT_ID, ver: '2.0',
    })}.`;
    const expiresIn = this.options.expiresIn ?? 3600;
    return {
      token_type: 'Bearer',
      scope: this.options.grantedScope ?? 'Mail.Read openid profile offline_access',
      expires_in: expiresIn,
      ext_expires_in: expiresIn,
      access_token: accessToken,
      refresh_token: `fake-refresh-token-${this.issued}`,
      id_token: idToken,
      client_info: b64url({ uid: oid, utid: TENANT_ID }),
    };
  }

  private graph(req: IncomingMessage, url: URL, send: (status: number, body: unknown) => void, res: ServerResponse): void {
    const token = req.headers.authorization?.replace(/^Bearer /, '') ?? '';
    if (this.options.expireNextToken) {
      this.options.expireNextToken = false;
      this.validTokens.delete(token);
    }
    if (!this.validTokens.has(token)) return send(401, { error: { code: 'InvalidAuthenticationToken' } });
    if (this.options.failNextGraph) {
      const status = this.options.failNextGraph;
      delete this.options.failNextGraph;
      return send(status, { error: { code: 'Failure' } });
    }
    if (this.options.rawNextGraph !== undefined) {
      const raw = this.options.rawNextGraph;
      delete this.options.rawNextGraph;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(raw);
      return;
    }
    const path = url.pathname.slice('/graph/v1.0'.length);
    if (path === '/me/messages') return this.list(url.searchParams, send);
    const single = path.match(/^\/me\/messages\/([^/]+)$/);
    if (single) {
      const id = decodeURIComponent(single[1]!);
      const message = this.messages.find((item) => item.id === id);
      if (!message) return send(404, { error: { code: 'ErrorItemNotFound' } });
      const textWanted = /outlook\.body-content-type="text"/.test(String(req.headers.prefer ?? ''));
      return send(200, this.render(message, textWanted));
    }
    send(404, { error: { code: 'NotFound' } });
  }

  private list(params: URLSearchParams, send: (status: number, body: unknown) => void): void {
    const filter = params.get('$filter') ?? '';
    const senders = [...filter.matchAll(/from\/emailAddress\/address eq '((?:[^']|'')*)'/g)].map((match) => match[1]!.replace(/''/g, "'"));
    if (senders.length > 0 && this.options.rejectSenderFilter) {
      return send(400, { error: { code: 'InefficientFilter', message: 'The restriction or sort order is too complex' } });
    }
    const since = filter.match(/receivedDateTime ge (\S+)/)?.[1];
    const terms = [...filter.matchAll(/contains\(subject,'((?:[^']|'')*)'\)/g)].map((match) => match[1]!.replace(/''/g, "'"));
    const top = Number(params.get('$top') ?? '10');
    const skip = Number(params.get('$skip') ?? '0');
    const pageSize = this.options.pageSize ?? top;
    const all = this.messages
      .filter((message) => senders.length === 0 || senders.includes(message.from.toLowerCase()))
      .filter((message) => since === undefined || Date.parse(message.receivedDateTime) >= Date.parse(since))
      .filter((message) => terms.every((term) => message.subject.toLowerCase().includes(term.toLowerCase())))
      .sort((a, b) => Date.parse(b.receivedDateTime) - Date.parse(a.receivedDateTime))
      .slice(skip);
    const rows = all.slice(0, pageSize).map((message) => ({ id: message.id, from: { emailAddress: { address: message.from } }, receivedDateTime: message.receivedDateTime }));
    const more = all.length > pageSize;
    const next = new URLSearchParams(params);
    next.set('$skip', String(skip + pageSize));
    send(200, { value: rows, ...(more ? { '@odata.nextLink': `https://graph.microsoft.com/v1.0/me/messages?${next}` } : {}) });
  }

  private render(message: FakeGraphMessage, textWanted: boolean) {
    const domain = message.from.slice(message.from.lastIndexOf('@') + 1);
    const auth = message.authenticationResults === undefined
      ? `spf=pass (sender IP is 192.0.2.1) smtp.mailfrom=${domain}; dkim=pass (signature was verified) header.d=${domain};dmarc=pass action=none header.from=${domain};compauth=pass reason=100`
      : message.authenticationResults;
    return {
      id: message.id,
      subject: message.subject,
      receivedDateTime: message.receivedDateTime,
      from: { emailAddress: { name: 'Synthetic ATS', address: message.from } },
      body: {
        contentType: textWanted ? (message.contentType ?? 'text') : 'html',
        content: textWanted ? message.body : (message.html ?? message.body),
      },
      internetMessageHeaders: [
        { name: 'Received', value: 'from mail.example.test by protection.outlook.com' },
        ...(auth === null ? [] : [{ name: 'Authentication-Results', value: auth }]),
        ...(message.authAs === null ? [] : [{ name: 'X-MS-Exchange-Organization-AuthAs', value: message.authAs ?? 'Anonymous' }]),
        ...(message.extraHeaders ?? []),
      ],
    };
  }
}

export async function startFakeMicrosoft(options: FakeMicrosoftOptions = {}): Promise<FakeMicrosoft> {
  return new FakeMicrosoft(options).start();
}
