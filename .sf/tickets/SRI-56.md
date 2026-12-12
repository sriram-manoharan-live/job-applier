# SRI-56 — Workday account gate: sign-in, create-account (live only), Keychain, guest apply, full flow

Builds on merged SRI-52 (navigator `walk`, step registry, `account.ts` is a `notImplemented` stub at order 0,
marker `signInContent`), SRI-54 (My Experience reconciliation), SRI-55 (questions → Review terminal), SRI-38
(`createTenantKeychain` with `job-applier:<host>` service + `Logger.addSecret`, `generateTenantPassword`) and SRI-51
(`readVerificationCode` returning `kind: 'link'` with sender/subject, Q5 wording in `submission/session.ts`).
Scope: R14 (account step), R15, R20, Q1, Q5.

## Decisions (taken without asking, per the stage rules)

1. **Account services reach the driver only in live mode.** New optional `RunContext.account?: AccountServices`
   (`src/types.ts`): `{ keychain: TenantKeychain; confirmCreate(tenantHost): Promise<boolean>;
   verificationEmail(since: Date): Promise<EmailCodeResult> }`. The engine (`src/engine/run.ts` `fill`) builds it
   only when `options.mode === 'live'` and the profile is not dummy: keychain = `createTenantKeychain({ logger })`
   created lazily (so non-macOS / dry-run never touches Keychain), `confirmCreate` = a y/N line prompt via
   `options.io` (`createLineAsker`), absent io → always `false`; `verificationEmail` = `readVerificationCode` with
   the driver's senders and `deps.emailClient`. Dry-run never gets these, so it structurally cannot read or write
   the Keychain or create an account (belt and braces with the guard).
2. **Guard refuses the sign-in in dry-run.** Add `'sign-in'` to `ActionClass`; Workday `dangerousActions` gets
   `{ class: 'sign-in', selector: '[data-automation-id="signInSubmitButton"]' }`. The guard already refuses any
   non-safe class in dry-run and allows non-submit classes in live, so no guard logic change (only the union, and
   any exhaustive switches/labels over `ActionClass` — check `grep ActionClass`). In dry-run the step fills the
   shown form with dummy values, then tries the guarded Sign In click, catches `GuardStop('sign-in')` and returns
   `blocked: account-required`. The "Create Account" submit is already `create-account`.
3. **A step may leave the page itself.** `StepFill` gains `{ fields, advanced: true }`: the navigator yields
   `filled` and skips its own Next click (sign-in / create / guest use their own buttons). Small change in
   `navigator.ts` + `steps/types.ts`. `StepContext` gains `mode`, `tenantHost` (from `ctx.target.applyUrl` hostname)
   and `account` (pass-through).
4. **Dummy values in dry-run**: email = profile email (the dry-run profile is the dummy one), password = a fixed
   non-secret placeholder string (constant in the step); never a Keychain read.

## Approach — `src/drivers/workday/steps/account.ts`

