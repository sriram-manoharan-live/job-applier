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
| `../{zohorecruit,manatal,comeet,freshteam,paycom,paycor,clearcompany,applicantpro,bullhorn,ceipal}/apply.html` | The SMB and staffing pack (R54), from live captures (Bullhorn from its open-source portal): two steps each, or one page with `one=1` as most of them are live; Comeet's `posting.html` frames its form; Paycom's and ApplicantPro's account steps and CEIPAL's closed guest form behind `screen=posting` | `screen=<name>`, `reject=<step>`, `one=1` (see `../generic/shims/pack.js`) |

Final buttons (Submit, Absenden, Send Application) record a click and post to `/multipage/submitted`;
the tests assert neither ever happens.
