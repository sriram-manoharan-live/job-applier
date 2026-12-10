import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLogger, memorySink } from "../../../src/log/index.ts";
import {
  createHttpClient,
  DEFAULT_USER_AGENT,
  defaultHttpClient,
  NetError,
  type HttpClientOptions,
  type RequestOptions,
} from "../../../src/net/index.ts";
import { VERSION } from "../../../src/version.ts";

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

interface Call {
  url: string;
  at: number;
  method: string | undefined;
  headers: Headers;
  body: unknown;
  redirect: string | undefined;
}

type Reply = [status: number, headers?: Record<string, string>];

/** A fetch that serves scripted replies per URL; the last one repeats. */
function fakeFetch(script: Record<string, Reply[]>) {
  const calls: Call[] = [];
  const fetch = (async (input: string, init: RequestInit = {}) => {
    calls.push({
      url: input,
      at: Date.now(),
      method: init.method,
      headers: new Headers(init.headers),
      body: init.body,
      redirect: init.redirect,
    });
    const replies = script[input];
    if (!replies) throw new Error(`unscripted ${input}`);
    const [status, headers = {}] =
      replies.length > 1 ? replies.shift()! : replies[0]!;
    return new Response("body", { status, headers });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

function setup(
  script: Record<string, Reply[]>,
  options: HttpClientOptions = {},
) {
  const fake = fakeFetch(script);
  const client = createHttpClient({ fetch: fake.fetch, ...options });
  return { ...fake, client };
}

/** Marks a rejection as handled so it can be asserted after the clock moves. */
function quiet<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => undefined);
  return promise;
}

/** Advances fake time until the promise settles, then returns its outcome. */
async function settle<T>(promise: Promise<T>): Promise<T> {
  void quiet(promise);
  await vi.advanceTimersByTimeAsync(600_000);
  return promise;
}

const A = "https://a.example/";
const B = "https://b.example/";
const to = (location: string, status = 302): Reply => [status, { location }];

describe("rate limiting", () => {
  it("spaces same-host requests by 2 s without delaying other hosts", async () => {
    const { client, calls } = setup({ [A]: [[200]], [B]: [[200]] });
    await settle(Promise.all([client.get(A), client.get(A), client.get(B)]));
    expect(calls.map((c) => [c.url, c.at])).toEqual([
      [A, 0],
      [B, 0],
      [A, 2000],
    ]);
  });

  it("honours a custom interval", async () => {
    const { client, calls } = setup({ [A]: [[200]] }, { minIntervalMs: 5000 });
    await settle(Promise.all([client.get(A), client.get(A)]));
    expect(calls.map((c) => c.at)).toEqual([0, 5000]);
  });
});

describe("429 backoff", () => {
  it("backs off exponentially and succeeds when the server recovers", async () => {
    const { client, calls } = setup({ [A]: [[429], [429], [429], [200]] });
    const { response } = await settle(client.get(A));
    expect(response.status).toBe(200);
    expect(calls.map((c) => c.at)).toEqual([0, 2000, 6000, 14_000]);
  });

  it("yields blocked:challenge once retries are exhausted", async () => {
    const { client, calls } = setup({ [A]: [[429]] });
    await expect(settle(client.get(A))).rejects.toMatchObject({
      code: "blocked:challenge",
      reason: "challenge",
      status: 429,
    });
    expect(calls).toHaveLength(5);
  });

  it("caps the delay", async () => {
    const { client, calls } = setup(
      { [A]: [[429]] },
      { backoff: { retries: 3, baseMs: 10_000, maxMs: 15_000 } },
    );
    await expect(settle(client.get(A))).rejects.toBeInstanceOf(NetError);
    expect(calls.map((c) => c.at)).toEqual([0, 10_000, 25_000, 40_000]);
  });

  it.each([
    ["seconds", "7", 7000],
    ["an HTTP date", new Date(9000).toUTCString(), 9000],
    ["shorter than the backoff", "1", 2000],
    ["in the past", new Date(-9000).toUTCString(), 2000],
    ["garbage", "soon", 2000],
  ])("respects Retry-After given as %s", async (_, value, at) => {
    const { client, calls } = setup({
      [A]: [[429, { "retry-after": value }], [200]],
    });
    await settle(client.get(A));
    expect(calls[1]?.at).toBe(at);
  });

  it("holds back queued requests to the throttled host", async () => {
    const other = `${A}other`;
    const { client, calls } = setup({
      [A]: [[429, { "retry-after": "20" }], [200]],
      [other]: [[200]],
    });
    await settle(Promise.all([client.get(A), client.get(other)]));
    expect(calls.map((c) => [c.url, c.at])).toEqual([
      [A, 0],
      [other, 20_000],
      [A, 22_000],
    ]);
  });

  it("gives up at once when Retry-After exceeds the cap, blocking the host for that long", async () => {
    const sink = memorySink();
    const logger = createLogger({ sink, level: "debug" });
    const { client, calls } = setup(
      {
        [A]: [[429, { "retry-after": "3600" }], [200]],
        [`${A}x`]: [[200]],
        [B]: [[200]],
      },
      { logger },
    );
    await expect(client.get(A)).rejects.toMatchObject({
      code: "blocked:challenge",
      status: 429,
    });
    // Later requests to the host fail fast instead of queueing for an hour.
    await vi.advanceTimersByTimeAsync(60_000);
    await expect(client.get(`${A}x`)).rejects.toMatchObject({
      code: "blocked:challenge",
      reason: "challenge",
      url: `${A}x`,
    });
    // Other hosts are unaffected, and the host recovers once the server's window passes.
    await client.get(B);
    await vi.advanceTimersByTimeAsync(3_540_000);
    await expect(client.get(A)).resolves.toMatchObject({ finalUrl: A });
    expect(calls.map((c) => [c.url, c.at])).toEqual([
      [A, 0],
      [B, 60_000],
      [A, 3_600_000],
    ]);
    expect(sink.lines.join("")).toContain("host held back by Retry-After");
  });

  it.each([
    ["retries", { retries: undefined }],
    ["baseMs", { baseMs: undefined }],
  ])("keeps the default when backoff.%s is undefined", async (_, backoff) => {
    const { client, calls } = setup({ [A]: [[429]] }, { backoff });
    await expect(settle(client.get(A))).rejects.toMatchObject({
      code: "blocked:challenge",
    });
    expect(calls.map((c) => c.at)).toEqual([0, 2000, 6000, 14_000, 30_000]);
  });

  it.each([
    { retries: -1 },
    { retries: 1.5 },
    { retries: Infinity },
    { baseMs: NaN },
    { factor: -2 },
    { maxMs: Infinity },
  ])("rejects an invalid backoff %o", (backoff) => {
    expect(() => createHttpClient({ backoff })).toThrow(/Invalid backoff/);
  });

  it("backs off after exhaustion too", async () => {
    const { client, calls } = setup(
      { [A]: [[429], [200]] },
      { backoff: { retries: 0, baseMs: 5000 } },
    );
    const first = quiet(client.get(A));
    const second = client.get(A);
    await vi.advanceTimersByTimeAsync(4999);
    await expect(first).rejects.toBeInstanceOf(NetError);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await second;
    expect(calls.map((c) => c.at)).toEqual([0, 5000]);
  });
});

describe("challenges", () => {
  it.each([403, 200, 429, 503])(
    "cf-mitigated: challenge on %i blocks with no retry",
    async (status) => {
      const { client, calls } = setup({
        [A]: [[status, { "cf-mitigated": "Challenge" }]],
      });
      await expect(settle(client.get(A))).rejects.toMatchObject({
        code: "blocked:challenge",
        status,
      });
      expect(calls).toHaveLength(1);
    },
  );

  it("still blocks if the body cannot be cancelled", async () => {
    const body = new ReadableStream({
      cancel: () => Promise.reject(new Error("no")),
    });
    const client = createHttpClient({
      fetch: async () =>
        new Response(body, { headers: { "cf-mitigated": "challenge" } }),
    });
    await expect(settle(client.get(A))).rejects.toMatchObject({
      code: "blocked:challenge",
    });
  });

  it("blocks a challenge reached through a redirect, reporting the chain", async () => {
    const { client } = setup({
      [A]: [to(`${B}?s=1`)],
      [`${B}?s=1`]: [[403, { "cf-mitigated": "challenge" }]],
    });
    await expect(settle(client.get(A))).rejects.toMatchObject({
      hops: [A, B],
    });
  });
});

describe("redirects", () => {
  const C = "https://a.example/c?x=1";

  it("follows a chain and returns the final URL and hops", async () => {
    const { client, calls } = setup({
      [A]: [to("/b", 301)],
      [`${A}b`]: [to(C, 308)],
      [C]: [[200]],
    });
    const result = await settle(client.get(A));
    expect(result.finalUrl).toBe(C);
    expect(result.hops).toEqual([A, `${A}b`, C]);
    expect(calls.map((c) => c.at)).toEqual([0, 2000, 4000]);
    expect(calls.every((c) => c.redirect === "manual")).toBe(true);
  });

  const chain = (length: number): Record<string, Reply[]> => {
    const script: Record<string, Reply[]> = {};
    for (let i = 0; i < length; i++) script[`${A}${i}`] = [to(`/${i + 1}`)];
    script[`${A}${length}`] = [[200]];
    return script;
  };

  it("follows exactly the hop limit", async () => {
    const { client } = setup(chain(5));
    await expect(settle(client.get(`${A}0`))).resolves.toMatchObject({
      finalUrl: `${A}5`,
    });
  });

  it("errors one past the limit", async () => {
    const { client, calls } = setup(chain(6));
    await expect(settle(client.get(`${A}0`))).rejects.toMatchObject({
      code: "too-many-redirects",
    });
    expect(calls).toHaveLength(6);
  });

  it("honours a custom limit", async () => {
    const { client } = setup(chain(1), { maxRedirects: 0 });
    await expect(settle(client.get(`${A}0`))).rejects.toMatchObject({
      code: "too-many-redirects",
    });
  });

  it.each([
    ["missing", [302] as Reply],
    ["non-http", to("ftp://a.example/x")],
    ["unparseable", to("http://[")],
  ])("rejects a %s Location", async (_, reply) => {
    const { client } = setup({ [A]: [reply] });
    await expect(settle(client.get(A))).rejects.toMatchObject({
      code: "bad-redirect",
    });
  });

  it.each(["ftp://a.example/", "not a url"])(
    "rejects the request URL %s without fetching",
    async (url) => {
      const { client, calls } = setup({});
      await expect(client.get(url)).rejects.toMatchObject({ code: "bad-url" });
      expect(calls).toHaveLength(0);
    },
  );

  it.each([
    [301, "POST", "GET"],
    [302, "post", "GET"],
    [303, "PUT", "GET"],
    [303, "HEAD", "HEAD"],
    [302, "PUT", "PUT"],
    [307, "POST", "POST"],
    [308, "POST", "POST"],
  ])("%i after %s continues with %s", async (status, method, expected) => {
    const { client, calls } = setup({
      [A]: [to("/n", status)],
      [`${A}n`]: [[200]],
    });
    const body = method === "HEAD" ? undefined : "payload";
    const init: RequestOptions = {
      method,
      headers: { "content-type": "text/plain" },
      ...(body && { body }),
    };
    await settle(client.request(new URL(A), init));
    expect(calls[1]?.method).toBe(expected);
    const kept = expected !== "GET";
    expect(calls[1]?.body).toBe(kept ? body : undefined);
    expect(calls[1]?.headers.has("content-type")).toBe(kept);
    expect(init.body).toBe(body);
  });

  it("drops credentials across origins only", async () => {
    const { client, calls } = setup({
      [A]: [to("/n")],
      [`${A}n`]: [to(B)],
      [B]: [[200]],
    });
    await settle(
      client.get(A, {
        headers: { authorization: "Bearer t", cookie: "s=1", accept: "x" },
      }),
    );
    expect(calls[1]?.headers.get("authorization")).toBe("Bearer t");
    expect(calls[2]?.headers.has("authorization")).toBe(false);
    expect(calls[2]?.headers.has("cookie")).toBe(false);
    expect(calls[2]?.headers.get("accept")).toBe("x");
  });

  it("refuses an https to http redirect", async () => {
    const { client } = setup({ [A]: [to("http://a.example/n")] });
    await expect(settle(client.get(A))).rejects.toMatchObject({
      code: "bad-redirect",
    });
  });

  it("allows http to https", async () => {
    const plain = "http://a.example/";
    const { client } = setup({ [plain]: [to(A)], [A]: [[200]] });
    await expect(settle(client.get(plain))).resolves.toMatchObject({
      finalUrl: A,
    });
  });
});

describe("request", () => {
  it("defaults to GET", async () => {
    const { client, calls } = setup({ [A]: [[200]] });
    await settle(client.request(A));
    expect(calls[0]?.method).toBe("GET");
  });

  it("get drops a body from untyped callers", async () => {
    const { client, calls } = setup({ [A]: [[200]] });
    await settle(client.get(A, { body: "x" } as RequestOptions));
    expect(calls[0]).toMatchObject({ method: "GET", body: undefined });
  });
});

describe("user agent", () => {
  it("is generic by default and overrides any caller header", async () => {
    const { client, calls } = setup({ [A]: [[200]] });
    await settle(client.get(A, { headers: { "User-Agent": "someone" } }));
    expect(DEFAULT_USER_AGENT).toBe(`job-applier/${VERSION}`);
    expect(calls[0]?.headers.get("user-agent")).toBe(DEFAULT_USER_AGENT);
  });

  it("is configurable", async () => {
    const { client, calls } = setup({ [A]: [[200]] }, { userAgent: "bot/1" });
    await settle(client.get(A));
    expect(calls[0]?.headers.get("user-agent")).toBe("bot/1");
  });

  it.each(["", "   ", "x (me@example.com)", "a\r\nb: c", "naïve"])(
    "rejects %j",
    (userAgent) => {
      expect(() => createHttpClient({ userAgent })).toThrow(
        "Invalid user agent",
      );
    },
  );
});

describe("logging", () => {
  it("never writes query strings", async () => {
    const sink = memorySink();
    const logger = createLogger({ sink, level: "debug" });
    const first = `${A}?email=z@example.com`;
    const next = `${B}p?token=secret`;
    const { client } = setup(
      {
        [first]: [[429], to(next)],
        [next]: [[403, { "cf-mitigated": "challenge" }]],
      },
      { logger },
    );
    const err = await settle(client.get(first)).catch((e: unknown) => e);
    const out = sink.lines.join("");
    expect(out).toContain("net.fetch");
    expect(out).toContain("net.backoff");
    expect(out).toContain("net.challenge");
    expect(out).not.toMatch(/email|token|secret/);
    expect(String(err)).not.toContain("token");
  });
});

describe("defaults", () => {
  it("uses the global fetch and one shared client", async () => {
    const fake = fakeFetch({ [A]: [[404]] });
    vi.stubGlobal("fetch", fake.fetch);
    expect(defaultHttpClient()).toBe(defaultHttpClient());
    const { response } = await settle(defaultHttpClient().get(A));
    expect(response.status).toBe(404);
    expect(fake.calls).toHaveLength(1);
  });
});

/** A fetch that only settles when its signal aborts. */
function hangingFetch() {
  const calls: string[] = [];
  const fetch = ((input: string, init: RequestInit = {}) => {
    calls.push(input);
    return new Promise<Response>((_, reject) => {
      init.signal?.addEventListener("abort", () => {
        reject(init.signal?.reason as Error);
      });
    });
  }) as typeof globalThis.fetch;
  return { fetch, calls };
}

describe("timeouts and aborts", () => {
  it("times out a stalled request and frees the host's queue", async () => {
    const hang = hangingFetch();
    const client = createHttpClient({ fetch: hang.fetch, timeoutMs: 1000 });
    const first = quiet(client.get(A));
    const second = quiet(client.get(`${A}x`));
    await vi.advanceTimersByTimeAsync(1000);
    await expect(first).rejects.toMatchObject({ name: "TimeoutError" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(hang.calls).toEqual([A, `${A}x`]);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(second).rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("passes the caller's abort through to fetch", async () => {
    const hang = hangingFetch();
    const client = createHttpClient({ fetch: hang.fetch });
    const controller = new AbortController();
    const pending = quiet(client.get(A, { signal: controller.signal }));
    await vi.advanceTimersByTimeAsync(0);
    controller.abort(new Error("stop"));
    await expect(pending).rejects.toThrow("stop");
  });

  it("rejects at once when aborted during a backoff wait, without fetching", async () => {
    const { client, calls } = setup({ [A]: [[429, { "retry-after": "30" }]] });
    const controller = new AbortController();
    const pending = quiet(client.get(A, { signal: controller.signal }));
    await vi.advanceTimersByTimeAsync(1000);
    controller.abort(new Error("enough"));
    await vi.advanceTimersByTimeAsync(0);
    await expect(pending).rejects.toThrow("enough");
    expect(Date.now()).toBe(1000);
    expect(calls).toHaveLength(1);
  });

  /** Like undici: headers arrive, then the body stalls until released or aborted. */
  function stallingBody(status = 200) {
    const calls: string[] = [];
    let finish = (): void => {};
    const fetch = (async (input: string, init: RequestInit = {}) => {
      calls.push(input);
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          finish = () => controller.close();
          init.signal!.addEventListener("abort", () => {
            controller.error(init.signal!.reason);
          });
        },
      });
      return new Response(body, { status });
    }) as typeof globalThis.fetch;
    return { fetch, calls, finish: () => finish() };
  }

  it("times out a stalled body", async () => {
    const stall = stallingBody();
    const client = createHttpClient({ fetch: stall.fetch, timeoutMs: 1000 });
    const pending = quiet(client.get(A));
    await vi.advanceTimersByTimeAsync(1000);
    await expect(pending).rejects.toMatchObject({ name: "TimeoutError" });
  });

  it("holds the host until the body has arrived", async () => {
    const stall = stallingBody();
    const client = createHttpClient({ fetch: stall.fetch });
    const first = client.get(A);
    const second = client.get(`${A}x`);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(stall.calls).toEqual([A]);
    stall.finish();
    await first;
    await vi.advanceTimersByTimeAsync(0);
    expect(stall.calls).toEqual([A, `${A}x`]);
    stall.finish();
    await second;
  });

  it("returns the downloaded body, and bodiless responses as they are", async () => {
    const { client } = setup({ [A]: [[200]] });
    const { response } = await client.get(A);
    await expect(response.text()).resolves.toBe("body");
    const empty = new Response(null, { status: 204 });
    const bare = createHttpClient({ fetch: async () => empty });
    await expect(bare.get(B)).resolves.toMatchObject({ response: empty });
  });

  it("refuses a body over the limit and frees the host", async () => {
    const { client } = setup({ [A]: [[200]] }, { maxBodyBytes: 3 });
    await expect(settle(client.get(A))).rejects.toMatchObject({
      code: "body-too-large",
      status: 200,
    });
    await expect(settle(client.get(A))).rejects.toBeInstanceOf(NetError);
    const exact = setup({ [B]: [[200]] }, { maxBodyBytes: 4 });
    const { response } = await exact.client.get(B);
    await expect(response.text()).resolves.toBe("body");
  });

  it("still reports the limit if cancelling the oversized body fails", async () => {
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => controller.enqueue(new Uint8Array(8)),
      cancel: () => Promise.reject(new Error("nope")),
    });
    const client = createHttpClient({
      fetch: async () => new Response(body),
      maxBodyBytes: 4,
    });
    await expect(client.get(A)).rejects.toMatchObject({
      code: "body-too-large",
    });
  });

  it("does not wait for a body cancel that never settles", async () => {
    const body = new ReadableStream({
      cancel: () => new Promise<void>(() => undefined),
    });
    const client = createHttpClient({
      fetch: async () =>
        new Response(body, { headers: { "cf-mitigated": "challenge" } }),
    });
    await expect(client.get(A)).rejects.toMatchObject({
      code: "blocked:challenge",
    });
  });

  it("queues one hostname together, whatever the port", async () => {
    const other = "https://a.example:8443/";
    const { client, calls } = setup({
      [A]: [to(other)],
      [other]: [[200]],
    });
    await settle(client.get(A));
    expect(calls.map((c) => c.at)).toEqual([0, 2000]);
  });

  it.each([
    { maxRedirects: NaN },
    { maxRedirects: Infinity },
    { timeoutMs: -1 },
    { timeoutMs: 2_147_483_648 },
    { maxBodyBytes: 1.5 },
  ])("rejects an invalid limit %o", (options) => {
    expect(() => createHttpClient(options)).toThrow(/Invalid/);
  });

  it("does not fetch once aborted while queued", async () => {
    const { client, calls } = setup({
      [A]: [[200]],
      [`${A}next`]: [[200]],
    });
    const controller = new AbortController();
    await client.get(A);
    const queued = quiet(client.get(A, { signal: controller.signal }));
    const after = client.get(`${A}next`);
    controller.abort(new Error("gone"));
    await vi.advanceTimersByTimeAsync(2000);
    await expect(queued).rejects.toThrow("gone");
    await after;
    // The dropped request used up no start: the next one goes at 2s, not 4s.
    expect(calls.map((c) => c.at)).toEqual([0, 2000]);
  });
});
