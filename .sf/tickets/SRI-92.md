# SRI-92 — Outlook adapter: extract verification links from HTML mail

## Problem
`readVerificationCode` recognises a link-verification mail either from a body that is nothing but the link
(`hasVerificationLink`'s body branch) or from `message.links` (href + anchor text). Gmail via Orca supplies
`links` taken from the HTML body; the Outlook adapter (`src/email/outlook/graph.ts`) asks Graph for the
plain-text rendering only (`Prefer: outlook.body-content-type="text"`) and never sets `links`, so real HTML
verification mail is missed on Outlook.

## Approach
1. **Keep the text read unchanged.** `read()` still fetches `id,subject,from,receivedDateTime,body,internetMessageHeaders`
   with the text Prefer header; `mailMessageFrom` still decides body/complete/authenticatedSender exactly as today
   (code matching keeps trusting Graph's own text rendering only).
2. **Second, body-only request for HTML.** When the text read produced a message, `read()` issues
   `GET /me/messages/{id}?$select=body` without the Prefer header (Graph's default is HTML). Two requests rather
   than converting HTML to text ourselves, so code extraction semantics do not change. If that request fails, the
   error propagates like any read failure (the reader already retries failed refs); it is never swallowed into a
   silently link-less message.
3. **`linksFromHtml(html)` (new, `src/email/outlook/links.ts`)** — pure, in-memory:
   - Only when `contentType === "html"` and `content.length <= MAX_BODY_CHARS`; otherwise no links.
   - Parse with `parse5` (already a dependency, used by `src/capture/snapshot.ts`); walk the tree (including
     `<template>` content is not needed — skip it), collect `<a href>` elements.
   - Keep only absolute `http:`/`https:` hrefs (validated with `URL`; `javascript:`, `mailto:`, relative refs dropped).
     `url` is the href attribute value trimmed (entities already decoded by parse5), not a normalised `URL.href`,
     so the reader's pattern sees what the sender wrote — same as Orca's metadata.
   - `text` = anchor's descendant text, whitespace collapsed and trimmed; omitted when empty.
   - Cap: at most 100 links, text clipped to 500 chars, to bound work on hostile mail.
   - The HTML string is never stored on the message, logged or put in an error message; only `{url, text?}` leave
     the function.
4. `MailMessage.links` set on the Outlook message only when non-empty. Allowlist, receipt-time and
   `authenticatedSender` checks are untouched: they live in the reader and in `mailMessageFrom`, and the HTML
   request contributes nothing but links. The monitor (`src/monitor/sync.ts`) ignores links — no change there.
5. Reader unchanged: its `links` branch (`LINK_PATTERN` on url + whole-match of `"<text> <url>"`) already handles
   both adapters.

## Files
- `src/email/outlook/links.ts` (new) — `linksFromHtml`.
- `src/email/outlook/graph.ts` — second request in `read()`, attach links; export kept minimal.
- `src/email/outlook/index.ts` — export `linksFromHtml` only if tests need it from the barrel (otherwise import directly).
- `test/support/fake-microsoft.ts` — `FakeGraphMessage.html?: string`: served when the Prefer text header is absent
  (fallback stays `body`, so existing tests keep their behaviour); record per-request so tests can assert the HTML
  request has no Prefer header and selects only `body`.
- `test/unit/email/outlook/links.test.ts` (new) — anchors with nested markup/whitespace, entity-decoded hrefs,
  relative/`javascript:`/`mailto:` dropped, no-href anchors, empty text, caps, malformed HTML, non-html content type,
  oversized body.
- `test/unit/email/outlook/graph.test.ts` — read issues both requests; links attached; HTML request failure rejects
  `read`; ref mismatch / unusable text message → no HTML request; HTML content never appears in the returned
  message or errors (assert `JSON.stringify(message)` lacks markup); 401 refresh path still works for the second call.
- `test/unit/email/reader.contract.test.ts` — `SyntheticMail.html?`; fake Orca returns Orca-style `links` extracted
  from that HTML plus a plain-text `body` rendering; fake Graph gets `html`. New case: realistic HTML verification
  email (layout table, styled button `<a href="https://ats.example/verify?token=…">Continue here:</a>`, footer
  links to privacy/unsubscribe, text body that is NOT link-only) → `{kind:'link', sender, subject}` on both
  adapters, no token in the result. Plus the same HTML mail from an unauthenticated sender / non-allowlisted
  sender → `ask-candidate` on both adapters. Note: the contract `linkPattern` must match `"<anchor text> <url>"`;
  the HTML is written so the button text + href matches the existing pattern.

## Acceptance criteria → tests
- Link verification passes the same contract case on Gmail and Outlook → new `describe.each` cases in
  `reader.contract.test.ts`.
- 100% coverage on changed files → `npm run coverage` (per-file thresholds already enforced), plus `npm run check`.

## Risks
- **Extra Graph call per read** (doubles read requests). Acceptable: reads are few per poll; alternative (deriving
  text from HTML ourselves) would change code-matching trust. Noted for advisor review.
- **Race between the two requests** (message edited/moved between them): the HTML request 404 → read rejects and
  the reader retries; no mixing of data across messages since both use the same id.
- **Hostile HTML** (huge, deeply nested): size cap before parsing, link/text caps; parse5 is iterative-safe enough
  for 1 MB; walk iteratively to avoid stack overflow on deep nesting.
- Fake-Orca link extraction in the contract test must mirror Orca's real metadata shape (`{url,text}`), already
  parsed by `orca.ts`.
