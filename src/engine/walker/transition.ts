import { setTimeout as sleep } from 'node:timers/promises';
import { freshErrors, pageChanged, type PageSnapshot, type ValidationError } from './identify.ts';

export type Transition =
  | { kind: 'changed'; after: PageSnapshot }
  | { kind: 'errors'; errors: ValidationError[] }
  | { kind: 'same' };

export interface WaitOptions {
  timeoutMs: number;
  pollMs?: number;
  now?: () => number;
  wait?: (ms: number) => Promise<unknown>;
}

/**
 * After a click that should leave the page, waits for the page to answer: a real change (address,
 * hash, step indicator, heading, or the old fields detaching), or validation errors it did not show
 * before the click. A spinner means "not yet". A read that fails (the document is being replaced)
 * also means "not yet". Errors count once two reads in a row show them. At the deadline, errors
 * still showing are the answer, even stale ones: the page settled on them. Otherwise the page stayed where it was.
 */
export async function waitForChange(
  read: () => Promise<PageSnapshot>, before: PageSnapshot, options: WaitOptions,
): Promise<Transition> {
  const { timeoutMs, pollMs = 100, now = Date.now, wait = sleep } = options;
  const deadline = now() + timeoutMs;
  let last: PageSnapshot | undefined;
  // Fresh errors are the answer only when the next read still shows them on the same page: an
  // alert shown just before the page changes ("Progress saved") is not a validation error.
  let shown = false;
  for (;;) {
    const snapshot = await read().catch(() => undefined);
    if (snapshot && !snapshot.busy) {
      last = snapshot;
      if (pageChanged(before, snapshot)) return { kind: 'changed', after: snapshot };
      const fresh = freshErrors(snapshot);
      if (shown && fresh.length > 0) return { kind: 'errors', errors: fresh };
      shown = fresh.length > 0;
    }
    if (now() >= deadline) break;
    await wait(pollMs);
  }
  const settled = last?.errors.map(({ key, message }) => ({ key, message })) ?? [];
  return settled.length > 0 ? { kind: 'errors', errors: settled } : { kind: 'same' };
}
