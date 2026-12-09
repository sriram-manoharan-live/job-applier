- [medium] [src/cli/main.ts](/Users/srirammanoharan/orca/workspaces/job-applier/sri-33/src/cli/main.ts:51) — `capture` accepts any single positional value, including non-URLs, despite requiring `<url>`. — Validate it as an HTTP(S) URL and test malformed inputs.
- [medium] [src/cli/result.ts](/Users/srirammanoharan/orca/workspaces/job-applier/sri-33/src/cli/result.ts:4) — JSON results include `mode`, which is absent from the ticket’s documented result shape and can break consumers relying on that contract. — Remove the field or update the documented contract and tests.

VERDICT: CHANGES