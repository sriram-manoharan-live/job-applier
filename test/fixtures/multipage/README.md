# Multi-page fixtures (R47)

Synthetic flows for the shared page walker (`src/engine/walker/`). Each is self-contained, so the
local mock ATS (SRI-63) can serve them as flows as they are. Nothing here holds real data.

| Fixture | Pages | Switches |
| --- | --- | --- |
| `spa.html` | Generic SPA, hash-routed: contact, work authorization, [sponsorship details], experience (repeater), review summary | `lang=de`, `inject=2`, `reject=2`, `backfix=1`, `loop=2`, `ambiguous=1`, `expire=2`, `pages=30`, `draft=1` (see `shims/spa.js`) |
| `jobvite.html` | The Jobvite form in three steps: details, questions, voluntary; then Send | — |
| `greenhouse.html` | Greenhouse with an extra questions page: details, questions, [sponsorship details when sponsorship is Yes], voluntary with Submit; one load per page (`?page=`) | — |
| `../workday/apply.html` | Workday's 7 steps from the account wall: `?step=account&guest=1&conditional=1` shows Self Identify only for the United States; `expire=<step>` ends the session there | see `../workday/shims/workday.js` |
| `signin.html` | Where an expired session lands | — |
| `../{ukg,adp,paylocity,dayforce}/apply.html` | The payroll suites (R49), each from a live capture: Paylocity's 3 steps, UKG's and ADP's application behind their account steps, Dayforce's Candidate Info, Questionnaire and Submit after its flow selection | `screen=<name>`, `reject=<step>` (an error after Next, fixed by a refill), `guest=0`, `force=1`, ADP `login=1` (see `../generic/shims/pack.js`) |

Final buttons (Submit, Absenden, Send Application) record a click and post to `/multipage/submitted`;
the tests assert neither ever happens.
