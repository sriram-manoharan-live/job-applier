import type { Logger } from "../log/logger.ts";
import { VERSION } from "../version.ts";
import { systemClock, type Clock } from "./clock.ts";
import { NetError } from "./errors.ts";
import { createHostGate } from "./host-gate.ts";

/** Generic on purpose: no personal details. */
export const DEFAULT_USER_AGENT = `job-applier/${VERSION}`;
export const DEFAULT_MAX_REDIRECTS = 5;
export const DEFAULT_TIMEOUT_MS = 30_000;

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
  /** Per attempt; a stalled connection must not hold the host's queue indefinitely. */
  timeoutMs?: number;
  backoff?: Partial<BackoffOptions>;
  logger?: Logger;
}

export interface HttpResult {
  /** The final response. Non-2xx statuses are returned, not thrown. */
  response: Response;
  finalUrl: string;
  /** Every URL visited, in order, starting with the requested one. Sanitize before logging. */
  hops: string[];
}

/** Bodies are resent on 429 retries and 307/308 redirects, so streams are not accepted. */
export type RequestOptions = Omit<RequestInit, "body" | "redirect"> & {
  body?: string | URLSearchParams | Uint8Array<ArrayBuffer>;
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

const parse = (raw: string, base?: URL): URL | undefined => {
  try {
    return new URL(raw, base);
  } catch {
    return undefined;
  }
};

/** Delta-seconds or an HTTP date, as milliseconds from `now`. */
function retryAfterMs(value: string | null, now: number): number {
  if (value === null) return 0;
  const ms = /^\s*\d+\s*$/.test(value)
    ? Number(value) * 1000
    : Date.parse(value) - now;
  return Number.isFinite(ms) && ms > 0 ? ms : 0;
}

const discard = async (response: Response): Promise<void> => {
  // Releases the connection; a failure to cancel changes nothing about the outcome.
  await response.body?.cancel().catch(() => undefined);
};

export function createHttpClient(options: HttpClientOptions = {}): HttpClient {
  const {
    fetch: fetchFn,
    clock = systemClock,
    userAgent = DEFAULT_USER_AGENT,
    minIntervalMs,
    maxRedirects = DEFAULT_MAX_REDIRECTS,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    logger,
  } = options;
  // Printable ASCII only (no CR/LF), and no "@" so an email address cannot slip in.
  if (!/^[\x20-\x3f\x41-\x7e]+$/.test(userAgent) || !userAgent.trim()) {
    throw new Error("Invalid user agent: use a generic product name");
  }
  const backoff = { ...DEFAULT_BACKOFF, ...options.backoff };
  const gate = createHostGate({
    clock,
    ...(minIntervalMs !== undefined && { minIntervalMs }),
  });

  const fetchWithTimeout = async (
    url: URL,
    init: RequestInit,
  ): Promise<Response> => {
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
      return await (fetchFn ?? globalThis.fetch)(url.href, { ...init, signal });
    } finally {
      clearTimeout(timer);
    }
  };

  /** One URL, with 429 backoff. Challenges are never retried. */
  const send = async (
    url: URL,
    init: RequestInit,
    hops: string[],
  ): Promise<Response> => {
    for (let attempt = 0; ; attempt++) {
      const outcome = await gate.run(url.host, async () => {
        // The wait in the queue may outlast the caller's interest.
        init.signal?.throwIfAborted();
        const started = clock.now();
        const response = await fetchWithTimeout(url, init);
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
          limited && (attempt >= backoff.retries || asked > backoff.maxMs);
        if (limited && !challenged) {
          // Deferring the host (not just this request) also holds back queued requests.
          const delay = Math.min(
            backoff.maxMs,
            Math.max(backoff.baseMs * backoff.factor ** attempt, asked),
          );
          gate.defer(url.host, delay);
          if (!exhausted) {
            logger?.warn({
              step: "net.backoff",
              url: url.href,
              durationMs: delay,
              msg: "HTTP 429",
            });
          }
        }
        return { response, blocked: challenged || exhausted, limited };
      });
      const { response, blocked, limited } = outcome;
      if (blocked) {
        await discard(response);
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
      if (!limited) return response;
      await discard(response);
    }
  };

  const request = async (
    input: string | URL,
    init: RequestOptions = {},
  ): Promise<HttpResult> => {
    const first = parse(String(input));
    if (!first || !isHttp(first)) {
      throw new NetError("bad-url", { url: String(input) });
    }
    let url: URL = first;
    const headers = new Headers(init.headers);
    headers.set("user-agent", userAgent);
    let method = (init.method ?? "GET").toUpperCase();
    const { body: initialBody, ...rest } = init;
    let body = initialBody;
    const hops = [url.href];

    for (;;) {
      const response = await send(
        url,
        {
          ...rest,
          method,
          ...(body !== undefined && { body }),
          headers: new Headers(headers),
          redirect: "manual",
        },
        hops,
      );
      if (!REDIRECTS.has(response.status)) {
        return { response, finalUrl: url.href, hops };
      }
      await discard(response);
      const location = response.headers.get("location");
      const next = location ? parse(location, url) : undefined;
      const details = { url: url.href, status: response.status, hops };
      const downgrade = url.protocol === "https:" && next?.protocol === "http:";
      if (!next || !isHttp(next) || downgrade) {
        throw new NetError("bad-redirect", details);
      }
      if (hops.length > maxRedirects) {
        throw new NetError("too-many-redirects", details);
      }
      const { status } = response;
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
    get: (url, init = {}) => {
      // Guards untyped callers: GET with a body makes fetch throw.
      const options: RequestOptions = { ...init, method: "GET" };
      delete options.body;
      return request(url, options);
    },
  };
}

let shared: HttpClient | undefined;

/** The process-wide client: per-host limits only hold if every caller shares one. */
export function defaultHttpClient(): HttpClient {
  shared ??= createHttpClient();
  return shared;
}
