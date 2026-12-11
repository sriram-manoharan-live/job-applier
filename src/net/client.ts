import { isIP } from "node:net";
import type { Logger } from "../log/logger.ts";
import { VERSION } from "../version.ts";
import { MAX_TIMER_MS, systemClock, type Clock } from "./clock.ts";
import { NetError } from "./errors.ts";
import { createHostGate, HostHeldError } from "./host-gate.ts";
import { publicDispatcher } from "./public-destination.ts";

/** Generic on purpose: no personal details. */
export const DEFAULT_USER_AGENT = `job-applier/${VERSION}`;
export const DEFAULT_MAX_REDIRECTS = 5;
export const DEFAULT_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_BODY_BYTES = 10 * 1024 * 1024;

export interface BackoffOptions {
  /** Retries after the first 429 before giving up. */
  retries: number;
  baseMs: number;
  factor: number;
  maxMs: number;
}

export const DEFAULT_BACKOFF: BackoffOptions = {
  retries: 4,
  baseMs: 2000,
  factor: 2,
  maxMs: 30_000,
};

export interface HttpClientOptions {
  fetch?: typeof fetch;
  clock?: Clock;
  userAgent?: string;
  minIntervalMs?: number;
  maxRedirects?: number;
  /** Per attempt, headers and body: a stalled connection must not hold the host's queue. */
  timeoutMs?: number;
  /** Limit on the decoded body, which is held in memory. */
  maxBodyBytes?: number;
  backoff?: Partial<BackoffOptions>;
  logger?: Logger;
}

export interface HttpResult {
  /** The final response, body already downloaded. Non-2xx statuses are returned, not thrown. */
  response: Response;
  finalUrl: string;
  /** Every URL visited, in order, starting with the requested one. Sanitize before logging. */
  hops: string[];
}

/** Bodies are resent on 429 retries and 307/308 redirects, so streams are not accepted. */
export type RequestOptions = Omit<RequestInit, "body" | "redirect"> & {
  body?: string | URLSearchParams | Uint8Array<ArrayBuffer>;
  /** Return a redirect response to the caller when this policy declines the next URL. */
  followRedirect?: (next: URL) => boolean;
  retry429?: boolean;
  /** Require DNS names and connect only to public addresses on every hop. */
  publicOnly?: boolean;
};

