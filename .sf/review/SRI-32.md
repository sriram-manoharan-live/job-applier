- [low] [src/profile/fingerprint.ts](/Users/srirammanoharan/orca/workspaces/job-applier/sri-32/src/profile/fingerprint.ts:7) — `canonical` removes every property named `answers` or `resumePath`, including nested properties in unknown loose profile data. That can make profiles with different non-answer data produce the same fingerprint. Exclude those fields only at the top level.

VERDICT: CHANGES