import { setTimeout as sleep } from 'node:timers/promises';
import { freshErrors, pageChanged, plainErrors, type PageSnapshot, type ValidationError } from './identify.ts';

export type Transition =
  | { kind: 'changed'; after: PageSnapshot }
  | { kind: 'errors'; errors: ValidationError[] }
  | { kind: 'same' };

export interface WaitOptions {
  timeoutMs: number;
  pollMs?: number;
  /**
   * How long a change of address alone (same heading, step, markers and fields) may stand before it
   * counts as a page change. A hash route changes the address at once but redraws a task later, so
   * the old page is still on screen when the address already differs. Default 0: no wait.
   */
  addressOnlyGraceMs?: number;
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
  const { timeoutMs, pollMs = 100, now = Date.now, wait = sleep, addressOnlyGraceMs = 0 } = options;
  const deadline = now() + timeoutMs;
  let last: PageSnapshot | undefined;
  // Fresh errors are the answer only when the next read still shows them on the same page: an
  // alert shown just before the page changes ("Progress saved") is not a validation error.
  let shown = false;
  let addressOnlySince: number | undefined;
  for (;;) {
    const snapshot = await read().catch(() => undefined);
    if (snapshot && !snapshot.busy) {
      last = snapshot;
      if (pageChanged(before, snapshot)) {
        // Only the address differs: the content may still be on its way, so it is given the grace window.
        const addressOnly = !pageChanged({ ...before, url: snapshot.url }, snapshot);
        addressOnlySince ??= now();
        if (!addressOnly || now() - addressOnlySince >= addressOnlyGraceMs) return { kind: 'changed', after: snapshot };
      } else addressOnlySince = undefined;
      const fresh = freshErrors(snapshot);
      if (shown && fresh.length > 0) return { kind: 'errors', errors: fresh };
      shown = fresh.length > 0;
    }
    if (now() >= deadline) break;
    await wait(pollMs);
  }
  // The deadline came inside the grace window: the address moved and the content never contradicted it.
  if (last && addressOnlySince !== undefined && pageChanged(before, last)) return { kind: 'changed', after: last };
  const settled = plainErrors(last?.errors ?? []);
  return settled.length > 0 ? { kind: 'errors', errors: settled } : { kind: 'same' };
}
