import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { loadConfig, type LlmSettings } from '../config/config.ts';
import type { HomePaths } from '../home/layout.ts';
import { createProvider, type LlmProvider } from '../llm/index.ts';
import { consoleSink, createLogger, type Logger } from '../log/index.ts';
import { fileSource, isDryRun, loadFromSource, roleSource, type ProfileSource } from '../profile/index.ts';
import { ApplicationStore, recoverStale } from '../state/index.ts';
import { STATUSES, Tracker, TRANSITIONS } from '../tracker/index.ts';
import type { RunMode } from '../types.ts';
import { apiRoutes } from './api.ts';
import { CSRF_HEADER, foreignRequest, safeEqual, Sessions, sessionCookie } from './auth.ts';
import { HttpError, readJson, sendBody, sendJson } from './http.ts';
import { JobRunner } from './jobs.ts';
import { match } from './router.ts';
import { runnerHooks } from './runs.ts';
import { readAsset } from './static.ts';

export const LOOPBACK = '127.0.0.1';

/** No script, style, image or connection to anywhere but the portal itself; no framing, no plugins. */
export const CSP = [
  "default-src 'none'", "script-src 'self'", "style-src 'self'", "img-src 'self'", "connect-src 'self'",
  "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ');

const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy': CSP,
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

const METHODS = new Set(['GET', 'POST', 'PUT']);

export interface PortalOptions {
  home: HomePaths;
  /** One profile file, or role profiles with the role the Apply page pre-selects (R55). */
  profileSource: ProfileSource;
  mode: RunMode;
  /** Passed on to each run the portal starts. */
  headless?: boolean;
  runner?: JobRunner;
  /** Request log; one line per request with the method, the route pattern and the status, nothing else (R24). */
  logger?: Logger;
  /** The launch token; random unless a test fixes it. */
  token?: string;
  /** The model that reads a resume; by default the one config.json names. Tests pass a fake. */
  llm?: (settings: LlmSettings) => LlmProvider;
}

export interface Portal {
  /** The address to open, with the one-time launch token. */
  url: string;
  origin: string;
  port: number;
  close(): Promise<void>;
}

/** Starts the portal on a random free loopback port. */
export async function startPortal(options: PortalOptions): Promise<Portal> {
  const { home, mode } = options;
  const given = options.profileSource;
  const source = given.kind === 'file' ? fileSource(given.path) : roleSource(given.home, given.role);
  const logger = options.logger ?? createLogger({ sink: consoleSink() });
  const sessions = new Sessions(options.token);
  const store = new ApplicationStore(home);
  const tracker = new Tracker(home, { applications: store });
  // SRI-126: how many applications fill at once (config.json portal.maxConcurrent); an unreadable config keeps the default.
  const limit = await loadConfig(home.root).then((config) => config.portal.maxConcurrent, () => undefined);
  const runner = options.runner ?? new JobRunner({ ...(limit !== undefined && { limit }) });
  runner.attach(runnerHooks(store, tracker));
  // A run whose process is gone (a crash, a closed terminal) is resumable, never busy: mark it interrupted.
  await recoverStale(store, (state) => tracker.recordOutcome(state, 'portal')).catch(() => undefined);
  const routes = apiRoutes({
    home,
    tracker,
    store,
    source,
    runner,
    tempRoot: home.root,
    provider: async () => (options.llm ?? createProvider)((await loadConfig(home.root)).llm),
    runArgs: options.headless ? ['--headless'] : [],
  });
  let origin = '';

  async function dispatch(request: IncomingMessage, response: ServerResponse, log: { route: string }): Promise<void> {
    const method = request.method!;
    const url = request.url!;
    const mark = url.indexOf('?');
    const pathname = mark < 0 ? url : url.slice(0, mark);
    const search = mark < 0 ? '' : url.slice(mark + 1);
    const mutating = method === 'POST' || method === 'PUT';
    const foreign = foreignRequest(request.headers, origin, mutating);
    if (foreign) throw new HttpError(403, foreign);
    const query = new URLSearchParams(search);
    if (method === 'GET' && pathname === '/' && query.has('token')) {
      const session = sessions.exchange(query.get('token'));
      if (!session) throw new HttpError(401, 'This portal link has expired; restart `apply portal`');
      response.setHeader('Set-Cookie', sessionCookie(sessions.cookieName, session));
      response.setHeader('Location', '/');
      response.statusCode = 303;
      response.end();
      log.route = '/?token';
      return;
    }
    const csrf = sessions.csrfFor(request.headers.cookie);
    if (!csrf) throw new HttpError(401, 'Not signed in; open the address `apply portal` printed');
    if (!METHODS.has(method)) throw new HttpError(405, 'Method not allowed');
    if (mutating) {
      if (!safeEqual(request.headers[CSRF_HEADER], csrf)) throw new HttpError(403, 'Missing or wrong CSRF token');
      if (!/^application\/json(;|$)/i.test(request.headers['content-type'] ?? '')) {
        throw new HttpError(415, 'Requests must be application/json');
      }
    }
    if (method === 'GET' && pathname === '/api/session') {
      log.route = pathname;
      // The lifecycle too: the page lays out its columns and offers only the moves the tracker allows.
      // R56: whether live AI answers are on in config.json, the Apply page's default; an unreadable config means off.
      const liveAnswers = await loadConfig(home.root).then((config) => config.llm.liveAnswers, () => false);
      // SRI-127: a dummy profile is always a dry run; a real one is dry run or real per run, chosen on the Apply page.
      const dummy = await loadFromSource(source).then(isDryRun, () => true);
      sendJson(response, 200, { csrf, mode, dryRun: mode === 'dry-run', dummy, liveAnswers, statuses: STATUSES, transitions: TRANSITIONS });
      return;
    }
    const asset = method === 'GET' ? await readAsset(pathname) : undefined;
    if (asset) {
      log.route = pathname;
      sendBody(response, 200, asset.type, asset.body);
      return;
    }
    const found = match(routes, method, pathname);
    if (!found.route) {
      throw found.methodNotAllowed ? new HttpError(405, 'Method not allowed') : new HttpError(404, 'Not found');
    }
    log.route = found.route.pattern;
    const result = await found.route.handler({ params: found.params, query, body: () => readJson(request) });
    if ('png' in result) sendBody(response, result.status ?? 200, 'image/png', result.png);
    else sendJson(response, result.status ?? 200, result.json);
  }

  const server = createServer((request, response) => {
    for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.setHeader(name, value);
    const log = { route: 'unmatched' };
    dispatch(request, response, log).catch((error: unknown) => {
      if (error instanceof HttpError) {
        sendJson(response, error.status, { error: error.message, ...error.details });
      } else {
        // The detail of an unexpected failure can name local paths: it stays out of the response and the log.
        sendJson(response, 500, { error: 'Internal error' });
      }
    }).finally(() => {
      const method = METHODS.has(request.method!) ? request.method! : 'OTHER';
      logger.info({ step: 'portal', msg: `${method} ${log.route} ${response.statusCode}` });
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ host: LOOPBACK, port: 0 }, resolve);
  });
  const address = server.address() as AddressInfo;
  origin = `http://${LOOPBACK}:${address.port}`;
  return {
    url: `${origin}/?token=${sessions.launchToken!}`,
    origin,
    port: address.port,
    close: async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
      // Every run still going is stopped, and its answers file removed, before the portal is gone.
      await runner.stop();
    },
  };
}