export interface HttpClient {
  request(url: string | URL, init?: RequestOptions): Promise<HttpResult>;
  get(
    url: string | URL,
    init?: Omit<RequestOptions, "body" | "method">,
  ): Promise<HttpResult>;
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
/** Never forwarded to another origin (we follow redirects ourselves, so fetch won't strip them). */
const CREDENTIAL_HEADERS = ["authorization", "cookie", "proxy-authorization"];
const BODY_HEADERS = ["content-type", "content-length", "content-encoding"];
const isHttp = (u: URL): boolean =>
  u.protocol === "http:" || u.protocol === "https:";

/** Delta-seconds or an HTTP date, as milliseconds from `now`. */
function retryAfterMs(value: string | null, now: number): number {
  if (value === null) return 0;
  const ms = /^\s*\d+\s*$/.test(value)
    ? Number(value) * 1000
    : Date.parse(value) - now;
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

/** Field by field, so an explicit `undefined` keeps the default instead of disabling the limit. */
function resolveBackoff(given: Partial<BackoffOptions> = {}): BackoffOptions {
  const backoff = { ...DEFAULT_BACKOFF };
  for (const key of Object.keys(DEFAULT_BACKOFF) as (keyof BackoffOptions)[]) {
    const value = given[key] ?? DEFAULT_BACKOFF[key];
    const valid =
      key === "retries"
        ? Number.isSafeInteger(value) && value >= 0
        : Number.isFinite(value) && value >= 0;
    if (!valid) throw new Error(`Invalid backoff.${key}: ${String(value)}`);
    backoff[key] = value;
  }
  return backoff;
}

const discard = (response: Response): void => {
  // Releases the connection. Not awaited: a cancel that hangs must not hold the host's queue.
  void response.body?.cancel().catch(() => undefined);
};

/** Downloads the body, so the transfer is over before the host's next request may start. */
async function buffered(
  response: Response,
  maxBytes: number,
  tooLarge: () => NetError,
): Promise<Response> {
  if (response.body === null) return response;
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  for (let size = 0; ;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      void reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  const { status, statusText, headers } = response;
  return new Response(Buffer.concat(chunks), { status, statusText, headers });
}

export function createHttpClient(options: HttpClientOptions = {}): HttpClient {
  const {
    fetch: fetchFn,
    clock = systemClock,
    userAgent = DEFAULT_USER_AGENT,
    minIntervalMs,
    maxRedirects = DEFAULT_MAX_REDIRECTS,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
    logger,
  } = options;
  // Printable ASCII only (no CR/LF), and no "@" so an email address cannot slip in.
  if (!/^[\x20-\x3f\x41-\x7e]+$/.test(userAgent) || !userAgent.trim()) {
    throw new Error("Invalid user agent: use a generic product name");
  }
  const limits = { maxRedirects, timeoutMs, maxBodyBytes };
  for (const [name, value] of Object.entries(limits)) {
    const max = name === "timeoutMs" ? MAX_TIMER_MS : Number.MAX_SAFE_INTEGER;
    if (!Number.isSafeInteger(value) || value < 0 || value > max) {
      throw new Error(`Invalid ${name}: ${String(value)}`);
    }
  }
  const backoff = resolveBackoff(options.backoff);
  const gate = createHostGate({ clock, minIntervalMs });

  /** Runs `read` on the response with the timeout still armed. */
  const fetchWithTimeout = async <T>(
    url: URL,
    init: RequestInit,
    read: (response: Response) => Promise<T>,
  ): Promise<T> => {
    const controller = new AbortController();
    // Global setTimeout so fake timers drive it in tests.
    const timer = setTimeout(() => {
      controller.abort(
        new DOMException(`Timed out after ${timeoutMs}ms`, "TimeoutError"),
      );
    }, timeoutMs);
    const signal = init.signal
      ? AbortSignal.any([init.signal, controller.signal])
      : controller.signal;
    try {
      const response = await (fetchFn ?? globalThis.fetch)(url.href, {
        ...init,
        signal,
      });
      return await read(response);
    } finally {
      clearTimeout(timer);
    }
  };

  /**
   * A host told to wait longer than our backoff cap (a long Retry-After) is blocked for the
   * process: later requests fail at once rather than sit in the queue for that long.
   */
  const runGated = async <T>(
    url: URL,
    task: () => Promise<T>,
    signal: AbortSignal | undefined,
    hops: string[],
  ): Promise<T> => {
    try {
      return await gate.run(url.hostname, task, {
        signal,
        maxWaitMs: backoff.maxMs,
      });
    } catch (error) {
      if (!(error instanceof HostHeldError)) throw error;
      logger?.warn({
        step: "net.challenge",
        status: "blocked",
        url: url.href,
        durationMs: error.waitMs,
        msg: "host held back by Retry-After",
      });
      throw new NetError("blocked:challenge", { url: url.href, hops });
    }
  };

  /** One URL, with 429 backoff. Challenges are never retried. */
  const send = async (
    url: URL,
    init: RequestInit,
    hops: string[],
    retry429: boolean,
  ): Promise<Response> => {
    for (let attempt = 0; ; attempt++) {
      const { response, blocked } = await runGated(
        url,
        () => {
          const started = clock.now();
          return fetchWithTimeout(url, init, async (response) => {
            logger?.debug({
              step: "net.fetch",
              status: "done",
              url: url.href,
              durationMs: clock.now() - started,
              msg: `HTTP ${response.status}`,
            });
            const mitigated = response.headers.get("cf-mitigated");
            const challenged = mitigated?.trim().toLowerCase() === "challenge";
            const limited = response.status === 429;
            const asked = limited
              ? retryAfterMs(response.headers.get("retry-after"), clock.now())
              : 0;
            // Retrying sooner than the server asked would only deepen the block.
            const exhausted =
              limited && (!retry429 || attempt >= backoff.retries || asked > backoff.maxMs);
            if (limited && !challenged) {
              // Deferring the host (not just this request) also holds back queued requests.
              // The cap limits our own backoff, never a longer wait the server asked for.
              const delay = Math.max(
                Math.min(
                  backoff.maxMs,
                  backoff.baseMs * backoff.factor ** attempt,
                ),
                asked,
              );
              gate.defer(url.hostname, delay);
              if (!exhausted) {
                logger?.warn({
                  step: "net.backoff",
                  url: url.href,
                  durationMs: delay,
                  msg: "HTTP 429",
                });
              }
            }
            const blocked = challenged || exhausted;
            // Only a response the caller will see is worth downloading.
            if (blocked || limited || REDIRECTS.has(response.status)) {
              discard(response);
              return { response, blocked };
            }
            const complete = await buffered(
              response,
              maxBodyBytes,
              () =>
                new NetError("body-too-large", {
                  url: url.href,
                  status: response.status,
                  hops,
                }),
            );
            return { response: complete, blocked };
          });
        },
        init.signal ?? undefined,
        hops,
      );
      if (blocked) {
        logger?.warn({
          step: "net.challenge",
          status: "blocked",
          url: url.href,
          msg: `HTTP ${response.status}`,
        });
        throw new NetError("blocked:challenge", {
          url: url.href,
          status: response.status,
          hops,
        });
      }
      if (response.status !== 429) return response;
    }
  };

  const request = async (
    input: string | URL,
    init: RequestOptions = {},
  ): Promise<HttpResult> => {
    const first = URL.parse(String(input));
    if (!first || !isHttp(first)) {
      throw new NetError("bad-url", { url: String(input) });
    }
    let url: URL = first;
    const headers = new Headers(init.headers);
    headers.set("user-agent", userAgent);
    let method = (init.method ?? "GET").toUpperCase();
    const { body: initialBody, followRedirect, retry429 = true, publicOnly, ...rest } = init;
    const transport = publicOnly ? { dispatcher: publicDispatcher } : {};
    let body = initialBody;
    const hops = [url.href];

    for (;;) {
      // IP literals bypass the dispatcher's DNS lookup.
      if (publicOnly && isIP(url.hostname.replace(/^\[|\]$/g, ""))) {
        throw new NetError("bad-url", { url: url.href, hops });
      }
      const response = await send(
        url,
        {
          ...rest,
          ...transport,
          method,
          body,
          headers: new Headers(headers),
          redirect: "manual",
        },
        hops,
        retry429,
      );
      const { status } = response;
      if (!REDIRECTS.has(status)) {
        return { response, finalUrl: url.href, hops };
      }
      const location = response.headers.get("location");
      const next = location ? URL.parse(location, url.href) : null;
      const details = { url: url.href, status, hops };
      const downgrade = url.protocol === "https:" && next?.protocol === "http:";
      if (!next || !isHttp(next) || downgrade) {
        throw new NetError("bad-redirect", details);
      }
      if (followRedirect && !followRedirect(next)) {
        return { response, finalUrl: url.href, hops };
      }
      if (hops.length > maxRedirects) {
        throw new NetError("too-many-redirects", details);
      }
      const toGet =
        (status === 303 && method !== "HEAD") ||
        ((status === 301 || status === 302) && method === "POST");
      if (toGet) {
        method = "GET";
        body = undefined;
        for (const name of BODY_HEADERS) headers.delete(name);
      }
      if (next.origin !== url.origin) {
        for (const name of CREDENTIAL_HEADERS) headers.delete(name);
      }
      url = next;
      hops.push(url.href);
    }
  };

  return {
    request,
    // Dropping the body guards untyped callers: GET with a body makes fetch throw.
    get: (url, init) =>
      request(url, { ...init, method: "GET", body: undefined }),
  };
}

let shared: HttpClient | undefined;

/** The process-wide client: per-host limits only hold if every caller shares one. */
export function defaultHttpClient(): HttpClient {
  shared ??= createHttpClient();
  return shared;
}
