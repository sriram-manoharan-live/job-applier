# Job Applier — scope

## Summary

Job Applier is a local, single-user command-line tool (`apply`). It takes a job link: a LinkedIn job URL, an aggregator link such as hackajob, or the employer's applicant-tracking-system (ATS) page. It works out which ATS hosts the application, opens it in a real Playwright-driven Chrome window, and fills every field from the candidate's saved profile and resume. Where an ATS asks for an email verification code, it reads only that code from the candidate's Gmail. It then stops at the final review step so the candidate can check the answers and submit.

It exists because the same 30–60 fields are re-typed on every application. Workday is the worst case: each employer runs its own portal with its own candidate account [7][9]. Existing tools either autofill inside the browser and leave submission to the human (Simplify Copilot) [11][12], or mass-submit with LLM-written answers, which employers now actively filter as spam (open-source AIHawk [13]) [5][14].

Job Applier takes the first, human-in-the-loop position. It submits only with the real profile and an explicit confirmation for each application. With the dummy profile it is a strict dry run that never submits, never creates an account and never triggers a verification email.

## Users and jobs

| User | Jobs to be done |
|---|---|
| **Candidate** (the single owner of the machine) | Paste a job link and get a fully filled application waiting at Review. Answer only the questions the profile can't. Verify, then submit — or tell the tool to submit after confirming. Resume an interrupted application. See what was filled, with a screenshot of each step. |
| **Software Factory agents** (implementers and QA) | Build and test drivers against local, sanitized fixtures. Run live dry runs on the six test links with dummy data and collect screenshots and a non-PII step log. Never touch real personal data or submit to a live employer. |

## Goals / non-goals

**Goals**
- G1: Support four ATSes, each through one driver behind a common interface: Workday, Greenhouse, Ashby and Jobvite.
- G2: Resolve LinkedIn and aggregator links (hackajob) to the underlying ATS where this is possible without logging in. Otherwise stop and ask.
- G3: Fill deterministically from the profile, with no LLM in the fill path. Unknown required questions become explicit questions to the candidate. Each answer is saved for reuse.
- G4: Keep resumable state per application and take a screenshot at every step.
- G5: Enforce dry-run safety in code: a dummy profile cannot click submit, create an account or send a verification code.
- G6: Read email verification codes from Gmail through `orca gmail`, from allowlisted ATS senders only, extracting only the code.
- G7: Keep all personal data outside the repo, and have a test that fails if fixtures look like personal data.
- G8: Reach 100% line, branch and function coverage against locally served fixtures. Live sites are used only in QA dry runs.

**Non-goals**
- Mass or unattended applying, job discovery and job search, and "auto-apply" queues. Prior-art auto-appliers produce spam, and ATSes now score and block it [4][5][14].
- Answers drafted by an LLM. Unknown questions go to the candidate (see Risks, Q2).
- Logging into LinkedIn, LinkedIn Easy Apply, or any LinkedIn automation beyond following public links [15][16].
- Solving, bypassing or evading CAPTCHAs, Cloudflare challenges or bot checks [3].
- ~~Other ATSes~~: now in scope (R48–R51, addendum 2026-12-12).
- ATS candidate portals such as MyGreenhouse [6]. The tool fills each employer's own form and creates no portal accounts.
- Support for multiple users, a hosted service or cloud sync.
- Cover-letter generation and resume tailoring.

## Requirements

