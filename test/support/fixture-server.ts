/**
 * Local HTTP server for browser tests (R28). Serves test/fixtures/** on two loopback origins
 * (127.0.0.1 and the `localhost` alias on a second port, so frames can be genuinely cross-origin)
 * and lets a test hook routes: redirects, injected responses and custom handlers.
 * Uploaded files are described (name, type, size) and never written to disk.
 */
import { readFile, realpath } from 'node:fs/promises';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { buffer } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';

const FIXTURES_ROOT = fileURLToPath(new URL('../fixtures', import.meta.url));

const CONTENT_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
};

export type RouteContext = { url: URL; body: Buffer };
export type RouteHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  context: RouteContext,
) => void | Promise<void>;

export type Injection = {
  status: number;
  headers?: Record<string, string>;
  body?: string;
  /** Answer only the first N matching requests, then fall through. */
  times?: number;
};

export type Upload = { field: string; filename: string; contentType: string; size: number };
export type RequestRecord = { method: string; host: string; path: string };

export type FixtureServer = {
  origin: string;
  altOrigin: string;
  url(pathname: string): string;
  altUrl(pathname: string): string;
  /** Registers a handler checked before static files; the newest match wins. Returns an undo. */
  route(method: string, match: string | RegExp, handler: RouteHandler): () => void;
  redirect(from: string, to: string, status?: number): () => void;
  inject(match: string | RegExp, injection: Injection): () => void;
  uploads: Upload[];
  requests: RequestRecord[];
  /** Drops all hooks and recorded requests and uploads. */
  reset(): void;
  close(): Promise<void>;
};

async function closeAll(servers: Server[]): Promise<void> {
  await Promise.all(
    servers.map(
      (server) =>
        new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        }),
    ),
  );
}

/** Real path of `pathname` under `root`; throws if it, or a symlink on the way, leaves the root. */
export async function resolveInside(root: string, pathname: string): Promise<string> {
  const realRoot = await realpath(root);
  const file = await realpath(path.resolve(realRoot, `.${pathname}`));
  if (!file.startsWith(realRoot + path.sep)) throw new Error('outside fixture root');
  return file;
}

function matches(match: string | RegExp, pathname: string): boolean {
  if (typeof match === 'string') return match === pathname;
  match.lastIndex = 0; // a /g or /y pattern would otherwise skip every other request
  return match.test(pathname);
}

type Route = { method: string; match: string | RegExp; handler: RouteHandler; remaining: number };

