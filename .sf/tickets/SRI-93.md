# SRI-93 — Ashby: reCAPTCHA detector flags the invisible badge as a challenge

## Problem
`src/browser/challenge.ts` returns `captcha` when the main document contains any
`iframe[title*="recaptcha" i], iframe[src*="/recaptcha/"], .g-recaptcha`, visible or not. Ashby loads
invisible reCAPTCHA on its ordinary form (a `.grecaptcha-badge` anchor frame with `size=invisible`, plus
a hidden `bframe` challenge frame parked off-screen). In the Lyzr live dry run that stopped the run with
`blocked:captcha` (exit 20) right after the resume step. The screenshot shows a normal form with
resume.pdf attached and no visible challenge. Expected: the link reaches review.

Second issue (from the ticket comment): the same run logged `resume` as `mismatch` even though the
screenshot shows `resume.pdf` attached. The confirmation selector `.ashby-application-form-file-name`
(`src/drivers/ashby/selectors.ts`) is a guess that probably does not match the live DOM, so
`fillFile` never sees the name.

## Decision (taken without asking, per the stage rules)
Narrow the detector. reCAPTCHA counts as a stop only when a person would actually see it. These are
**ignored**:
- anything inside `.grecaptcha-badge` (the invisible/v3 badge, which is visible as a logo but is not a challenge);
- anchor frames whose `src` has `size=invisible`, and `.g-recaptcha[data-size="invisible"]` containers;
- frames or widgets that are not rendered: `display:none`, `visibility:hidden`, zero size, or fully
  off-screen. Google parks the idle `bframe` at `top:-10000px`, so `:visible` alone is not enough.

These **still stop** the run with `captcha`: a visible checkbox widget (`.g-recaptcha` or an anchor
frame with normal/compact size), and a visible challenge popup (`bframe` shown on screen). That
covers an invisible captcha that escalates to an image challenge.

Why this approach: it matches the ticket's suggestion and the comment's selector analysis. Only the
case that wrongly stops runs is loosened, and every real, on-screen challenge still stops.

## Approach
1. `src/browser/challenge.ts`: replace the reCAPTCHA `count()` with a `locator(...).evaluateAll(...)`
   that keeps only candidates that are:
   - not inside `.grecaptcha-badge`;
   - not invisible-size (`src` with `size=invisible`, or `data-size="invisible"`);
   - rendered with a non-zero box, with no `display:none` or `visibility:hidden` (`checkVisibility`
     with a computed-style fallback);
   - intersecting the document area, so off-screen frames are excluded.

   The check is a small pure predicate run in the page. The other detector branches (Cloudflare, 429,
   interstitial headings, login wall) stay unchanged.
2. Ashby resume confirmation: during implement, open the live Lyzr link read-only. This is a dry run:
   set the file on the input, read the DOM around the resume entry, and never click submit. Use it to
   find the element that really shows the accepted file name. Update `selectors.fileName` to match.
   If the live markup has no stable class, confirm against the resume field entry itself, scoped to
   that entry with `.first()` so the `innerText` read is strict-mode safe. Mirror the real markup in
   `test/fixtures/ashby/shims/app.js`.
   - If the live page cannot be reached, fall back to the entry-scoped confirmation, which does not
     depend on class names. Note this in the stage note.

## Files
- `src/browser/challenge.ts`: visibility-aware reCAPTCHA check.
- `src/drivers/ashby/selectors.ts`, and possibly `src/drivers/ashby/fields.ts`: resume confirmation.
- `test/integration/challenge.test.ts`: new cases.
- `test/fixtures/ashby/shims/app.js` (and/or `application.html`): add Google-shaped invisible reCAPTCHA
  markup (a badge with an anchor iframe at `/recaptcha/api2/anchor?...&size=invisible`, and an idle
  bframe at `top:-10000px; visibility:hidden`), served locally with no network. Also add the real
  resume-confirmation markup.
- `test/integration/ashby.test.ts` or `ashby-edges.test.ts`: end-to-end cases.

## Tests (one or more per acceptance point)
- **Unit/integration, detector, not flagged** (`detectChallenge` returns `undefined`):
  - the invisible badge (`.grecaptcha-badge` + `size=invisible` anchor);
  - the idle off-screen bframe;
  - `display:none`, `visibility:hidden` and zero-size reCAPTCHA iframes;
  - `.g-recaptcha[data-size="invisible"]`.
- **Detector, still flagged** (`captcha`):
  - a visible checkbox widget (`.g-recaptcha` with a normal anchor iframe);
  - a visible bframe challenge popup on screen;
  - the badge page once its bframe becomes visible, which is the escalation case.

  The existing rows (bare `<iframe title="reCAPTCHA">`, `challenge.html` → `challenge`) keep passing.
- **Ashby end to end**: the fixture form carries the invisible badge and an idle bframe. The dry run
  reaches `review` (not `blocked:captcha`), and the resume field status is `filled`, not `mismatch`.
- **Ashby regression**: a fixture variant that shows a visible reCAPTCHA checkbox still stops with
  `blocked` / `captcha` (exit 20).
- **Resume confirmation**: an upload whose name appears in the real confirmation markup → `filled`.
  The existing "file name already shown" skip behaviour keeps passing.

## Risks
- **Off-screen heuristics:** a site could render a real challenge partly off-screen. Mitigation: only
  a fully off-screen frame is excluded, so any overlap with the document counts.
- **Timing:** an invisible captcha escalates only on submit, which the tool never clicks, so it is out
  of reach. The detector still catches it if it shows up earlier.
- **`checkVisibility`:** available in the Chromium that Playwright ships. Keep a computed-style fallback.
- **Live DOM inspection:** must stay read-only. No submit, no account, and the guard stays on. If the
  Ashby resume markup cannot be confirmed live, the entry-scoped confirmation is the fallback. Final
  verification is SRI-91's live QA, which this ticket blocks.
- **Scope:** only the reCAPTCHA branch and the Ashby resume confirmation change. Other ATS drivers are
  untouched.
