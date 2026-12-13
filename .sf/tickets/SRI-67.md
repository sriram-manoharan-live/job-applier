# SRI-67 — Mail provider interface: Gmail (Orca) and Outlook (Microsoft Graph)

Scope R21, R22, R40. Depends on SRI-34 (`src/email/`: Orca Gmail reader, verification-code reader)
and SRI-38 (`src/secrets/keychain.ts`: Keychain adapter with injectable entry factory).

## Approach

### Interface (`src/email/provider.ts`)
- `MailQuery = { senders: readonly string[]; subjectTerms?: readonly string[]; since?: number /* epoch ms */; limit?: number }`.
- `MailMessage` is today's `OrcaMessage` (ref, sender, subject, receivedAt, body, complete,
  subjectIsExact, authenticatedSender, links). Keep `OrcaMessage` as an alias.
- `MailProvider = { id: 'gmail' | 'outlook'; search(query, timeoutMs?, signal?): Promise<readonly string[]>;
  read(ref, timeoutMs?, signal?): Promise<readonly MailMessage[]>; createReadScope?; partialMessagesFor?; clearReadState? }`.
  The optional members are the ones the SRI-34 reader already uses; Outlook implements them trivially.
- `MailReadError` replaces `OrcaReadError` (kept as an alias export) so partial reads stay provider-neutral.

### Reader
- `readVerificationCode` takes `options.client: MailProvider` and calls
  `client.search({ senders: [sender], since: triggerMs, limit: 50 })` instead of building a Gmail
  string. Everything else (local re-check of sender, timestamp, authenticated sender, anchored
  wording, polling, deadlines) is untouched. `engine/run.ts` and `submission/session.ts` switch
  their type to `MailProvider`.

### Gmail adapter (`src/email/orca.ts`)
- `createOrcaGmailClient` implements `MailProvider` with `id: 'gmail'`. A pure
  `gmailQuery(query, wallNow)` translates: senders → `from:(a)` / `from:(a OR b)`, subject terms →
  `subject:("…")`, since → `newer_than:Nd` with N = max(1, ceil(days)); limit → `--limit`
  (default 50). For the reader's single-sender, recent-trigger case this yields exactly today's
  `from:(<sender>) newer_than:1d --limit 50`, so behaviour is unchanged. Senders are validated by
  the same SAFE_SENDER regex; subject terms reject quotes/parens (fail closed: throw → reader treats
  as search failure).

### Outlook adapter (`src/email/outlook/`)
- `graph.ts` — `createOutlookMailClient({ tokens, fetch, baseUrl, wallNow })`, `id: 'outlook'`.
  `search` → `GET /me/messages` with `$filter=receivedDateTime ge <since ISO> and (from/emailAddress/address eq 'a' or …)`,
  `$top=limit`, `$orderby=receivedDateTime desc`, `$select=id,subject,from,receivedDateTime`.
  Subject terms → `$search="subject:term"` is not combinable with `$filter` on messages, so they go
  into `$filter` as `contains(subject,'term')` with OData quote escaping. Refs are `outlook:msg:<id>`.
  `read` → `GET /me/messages/{id}?$select=subject,from,receivedDateTime,body,internetMessageHeaders`
  with `Prefer: outlook.body-content-type="text"`; maps to `MailMessage` (complete, subjectIsExact).
  `authenticatedSender` is set only when the receiving server's `Authentication-Results` header
  (the first one, from an `*.outlook.com` / `*.protection.outlook.com` authserv-id) reports
  `dmarc=pass` with `header.from` equal to the sender's domain — the Graph analogue of Orca's
  verified sender, so the reader's authenticated-sender check keeps working. 401 → one forced
  token refresh then retry; other errors/timeouts throw generic messages (no body, no URL query).
  Uses global `fetch` (injectable) with the reader's `AbortSignal`.