**CLI and orchestration**
- **R1** — `apply <url>` runs the whole pipeline: resolve → detect → fill → review. It also exposes each stage as a subcommand (`apply resolve|detect|fill|review|submit <url|appId>`) and offers `apply status [appId]` and `apply resume <appId>`. Exit codes distinguish these outcomes: `0` at review, `10` needs candidate input, `20` blocked (login, CAPTCHA or challenge), `30` unsupported, and `1` error. Every outcome writes a machine-readable JSON result.
- **R2** — `--profile <path>` selects the profile. The default is `~/.job-applier/profile.json`. A profile with `"dummy": true` forces dry-run mode, and no flag can turn dry-run off for a dummy profile.
- **R3** — The profile is validated against a versioned schema that covers the person, contact, address, links, work authorization, experience, education, skills, answers and voluntary fields (the dummy profile's shape). A missing required field or a bad type produces a precise error that names the JSON path but never echoes the value.

**Resolution and detection**
- **R4** — The resolver follows HTTP redirects and public pages only, without logging in. It normalizes the final URL to an `AtsTarget {ats, tenant/boardToken, jobId, applyUrl}`. Rules:
  - Greenhouse: `gh_jid` together with an `embed/job_board/js?for=<token>` script gives the board token; `boards.greenhouse.io` and `job-boards.greenhouse.io` URLs are parsed directly [1][39].
  - Jobvite: `?p=job/<id>/apply` together with `div.jv-careersite[data-careersite]` gives `jobs.jobvite.com/<careersite>/job/<id>/apply` [34].
  - Ashby: `jobs.ashbyhq.com/<org>/<jobId>[/application]` [2][36].
  - Workday: `<tenant>.wdN.myworkdayjobs.com/[locale/]<site>/job/<path>[/apply[/autofillWithResume|/applyManually]]` [35].
- **R5** — LinkedIn: the resolver reads only the public job page. It extracts an external apply link if one is publicly exposed. If the job is Easy Apply, needs login, or exposes no external URL (common for logged-out requests [19]; LinkedIn's official Job Postings API is partner-only [20]), it stops with `blocked:needs-employer-link` and asks the candidate for the employer URL.
- **R6** — Aggregators: the hackajob test job applies via `/talent/login?job=<id>` and exposes no underlying ATS URL [37]. It must therefore stop with `blocked:login-required` and a clear message. Unknown hosts stop with `unsupported`.
- **R7** — Detection confirms the ATS from DOM markers after load, not only from the URL. This covers embedded iframes. On a URL/DOM mismatch the tool stops with an explanation.
- **R8** — Where public metadata exists, it is fetched before the browser opens: the Greenhouse Job Board API with `questions=true` [1][33], Ashby's posting API [2][38], and Workday's CXS job JSON [35]. The tool uses it to confirm the job is open (for example Workday `canApply`) and to pre-plan the expected questions. This step is optional, and failing it never blocks filling.

**Filling**
- **R9** — Every driver implements `AtsDriver` (see Data and interfaces). It fills all fields it can map: name, contact, address, links, resume upload, experience, education, skills, work authorization, standard questions, and EEO/voluntary self-identification from `profile.voluntary`.
- **R10** — Field primitives cover these controls: text, textarea, native select, ARIA combobox/listbox (react-select and Workday prompt popups), searchable multiselect, radio, checkbox, split date (MM/YYYY), location autocomplete (including Greenhouse's hidden latitude/longitude that the autocomplete sets [33]), and file upload through hidden inputs.
  - Text entry must trigger the framework's own input/change events. Writing to the DOM directly leaves Workday validation seeing the field as empty [10].
  - After filling, each primitive reads the value back and records `filled | mismatch | skipped`.
- **R11** — Questions are matched by normalized label text: case and punctuation are folded, and a synonym table is applied. Each is mapped to a profile path or to an entry in `profile.answers`, and options are chosen with a deterministic matcher.
  - Example: profile `"Decline to self-identify"` must match option variants such as "I don't wish to answer".
  - If the match is ambiguous or missing, the question is never guessed.
- **R12** — Unknown or unanswerable required questions stop the run with exit `10`. The result lists the questions with their type and options; it contains no PII. The candidate's answers are stored in `profile.answers` under the normalized question key, and `apply resume` continues from the same step.
- **R13** — Repeating sections (experience and education) are reconciled with entries that resume parsing autofills, as on Workday "autofill with resume". There must be no duplicates and no stale parsed values left behind; the profile wins.
- **R14** — The Workday driver walks all of these steps, identifying fields by `data-automation-id`, with ARIA role and label as fallback: account sign-in or creation, My Information, My Experience, Application Questions, Voluntary Disclosures, Self Identify (the CC-305 disability form) and Review. It clicks the step's Next button, then collects validation errors shown after Next and either fixes them or reports them.

**Safety, review and submission**
- **R15** — Dry-run guard: all clicks go through a single guarded action layer.
  - In dry-run it refuses any action classified as submit, create account, send/resend verification code, or sign-up. Classification uses the button's role, label and text, plus each driver's explicit list of dangerous selectors.
  - A refused action is logged and ends the run at review. There must be no code path that calls `click()` on a page element outside this layer, and a lint/test check enforces this.
- **R16** — At review the tool takes a full-page screenshot, prints a field summary (labels and fill status only, not values), and leaves the headed browser window open for the candidate.
- **R17** — Real submission happens only when all of these hold:
  - the profile is the real one (`dummy` absent or false);
  - the candidate runs `apply submit <appId>`, or answers the interactive prompt by retyping the company name and job ID;
  - the review step was reached within the current session.
  Every submission is written to an append-only audit log.
- **R18** — CAPTCHA, reCAPTCHA challenges, Cloudflare challenges (`cf-mitigated: challenge` or HTTP 429), login walls and any unexpected interstitial are detected. The tool stops with exit `20` and tells the candidate what to do manually. It never retries automatically against a challenge.
- **R19** — Politeness limits: one application at a time per host; at least 2 seconds between metadata requests; exponential backoff on 429; no parallel live runs.

**Accounts and email codes**
- **R20** — Workday accounts are per tenant [7][8][9]. With the real profile the tool can sign in, or create an account only after explicit candidate confirmation. Passwords are generated per tenant and stored in the macOS Keychain under service `job-applier:<tenant-host>`, never in JSON [27]. In dry-run the tool may fill the sign-in or create-account fields with dummy values but must not submit them (R15). It then stops with `blocked:account-required`.
- **R21** — The verification-code reader calls `orca gmail search` with a narrow query, `from:(<allowlisted sender>) newer_than:1d`, and keeps only messages received after the triggering action [31]. It reads the message with `orca gmail read --json` and extracts the code with a per-ATS regex anchored to the expected wording.
  - It returns only the code; message bodies are neither logged nor persisted.
  - It polls with backoff for up to 3 minutes, then asks the candidate.
  - Links in the email are never followed automatically. If an ATS sends a verification link instead of a code, the tool shows the candidate the sender and subject and asks them to click it.
- **R22** — The sender allowlist is per ATS, lives in config and is covered by tests. Mail from any other sender is ignored even if it contains a code-like string.

**State, evidence and logs**
- **R23** — Each application gets a directory `~/.job-applier/applications/<appId>/` containing `state.json` (current step, completed steps, field statuses and the last result), `screenshots/NN-<step>.png` and `steps.log`. Writes are atomic (write to a temp file, then rename). Re-running a completed step is idempotent.
- **R24** — `steps.log` and console output contain no PII: no field values, no email addresses, phone numbers or names. They record step names, field keys, statuses, timings and URLs with query strings stripped. A redaction test feeds the dummy profile's values through the logger and asserts that none appear in the output.
- **R25** — `~/.job-applier` and every subdirectory are created with mode 0700 and files with 0600. Startup refuses to run, with a fix-it message, if the modes are looser. The browser profile (`~/.job-applier/browser/`) lives there too, because it holds cookies.
- **R26** — Playwright traces and HAR capture are off by default, since they contain filled values and cookies. When enabled for debugging, they are written only under `~/.job-applier/debug/`.

**Repo hygiene and testing**
- **R27** — `.gitignore` covers profiles, resumes, screenshots, logs, traces, HARs, `.env` and the browser profile. A unit test scans `test/fixtures/**` and every tracked text file for PII-like patterns, and fails on any hit. The patterns are email addresses outside RFC 2606 domains [41], phone numbers outside 555-0100–0199 [42], SSN-like strings, street-address patterns, and the dummy profile's own values. A gitleaks config with custom PII rules runs in the pre-commit hook and CI [30].
- **R28** — Every driver has sanitized HTML fixtures served by a local HTTP server. Small vanilla-JS shims reproduce the behaviour that matters, such as listbox popups, react-select, step navigation, validation after Next, resume-parse autofill and iframe embeds. Unit and integration tests never hit live sites.
- **R29** — Coverage is 100% lines, branches, functions and statements, per file, enforced by Vitest's v8 provider (`thresholds: { perFile: true, 100: true }`) [25]. Exclusions are limited to the type-only files and the CLI entry shim, and are listed in config.
- **R30** — `apply capture <url>` (dry-run only) saves a rendered DOM snapshot of each step to `~/.job-applier/captures/` with input values cleared and scripts removed. Fixture authors use it, and a fixture can only be committed once the PII scan (R27) passes.

**Live QA**
- **R31** — Live QA runs dry runs with the dummy profile against the six author test links and records the expected outcome for each:
  1. Ashby (Lyzr): reaches review.
  2. Jobvite (Opentrons): reaches review.
  3. Greenhouse (Ordergroove): reaches review.
  4. hackajob: `blocked:login-required`.
  5. Workday (Associate Accounts Payable Analyst, Pune, `autofillWithResume`): `blocked:account-required` with sign-in fields filled but not submitted, unless the tenant offers guest apply.
  6. Workday (Principal Software Development Engineer, NY Remote): same as 5.

  Screenshots and the non-PII step log stay local; the QA report cites their paths and statuses only.

## Technical approach

**Stack**
- **Node 23 with native TypeScript type stripping.** Stripping is on by default from 23.6.0 [23]. The code is restricted to erasable syntax: `erasableSyntaxOnly` in tsconfig, with no enums or parameter properties [24]. `tsc --noEmit` does the type checking. No build step is needed for the CLI.
  - Rejected: tsx or ts-node. They add a dependency the runtime no longer needs.
- **Playwright** (`playwright` library, not `@playwright/test`), pinned to the current 1.65.x [21][22]. It drives Chromium or `channel: "chrome"` in headed mode through `launchPersistentContext(~/.job-applier/browser)`, so ATS sessions survive between runs and the candidate can finish in the same window.
  - Locators prefer role and label. Workday uses `data-automation-id` through scoped CSS (`[data-automation-id="…"]`).
  - Cross-origin embeds use `frameLocator`. For Jobvite and Greenhouse embeds the driver may instead navigate straight to the hosted apply URL, which is simpler and avoids iframe sizing quirks [34][39].
  - Rejected:
    - Puppeteer: weaker auto-waiting and locators.
    - A Chrome extension in the style of Simplify: harder to test to 100% and to drive from the factory.
    - connectOverCDP to the user's own Chrome profile: it would mix in personal cookies.
- **Vitest 4** for unit and integration tests, with v8 coverage and per-file 100% thresholds [25]. Integration tests launch real Chromium against the local fixture server.
  - Rejected: `node:test` coverage (less mature thresholds and reporting) and `@playwright/test` (it does not measure Node-side coverage of the CLI).
- **CLI parsing** uses `node:util.parseArgs`, which has no dependency and makes every branch easy to cover.
- **Validation** uses a small hand-written schema validator or `zod` for the profile (planner's choice; zod is recommended for its error paths).
- **Secrets** use `@napi-rs/keyring`, because keytar is archived [26][27].

**Components** (`src/`)
1. `cli/`: argument parsing, exit codes and the JSON result printer.
2. `profile/`: schema, loader, dummy detection, the answers bank, and the normalized question-key function.
3. `resolve/`: HTTP redirect follower, LinkedIn public-page parser, aggregator rules and `AtsTarget` normalization.
4. `detect/`: URL rules plus DOM markers for each ATS.
5. `metadata/`: Greenhouse, Ashby and Workday CXS clients, rate-limited, never required.
6. `browser/`: persistent-context launcher, guarded action layer (R15), challenge/CAPTCHA detector (R18), screenshotter.
7. `fill/`: field primitives (R10), label matcher and option matcher (R11), read-back verification.
8. `drivers/{greenhouse,ashby,jobvite,workday}/`: one module each, implementing `AtsDriver`.
9. `state/`: application store, atomic writes, resume logic, audit log.
10. `email/`: `orca gmail` adapter via `child_process.execFile` with no shell, sender allowlist and code extractors.
11. `log/`: structured step logger with redaction.
12. `secrets/`: Keychain adapter.

**Flow.** First, `resolve` produces an `AtsTarget`, and `metadata` adds hints. Then `browser` opens the apply URL and `detect` confirms the ATS. The driver then loops through its steps. For each step it fills fields through `fill`, screenshots, saves state, and either advances or stops with `needs-input`, `blocked` or `review`. At review the browser stays open. `submit` happens only under R17.

**Why there is no LLM in the fill path.** Answers must be truthful and repeatable. Email content and job pages are untrusted input, and an agent that reads them is exposed to indirect prompt injection [28][29]. Fixed mappings plus asking the candidate keep the tool auditable and testable to 100%.

## Data and interfaces

**Profile** (`~/.job-applier/profile.json`, schema v1)

The profile has the dummy profile's shape:
- `dummy?`
- `person{firstName, lastName, preferredName, pronouns}`
- `contact{email, phone, phoneType}`
- `address{line1, line2, city, state, postalCode, country}`
- `links{linkedin, github, website}`
- `workAuthorization{authorizedUS, requiresSponsorship, …}`
- `experience[]{title, company, location, start, end, current, description}`
- `education[]{school, degree, field, start, end, gpa}`
- `skills[]`
- `answers{<questionKey>: string|boolean|string[]}`
- `voluntary{gender, race, hispanicLatino, veteran, disability}`

The resume path comes from `resume` in the profile, defaulting to `resume.pdf` in the same directory. A `schemaVersion` field enables future migrations.

**Driver interface**
```ts
interface AtsDriver {
  readonly ats: 'workday' | 'greenhouse' | 'ashby' | 'jobvite';
  matches(url: URL): boolean;                       // URL rule
  confirm(page: Page): Promise<boolean>;            // DOM marker
  steps(ctx: RunContext): AsyncIterable<StepResult>; // fill step-by-step, yielding after each
  dangerousActions: readonly ActionMatcher[];        // feeds the guard (R15)
  verificationSenders: readonly string[];            // email allowlist (R22)
}
type StepResult =
  | { kind: 'filled'; step: string; fields: FieldStatus[] }
  | { kind: 'needs-input'; step: string; questions: PendingQuestion[] }
  | { kind: 'blocked'; reason: 'login-required'|'account-required'|'captcha'|'challenge'|'needs-employer-link'; detail: string }
  | { kind: 'review'; step: string };
```

**Application state** (`~/.job-applier/applications/<appId>/state.json`)

The state file holds:
- `appId`: a hash of the ATS plus job ID
- `ats`, `target`
- `mode`: `dry-run` or `live`
- `profileFingerprint`: a hash, not values
- `currentStep`, `completedSteps[]`
- `fields[]{key, step, status}`
- `pendingQuestions[]`
- `lastResult`
- `createdAt` and `updatedAt`

**CLI result JSON** (stdout with `--json`) has the shape `{appId, status, step, exitCode, pendingQuestions?, blocked?, screenshotDir}`. It never contains profile values.

**External interfaces used**

| Interface | Detail |
|---|---|
| Greenhouse Job Board API | `GET boards-api.greenhouse.io/v1/boards/{token}/jobs/{id}?questions=true`. No auth for GET. Returns `questions`, `location_questions`, `compliance`, `demographic_questions` and AI-disclaimer fields [1][33]. |
| Ashby Posting API | `GET api.ashbyhq.com/posting-api/job-board/{org}`. No auth, read-only, one response [2][38]. The application form itself is rendered client-side and is not in the server HTML [36]. |
| Workday CXS | `GET {host}/wday/cxs/{tenant}/{site}/job/{path}`. Returns `jobPostingInfo` with `canApply`, `includeResumeParsing` and `questionnaireId` [35]. Undocumented and Cloudflare-fronted; returned HTTP 429 during research. |
| Jobvite | Hosted at `jobs.jobvite.com/{careersite}/job/{id}/apply`, embedded through `iframe.js` [34]. |
| Gmail | Through `orca gmail search` and `orca gmail read --json` only (Gmail query syntax [31]). |
| macOS Keychain | Through `@napi-rs/keyring` [27]. |

## Security, privacy, compliance

**Sensitive data**
- Voluntary self-identification data (race, ethnicity, gender, veteran status, disability) is "sensitive personal information" under CPRA [32] and a special category under GDPR Art. 9 [40]. The OFCCP CC-305 disability form is voluntary [43].
- A personal, single-user tool falls under GDPR's household exemption (Art. 2(2)(c)) [40], and the CPRA applies to businesses, not to the candidate. We still treat the data as sensitive: it is filled only from the profile, never logged, and never sent anywhere except the ATS form the candidate chose.

**Data at rest.** All personal data stays under `~/.job-applier` with modes 0700/0600, enforced at startup (R25), and FileVault is recommended. Passwords go in the Keychain. Retention: `apply prune --older-than 90d` deletes screenshots and state for finished applications, and the audit log keeps only appId, ATS, job ID, timestamp and outcome.

**Email**
- Email is untrusted input and a known vector for indirect prompt injection [28][29]. The reader is deterministic code: sender allowlist, time window, an anchored regex, and output limited to the code.
- It never follows links, never passes email content to an LLM or into logs, and never sends mail.
- It uses the `orca gmail` connector's existing authorization and requests no new OAuth scopes.

**Terms of service and law**
- LinkedIn forbids bots and unauthorized automated access [15][16], and hiQ v. LinkedIn ended with the user-agreement anti-scraping terms held enforceable and a $500k consent judgment [17][18]. Hence: no LinkedIn login, no Easy Apply, and only a single fetch of a public page per link the candidate supplies (R5).
- On the ATSes, the tool acts for the candidate on the candidate's own application at human pace, one at a time (R19), and leaves the final submit to the candidate's explicit confirmation (R17).
- It never evades bot protection. Greenhouse uses reCAPTCHA plus email verification, which an employer can configure [3]. Ashby pages carry a reCAPTCHA key [36]. Workday sits behind Cloudflare [35].

**Repo hygiene.** The PII-scan test, gitleaks and gitignore apply (R27). Fixtures use only RFC 2606 domains [41] and NANP 555-01xx numbers [42]. The dummy profile under `~/.job-applier/dummy` is never copied into the repo; tests build their own synthetic profile in code.

**Supply chain.** Dependencies are pinned with a lockfile, kept to a minimum (playwright, vitest, zod and @napi-rs/keyring), and installed with `npm ci`.

## Risks and open questions (with recommended answers)

| # | Risk / question | Recommended answer |
|---|---|---|
| Q1 | **Workday dry-run cannot get past the account wall.** Applying needs a candidate account for each tenant [7][8], but dry-run forbids creating accounts and triggering verification email. | Accept it. In dry-run, Workday live QA reaches sign-in with the fields filled but not submitted, and ends `blocked:account-required`. All Workday steps after sign-in are verified against fixtures. Optional follow-up: the candidate signs in manually once in the persistent browser profile, and a dry run then continues inside that session; the tool itself still never creates the account. |
| Q2 | Unknown required questions: draft them with an LLM, or ask? | Ask the candidate (exit 10 plus `apply resume`) and save the answers for reuse. LLM drafting is out of scope for v1: it carries truthfulness and prompt-injection risk, ATSes flag AI-mass applications [5], and it can't be tested deterministically. |
| Q3 | Workday `data-automation-id` values and other ATS DOM details change without notice. | Keep selectors in one per-driver map, verify them against fresh captures (R30) during live QA, and fall back to role and label. Make drivers fail loudly when a step's marker is missing, never fill silently. |
| Q4 | Cloudflare or reCAPTCHA challenges during live QA (429 already observed on Workday CXS [35]). | Rate limits (R19), headed real Chrome, a persistent profile, and no parallel runs. On a challenge, stop with exit 20 and leave the window for the human (R18). Do not add stealth plugins. |
| Q5 | Verification sometimes uses a link rather than a code (likely for Workday account email). | Per the hard rule, read codes only. For a link, show the sender and subject and ask the candidate to click it. Do not auto-open it. |
| Q6 | Exact Greenhouse, Ashby and Workday sender addresses for verification email. | Seed the allowlist from the first real (non-dummy) run, with candidate confirmation, and store it in config. Tests use synthetic senders. This is the only email-related item that can't be verified in dry-run. |
| Q7 | Fixture fidelity: Workday and Ashby are client-rendered SPAs (Ashby's server HTML carries no form fields [36]), so saved HTML alone is inert. | Build fixtures from rendered DOM captures (R30) plus small vanilla-JS shims for the behaviours we interact with (R28). Do not ship vendor JS bundles. |
| Q8 | The LinkedIn external apply URL is usually not exposed to logged-out requests [19]. | Try the public page once. Otherwise exit `blocked:needs-employer-link` and ask for the employer URL. No test link depends on LinkedIn. |
| Q9 | Real submit in the same headed window, or by the tool? | Both are allowed. The default is for the candidate to click Submit in the window left open at review. `apply submit` is available after the R17 confirmation, for parity with the CLI pipeline. |
| Q10 | The resume parser (Workday autofill, Ashby "autofill from resume") overwrites or duplicates entries. | Fill from the profile after the parse finishes, and reconcile repeaters (R13). Fixture shims simulate a parse that injects duplicates. |

## Milestones

Each milestone becomes one plan stage. Every ticket ships with tests and keeps 100% coverage.

**M1 — Foundation and data safety**
- Repo scaffold: Node 23 TS with type stripping, tsconfig `erasableSyntaxOnly`, Vitest 4 with the per-file 100% gate, lint, npm scripts and CI workflow.
- Profile schema, loader and dummy detection (R2, R3).
- `~/.job-applier` layout with mode enforcement (R25).
- Redacting logger (R24).
- Gitignore, PII-scan test and gitleaks config (R27).

*Acceptance:* `npm test` passes at 100% coverage. Loading `~/.job-applier/dummy/profile.json` reports dry-run. Planting a fake email or phone in a fixture fails the PII test. Loosening the directory mode to 0755 makes startup refuse to run.

**M2 — Core engine and fixture harness**
- CLI skeleton with exit codes and JSON results (R1).
- Resolver and detector for all URL forms, including LinkedIn and hackajob rules (R4–R7).
- Metadata clients with rate limiting (R8, R19).
- Persistent browser launcher, guarded action layer (R15), challenge detector (R18) and screenshots.
- State store with resume (R23).
- Field primitives, matcher and read-back (R10, R11).
- Needs-input flow (R12).
- Local fixture server plus a generic form fixture exercising every primitive.
- `apply capture` (R30).

*Acceptance:*
- All six author links resolve to the expected `AtsTarget` or blocked status in unit tests using saved responses.
- Each primitive fills and reads back correctly in Chromium against fixtures.
- A fixture "Submit" or "Create Account" button is never clicked in dry-run; a test asserts the click was refused and logged.
- A killed run resumes at the same step.

**M3 — Greenhouse and Ashby drivers**
- Single-page drivers covering hosted and embedded (iframe) Greenhouse, react-select, the location autocomplete with hidden latitude/longitude, the EEO block, the Ashby form, resume upload, Ashby resume autofill reconciliation, and needs-input for custom questions.

*Acceptance:* sanitized fixtures for both reach `review` with every field `filled`. An unknown required question produces exit 10, and resuming after the answer reaches review. Coverage stays at 100%.

**M4 — Jobvite driver**
- Company-site `?p=job/<id>/apply` resolution to the hosted Jobvite apply page or its iframe, plus form, upload and EEO handling.

*Acceptance:* the Jobvite fixture reaches review, and the embed fixture (a `jv-careersite` div plus a stub `iframe.js`) resolves and fills.

**M5 — Workday driver**
- Sign-in and create-account form handling, dry-run-blocked (R20).
- All steps (R14): My Information, My Experience with resume upload, parse simulation and repeater reconciliation (R13), Application Questions, Voluntary Disclosures, Self Identify (CC-305) and Review.
- Prompt and listbox widgets, split dates, validation-after-Next handling, and Keychain-backed tenant credentials for live mode.

*Acceptance:*
- The multi-step Workday fixture reaches Review from a signed-in fixture state, with no duplicate experience entries.
- From a signed-out state in dry-run it stops at `blocked:account-required`, with fields filled and nothing submitted.
- Validation errors injected after Next are reported or fixed.

**M6 — Email codes and live submission**
- Gmail code reader with allowlist, time window, regex, polling and the ask-on-timeout fallback (R21, R22).
- Submission gate and audit log (R17).
- `apply prune`.

*Acceptance:*
- Against a faked `orca gmail` executable: a code from an allowlisted sender is extracted; codes from other senders, older mail, and mail containing injection text are ignored; link-only mail triggers an ask.
- Submit is impossible with the dummy profile, both by flag and by the interactive path.
- Real-profile submit requires the confirmation and writes the audit entry.

**M7 — Live QA dry runs**
- Run the dummy profile against the six author links (R31).
- Record screenshots and step logs under `~/.job-applier/applications/` and refresh selector maps from captures where the sites have drifted.
- File follow-up tickets for any driver gaps.

*Acceptance:* each link ends in its expected status: Ashby, Jobvite and Greenhouse at `review`; hackajob at `blocked:login-required`; both Workday links at `blocked:account-required` (or `review` if guest apply exists). There are no submit, create-account or verification-email actions in the logs. The QA report contains statuses and local paths only, with no PII.

## Addendum 2026-12-12: real-apply testing and the final QA loop

The candidate asked for full real-apply testing. To keep fake applications out of real employers' pipelines, real submission is tested only where nothing reaches an employer, or with the candidate's real profile and consent [4][5].

- **R32: local mock ATS end to end.** A loopback-only mock of all four ATS flows accepts real submit, account creation and verification codes. The dummy profile may perform guarded actions only on that loopback origin, which is hard-coded and tested. In the opt-in variant, the code email is self-sent to the candidate's Gmail and read through the normal reader (R21).
- **R33: candidate-owned job board.** A real submission goes to a Greenhouse or Ashby test job the candidate owns, using a test identity whose email is the candidate's own Gmail with plus-addressing. The profile is bound to that board and refused anywhere else.
- **R34: guided real application.** The candidate's real profile is used on a job they choose. They answer the questions themselves and confirm the submit explicitly (R17).
- **R35: final QA loop.** When every ticket is done, final QA runs four checks:
  1. dry runs on the six author links (R31);
  2. `npm run e2e:mock`;
  3. the owned-board submit;
  4. the real-profile application, if the candidate consents.

  Each defect becomes a ticket (replan). The project runs again and QA repeats until a full pass finds no defects. The final summary, with step screenshots, statuses and local paths but no PII, is posted to the summary ticket, and the README's QA results section is updated (R44).
- **R36: application tracker.** It covers the lifecycle `draft → needs-input → blocked → at-review → submitted → confirmed → assessment → interview → offer | rejected | withdrawn` (plus `applied-elsewhere`), with an event timeline, `apply list`, `apply mark` and `apply show`.
- **R37: local portal (`apply portal`).** It is loopback-only, with a session token and HttpOnly cookie, CSRF protection, Host/Origin checks against DNS rebinding, a strict CSP with no external assets, a JSON API over the tracker and profile, and path-traversal-safe screenshot serving.
- **R38: board.** Applications are grouped by status, with filters and counts. A detail page shows the timeline, screenshots, pending questions and actions.
- **R39: profile and answers editor.** It validates edits against the v1 schema with atomic 0600 saves. The candidate can answer pending questions and resume applications from the portal, and open applications are flagged when the profile changes. Submitted applications are never changed.
- **R40: mail providers.** Gmail goes through Orca's Google connector. Outlook goes through Microsoft Graph with the device-code flow, the `Mail.Read` scope only and tokens in the Keychain. Orca has no Outlook connector.
- **R41: email monitor.** Narrow polling matches ATS and recruiter mail to applications. A deterministic rule-based classifier (confirmation, assessment, interview, rejection, offer) only moves a status forward. Ambiguous mail goes to the candidate. Bodies and links are never stored or followed, and hostile-content tests guard against prompt injection [28][29].
- **R42: LinkedIn connector.** It imports the candidate's own LinkedIn data export to seed the profile (as a diff the candidate accepts) and the applied-jobs history. There is no LinkedIn login automation and no scraping [15][16][17].
- **R43: test traceability.** Every requirement has tagged unit and integration tests. A generated `docs/test-matrix.md` and a CI gate enforce this, with manual-QA-only items allowlisted.
- **R44: README.** After final QA, the GitHub README documents features, usage, safety rules and QA results, and embeds screenshots generated by `npm run docs:screenshots` from the mock ATS and portal with committed synthetic data. No screenshots from live sites or `~/.job-applier`.
- **R45: resume PDF import.** It extracts the resume locally, then uses Claude structured extraction (`claude-opus-5-5`) into profile v1. Every value needs a verified source quote, and the candidate accepts it as a diff. EEO fields are never touched.
- **R46: AI-drafted answers, which supersedes the Q2 recommendation.** The candidate chose AI drafting. Drafts are grounded only in the candidate's own sources (profile, answers bank, resume, LinkedIn export), with verified quotes. Job and question text is treated as untrusted data, and the model gets no tools. EEO, legal, attestation and salary questions are never drafted. Nothing is filled until the candidate approves it, and approved answers join the answers bank.
- **R47: multi-page walker.** Every ATS flow goes through all its pages via a shared walker. It identifies each page, fills, screenshots and saves state, then advances (advance vs final vs ambiguous buttons, with final detected by page markers). It waits for real transitions, handles validation after Next, guards against loops with a 25-page cap, goes back to fix fields, resumes mid-flow, and handles conditional pages. Multi-page fixtures exist for every ATS and in the mock ATS.
- **R48: driver kit and generic driver.** A declarative `AtsSpec` and scaffolder make new portals cheap to add. A conservative generic driver handles unrecognised forms: high-confidence fields only, stopping at anything ambiguous.
- **R49: more ATSes.** Lever, SmartRecruiters, Workable, iCIMS, Oracle Taleo and Recruiting Cloud, SAP SuccessFactors, BambooHR, Rippling, Recruitee, Teamtailor, JazzHR, Breezy, Personio, Gem, Dover, Pinpoint, UKG, ADP, Paylocity and Dayforce. Each needs fixtures, a mock-ATS flow, a live dry run and 100% tests. Account-based portals follow the Workday account rule, and e-signatures and consent checkboxes are always the candidate's call.
- **R50: job-board resolvers.** Indeed, Glassdoor, ZipRecruiter, Dice, Built In, Wellfound and Welcome to the Jungle are resolved through public external-apply links only. In-board apply or login stops and asks.
- **R51: multi-ATS live QA.** A dry run on a real public posting for every supported portal, published as `docs/supported-portals.md`.
- **R52: assisted apply on job boards.** In-board apply on Indeed (Apply with Indeed), LinkedIn (Easy Apply), ZipRecruiter, Glassdoor, Dice and Wellfound is done by the candidate in their own browser, because those boards' terms forbid automated applying. The tool opens the page, shows a portal answer panel with copy buttons (profile, saved answers, approved AI drafts), records "I applied" in the tracker, and reads those boards' emails to update status. It never clicks, types, scrapes or stores credentials on those boards. "Apply on company site" links use the normal ATS flow.
- **R53: more job-board resolvers.** Monster, CareerBuilder, SimplyHired, Handshake, USAJobs (login.gov, always assisted), Google Jobs links, Adzuna, Jooble, Remote OK, We Work Remotely and Hacker News "Who is hiring" links, under the R50 rules.
- **R54: enterprise and SMB/staffing ATS packs.** Avature, Phenom (followed to its underlying ATS), Eightfold, Cornerstone, Kenexa BrassRing, PeopleFluent, Zoho Recruit, Manatal, Comeet, Freshteam, Paycom, Paycor, ClearCompany, ApplicantPro, Bullhorn and Ceipal, under the R49 rules. Paradox conversational apply stops and offers assisted mode.
- **R55: role profiles.** Several named profiles (for example "Software Engineer Lead") layered on a shared base, with a default role. `apply run <url> --role` and the portal Apply page (job URL input plus a role dropdown pre-selected to the default) use that role's profile, resume and answers. Answers are saved per role (or to base when role-independent) and reused.
- **R56: LLM-first setup and live AI answers.** Claude drafts each role's profile and a bank of common answers from the resume, LinkedIn export and role, and answers unknown questions live during apply. Answers are saved to the role with provenance and reused without another call. This replaces R46's "approve before filling" with "review before submitting": dry runs fill AI answers immediately, and real submit is blocked until unreviewed AI answers are accepted or edited. EEO, legal, signature, criminal-history and unsaved salary questions are never drafted, and answers must cite the candidate's own sources.
- **R57: first-run onboarding.** The portal, resume import, LinkedIn import and setup work on an empty or incomplete profile; the portal creates the first role and lists missing sections. Validation still blocks applying until the profile is valid (SRI-122).
- **R58: roles in the portal, several role profiles from one resume, and real applications from the portal.** Create, rename, copy, delete and set the default role in the UI; one action reads the resume once and drafts a profile and answer bank per role title; the Apply page offers Dry run or Real application, and a real one stops at review with a Submit button that needs the company name and job ID retyped (SRI-123).
- **R59: profile values only, never browser autofill.** Portal forms block browser autofill and confirm changed fields on save; the automation browser has autofill off; filled fields are read back and corrected against the profile before review, including after an ATS's own autofill from the resume (SRI-124).
- **R60: clean, usable portal.** Consistent layout, navigation, buttons and forms, a global role switcher and mode chip, light and dark themes, WCAG 2.2 AA, with Playwright, accessibility and screenshot tests (SRI-125).
- **Not allowed:** automated clicking, typing or submitting on Indeed, LinkedIn or other job boards' own apply flows; dummy or fictional identities, throwaway-email accounts, or submissions on real employers' postings or Workday tenants.

## References

[1] Greenhouse Job Board API — https://developers.greenhouse.io/job-board.html
[2] Ashby Job Postings API — https://developers.ashbyhq.com/docs/public-job-posting-api
[3] Greenhouse — spam protection with reCAPTCHA and email verification on job boards — https://support.greenhouse.io/hc/en-us/articles/115005448066
[4] Greenhouse — Fraud Detection and Spam Blocklist, Security & Privacy FAQ — https://support.greenhouse.io/hc/en-us/articles/45397232315035-Fraud-Detection-and-Spam-Blocklist-Security-Privacy-FAQ
[5] Greenhouse Real Talent (fraud and spam triage of applications) — https://www.greenhouse.com/uk/product-features/greenhouse-real-talent
[6] MyGreenhouse FAQ for Candidates — https://support.greenhouse.io/hc/en-us/articles/43418495049499-MyGreenhouse-FAQ-for-Candidates
[7] Workday Administrator Guide — candidate accounts on career sites — https://doc.workday.com/admin-guide/en-us/human-capital-management/recruiting/career-sites/gtv1538650489786.html
[8] University of Wisconsin Workday KB — External Candidate Home Accounts — https://kb.wisconsin.edu/workday/152462
[9] FrogHire — Why do I need a new Workday account for each employer? (2026-07-13) — https://www.froghire.ai/blog/why-new-workday-account-each-employer
[10] QuickForm — autofilling Workday forms (DOM writes skip input events) — https://www.quickform.pro/blog/autofill-workday-chrome-extension
[11] Simplify Copilot — https://simplify.jobs/copilot
[12] Simplify Help — Use Copilot to autofill applications — https://help.simplify.jobs/articles/2415391
[13] AIHawk / Jobs_Applier_AI_Agent (GitHub) — https://github.com/feder-cr/jobs_applier_ai_agent_aihawk
[14] 404 Media — "I Applied to 2,843 Roles": the rise of AI job-application bots — https://404media.co/i-applied-to-2-843-roles-the-rise-of-ai-powered-job-application-bots
[15] LinkedIn Help — Prohibited software and extensions — https://www.linkedin.com/help/linkedin/answer/a1341387
[16] LinkedIn Help — Automated activity on LinkedIn — https://www.linkedin.com/help/linkedin/answer/90586
[17] Proskauer — hiQ and LinkedIn reach proposed settlement (Dec 2022) — https://newmedialaw.proskauer.com/2022/12/08/hiq-and-linkedin-reach-proposed-settlement-in-landmark-scraping-case/
[18] ZwillGen — hiQ v. LinkedIn wrapped up: web scraping lessons learned — https://www.zwillgen.com/alternative-data/hiq-v-linkedin-wrapped-up-web-scraping-lessons-learned/
[19] DEV — Scraping LinkedIn job listings in 2026 without login (guest endpoints, applyUrl behaviour) — https://dev.to/agenthustler/scraping-linkedin-job-listings-in-2026-public-data-without-login-3fnb
[20] LinkedIn Job Postings API overview (partner-only) — https://learn.microsoft.com/en-us/linkedin/talent/job-postings/api/overview
[21] Playwright release notes — https://playwright.dev/docs/release-notes
[22] TestDino — Playwright 1.65 release summary — https://testdino.com/blog/playwright-1-65-release
[23] Node.js v23.6.0 release (type stripping on by default) — https://nodejs.org/en/blog/release/v23.6.0
[24] Node.js docs — Modules: TypeScript — https://nodejs.org/api/typescript.html
[25] Vitest — coverage configuration (thresholds, perFile, v8) — https://vitest.dev/config/coverage
[26] node-keytar README (archived) — https://raw.githubusercontent.com/github/node-keytar/4b609509f7fb2cf3ffc707cee576c0ce27142b70/README.md
[27] @napi-rs/keyring package — https://socket.dev/npm/package/@napi-rs/keyring/overview/1.3.0
[28] OWASP GenAI — Prompt Injection (LLM01) — https://genai.owasp.org/glossary/prompt-injection/
[29] Barracuda — Indirect prompt injection through email to AI assistants (2026-10-23) — https://blog.barracuda.com/2026/10/23/indirect-prompt-injection-email-ai-assistants
[30] gitleaks — https://github.com/gitleaks/gitleaks
[31] Google — Refine searches in Gmail (search operators) — https://support.google.com/mail/answer/7190
[32] California Consumer Privacy Act statute, incl. Civ. Code §1798.140(ae) sensitive personal information (CPPA, 2026-01-01) — https://cppa.ca.gov/regulations/pdf/20260101_ccpa_statute.pdf
[33] Greenhouse Job Board API response for test job 3 (checked 2026-12-07) — https://boards-api.greenhouse.io/v1/boards/ordergroove/jobs/8752556002?questions=true
[34] Jobvite career-site embed script (iframe.js; checked 2026-12-07) — https://jobs.jobvite.com/__assets__/scripts/careersite/public/iframe.js
[35] Workday CXS job JSON for test job 6 (checked 2026-12-07; intermittent HTTP 429 from Cloudflare) — https://workday.wd5.myworkdayjobs.com/wday/cxs/workday/Workday/job/USA-NY-Remote/Principal-Software-Development-Engineer_JR-0112177
[36] Ashby application page for test job 1 (window.__appData, reCAPTCHA key; checked 2026-12-07) — https://jobs.ashbyhq.com/lyzr/4eebecc9-5d3c-4033-b0c3-bd0624abb272/application
[37] hackajob test job page (apply via /talent/login; checked 2026-12-07) — https://hackajob.com/job/ab0fc12a-e8b8-11f1-b4a8-0a05e249917d-staff-software-engineer-forward-deployed
[38] Ashby Posting API for board "lyzr" (checked 2026-12-07) — https://api.ashbyhq.com/posting-api/job-board/lyzr
[39] Greenhouse job-board embed script for Ordergroove — https://boards.greenhouse.io/embed/job_board/js?for=ordergroove
[40] Regulation (EU) 2016/679 (GDPR), Art. 2(2)(c) and Art. 9 — https://eur-lex.europa.eu/eli/reg/2016/679/oj
[41] RFC 2606 — Reserved Top Level DNS Names — https://www.rfc-editor.org/rfc/rfc2606
[42] NANPA — 555 numbers (555-0100 through 555-0199 reserved for fictional use) — https://nationalnanpa.com/number_resource_info/555_numbers.html
[43] U.S. DOL OFCCP — Voluntary Self-Identification of Disability (CC-305) — https://www.dol.gov/agencies/ofccp/self-identification-disability
