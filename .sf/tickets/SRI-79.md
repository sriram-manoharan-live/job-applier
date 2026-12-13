# SRI-79 — Multi-page application walker for every ATS (R47)

Builds on merged SRI-52/54/55/56 (Workday `navigator.walk`: marker-based `currentStep`, `advance` with
stale-error marking, `withErrors`, one repair pass, `StepFill.advanced`), the guard (`browser/guard.ts`, R15:
dry-run refuses every non-safe class; `submit` needs a gate token), the engine (`engine/run.ts`: `saveStep`
screenshots `NN-<step>.png` and calls `completeStep` per yielded `filled`; `resume = { step, completedSteps }`),
and the single-page Greenhouse / Ashby / Jobvite drivers. Scope: R10, R13, R14, R15, R18, R23, R47.

## Decisions (taken without asking, per the stage rules)

1. **The walker is a library in the engine, drivers keep their `steps()` contract.** New `src/engine/walker/`
   exposes `walkPages(ctx, adapter)`: an `AsyncGenerator<StepResult>` a driver `yield*`s. The engine loop
   (`fill`) is unchanged: each page is yielded as `filled` with `step = <page key>`, so the existing
   `saveStep` gives the screenshot (`NN-<page>.png`) and the atomic state save **before** the walker advances
   (the driver contract already says yield before leaving the page).
2. **Per-driver adapter, shared logic.** `PageAdapter = { identify?(root): Promise<PageIdentity | undefined>;
   fillPage(page, ctx): Promise<StepFill>; fieldsOf?(page) ; errorKey?(node) }`. Generic identification and
   button finding are the defaults; Workday plugs in its markers, automation-ids and `errorMessage`.
3. **Mock ATS (SRI-63) is downstream** (it is blocked by this ticket). The multi-page fixtures go under
   `test/fixtures/multipage/<ats>/` with self-contained shims, shaped so SRI-63 can mount them as flows; this
   ticket does not build the mock ATS.
4. **Generic 4-page SPA is walked by a test-only adapter** (`test/fixtures/fake-driver/multipage.ts`) using the
   existing match/primitives, since the generic driver is SRI-80 (also downstream).
5. **Ambiguous advance button → `needs-input`**, one `PendingQuestion` (`key: walker.advance.<page>`, type
   `select`, options = the candidate buttons' names, never final ones). On resume the saved answer names the
   button; an answer naming a final button is still refused. Never a click on an ambiguous button.
6. **Session loss mid-flow** (URL now matches sign-in/login markers, or a "session expired/timed out" banner) →
   `blocked: login-required` (R18/R20 pause) with "sign in in the window, then `apply resume <appId>`".
7. **State**: add optional `walker: { pageIndex: number; pages: string[] }` to `stateSchema` (still
   `schemaVersion: 1`; optional so old files load). `RunContext.resume` gains `pageIndex?` / `pages?`. The
   engine records it from a new optional `page?: { index: number }` on `filled` results (types.ts).

## Approach — `src/engine/walker/`

- `buttons.ts` — pure `classifyButton(name): 'advance' | 'final' | 'back' | 'ambiguous' | 'other'` from tables:
  advance (Next, Continue, Save and Continue, Proceed, Review, Weiter, Fortfahren, Suivant, Continuer,
  Siguiente, Continuar, Avanti, Volgende, Próximo …), final (Submit, Submit Application, Apply, Send, Finish,
  Complete, Absenden, Bewerben, Envoyer, Soumettre, Postuler, Enviar, Invia …), back (Back, Previous, Zurück,
  Précédent, Anterior …). A name that hits two tables, or a "save" without "continue" (save draft / save and
  exit), is ambiguous. `chooseAdvance(buttons)` → one advance | none | ambiguous (two distinct advance labels, or
  advance + unclassified primary).
- `identify.ts` — `PageSnapshot` (plain data read by a page script in `page-scripts/snapshot.ts`, excluded from
  coverage like `capture/page-scripts`): URL path + hash, step indicator text (`Step N of M`, `aria-current=step`,
  `[data-automation-id=progressBarActiveStep]`), first visible heading, data-automation-id / ARIA landmarks,
  visible field names, visible buttons (name, role, enabled). Pure `identifyPage(snapshot)` → `{ key, index?,
  total?, signature }`; pure `isFinalPage(snapshot)` = review-summary marker OR `step N of N` OR the only
  actionable buttons are final/back — **never button text alone**.
- `transition.ts` — `waitForChange(probe, before, { timeoutMs, settleMs })`: polls (via `settles`) until URL/hash,
  step indicator, or signature differs, or the previous page's fields are detached; spinner (`[aria-busy=true]`,
  `[role=progressbar]`, `.spinner`/loading markers) must be gone and `networkidle` reached (best-effort with its
  own timeout, SPA-friendly). Returns `changed | errors | same` (errors checked each poll).
- `validation.ts` — `collectErrors(root)`: inline `[role=alert]`, `aria-invalid=true` + `aria-errormessage` /
  `aria-describedby`, banners, Workday `errorMessage` (adapter hook); fresh-only via the stale-marker trick
  lifted from `navigator.ts`. Maps each to a field key (by `for`/describedby/container) on this page or an
  earlier page (`pageOfField` from walked pages).
