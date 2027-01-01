# SRI-90 Workable dry run · 2026-12-20

Found Regional Marketing Manager, Northern Europe through [Workable careers](https://www.workable.com/careers) and its [open positions](https://apply.workable.com/careers/jobs.md). The [posting](https://apply.workable.com/careers/j/DFE5C996FC/) resolved to the application form. The headless dummy-profile capture passed the PII scan.

The headless dry run with AI disabled stopped at `needs-input` (exit 10) for the required UK work authorization question. Four fields reported filled. Phone read-back reported a mismatch. None of the eight steps logged submission, account, sign-in or verification actions.

Local evidence under `~/.job-applier/applications/75c3ad5a4289abf3ce684f03b730bf8d339d53decb416199e0ba1362195de63a/` includes `steps.log` and two PNGs in `screenshots/`. The sanitized capture remains local under `~/.job-applier/captures/apply.workable.com/01-apply.html`.