- `auth.ts` — MSAL Node `PublicClientApplication` (new dependency `@azure/msal-node`, pinned),
  authority `https://login.microsoftonline.com/<tenant>` (default `common`), scopes
  `['Mail.Read']` only (plus MSAL's implicit `offline_access openid profile`). `connect()` runs
  `acquireTokenByDeviceCode` and passes the device-code message to a callback (CLI prints it to
  stderr). `getAccessToken({ forceRefresh })` uses `acquireTokenSilent` (MSAL refreshes with the
  refresh token when the access token is expired); `interaction_required`/no account →
  `OutlookNotConnectedError`. Token cache persisted through an MSAL `ICachePlugin` backed by the
  Keychain. MSAL's `system.networkClient` is injectable so tests hit a fake token endpoint;
  instance discovery is disabled via `knownAuthorities` + supplied `authorityMetadata` in tests.
  No client secret anywhere. Access tokens registered with `logger.addSecret`.
- Keychain: add `createKeychainStore` (generic `get/set/delete(service)`) to `src/secrets/keychain.ts`
  reusing the same injectable entry factory; the MSAL cache lives at service
  `job-applier:mail:outlook`, account `job-applier`. Fixed error messages, no causes.

### Config (`src/config/`)
- `loadConfig(home)` reads optional `~/.job-applier/config.json` (via `resolveHomeRoot`) with a
  zod schema: `{ mail?: { provider?: 'gmail' | 'outlook'; outlook?: { clientId: uuid; tenant?: string } } }`.
  Missing file → defaults (`provider: 'gmail'`). Invalid file → clear error. Only the `mail`
  section is defined here; unknown keys pass through (other tickets may add sections).
- `createMailProvider(config, deps)` in `src/email/factory.ts` returns the Gmail or Outlook adapter.
  `engine/run.ts` resolves the provider lazily at run time instead of at module load.
- Outlook needs a public-client app registration id (`mail.outlook.clientId`); without it
  `connect` fails with an instruction to set it.

### CLI (`src/cli/commands/mail.ts`)
- `apply mail connect outlook` → device-code sign-in, writes tokens to the Keychain, and sets
  `mail.provider = "outlook"` in config.json (0600, atomic write, other keys preserved).
- `apply mail connect gmail` → sets provider to gmail (Orca's connector handles sign-in).
- `apply mail status` → provider, and for Outlook whether a cached account exists and a token can
  be obtained silently; the account address is redacted via `context.protect`.
- `mail` is added to `COMMANDS`/usage/validation in `main.ts`; it does not need a profile, so
  `main` skips profile loading for it (dry-run mode).

## Files
- `src/email/provider.ts` (new), `src/email/orca.ts`, `src/email/reader.ts`, `src/email/index.ts`,
  `src/email/factory.ts` (new), `src/email/outlook/{auth,graph,headers,index}.ts` (new)
- `src/secrets/keychain.ts`, `src/secrets/index.ts`
- `src/config/{config,index}.ts` (new)
- `src/cli/commands/mail.ts` (new), `src/cli/commands/index.ts`, `src/cli/main.ts`
- `src/engine/run.ts`, `src/submission/session.ts` (type rename, lazy provider)
- `package.json` / lockfile (`@azure/msal-node`)

## Tests
- `test/unit/email/gmail-query.test.ts` — query translation (single/multi sender, subject terms,
  since → newer_than rounding, limit, unsafe input rejected); exact legacy string for the reader case.
- `test/unit/email/outlook/graph.test.ts` — query translation to `$filter`/`$top`/`$select`
  (OData escaping), message mapping, Authentication-Results parsing (pass, fail, misaligned
  domain, spoofed header below the receiver's, missing), 401 → refresh → retry, 5xx/timeout/abort,
  malformed JSON; against a **local fake Graph server** (`node:http` on 127.0.0.1, ephemeral port)
  under `test/support/fake-graph.ts`.
- `test/unit/email/outlook/auth.test.ts` — device-code flow against a fake token endpoint via
  MSAL's injected network client: scopes contain `Mail.Read` and nothing broader
  (no `Mail.Send`, `Mail.ReadWrite`); no client secret; cache written to the fake Keychain;
  expired access token → refresh-token grant; refresh failure → not connected; tokens never in
  logs (real redacting logger + memory sink).
- `test/unit/secrets/keychain.test.ts` — generic store get/set/delete, failures sanitized.
- `test/unit/email/reader.contract.test.ts` — **the code-reader acceptance suite run against both
  adapters** via `describe.each(['gmail','outlook'])`: same synthetic mailbox fixtures (code,
  link-only, wrong sender, before trigger, unauthenticated sender, injected text, timeout →
  ask-candidate) served by the fake Orca executable (existing fixture) or the fake Graph server.
  Existing `reader.test.ts`/`orca.test.ts` keep passing with only the search-argument change.
- `test/unit/config/config.test.ts` — default gmail, outlook, invalid file, write preserves keys,
  file mode.
- `test/unit/cli/mail.test.ts` + `main.test.ts` — connect/status/usage/validation with fakes.
- 100% per-file coverage (`npm run check`), `npm run pii-scan`.

## Risks
- **MSAL network/discovery in tests**: MSAL does authority/instance discovery over the network.
  Mitigate with an injected `networkClient` and `authorityMetadata`/`cloudDiscoveryMetadata`; if
  MSAL internals still block 100% coverage of our wrapper, keep the wrapper thin and fully
  dependency-injected.
- **Graph query limits**: `$filter` on `from/emailAddress/address` combined with
  `receivedDateTime` and `$orderby` can be rejected as "too complex"; the reader re-checks
  everything locally, so on a 400 the adapter falls back to `receivedDateTime` filter only and
  filters senders locally. Covered by a fake-server test.
- **Sender authenticity on Outlook**: Graph has no verified-sender field; trusting the wrong
  `Authentication-Results` header would let a spoofed mail pass. Only the receiver-stamped
  topmost header from Microsoft's own authserv-id is trusted; tests cover forged lower headers.
- **No real app registration**: a client id must be registered by the candidate (public client,
  device-code enabled). No live Microsoft sign-in in CI; manual QA can only exercise it with a
  real registration. No real mail is sent or read in tests.
- **Gmail behaviour drift**: `since` for old triggers now widens `newer_than` beyond `1d`; for the
  reader's normal case (trigger within a day) the query is byte-identical, asserted in tests.
