# Job Applier

Job Applier: given a job link (LinkedIn post/job URL or the employer's applicant-tracking page), open the application, fill every field from the candidate's saved profile and resume, handle email verification codes via the candidate's Gmail, and stop at the final review step for the candidate to submit.

Applicant tracking systems to support (one driver each, behind a common interface):
- Workday (*.myworkdayjobs.com): account sign-in/creation per tenant, multi-step form (My Information, My Experience with resume upload/autofill, Application Questions, Voluntary Disclosures, Self Identify, Review). Fields carry data-automation-id attributes.
- Ashby (jobs.ashbyhq.com): single-page form.
- Greenhouse (boards.greenhouse.io / gh_jid on company sites, often an iframe).
- Jobvite (company career pages with ?p=job/<id>/apply, jobs.jobvite.com).
- Others (e.g. hackajob, LinkedIn wrapper links): resolve to the underlying ATS link; if it needs a login the tool cannot do, stop and ask.

Test links provided by the author:
1. https://jobs.ashbyhq.com/lyzr/4eebecc9-5d3c-4033-b0c3-bd0624abb272/application
2. https://opentrons.com/about/jobs?p=job/ohFaBfwr/apply (Jobvite)
3. https://www.ordergroove.com/jobs/?gh_jid=8752556002 (Greenhouse)
4. https://hackajob.com/job/ab0fc12a-e8b8-11f1-b4a8-0a05e249917d-staff-software-engineer-forward-deployed
5. https://workday.wd5.myworkdayjobs.com/en-US/Workday/job/IND.Pune/XMLNAME--GW--Associate-Accounts-Payable-Analyst_JR-0111903/apply/autofillWithResume
6. https://workday.wd5.myworkdayjobs.com/Workday/job/USA-NY-Remote/Principal-Software-Development-Engineer_JR-0112177

Hard rules (non-negotiable):
- Testing uses DUMMY data only: ~/.job-applier/dummy/profile.json (has "dummy": true) and ~/.job-applier/dummy/resume.pdf. With a dummy profile the tool runs in dry-run: it fills everything up to the final submit/review step, screenshots each step, and NEVER clicks submit and NEVER creates an account or triggers a verification email. These are real employers' live postings.
- Real submission happens only with the real profile and an explicit per-application confirmation from the candidate.
- Personal data never goes into git: profiles, resumes, screenshots of filled forms and application logs live under ~/.job-applier (chmod 700), outside the repo; the repo gitignores them and a test fails if fixtures contain anything that looks like personal data.
- Email verification codes are read from the candidate's Gmail through Orca's Google connector (orca gmail search / orca gmail read), only messages from the ATS sender, only the code.
- CAPTCHAs / bot checks / login walls: stop and ask the candidate (decision), never try to bypass.
- No automated LinkedIn login; resolve LinkedIn links by following public redirects only.

Engineering: TypeScript on Node 23, Playwright for the browser, deterministic scripts (the `apply` CLI: resolve, detect, fill, review, submit), per-application resumable state, screenshots per step. Tests run against saved, sanitized HTML fixtures of each ATS served locally (no live sites in unit tests), 100% line/branch/function coverage. Live QA = dry runs against the six test links above, recording screenshots locally and a non-PII step log.


## Authoring fixtures

Driver fixtures are built from rendered pages, because Workday and Ashby forms do not exist in the server's HTML.

1. **Capture.** `apply capture <url> --profile ~/.job-applier/dummy/profile.json` opens the page and saves a snapshot
   each time you press Enter (`q` then Enter finishes). Move through the form by hand between captures. `--once`
   captures once and exits. Only a dummy profile is accepted. Snapshots go to
   `~/.job-applier/captures/<host>/<NN>-<step>.html`, with frames beside them as `.frame-<k>.html`.
   Capture opens a fresh browser profile each time.
2. **Trim.** Copy the snapshot into `test/fixtures/<ats>/` and cut it down to the elements the driver touches.
3. **Add a shim.** Reproduce the behaviour that matters (listboxes, step navigation, validation) in small vanilla JS
   under `test/fixtures/<ats>/shims/`. Once the fixture contains only local resources, remove the capture's
   Content Security Policy meta tag so the shim can run. Never ship vendor JS bundles.
4. **Scan.** `capture` reports PII hits as file, line and pattern. After `git add`, run `npm run pii-scan`.
5. **Commit** only when the scan is clean.

Capturing clears input values, textareas, checked and selected options, and removes scripts, styles, inline handlers and URL
query strings and fragments. It cannot recognise every place a page repeats what was typed (option lists filtered by a
search, custom widgets, visible text), so read the trimmed fixture before committing it.

## Development setup

Requires Node >= 23.6 (native TypeScript type stripping; no build step).

```sh
npm ci
npx playwright install chromium   # needed once, for integration tests
npm run check                     # typecheck + lint + tests with coverage
node bin/apply.ts --version
```

| Script | What it does |
|---|---|
| `npm test` | all tests (unit and integration, which includes one mock ATS flow) |
| `npm run test:unit` / `test:integration` | one Vitest project |
| `npm run e2e:mock` | the four mock ATS flows end to end, offline (see below) |
| `npm run e2e:mock:gmail` | the Greenhouse mock flow with the code mailed through your real Gmail (opt-in) |
| `npm run coverage` | tests with v8 coverage; fails below 100% per file |
| `npm run typecheck` | `tsc --noEmit` (also rejects enums and parameter properties) |
| `npm run lint` | ESLint with typescript-eslint |
| `npm run check` | typecheck, lint and coverage |

### Local mock ATS (R32)

`test/mock-ats/` is a local server on `127.0.0.1` that serves Greenhouse-, Ashby-, Jobvite- and Workday-style
flows built from the sanitized fixtures, with working Submit, Create Account, Sign In and verification-code
endpoints. `npm run e2e:mock` drives each flow through the CLI with the dummy profile: `apply <url>` stops for
questions, `apply resume --answers` answers them with dummy values, Workday creates an account and enters the
mailed code, the run holds at review, and `apply submit --company … --job-id …` submits and enters the code. The
server records each submission (field names only). Screenshots and a report (statuses and paths, no codes and no
mail bodies) go to `test-results/e2e-mock/`.

The dummy profile may click submit, create-account and send-code controls **only** on the mock's own origin: exactly
`http://127.0.0.1:<port>` on the port the harness started (an IPv6 listener on that port is refused). That check is hard-coded in
`src/browser/mock-ats.ts`. The port reaches the engine only as a grant object the harness passes in code; no
option, config or environment variable turns it on. A mock run's browser also blocks every request off the
mock's origin and sends everything except 127.0.0.1 to a proxy that does not exist.

Offline, a fake `orca` (`test/fixtures/orca/fake-orca-mail`) stands in for Gmail. For the real-Gmail variant, the
mock sends the code from your connected account to itself with `orca gmail draft` and `orca gmail send`, subject
`[job-applier mock] Your verification code`, and the normal reader picks it up through a mock-only allowlist entry:

```sh
E2E_GMAIL_ADDRESS=you@example.com npm run e2e:mock:gmail
```

The `apply` bin points at a `.ts` file. Node will not strip types under `node_modules`, so use it from a checkout (`npm link` works); `npm install -g` from a registry does not.

Note: Vitest 4 and ESLint 10 declare support for Node 20, 22 and 24+ (not 23), so `npm ci` prints `EBADENGINE` warnings on Node 23; everything runs fine. Conventions and the coverage rules are in [CONTRIBUTING.md](CONTRIBUTING.md).
