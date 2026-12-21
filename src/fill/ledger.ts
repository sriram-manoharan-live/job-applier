/**
 * SRI-124: the profile's values, never the browser's or the site's. Every text field the tool fills is
 * recorded here with the value it meant to put there; after a page is filled, and again right before
 * the review stop, each one still on the page is read back and filled again when the page changed it
 * (browser autofill, an ATS's "autofill from resume"). Nothing here ever logs or returns a value.
 *
 * A ledger is bound to the run's action guard: every fill path already carries that guard, so no
 * driver can fill a field the check does not see.
 */
import type { ElementHandle, Frame, Locator, Page } from 'playwright';
import type { FieldStatus } from '../types.ts';
import { connectedValue, prefilledLabels } from './page-scripts/prefilled.ts';

export interface Filled {
  key: string;
  input: Locator;
  /** The element filled: a locator that later finds another element (a new page) is not this field. */
  handle: ElementHandle;
  value: string;
  /** Fills `value` again the way it was filled first. */
  refill: () => Promise<FieldStatus>;
}

export interface FillLedger {
  record(entry: Filled): void;
  entries(): readonly Filled[];
  /** Drops entries whose field is gone. */
  forget(entry: Filled): void;
}

export interface Verification {
  /** Keys the page had changed, filled again with the profile's value. */
  corrected: string[];
  /** Keys the page changed again after the refill. */
  failed: string[];
}

const ledgers = new WeakMap<object, FillLedger>();
const readTimeout = { timeout: 2_000 };

/** Which entry a new one replaces: the same control, as its locator describes it. */
const slot = (entry: Filled) => String(entry.input);

export function createFillLedger(): FillLedger {
  const filled = new Map<string, Filled>();
  return {
    record(entry) {
      const previous = filled.get(slot(entry));
      if (previous && previous.handle !== entry.handle) void previous.handle.dispose().catch(ignore);
      filled.delete(slot(entry));
      filled.set(slot(entry), entry);
    },
    entries: () => [...filled.values()],
    forget(entry) {
      if (filled.get(slot(entry)) === entry) filled.delete(slot(entry));
      void entry.handle.dispose().catch(ignore);
    },
  };
}

const ignore = () => undefined;

/** Starts a ledger for every fill that goes through `guard`. */
export function attachLedger(guard: object): FillLedger {
  const ledger = createFillLedger();
  ledgers.set(guard, ledger);
  return ledger;
}

export const ledgerOf = (guard: object): FillLedger | undefined => ledgers.get(guard);

/** Secrets typed into account forms are not kept for a read-back. */
export const tracked = (key: string): boolean => !key.startsWith('account.');

/**
 * Records a field just filled, when a ledger is bound to `guard`. A field whose element cannot be
 * held (it went away at once) is not recorded: there is nothing left to read back.
 */
export async function remember(guard: object, entry: Omit<Filled, 'handle'>): Promise<void> {
  const ledger = ledgerOf(guard);
  if (!ledger || !tracked(entry.key)) return;
  const handle = await entry.input.elementHandle(readTimeout).catch(ignore);
  if (handle) ledger.record({ ...entry, handle });
}

const lineEndings = (text: string) => text.replace(/\r\n?/g, '\n');

/** Whether the page holds something other than what was filled (line endings aside, as `fillText` compares). */
export const differs = (expected: string, actual: string): boolean => lineEndings(expected) !== lineEndings(actual);

/** Whether the entry's locator still finds its own element: a refill through it then writes that field, not another. */
async function stillThere(entry: Filled): Promise<boolean> {
  if (await entry.input.count().catch(() => 0) !== 1) return false;
  const current = await entry.input.elementHandle(readTimeout).catch(ignore);
  if (!current) return false;
  const same = await entry.handle.evaluate((element, other) => element === other, current).catch(() => false);
  void current.dispose().catch(ignore);
  return same;
}

/**
 * Reads back every recorded field still on the page and fills again the ones the page changed.
 * Fields no longer on the page (an earlier page of the form) are dropped from the ledger.
 */
export async function verifyFilled(ledger: FillLedger): Promise<Verification> {
  const result: Verification = { corrected: [], failed: [] };
  for (const entry of ledger.entries()) {
    // One round trip per field in the common case: the element itself says what it holds.
    const actual = await connectedValue(entry.handle).catch(() => null);
    if (actual === null || (differs(entry.value, actual) && !await stillThere(entry))) {
      ledger.forget(entry);
      continue;
    }
    if (!differs(entry.value, actual)) continue;
    const status = await entry.refill();
    (status.status === 'filled' ? result.corrected : result.failed).push(entry.key);
  }
  return result;
}

/** The main frame's handle for a page; the frame itself otherwise. */
const frameOf = (root: Page | Frame): Frame => 'mainFrame' in root ? root.mainFrame() : root;

/**
 * Labels of the text fields in `root` that hold a value the tool did not fill: the site (or the
 * browser) prefilled them, and the candidate should check them. Never values; none when the page cannot be read.
 */
export async function prefilledBySite(root: Page | Frame, ledger: FillLedger | undefined): Promise<string[]> {
  const frame = frameOf(root);
  const ours: ElementHandle[] = [];
  for (const entry of ledger?.entries() ?? []) {
    if (await entry.handle.ownerFrame().catch(ignore) === frame) ours.push(entry.handle);
  }
  // Best effort: a page that closed or navigated has nothing to report, and the review goes on.
  return [...new Set(await prefilledLabels(frame, ours).catch((): string[] => []))];
}
