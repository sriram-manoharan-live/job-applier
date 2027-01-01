# Job Applier

Job Applier: given a job link (LinkedIn post/job URL or the employer's applicant-tracking page), open the application, fill every field from the candidate's saved profile and resume, handle email verification codes via the candidate's Gmail, and stop at the final review step for the candidate to submit.

Applicant tracking systems to support (one driver each, behind a common interface):
- Workday (*.myworkdayjobs.com): account sign-in/creation per tenant, multi-step form (My Information, My Experience with resume upload/autofill, Application Questions, Voluntary Disclosures, Self Identify, Review). Fields carry data-automation-id attributes.
- Ashby (jobs.ashbyhq.com): single-page form.
- Greenhouse (boards.greenhouse.io / gh_jid on company sites, often an iframe).
- Jobvite (company career pages with ?p=job/<id>/apply, jobs.jobvite.com).
- iCIMS (careers-<co>.icims.com/jobs/<id>/<slug>/job, often framed in the employer's careers page as `icims_content_iframe`):
  email login with an account per portal (the Workday account rule), then profile, job questions, voluntary
  self-identification and an electronic signature. The signature and the portal's consents are never filled by the tool:
  the run stops at review on the signature page and you sign in the window.
- SmartRecruiters (jobs.smartrecruiters.com postings and oneclick apply; the privacy consent is asked once per company, the profile import is never used).
- Payroll suites (R49), on the driver kit: UKG Pro Recruiting (recruiting[2].ultipro.com, `OpportunityDetail?opportunityId=`;
  candidates sign in on UKG's own sign-in host first), ADP Workforce Now (workforcenow.adp.com `recruitment.html?cid=…&jobId=…`;
  Apply asks for a name and email that ADP mails a code to), Paylocity (recruiting.paylocity.com `/Recruiting/Jobs/Details/<id>`,
  no account) and Dayforce (jobs.dayforcehcm.com `…/jobs/<id>`; "Apply without an Account" is taken first). Signatures and
  consents (SMS, attestations) are always left to you.
- SAP SuccessFactors (R49): hosted career sites (career<N>.successfactors.com|eu, career<N>.sapsf.com|eu,
  `career?company=<id>&career_job_req_id=<n>`, or the older `sfcareer/jobreqcareer?jobId=<n>&company=<id>`) and Recruiting
  Marketing sites on the employer's own domain (found by their page; the run stops at their Apply Now, which it never
  presses: press it yourself, or give the hosted link). Account-based: the Workday rule applies, and a reCAPTCHA on the sign-in is yours to solve. The data privacy statement is
  asked once per company (`data privacy consent <company id>` in your answers) and accepted from then on; a "No" leaves it
  to you at review. E-signatures are always yours.
- SMB and staffing pack (R54), on the driver kit: Zoho Recruit (`<company>.zohorecruit.<tld>/jobs/<Board>/<id>/…`; "I'm
  interested" opens the form), Manatal (`www.careers-page.com/<company>/job/<id>`), Comeet (`www.comeet.com/jobs/…/<position>`;
  the form is in Comeet's own frame), Freshteam (`<company>.freshteam.com/jobs/<id>/…`; its reCAPTCHA stops the run for you),
  Paycom (`paycomonline.net/v4/ats/web.php/portal/<key>/jobs/<id>`; Apply creates an account first), Paycor
  (`recruitingbypaycor.com/career/JobIntroduction.action?clientId=…&id=…`, often framed on the employer's site), ClearCompany
  (`<company>.clearcompany.com/careers/jobs/<id>`, and the `apply.clearcompany.com/<company>?jobId=…` board links that
  `<company>.hrmdirect.com` now redirects to), ApplicantPro (`<company>.applicantpro.com/jobs/<id>`; "Continue with email"
  verifies the address with a code), and the staffing portals Bullhorn (its open-source career portal, on agencies' own
  domains) and CEIPAL (its career portal; the guest form, never "Easy Apply", which registers you). Bullhorn and CEIPAL have
  no URL rule: they are recognised by their pages. Terms boxes, typed captchas, signatures and consents are left to you.
- Others (e.g. hackajob, LinkedIn wrapper links): resolve to the underlying ATS link; if it needs a login the tool cannot do, stop and ask.

Test links provided by the author:
1. https://jobs.ashbyhq.com/lyzr/4eebecc9-5d3c-4033-b0c3-bd0624abb272/application
2. https://opentrons.com/about/jobs?p=job/ohFaBfwr/apply (Jobvite)
3. https://www.ordergroove.com/jobs/?gh_jid=8752556002 (Greenhouse)
4. https://hackajob.com/job/ab0fc12a-e8b8-11f1-b4a8-0a05e249917d-staff-software-engineer-forward-deployed
5. https://nvidia.wd5.myworkdayjobs.com/en-US/NVIDIAExternalCareerSite/job/US-CA-Santa-Clara/Senior-Software-Engineer--Agentic-Engineering_JR2018162 (Workday, NVIDIA; account required)
6. https://salesforce.wd12.myworkdayjobs.com/en-US/External_Career_Site/job/California---Palo-Alto/Senior-Member-of-Technical-Staff---AI-Research--SMTS-_JR371465 (Workday, Salesforce; account required)

Links 5 and 6 replace the author's two Workday postings (Pune AP Analyst JR-0111903, NY Remote Principal SDE JR-0112177), which closed. They were chosen in SRI-96 on 2026-12-13 from the employers' public careers pages. Postings close, so a dead link is expected sooner or later: replace it the same way.

Hard rules (non-negotiable):
- Testing uses DUMMY data only: ~/.job-applier/dummy/profile.json (has "dummy": true) and ~/.job-applier/dummy/resume.pdf. With a dummy profile the tool runs in dry-run: it fills everything up to the final submit/review step, screenshots each step, and NEVER clicks submit and NEVER creates an account or triggers a verification email. These are real employers' live postings.
- Real submission happens only with the real profile and an explicit per-application confirmation from the candidate.
- Personal data never goes into git: profiles, resumes, screenshots of filled forms and application logs live under ~/.job-applier (chmod 700), outside the repo; the repo gitignores them and a test fails if fixtures contain anything that looks like personal data.
- Email verification codes are read from the candidate's Gmail through Orca's Google connector (orca gmail search / orca gmail read), only messages from the ATS sender, only the code.
- CAPTCHAs / bot checks / login walls: stop and ask the candidate (decision), never try to bypass.
- No automated LinkedIn login; resolve LinkedIn links by following public redirects only.

Engineering: TypeScript on Node 23, Playwright for the browser, deterministic scripts (the `apply` CLI: resolve, detect, fill, review, submit), per-application resumable state, screenshots per step. Tests run against saved, sanitized HTML fixtures of each ATS served locally (no live sites in unit tests), 100% line/branch/function coverage. Live QA = dry runs against the six test links above, recording screenshots locally and a non-PII step log.

## Role profiles

A candidate who applies for different kinds of roles keeps one profile per role on a shared base (R55):

```
~/.job-applier/profiles/base/profile.json      person, contact, address, links, work authorization, education, voluntary
~/.job-applier/profiles/base/answers.json      answers that do not depend on the role (contact, authorization, demographics)
~/.job-applier/profiles/<role>/profile.json    title, headline, summary, experience, skills, location, own resume / coverLetter, overrides
~/.job-applier/profiles/<role>/answers.json    that role's answer bank
```

A run uses the base deep-merged with the role (objects merge, arrays and values of the role replace the base's),
validated as a whole; an error names the file and the field path, never the value. Answers are looked up in the role
first, then the base, and an answer given during a run is saved to the role, or to the base for a question about the
person. If either layer has `"dummy": true`, the whole run is dry-run.

- `apply profile list | create <name> | copy <from> <to> | rename <from> <to> | delete <role> | default <role>`
- `apply <url> --role <role>` (default: `defaultRole` in `config.json`); `apply resume <appId>` uses the application's own role.
- `apply portal [--role <role>]`: the **Apply** page takes a job URL and a role (pre-selected to the default) and starts a
  run that stops at review; the board shows and filters applications by role; the profile and answers editors work
  per role and can copy answers between roles.
- **Several at once**: the portal fills up to `portal.maxConcurrent` applications at once (`config.json`, default 3,
  at most 6), each in its own browser window. A run waiting at review does not count; more runs queue, with their
  place shown. Two runs on the same ATS site, or two real applications, wait for each other. **Running now** (on Apply
  and Applications) lists every queued, filling or at-review run with **Open window** and **Cancel**, and so does any
  message that something is running. Cancel closes the run's window and records it `cancelled`; nothing is submitted,
  and you can resume it later. From a terminal: `apply status` lists the runs going first, `apply cancel <appId>`
  stops one. A run whose process died is marked `interrupted` (resumable) when the portal or `apply status` starts.
- **First run**: `apply portal` starts even with no profile. With no role yet, the Profile page offers "Create your
  first role" (it becomes the default); with an unfinished profile it lists the missing sections. `apply import resume`,
  `apply import linkedin` and `apply setup` work on an empty or unfinished profile and propose what your sources say
  (name, contact, links, education, experience, skills). Work authorization, sponsorship and voluntary (EEO) answers
  are never imported or guessed: you give them on the Profile page. Until the profile is complete, `apply <url>` and the
  Apply page refuse, naming the missing paths (never a value). A role without its own `resume.pdf` (nor the base's)
  uses `~/.job-applier/resume.pdf`, the file `apply import resume` reads.
- A single `~/.job-applier/profile.json` from before roles is migrated on first use into `base` + the role `default`
  (validated first; the old file is kept as `profile.json.migrated`). `--profile <file>` still runs with one file.

## Importing your LinkedIn data export

LinkedIn is never logged into or scraped. Instead, request your own export (LinkedIn → Settings → Data privacy → Get a
copy of your data), keep it **outside this repo**, and run:

    apply import linkedin ~/Downloads/Basic_LinkedInDataExport.zip   # or the unzipped folder

- It reads `Profile`, `Positions`, `Education`, `Skills`, `Email Addresses`, `PhoneNumbers` and, if included,
  `Job Applications` and `Saved Jobs` (every file is optional; column names may vary). The export is read in place;
  `--copy` keeps a private (0700) copy under `~/.job-applier/imports/`, `apply import prune` deletes everything there.
- Your applied jobs are added to the board as **applied elsewhere** (skipping ones already tracked, by job link or
  company and title). `--no-applications` skips them. Saved jobs are only counted.
- Profile changes (new or changed experience, education, skills, links, name and contact) are only *proposed*: the CLI
  asks about each one (or `--accept all|<ids>`), and the portal's Profile page lists the rest to accept or dismiss.
  Accepted changes go through the normal profile save (validated, previous version kept as `profile.json.bak`).
- LinkedIn job links in the tracker are still resolved only through the public page (`apply resolve`).

## Importing your resume

Put your resume PDF at `~/.job-applier/resume.pdf` (or pass a path) and run:

    apply import resume [resume.pdf]      # or the "Import resume" button on the portal's Profile page

- **Where it goes.** The PDF's text is extracted on this machine, then the resume is sent to a model to read, only on this
  command or button press (the CLI says so first). Nothing is sent otherwise, and nothing is stored but the proposal.
  - `anthropic` (default): the Claude API, model `claude-opus-5-5` at `high` effort, the PDF sent inline. Sign in with
    `ant auth login` (no key to create) or set `ANTHROPIC_API_KEY`; this tool never reads, stores or prints a key.
  - `claude-code`: headless `claude -p` with no tools, using your Claude Code sign-in (no API key). It gets the
    extracted text, not the file.
  - Choose in `~/.job-applier/config.json`: `{ "llm": { "provider": "anthropic", "model": "claude-opus-5-5", "effort": "high" } }`,
    or for one run `--provider anthropic|claude-code`.
- **Every value is checked against the resume.** The model must quote the words each value came from; a value whose
  quote is not in the PDF's own text (or that is not inside its quote) is dropped, and you are told how many.
- **Nothing is applied until you accept it.** Changes are proposed like the LinkedIn import (`--accept all|<ids>`, or the
  portal's panel, which shows each change with the resume's words). Gender, race, veteran, disability, work
  authorization and your saved answers are never read from the resume and never changed by an import.
- The proposal (values and quotes) waits in `~/.job-applier/imports/resume-proposal.json` (0600) until decided;
  `apply import prune` removes it. Resume text is never written to logs.

## AI-drafted answers to application questions

When a run stops because the form asks something your profile and saved answers do not cover, a model can draft the
answers for you to approve:

    apply draft <appId>                   # or "Draft answers" on the application's page in the portal
    apply <url> --draft                   # draft at once if the run stops at needs-input, then resume
    apply resume <appId> --draft          # draft, approve, type the rest, then resume

- **Drafts only from your own material**: your profile (without contact details, demographics or work authorization),
  your saved answers, `~/.job-applier/resume.pdf` and the newest LinkedIn export copy (`apply import linkedin --copy`).
  The question, its options and help text come from the employer's page and are sent as data the model is told to
  ignore instructions in. The model has no tools and answers in JSON only.
- **Every draft is checked.** Each one must quote your sources word for word; a chosen option must be one of the
  field's own options; a draft with no verifiable quote, low confidence, or a value the field does not take goes back
  to you as "needs you", with no proposed answer.
- **Never drafted**: gender, race, ethnicity and other voluntary self-identification, disability, veteran status, work
  authorization and sponsorship, criminal history, attestations, agreements and signatures, salary and compensation,
  and file uploads. These questions are not sent to the model at all; you answer them (or save the answer once).
- **Nothing is filled or submitted until you approve it.** You accept, edit or reject each draft (`--accept
  all|<keys>` without a terminal). Accepted and edited answers are saved to your answers bank, for the role the
  application uses, and labelled "AI draft, approved by you" in the portal; later applications fill them like any
  saved answer. A rejected draft is dropped.
- **Cost**: before a batch you see the token count and price estimate and are asked to confirm (`--yes` skips the
  question). `llm.maxDraftCostUsd` in `config.json` caps one batch (default `2`); `llm.pricing` overrides the price per
  million tokens. With the `claude-code` provider the use counts against your Claude plan instead.
- Drafts wait in the application's folder (`applications/<appId>/drafts.json`, 0600). Prompts, quotes and answers are
  never logged; only counts, tokens and timings are shown.

## Setup wizard and live AI answers (R56)

The model can do most of the typing, from your own material only. AI answers are filled at once, but **a real submit
waits until you have reviewed every AI answer it uses** (R46 is now "review before submitting").

    apply setup --roles "Software Engineer Lead,Engineering Director" [--resume resume.pdf]
    apply setup --role lead [--title "Engineering Lead"] [--description role.txt]   # draft the role profile and ~80 common answers
    apply answers review --role lead [--accept all]                              # accept, edit or reject AI answers
    apply <url> --ai          # answer unknown questions with Claude during the run (or set llm.liveAnswers: true)
    apply <url> --no-ai       # never, for this run

On Profile, choose **Create role profiles from my resume** to draft several roles from the same PDF.
The portal uses `~/.job-applier/resume.pdf`. The CLI also accepts a different PDF for this import.
Review the shared changes and choose which roles to save. Shared changes affect existing roles too.
Use **Manage roles** on Profile, Answers or Apply to create, rename, copy, delete or set the default.
Choose another default before deleting the current one.

- **Setup wizard**: from `resume.pdf` (sent to the API as a PDF), the LinkedIn export copy, your profile and the role's
  title and description, Claude drafts the role's headline, summary and skills (a proposal you accept in the terminal
  or on the portal's Answers page) and pre-answers a bank of about 80 common questions: years with each listed skill,
  leadership and team size, notice period, relocation, remote preference, project highlights and more. Answers you
  already saved are never overwritten.
- **Live answers**: when a form asks something with no saved answer, the question goes to Claude with the page's text,
  the role profile and your sources; the answer has the field's own type (one of the options, yes/no, a number, a
  date or text), is filled, and is saved to the selected role under the question's key, so the next application fills
  it with no model call. Questions about a specific employer ("Why do you want to work at X?") are saved for that
  employer only, and only serve as a starting point elsewhere.
- **Truthfulness**: every answer must quote your sources word for word, and a claim checker refuses skills, employers,
  degrees, numbers and years the sources do not back. Anything that fails goes back to you as a question. The never-
  drafted list above applies unchanged; salary is filled only from a figure you saved.
- **Review**: `apply answers review`, the portal's Answers page (AI answers panel: Accept / Edit / Reject / Accept all
  shown), or the review window's own prompt, which lists the unreviewed AI answers before asking for the company and job
  ID. AI answers are outlined in the run's screenshots and marked "AI answer, not reviewed yet" in the run report. An
  answer edited after the form was filled needs `apply resume <appId>` to refill before submitting.
- **Claude API**: `claude-opus-5-5`, adaptive thinking with effort `high` for setup and `medium` for live answers
  (`llm.setupEffort`, `llm.liveEffort`), structured outputs validated with zod, prompt caching on your sources, and the
  server-side refusal fallback. Credentials: `ant auth login`, `ANTHROPIC_API_KEY`, or an API key saved in the macOS
  Keychain under the service `job-applier.anthropic-api-key` (account `job-applier`). Budgets: `llm.maxSetupCostUsd`
  (default 5) per setup and `llm.maxApplicationCostUsd` (default 1) per application. Each call's token counts and cost
  are appended to `llm-usage.jsonl` (0600) with no application ID, question, answer or name.
- Provenance (`source: "ai"`, reviewed or not, model, date, verified quotes) is kept in `answer-sources.json`; company
  answers in `profiles/<role>/company-answers.json`. An opt-in smoke test calls the real API:
  `JOB_APPLIER_LIVE_LLM=1 npx vitest run test/integration/llm-live.test.ts`.

## Assisted apply on job boards (R52)

Indeed Apply, LinkedIn Easy Apply, ZipRecruiter, Glassdoor, Dice and Wellfound only take some applications on their own
site, and their terms forbid bots. On those boards the tool never clicks, types, scrapes or submits anything, never logs
in, and never stores their cookies or credentials. It helps you apply there yourself instead:

    apply https://www.indeed.com/viewjob?jk=…            # asks first on a terminal; --assisted says yes up front

- Indeed and LinkedIn links are fetched once, without cookies, to look for **Apply on company site**. When there is
  one and it leads to a supported ATS, the normal flow runs. Other boards' links are not fetched at all.
- Otherwise the job page opens in your own default browser, and the application is tracked at review.
- In the portal (`apply portal`), the application's **Assisted apply** panel lists your contact details, links, work
  authorization and sponsorship, years of experience, salary and cover letter (when saved), the resume's location and
  your other saved answers, each with a **Copy** button. Type a question the board asks to save your answer to the
  profile, or have Claude draft one from your own sources; a draft is saved only once you accept or edit it.
- After you submit on the board, click **I applied** (or run `apply mark <appId> applied`). The portal's Apply page
  does all of this when you give it a job board link.
- `apply mail sync` reads each board's confirmation, "viewed", interview and rejection mail. A board's shared sending
  domain never proves who the employer is, so a rejection or offer from a board waits in `apply mail inbox` for you.
- Limits: like imported LinkedIn applications, these entries live only in `tracker.json`, so rebuilding the tracker
  loses them. Board page layouts change, so the company-site check may miss a link; when that happens you still get
  assisted mode.

## Guided real application (R34)

Your real profile on a job you choose. You decide every step; any of them can be declined, and nothing is sent without
your explicit confirmation (R17). Nothing here prints a profile value, so an agent driving the terminal never sees one.

1. **Put your real profile in place** (`~/.job-applier/`, or a role: `apply profile create <name>`), then check it:

       apply profile check [--role <name>]

   Prints `profile: valid|invalid|unreadable`, `kind: real|dummy`, the field paths of any problem, `resume: ok|missing|not-a-pdf`
   and how many answers are saved, never a value. Exit 0 only for a valid real profile with a PDF résumé.
2. **Give the job link** and run it live: `apply <url> --live`. The run fills what it can and stops with the questions it
   cannot answer (exit 10).
3. **Answer each question yourself**: `apply resume <appId> --answers answers.json --live`. The answers are saved to the
   profile for next time.
4. **Review.** The browser window stays open at review with screenshots of every step. Submit in either of two ways:
   click **Submit yourself** in the window (the run notices the site's confirmation and records it as submitted by you),
   or run `apply submit <appId>` and retype the company name and job ID. Closing the window without submitting is recorded
   as `declined`; nothing is sent.
5. **Workday and iCIMS**: a tenant account is created only after you answer `yes` to the prompt. The generated password goes into the
   macOS Keychain (`job-applier:<tenant-host>`), and the verification code is read from your Gmail through Orca.
   UKG, ADP, Dayforce and SuccessFactors (R49), and Paycom and ApplicantPro (R54), follow the same rule (a dry run fills the
   account form and stops at `blocked: account-required`).
   Their hosts serve every employer, so the Keychain item is `job-applier:<host>/<tenant>`.
6. **Record the outcome:** `apply report <appId>` prints the ATS, statuses, audit outcomes (`submitted` by `tool` or
   `candidate`, `blocked`, `declined`) and the absolute paths of the screenshots on this machine, with no profile value,
   company name, job title or URL. That is all a QA report should carry.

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

## Unknown portals and new drivers (R48)

- **Generic driver.** When no driver matches a link and the page (or exactly one frame in it) holds an application
  form, `apply <url>` uses the conservative generic driver. It fills only what it can match with high confidence (a
  saved answer for that exact label, or one exact profile match, through a native control), walks the pages, and
  stops at review, at an account wall, and at anything ambiguous (a label used twice, a custom widget or two possible
  values on a required field). The review summary lists what it filled and what it left blank. It never submits.
- **Unknown-portal report.** `apply capture <url> --report --profile <dummy>` saves
  `~/.job-applier/captures/<host>/<NN>-report.json`: the form's labels, control kinds, which profile value each label
  maps to, and its buttons, with no values. Share it so a dedicated driver can be added.
- **Driver kit.** A driver is a declarative `AtsSpec` (`src/drivers/kit/spec.ts`: URL rules, DOM markers and embed
  slots, field map, review markers, advance/final/dangerous buttons, verification senders, account-wall markers) plus
  hooks for custom widgets, built with `defineDriver(spec, hooks)`. Greenhouse is built this way. `apply new-driver
  <name>` scaffolds a spec, driver, fixture, mock-ATS flow stub and tests, and prints the remaining manual steps.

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

`test/mock-ats/` is a local server on `127.0.0.1` that serves Greenhouse-, Ashby-, Jobvite-, Workday-, SmartRecruiters-, iCIMS-, UKG-, ADP-,
Paylocity-, Dayforce- and SuccessFactors-style flows, and the R54 pack's (Zoho Recruit, Manatal, Comeet, Freshteam, Paycom, Paycor, ClearCompany,
ApplicantPro, Bullhorn and CEIPAL), built from the sanitized fixtures, with working Submit, Create Account, Sign In and
verification-code endpoints. `npm run e2e:mock` drives each flow through the CLI with the dummy profile: `apply <url>`
stops for questions, `apply resume --answers` answers them with dummy values, Workday, iCIMS, UKG, ADP, Dayforce, SuccessFactors, Paycom and
ApplicantPro create an account and enter the mailed code (iCIMS's e-signature is typed by the harness as the candidate), the run holds at review, and `apply submit --company … --job-id …` submits and enters the code. The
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
