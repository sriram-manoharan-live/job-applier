# SRI-37 — Polite HTTP client: redirects, per-host rate limit, 429 backoff, challenge detection

Depends on SRI-30 (merged: `src/log/` with `createLogger`, `sanitizeUrl`, `memorySink`). Scope
R19 (politeness), the HTTP part of R18 (challenge → `blocked:challenge`, never retried), Q4.
Consumers: SRI-41 (metadata clients) and SRI-42 (resolver). No new dependencies; uses Node's
global `fetch` (undici) through an injectable function.

## Approach

New module `src/net/` (double-quote style, erasable TS only, like `src/log/`).

### `src/net/errors.ts`
- `class NetError extends Error` with a readonly discriminant `code`:
  - `'blocked:challenge'` — `cf-mitigated: challenge`, or 429 after backoff is exhausted.
    Carries `reason: BlockedReason = 'challenge'` (from `src/types.ts`) so callers map it
    straight to `StepResult { kind: 'blocked', reason: 'challenge' }` / exit 20.
  - `'too-many-redirects'` — hop limit exceeded.
  - `'bad-redirect'` — 3xx without a usable `Location`, or a non-http(s) target.
- Fields: `code`, `url` (sanitized), `status?`, `hops` (sanitized chain). Messages never contain
  query strings. No class fields with parameter properties (erasable syntax): assign in ctor.
- `isBlockedChallenge(err): err is NetError` helper.

### `src/net/host-gate.ts` — per-host serialization + spacing
- `createHostGate({ minIntervalMs = 2000, clock })` → `run<T>(host, task: () => Promise<T>)`.
- Per host keeps a promise tail (chain) plus `lastStart` timestamp. A task waits for the previous
  task on that host to settle, then sleeps until `lastStart + minIntervalMs`, records `lastStart`,
  runs. Different hosts have independent chains, so they never delay each other.
- Key is `URL.host` lowercased (host + port). Failures in one task do not break the chain
  (`.then(run, run)` style; the tail swallows rejection, the caller still sees it).
- Every retry and every redirect hop goes through the gate, so each request to a host is spaced.

### `src/net/clock.ts`
- `interface Clock { now(): number; sleep(ms: number): Promise<void> }`,
  `systemClock` using `Date.now` and `setTimeout` (from `node:timers/promises`).
  Tests use Vitest fake timers with `systemClock`, plus a hand-rolled fake clock where simpler.

### `src/net/client.ts` — `createHttpClient(options)`
Options (all optional, with defaults):
- `fetch?: typeof fetch` (default `globalThis.fetch`), `clock?: Clock`,
- `userAgent?: string` (default `DEFAULT_USER_AGENT = "job-applier/<version>"` from
  `src/version.ts` — generic, no personal details; validated: non-empty, no `@`, no CR/LF),
- `minIntervalMs = 2000`, `maxRedirects = 5`,
- `backoff = { retries: 4, baseMs: 2000, factor: 2, maxMs: 30000 }`,
- `logger?: Logger` (from `src/log/`), default no-op.

`client.request(url, init?)` → `Promise<HttpResult>` where
`HttpResult = { response: Response; finalUrl: string; hops: string[] }` (`hops` = every URL
visited, raw, in order; logs use `sanitizeUrl`). `get(url)` convenience.

Loop per hop:
1. Gate the request through `hostGate.run(host, …)`; call `fetch(url, { ...init,
   redirect: "manual", headers: { ...init.headers, "user-agent": userAgent } })`.
2. `cf-mitigated` header equals `challenge` (case-insensitive, any status) → drain body,
   throw `blocked:challenge` immediately. No retry.
3. Status 429 → attempt < retries: delay = `min(maxMs, baseMs * factor^attempt)`; if
   `Retry-After` (seconds or HTTP date) is present and larger, use it, still capped at `maxMs`.
   Sleep, retry the same URL (through the gate). After the last retry → `blocked:challenge`.
4. 301/302/303/307/308 with `Location` → resolve relative to current URL; reject non-http(s);
   if `hops.length > maxRedirects` → `too-many-redirects`. 303 (and 301/302 for POST) switch to
   GET without body; 307/308 keep method/body. Drain the redirect body. Continue.
5. Anything else → return `{ response, finalUrl, hops }` (non-2xx is returned, not thrown;
   the metadata client decides).
- Log each hop at debug: `{ step: "net.fetch", status?, url: sanitized, durationMs }`; backoff
  at warn, challenge at warn with status `blocked`. URLs pass through the logger's
  `sanitizeUrl`, so query strings never reach logs.

### `src/net/index.ts` — barrel.

## Tests (`test/unit/net/`)

Injected fake `fetch` returning `new Response(...)` scripted per URL; `vi.useFakeTimers()` with
`vi.advanceTimersByTimeAsync`.

- `host-gate.test.ts`
  - AC1: two `run`s on the same host → second starts ≥ 2000 ms after the first (record
    `Date.now()` at task start); different hosts start at t=0 both.
  - Serialization: second task does not start while first is pending; a rejected task does not
    block the next; spacing counts from start of previous, so a slow task followed by an
    immediate one is not delayed further.
- `client.test.ts`
  - AC1 end-to-end through `client.get` (same host spaced, other host not delayed).
  - AC2: 429, 429, 200 → succeeds; sleeps 2000 then 4000 (asserted via fake time); cap
    respected with large attempts; `Retry-After` seconds and date forms; exhausted → rejects with
    `NetError` code `blocked:challenge`, fetch call count = retries + 1.
  - AC3: `cf-mitigated: challenge` (on 403 and on 200, mixed case) → `blocked:challenge`, fetch
    called exactly once.
  - AC4: chain a→b→c returns `finalUrl` c and `hops`; relative `Location`; exactly
    `maxRedirects` hops OK, one more → `too-many-redirects`; missing `Location` and `ftp:` target
    → `bad-redirect`; 303 switches POST to GET; 307 keeps method; cross-host redirect gated per
    host.
  - User agent: default header is `job-applier/<version>`, custom one is sent; invalid UA
    (empty, contains `@`, newline) throws at construction.
  - Logging: with `memorySink`, a URL with `?email=…` produces log lines with no query string;
    error messages/`hops` in errors are sanitized.
  - Default `fetch` is `globalThis.fetch` (spy via `vi.stubGlobal`), default clock is system.
- `errors.test.ts` — `isBlockedChallenge` positive/negative, fields set.
- 100% per-file coverage via `npm run check` (AC5).

## Risks / notes

- **Fake timers + promises**: use `advanceTimersByTimeAsync` so the promise chain in the gate
  flushes; avoid real sleeps so the suite stays fast.
- **`redirect: "manual"` in undici** returns real 3xx responses with `Location` in Node (not
  opaque-redirect like browsers), which is what we need. Unit tests never hit the network.
- **Spacing semantics**: measured start-to-start per host (R19: "at least 2 s between
  requests"). Retries and redirect hops also count as requests.
- **Global gate per client instance**: callers must share one client per process for the limit
  to hold; the barrel exports a lazily created `defaultHttpClient()` singleton for that.
- **Body draining** on redirects/429 (`response.body?.cancel()`) avoids leaking sockets.
- Out of scope: browser-side challenge/CAPTCHA detection (separate `detect/`/`browser/` ticket),
  the metadata clients themselves (SRI-41), resolver rules (SRI-42).
