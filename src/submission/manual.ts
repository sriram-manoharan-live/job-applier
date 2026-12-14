import { recordCandidateSubmit, recordDeclined, type LiveSession } from './session.ts';

export interface ManualWatchOptions {
  /** True once the page shows a confirmation that was not there at review. */
  confirmed: () => Promise<boolean>;
  /** Settles when the review window closes. */
  closed: Promise<void>;
  /** Told what was recorded, in words (never a value). */
  say: (text: string) => void;
  pollMs?: number;
}

/**
 * R34 / Q9: the candidate may click Submit in the review window instead of using `apply submit`. Watches the page
 * for the ATS's confirmation, records it once (the audit log says `candidate`), and leaves the window alone from then
 * on. When the window closes with nothing sent, records that as declined. Never clicks anything.
 */
export async function watchManualSubmit(live: LiveSession, { confirmed, closed, say, pollMs = 500 }: ManualWatchOptions): Promise<void> {
  let over = false;
  void closed.then(() => { over = true; });
  while (!over && !live.spent) {
    if (await confirmed().catch(() => false) && await recordCandidateSubmit(live)) {
      say('Recorded: you submitted this application in the open window.');
      return;
    }
    await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, pollMs))]);
  }
  // A tool submission (spent) is recorded by its own path; only a window closed with nothing sent is declined.
  if (over && await recordDeclined(live)) say('The window was closed without submitting: recorded as declined.');
}
