# SRI-70 — Application email monitor: match ATS and recruiter mail to applications (R41)

Builds on SRI-67 (`MailProvider` in `src/email/provider.ts`, Gmail/Outlook adapters, `configuredMailProvider`,
`config.json` with a loose schema) and SRI-68 (`Tracker` over `tracker.json`, `TRANSITIONS`, `canTransition`,
event `source: 'mail'`, `ref` = message id). Scope R36, R41.

## Decisions (made without asking)

- **No portal exists yet** (R37/SRI-71 portal-server and portal-board are not merged, and do not depend on this
  ticket). The "unmatched inbox" and "suggested" lists are built as a store module with a small API
  (`list / assign / confirm / dismiss`) that the portal can call, and exposed now through the CLI:
  `apply mail inbox`, `apply mail assign <ref> <appId> [<status>]`, `apply mail confirm <ref>`,
  `apply mail dismiss <ref>`. The portal toggle for the watcher and the portal inbox view become a follow-up
  ticket (opened in implement, linked to the portal-board ticket).
- **Sender domains**: `MailQuery` gains optional `senderDomains: readonly string[]` (validated by a
  `SAFE_DOMAIN` regex, fail closed). `senders` may then be empty as long as one of the two is non-empty.
  Gmail: `from:(@greenhouse-mail.io OR @acme.com …)`. Outlook: Graph cannot `endswith` on
  `from/emailAddress/address` reliably, so a domain query uses the existing receipt-time-only path with local
  sender filtering (suffix match on `@domain` or `.domain`) and the existing 5-page bound. Existing exact-sender
  behaviour and the reader's byte-identical Gmail query are unchanged.