Real `WorkdayStep` (`name: 'account'`, order 0, marker `signInContent`), selectors map (automation ids + ARIA
fallbacks): `email`, `password`, `signInSubmitButton`, `createAccountLink`, `verifyPassword`,
`createAccountCheckbox`, `createAccountSubmitButton`, `guestApply` (role button /apply (manually|as guest)|continue
as guest/i — must not match the guard's dangerous regexes), `errorMessage`. Its `fill`:

1. **Guest apply offered** (`guestApply` visible) → guarded click (safe in both modes), wait for marker gone →
   `{ fields: [{ key: 'account', status: 'skipped', reason: 'guest apply' }], advanced: true }`.
2. **Dry-run** → fill whichever form is shown (sign-in: email + password; create-account: email, password,
   verifyPassword) with dummy values via `fillText`; never navigate between them; guarded click of the form's submit
   → `GuardStop` → `blocked: { reason: 'account-required', detail: 'Workday needs a candidate account for <host>;
   dry-run filled the sign-in fields but does not sign in or create accounts.' }`. If the guard somehow lets it
   through (it must not), throw.
3. **Live, no `account` services** → `blocked: account-required` ("sign in in the browser, then resume").
4. **Live, Keychain has a password** → switch to the sign-in form if the create form is shown, fill email +
   password, guarded Sign In, wait (settles) for marker gone → `advanced`; error shown → `blocked:
   account-required` ("sign-in failed for <host>"; never retries, never logs the password).
5. **Live, no password** → `confirmCreate(host)`; false → `blocked: account-required` ("no saved password; account
   creation not confirmed"). True → `generateTenantPassword()`, **`keychain.setPassword(host, pw)` before typing it**
   (registers the secret for redaction and is never lost), open the create form (`createAccountLink`), fill email,
   password, verifyPassword, tick `createAccountCheckbox` if present (consent is covered by the confirmation
   prompt text), guarded Create Account click, record `since` time. Then:
   - marker gone → `advanced` (tenant without email verification);
   - page shows a verify-email message (or marker stays) → `verificationEmail(since)`: `link` → `blocked:
     account-required` with Q5 wording ("Open the email from <sender> with the subject "<subject>" and click its link
     yourself, then run `apply resume <appId>`"); `code`/none → same blocked with generic wording. The link is never
     opened. Sender/subject sanitized like `session.ts` `plain()`.
   - FieldStatus never carries the password; keys `account.email`, `account.password` with status only.

Workday driver (`index.ts`): add the `sign-in` matcher; `verificationSenders` = Workday sender domains
(`myworkday.com`, `myworkdayjobs.com`) and `verificationEmail.linkPattern` for the verify link (code pattern stays
conservative; check `isSafeEmailPattern`).

## Fixtures (synthetic only)

- `test/fixtures/workday/steps/account.html`: sign-in form (email, password, `signInSubmitButton`, "Create Account"
  link) and a hidden create-account form (email, password, verify, consent checkbox, `createAccountSubmitButton`),
  plus a guest button shown only with `?guest=1`.
- `shims/workday.js` (additive): on the `account` step hide the footer Next; Sign In click → records
  `fixture.clicks.push('sign-in')`, accepts when password equals `?password=` (default any non-empty), else shows
  `errorMessage`; Create Account → records `'create-account'`, then `?verify=1` shows a "verify your email" message
  (marker stays) else loads `my-information`; guest → records `'guest'`, loads `my-information`. Signed-out state =
  `?step=account`. Model records email entered (never asserted to contain a real secret).

## Tests (100% per-file coverage)

- `test/integration/workday-account.test.ts` (Chromium, fixture server, real guard):
  - **AC1** dry-run `?step=account`: result `blocked`/`account-required`; email + password inputs non-empty in the
    model; `fixture.clicks` has no `sign-in`, `create-account`, `submit`; guard logged a refused `sign-in`. Same
    with the create-account form shown (fields filled, no `create-account` click). Engine-level: `main([...url])`
    with the dummy profile → exit 20, `blocked:account-required` (extend the `workday-engine.test.ts` harness).
  - **AC2** live, fake keyring (in-memory `createEntry`), `confirmCreate` spy: declined → blocked, keyring empty,
    no create click; accepted → keyring holds a password for `job-applier:<host>`, create click recorded,
    `?verify=1` → blocked with the fake email's sender/subject in detail and no link; then a password-leak check:
    the generated password is absent from yielded results, the redacting logger's memory sink, and (engine run)
    the state directory files.
  - **AC3** `?guest=1` in dry-run and live: proceeds to My Information without any account action.
  - **AC4 end-to-end** live, fake keyring pre-seeded: `?step=account&parsed=1` → sign-in → My Information → My
    Experience (parsed duplicates) → Application Questions → Voluntary Disclosures → Self Identify → `review`;
    every step `filled`, `__fixture.experience()` equals the profile's entries exactly (no duplicates), clicks
    contain `sign-in` and the Nexts, never `submit`/`create-account`. Plus the create-account path without
    `?verify` reaching Review the same way.
  - Wrong password → blocked, single sign-in attempt; no `account` services in live → blocked.
- Unit `test/unit/workday/account.test.ts`: branches hard to reach in Chromium with fake locators (guard lets a
  dry-run click through → throws; settles timeout; sanitising sender/subject; no consent checkbox).
- Update `test/unit/workday/steps.test.ts` (no stubs left), guard unit test for the `sign-in` class (refused in
  dry-run, allowed in live), engine unit test that `account` is absent in dry-run and lazily built in live.
- `npm run check` (lint, types, 100% per-file coverage) and `npm run pii-scan`.

## Files

`src/drivers/workday/steps/account.ts`, `steps/types.ts`, `navigator.ts`, `index.ts`; `src/types.ts`;
`src/engine/run.ts`; fixtures `steps/account.html`, `shims/workday.js`; tests listed above.

## Risks

- **Real automation ids unverified** (`signInSubmitButton`, `createAccountLink`, `verifyPassword`,
  `createAccountCheckbox`, guest-apply button wording varies by tenant): ARIA fallbacks; live QA (SRI-57).
  Real Workday often renders sign-in as a modal over the job page — marker check is by id, not by page.
- **`ActionClass` union change** touches guard/type consumers; keep it additive and covered.
- **Engine change** (account services) is the minimum wiring for live; prompt only when a terminal is attached.
- **Password safety**: set in Keychain before typing; never in FieldStatus, errors or details; the logger's
  `addSecret` is a backstop — tests grep every output for the password.
- **Verification**: never open links (Q5) and never trigger a resend; dry-run never reaches create-account submit.