export async function startFixtureServer(): Promise<FixtureServer> {
  const routes: Route[] = [];
  const uploads: Upload[] = [];
  const requests: RequestRecord[] = [];
  let origin = '';
  let altOrigin = '';

  const addRoute = (route: Route): (() => void) => {
    routes.unshift(route);
    return () => {
      const index = routes.indexOf(route);
      if (index !== -1) routes.splice(index, 1);
    };
  };

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const host = req.headers.host ?? '';
    const url = new URL(req.url ?? '/', `http://${host}`);
    const method = req.method ?? 'GET';
    requests.push({ method, host, path: url.pathname });
    const body = await buffer(req);

    const route = routes.find(
      (r) =>
        r.remaining > 0 &&
        (r.method === '*' || r.method === method) &&
        matches(r.match, url.pathname),
    );
    if (route) {
      route.remaining -= 1;
      await route.handler(req, res, { url, body });
    } else if (method === 'POST' && url.pathname === '/upload') {
      await receiveUpload(req, res, body);
    } else if (method === 'GET' || method === 'HEAD') {
      await serveFile(res, url.pathname);
    } else {
      res.writeHead(405).end();
    }
  }

  async function receiveUpload(req: IncomingMessage, res: ServerResponse, body: Buffer): Promise<void> {
    let form: FormData;
    try {
      const headers = { 'content-type': req.headers['content-type'] ?? '' };
      // formData() also parses URL-encoded bodies, which this endpoint rejects.
      if (!/^multipart\/form-data\b/i.test(headers['content-type'])) throw new Error('not multipart');
      form = await new Response(new Uint8Array(body), { headers }).formData();
    } catch {
      res.writeHead(400).end('expected multipart/form-data');
      return;
    }
    const received: Upload[] = [];
    for (const [field, value] of form) {
      if (typeof value === 'string') continue;
      received.push({ field, filename: value.name, contentType: value.type, size: value.size });
    }
    uploads.push(...received);
    res.writeHead(200, { 'content-type': CONTENT_TYPES['.json'] });
    res.end(JSON.stringify({ files: received }));
  }

  async function serveFile(res: ServerResponse, pathname: string): Promise<void> {
    let file: string;
    let content: Buffer;
    try {
      file = await resolveInside(FIXTURES_ROOT, decodeURIComponent(pathname));
      content = await readFile(file);
    } catch {
      res.writeHead(404).end('not found');
      return;
    }
    const extension = path.extname(file);
    res.writeHead(200, {
      'content-type': CONTENT_TYPES[extension] ?? 'application/octet-stream',
      'cache-control': 'no-store',
    });
    res.end(
      extension === '.html'
        ? content.toString('utf8').replaceAll('{{ALT_ORIGIN}}', altOrigin)
        : content,
    );
  }

  async function listen(host: string, port = 0): Promise<{ server: Server; port: number }> {
    const server = createServer((req, res) => {
      handle(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
    });
    server.listen(port, host);
    await once(server, 'listening'); // rejects if the server emits 'error' first
    return { server, port: (server.address() as AddressInfo).port };
  }

  const primary = await listen('127.0.0.1');
  const servers = [primary.server];
  let alt: { server: Server; port: number } | undefined;
  // `localhost` may resolve to ::1 first (common on Linux CI); listen there too on the same port so
  // the alt origin never depends on an IPv4 fallback. Hosts without IPv6 skip this. The port is
  // free on 127.0.0.1 but may be taken on ::1, so pick another one a few times before giving up.
  for (let attempt = 1; !alt; attempt += 1) {
    const candidate = await listen('127.0.0.1').catch(async (error: unknown) => {
      await closeAll(servers);
      throw error;
    });
    try {
      servers.push(candidate.server, (await listen('::1', candidate.port)).server);
      alt = candidate;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EADDRNOTAVAIL' || code === 'EAFNOSUPPORT') {
        servers.push(candidate.server);
        alt = candidate;
      } else {
        await closeAll([candidate.server]);
        if (code !== 'EADDRINUSE' || attempt === 5) {
          await closeAll(servers);
          throw error;
        }
      }
    }
  }
  origin = `http://127.0.0.1:${primary.port}`;
  // `localhost` reaches the same handler but is a different host, so a different origin, to the browser.
  altOrigin = `http://localhost:${alt.port}`;

  const route: FixtureServer['route'] = (method, match, handler) =>
    addRoute({ method, match, handler, remaining: Number.POSITIVE_INFINITY });

  return {
    origin,
    altOrigin,
    url: (pathname) => new URL(pathname, origin).href,
    altUrl: (pathname) => new URL(pathname, altOrigin).href,
    route,
    redirect: (from, to, status = 302) =>
      route('*', from, (_req, res) => {
        res.writeHead(status, { location: to }).end();
      }),
    inject: (match, injection) =>
      addRoute({
        method: '*',
        match,
        remaining: injection.times ?? Number.POSITIVE_INFINITY,
        handler: (_req, res) => {
          // `Headers` lower-cases names, so a caller's `Content-Type` replaces the default.
          const headers = Object.fromEntries(new Headers(injection.headers));
          res.writeHead(injection.status, { 'content-type': CONTENT_TYPES['.html'], ...headers });
          res.end(injection.body ?? '');
        },
      }),
    uploads,
    requests,
    reset() {
      routes.length = 0;
      uploads.length = 0;
      requests.length = 0;
    },
    close: () => closeAll(servers),
  };
}