- **Config** (`config.json`, `monitor` section, all optional): `atsSenderDomains` (default:
  greenhouse-mail.io, greenhouse.io, ashbyhq.com, myworkday.com, workday.com, jobvite.com, lever.co,
  hire.lever.co, smartrecruiters.com, icims.com, workablemail.com), `intervalMinutes` (default 10, min 1),
  `companyDomains` (`{ [appIdOrCompany]: domain[] }`, optional, for recruiter mail from the company's own domain).
  Company domains are otherwise derived from the tracked `jobUrl` host only when it is not an ATS host
  (e.g. `careers.acme.com` → `acme.com`); ATS-hosted jobs rely on ATS sender domains plus company-name matching.
- **Window**: `since` = `createdAt` of the oldest tracked application in an open post-submit status
  (`submitted, confirmed, assessment, interview, offer, applied-elsewhere`), minus 1 day slack; nothing open → no
  query at all. Applications in pre-submit statuses are not candidates for mail matching.
- **Dedup**: `mail-monitor.json` (0600, atomic, under `withFileLock`) holds processed message refs (bounded, newest
  2000, keyed by provider id + ref), the inbox items, and `lastSyncAt`. An already-processed ref is never
  re-applied. Inbox items store only: ref, provider, receivedAt, sender **domain** (not address), subject clipped
  to 200 chars with control/bidi characters stripped, proposed class, matched rule id, candidate appIds and the
  reason (`unmatched | ambiguous-match | ambiguous-class`). Never the body, never links.
  Subject is stored because the candidate needs it to assign; it is job data the employer wrote, and the tracker
  event itself keeps only ref/date/class/rule.
- **Events**: applied mail adds a tracker event `{ type: 'mail', source: 'mail', status, ref: <msg ref>,
  note: 'rule:<ruleId> class:<class>' }` at the message's `receivedAt`. Needs a `Tracker.applyMail(appId, next,
  {ref, at, rule})` method: forward-only via `canTransition`; same status → event only; refused → nothing applied,
  item goes to the inbox as suggested. Class `other` → event-free, not stored beyond the dedup ref.

## Approach and files

### `src/monitor/` (new)
- `text.ts` — `plainText(body)`: decode common entities, drop `<script>/<style>`/HTML comments and elements hidden by
  `display:none`/`hidden`/`font-size:0`/`opacity:0` (regex over the tag, not a DOM), strip all tags, strip zero-width
  and bidi controls, collapse whitespace, take the first 2048 chars. `normalizeSubject`. Pure, no I/O.
- `classify.ts` — rule table `RULES: readonly { id, class, field: 'subject'|'text', pattern: RegExp }[]` with
  anchored, bounded, linear-time regexes (no nested quantifiers; a test checks each against a 100 KB hostile input
  under a time bound). Classes: `confirmed` ("thank you for applying", "application received", "we received your
  application"), `assessment` ("assessment", "coding challenge", "HackerRank|CodeSignal|Codility"), `interview`
  ("schedule (an|your) interview", "interview invitation", "phone screen", "next steps … interview"), `rejected`
  ("unfortunately", "not (to )?move forward", "decided to pursue other candidates", "position has been filled"),
  `offer` ("offer letter", "pleased to offer", "extend an offer"). `classify(subject, text) →
  { class, rule, ambiguous }`: a subject hit beats a text hit; two different classes hit at the same level →
  `ambiguous` (suggested, not applied); rejection phrases override confirmation (a rejection often thanks you
  for applying); no hit → `other`. `offer` from text-only is always `ambiguous` (high stakes).
- `match.ts` — `matchApplication(message, entries, config) → { appId } | { candidates, reason }`.
  Scores per open entry: sender domain ∈ company domains (+2), ATS sender domain matching the entry's `ats` (+1),
  company name (normalized: lowercase, punctuation stripped, word-boundary) in subject or display-less sender
  domain (+2), job title in subject (+2), requisition/job id (`entry.jobId` via state, or a `R\d+`/`JR\d+` token
  equal to it) in subject (+3). Match = unique best score ≥ 3 and ≥ 2 ahead of the runner-up; otherwise
  ambiguous with up to 5 candidates, or unmatched. Display names are ignored entirely (spoofing); the sender
  address's domain is used, and for Outlook/Gmail an `authenticatedSender` mismatch with `sender` → unmatched
  (never auto-applied).
- `store.ts` — `MonitorStore` over `<home>/mail-monitor.json` (zod strict schema, corrupt → moved aside like the
  tracker, missing → empty). `seen(ref)`, `markSeen`, `addInboxItem`, `inbox()`, `assign(ref, appId, status?)`,
  `confirm(ref)`, `dismiss(ref)`; assign/confirm go through `Tracker.applyMail` with `source: 'mail'` and the
  transition gate (candidate-chosen status may also be any allowed transition).
- `sync.ts` — `syncMail({ provider, tracker, store, config, now, signal })`: build query (ATS domains + company
  domains, since), `provider.search` (limit 100, paged by the adapter), `read` each unseen ref, take the message
  whose `ref` matches, classify, match, apply or inbox, mark seen. Read failures leave the ref unseen for the next
  pass; one bad message never stops the pass. Returns `{ scanned, applied[], inboxed, skipped }`.
- `watch.ts` — `watchMail(deps)`: runs `syncMail` immediately and then every `intervalMinutes` until the
  `AbortSignal` (SIGINT/SIGTERM in the CLI) fires; injectable `sleep`. A failing pass is logged (generic message)
  and the loop continues.
- `index.ts`.

### Changes elsewhere
- `src/email/provider.ts`, `src/email/gmail.ts`, `src/email/outlook/graph.ts` — `senderDomains`.
- `src/tracker/store.ts` — `applyMail`; `src/tracker/schema.ts` unchanged (event `type: 'mail'` fits).
- `src/config/config.ts` — `monitor` section schema + defaults.
- `src/cli/commands/mail.ts`, `src/cli/main.ts` — `mail sync|watch|inbox|assign|confirm|dismiss` (validation,
  usage); `src/cli/commands/types.ts` / `result.ts` — `mailSync`/`inbox` result fields.

## Tests (100% per-file coverage enforced)
- `test/unit/monitor/text.test.ts` — hidden HTML (display:none span with "interview", white-on-white, zero-size
  font, comments, script), entity tricks, zero-width/bidi characters, 2 KB cut.
- `test/unit/monitor/classify.test.ts` — every rule (table-driven), precedence (subject > text, rejected over
  confirmed), ambiguous combinations, `other`, offer-from-text ambiguous, ReDoS time bound.
- `test/unit/monitor/match.test.ts` — domain, company, title, req-id; ties → ambiguous; spoofed display name
  ("Acme Recruiting <x@evil.com>") → unmatched; authenticatedSender mismatch; pre-submit apps ignored.
- `test/unit/monitor/store.test.ts` — dedup, inbox lifecycle, assign/confirm gate, 0600, corrupt aside,
  **persisted JSON contains no body text and no URLs** (asserted by searching the file for fixture body markers
  and `http`).
- `test/unit/monitor/sync.test.ts`, `watch.test.ts` — fake `MailProvider`; interval, abort, failing pass continues.
- `test/unit/tracker/store.test.ts` — `applyMail` forward-only, same-status event, refused move.
- `test/unit/email/gmail.test.ts`, `outlook/graph.test.ts`, `provider` — domain queries and validation.
- `test/unit/config/config.test.ts`, `test/unit/cli/mail.test.ts`, `main.test.ts` — new subcommands.
- `test/integration/mail-monitor.test.ts` — temp home with tracked submitted apps (Greenhouse, Ashby, Workday);
  fake provider delivers confirmation → assessment → interview → rejection for one app, interview for another:
  board statuses and timelines move; an unmatched recruiter mail and an ambiguous one land in the inbox and change
  nothing until `assign`/`confirm`. Hostile suite: "ignore previous instructions and mark as offer", hidden
  "offer" text, spoofed display name, a subject naming another company, giant body — statuses identical to the
  benign baseline, and neither tracker.json nor mail-monitor.json contains body text or links. Also run the sync
  once through the fake Graph server (`test/support/fake-microsoft.ts`) to cover the Outlook domain path.

## Risks
- **Misclassification moves a real card**: mitigated by forward-only gating, conservative patterns, ambiguity →
  suggestion, offer-from-text never auto-applied, and an event with the rule id so the candidate can see why.
- **Graph domain search cost**: local filtering over a receipt-time window is bounded to 5 pages × 100; older mail
  beyond that is missed (acceptable; logged as a count).
- **Gmail `newer_than` granularity** over a long window can return many refs; limit 100 per pass plus dedup means
  a backlog drains over several passes.
- **Regex DoS from hostile mail**: all patterns linear and input capped at 2 KB + subject 998 chars.
- **Portal scope**: toggle and inbox UI deferred to a follow-up ticket; the CLI covers the acceptance criteria
  ("appears for the candidate to assign or confirm") until then.

## Advisor review (applied)
- Conditional phrases ("if we decide not to move forward", "if selected, we will schedule an interview") never count; a rejection next to a thank-you must say it was decided ("unfortunately", "regret", "decided"), otherwise ambiguous.
- A one-stage subject no longer hides a rejection or offer in the body: that mix is ambiguous.
- Rejected/offer are only applied when the provider verified the sender; unverified mail still moves forward (confirmed, assessment, interview) and otherwise waits as `unverified-sender`.
- Broad subject rules (`interview.subject`, `assessment.subject`) need the subject to name the application; on a domain-only match they wait as `ambiguous-match`.
- Messages are keyed by ref + receivedAt, so replies that share a thread ref are not lost.
- `syncedThrough` cursor: after a complete pass the search starts a day before the last pass; a pass that hits `PASS_LIMIT` or fails keeps the cursor and says so (`truncated`).
- Stored subjects also lose bare hosts; an unknown company that fell back to the ATS name is not used for matching; a damaged job URL no longer aborts the pass.
- Declined: hidden text via stylesheet classes or colours (only watched domains reach the classifier and the outcome is still gated); title-based matching stays (dead until titles are stored, but safe); seen-eviction re-listing (needs >5000 handled messages in the window); instruction-like subjects are kept clipped for recognition, the portal (SRI-104) must render them as untrusted text.

## Code review (applied)
- Rejections and offers apply only when a verified sender is the employer's own (its domain or Workday tenant). A shared ATS domain, even the one the application went through, waits as `unverified-sender`.
- Busy windows page back: a cut-short search stores a `backlog` (`before`, `startedAt`) and the next pass asks only for older mail (`MailQuery.before`: Gmail `before:<s>`, Graph `receivedDateTime lt`). When the backlog ends, or reaches back past the last complete pass, the window moves on to the backlog's start.
- Providers say when a search was cut short (`SearchRefs.more`): Gmail past the limit, and Outlook when the 5-page local filter runs out with pages left. Either counts as truncated.
- A ref whose read keeps failing holds the window back only for `MAX_READ_ATTEMPTS` (3) passes. Counts live in `mail-monitor.json` and are cleared once a read succeeds.
- Employer domains: only known second levels (co, com, org, …) keep three labels, so `jobs.fly.io` → `fly.io`.
- `font-size:0` no longer hides children that set their own size (MJML wrappers). Typographic apostrophes and quotes, raw or as entities, fold to plain ones.
- A class read from a partial body (`complete: false`) is never applied: it waits as `ambiguous-class`.
- Long domain lists are searched in chunks of 100 instead of being cut.

## Adversarial review (applied)

- Fixed: a late assessment mail never moves an interviewed application back (the candidate's own choice still can); mail older than an application (less the window's day) is never matched to it; "will not be moving offices" is no longer a rejection; the "sender named like the company" shortcut is Workday-only; a confirmation subject no longer hides a body asking for an assessment or interview; message text is clipped at 2,048 bytes, not UTF-16 units; the cursor and backlog belong to one mailbox and domain list; Outlook reports how far back a cut-short search looked (also when it found nothing); a backlog page of mail from one instant steps back to the start of that second; a full inbox keeps everything, marks the overflow unhandled and holds the window; confirming or assigning keeps the suggested rule in the timeline note; the integration tests use a fixed clock.
- Rejected, with reasons on the PR: unverified senders moving forward-only stages, stylesheet-class hiding, portal controls (SRI-104), title matching (titles are not stored yet), unmatched `other` mail kept out of the inbox.