- `walker.ts` — the loop, per page: identify → loop/drift check → `fillPage` → yield `filled` (with page index)
  → final? yield `review` and return → choose advance (ambiguous → needs-input) → guarded click → wait.
  - Errors: fixable (key on this page and the adapter can refill it) → refill once, advance again; key on an
    earlier page → **back navigation** (guarded click of the `back` button until that page's key, refill, then
    advance forward re-verifying each page by read-back), at most once per field; otherwise `needs-input`
    listing the failing fields (label + key). No blind retries.
  - Same page after advance with no error → retry the advance once, then stop (`error`: "stuck on page X").
    A page key seen again going forward (not a back trip) → stop. Hard cap 25 pages → stop cleanly.
  - Final buttons are never clicked by the walker in any mode (review is where the candidate decides); in
    dry-run the guard independently refuses them (`GuardStop('submit')` → engine already maps to review).
  - **Resume**: with `resume.pageIndex = k`, if the identified page index < k (ATS restarted at page 1), re-walk
    the earlier pages in *verify* mode — `fillPage` is idempotent (primitives leave correct values) and repeater
    adapters reconcile rather than add (R13) — then continue at k. Asserted: no duplicate repeater entries.
  - Conditional pages and zero-required-field pages are just pages: identified, filled (possibly nothing),
    screenshotted, advanced.

## Driver changes

- **Workday** (`drivers/workday/navigator.ts`): `walk` becomes a `walkPages` call with a Workday adapter
  (identify by step markers / `currentStep`, `next` selector, `errorMessage` errors, `withErrors`, `advanced`
  pass-through). Existing Workday unit/integration tests must stay green unchanged in behavior.
- **Greenhouse / Ashby / Jobvite**: after filling the current page, if the page is not final and shows an
  advance button, walk on; single-page forms are detected as final immediately → same results as today.
  Their existing tests stay green; Jobvite keeps its `details/questions/voluntary` step names on page 1.

## Fixtures (synthetic only, `test/fixtures/multipage/`)

- `workday/` — 7-step flow (account guest → my-information → my-experience → application-questions →
  voluntary-disclosures → self-identify (conditional: only when country = US) → review), reusing the existing
  Workday step pages via a `?flow=multipage` switch in `shims/workday.js`.
- `jobvite/` — 3-step (details → questions → EEO → review summary), "Continue" buttons.
- `greenhouse/` — main form + extra questions page (sponsorship follow-up page only when "requires
  sponsorship = Yes"), final "Submit Application".
- `generic/spa.html` — 4 hash-routed pages (`#/1..#/4`), validation-after-Next on page 2 (`?inject=page2`),
  `?lang=de` (Weiter / Zurück / Absenden), `?ambiguous=1` (Next + "Continue to partner site"), `?loop=1` (Next
  does nothing), `?pages=30` (cap), `?restart=1` (resume lands on page 1), `?expire=2` (redirect to sign-in),
  a repeater ("Add another") on page 3. Every shim records `window.fixture.clicks` and the server records any
  POST, so "final never clicked" is asserted both ways.

## Tests (100% per-file coverage, all tagged `[R47]`)

- Unit `test/unit/walker/`: `buttons.test.ts` (advance/final/back/ambiguous tables incl. Weiter, Suivant,
  Siguiente, Absenden, Envoyer, "Save and Exit", "Save & Continue"), `identify.test.ts` (step indicator, hash,
  heading, automation-id, final markers incl. "not from button text alone"), `transition.test.ts` (fake probe:
  URL change, indicator change, detach, spinner, timeout, errors), `walker.test.ts` with a fake adapter/probe
  (loop retry-once-then-stop, 25 cap, back navigation, needs-input mapping, session expiry, resume
  reconciliation), `schema` round-trip for `walker` state.
- Integration `test/integration/multipage.test.ts` (Chromium, fixture server, real guard, real engine): every
  fixture walked to `review` in dry-run with exactly one screenshot per page; validation on page 2 fixed or
  `needs-input`; conditional page appears/disappears; ambiguous → needs-input and nothing clicked; loop and cap
  stop cleanly; session expiry → blocked; kill mid-flow (close browser after page 2) then `resume` → continues
  at page 3, repeater has one entry; final buttons never clicked (clicks log + no POST).
- Re-run the full existing suite (Workday, Greenhouse, Ashby, Jobvite, engine, resume).

## Risks

- Refactoring Workday's navigator onto the shared walker can regress subtle behavior (stale errors, server-side
  re-render back to an earlier step). Mitigation: keep Workday-specific hooks, run its suites first.
- Over-eager advance classification on real portals ("Apply" as advance on job pages). Final wins over advance
  in conflicts and anything doubled is ambiguous → asks, never clicks.
- `networkidle` is unreliable on SPAs with polling; it is best-effort and bounded, the real signal is the page
  change.
- Size: this is a broad ticket; keep each driver's change to the adapter hook and avoid touching field logic.

## Implementation notes

- Unfixable validation errors now end at `needs-input` naming the fields for every driver, Workday included
  (it used to stop at review); the affected Workday tests were updated to say so.
- Sign-out mid-flow is checked on the page the walker lands on (Workday: the account step after the first
  page; DOM: session-expired text or a sign-in form).
- The engine redacts step names before storing them: walker page keys come from headings, which can hold a
  profile value. Redacted keys only cost a resume its draft shortcut (it re-walks from page 1).
- Drivers that still yield `review` themselves are read up to it by `pageFill`; a page's fill ends with its
  question (Ashby restructured so nothing follows the `needs-input` yield).

## Advisor review (Opus)

Applied: the walker checks the page again before retrying a stuck Next or refilling after errors (a page
that moved on is not filled or clicked twice); errors count only when two reads in a row show them (an
alert just before a page change is no error); a page with nothing to fill is yielded as its own step
(screenshot, saved pages) and names its errors; resumed pages keep their prefixed section names; the
"which button continues" question names the page by number, not its heading (no profile data in state).

Declined, for SRI-80: native `type=submit` Next buttons (guard advance intent), pages that share headings
with no step indicator (field fingerprint in the key), re-checking a button's name at click time, the
body-text step indicator. Ashby has no multi-page form to fixture today.
