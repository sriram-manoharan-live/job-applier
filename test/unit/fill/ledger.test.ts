import type { ElementHandle, Frame, Locator, Page } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import {
  attachLedger, createFillLedger, differs, ledgerOf, prefilledBySite, remember, tracked, verifyFilled, type Filled,
} from '../../../src/fill/ledger.ts';
import type { FieldStatus } from '../../../src/types.ts';

vi.mock('../../../src/fill/page-scripts/prefilled.ts', () => ({
  prefilledLabels: vi.fn(async (_frame: unknown, ours: unknown[]) => ['Referral code', 'Referral code', `ours:${ours.length}`]),
  // What the element holds: the fake handle's own `current` (null: gone; an Error: the read fails).
  connectedValue: vi.fn(async (handle: { current?: string | null | Error }) => {
    if (handle.current instanceof Error) throw handle.current;
    return handle.current ?? null;
  }),
}));

interface FakeHandle { evaluate: ReturnType<typeof vi.fn>; dispose: ReturnType<typeof vi.fn>; ownerFrame: ReturnType<typeof vi.fn>; current?: string | null | Error }

function handle(frame: unknown = undefined, same = true, current?: string | null | Error): FakeHandle & ElementHandle {
  return {
    current,
    evaluate: vi.fn(async (fn: (a: unknown, b: unknown) => boolean, other: unknown) => same && fn(other, other)),
    dispose: vi.fn(async () => undefined),
    ownerFrame: vi.fn(async () => frame),
  } as unknown as FakeHandle & ElementHandle;
}

function locator(name: string, options: { count?: number; element?: unknown } = {}): Locator {
  const element = 'element' in options ? options.element : handle();
  return {
    toString: () => name,
    count: vi.fn(async () => options.count ?? 1),
    elementHandle: vi.fn(async () => {
      if (!element) throw new Error('gone');
      return element;
    }),
  } as unknown as Locator;
}

const ok = (key: string): FieldStatus => ({ key, step: 'page', status: 'filled' });
/** An entry filled with `value` whose element now holds `current`. */
const entry = (key: string, input: Locator, value: string, current: string | null | Error = value, refill = vi.fn(async () => ok(key))): Filled =>
  ({ key, input, value, handle: handle(undefined, true, current), refill });

describe('ledger', () => {
  it('keeps the latest entry per control and disposes the replaced handle', () => {
    const ledger = createFillLedger();
    const input = locator('input#email');
    const first = entry('contact.email', input, 'a@example.com');
    const second = entry('contact.email', input, 'b@example.com');
    ledger.record(first);
    ledger.record({ ...first });
    expect(first.handle.dispose).not.toHaveBeenCalled();
    ledger.record(second);
    expect(ledger.entries()).toEqual([second]);
    expect(first.handle.dispose).toHaveBeenCalled();
  });

  it('forgets only the entry it holds', () => {
    const ledger = createFillLedger();
    const input = locator('input#email');
    const old = entry('contact.email', input, 'x');
    const current = entry('contact.email', input, 'y');
    ledger.record(current);
    ledger.forget(old);
    expect(ledger.entries()).toEqual([current]);
    ledger.forget(current);
    expect(ledger.entries()).toEqual([]);
  });

  it('is bound to a guard', () => {
    const guard = {};
    expect(ledgerOf(guard)).toBeUndefined();
    const ledger = attachLedger(guard);
    expect(ledgerOf(guard)).toBe(ledger);
  });

  it('does not keep account secrets', () => {
    expect(tracked('account.password')).toBe(false);
    expect(tracked('account.verificationCode')).toBe(false);
    expect(tracked('contact.email')).toBe(true);
  });

  it('compares values as fillText does: line endings aside', () => {
    expect(differs('a\r\nb', 'a\nb')).toBe(false);
    expect(differs('me@example.com', 'other@example.com')).toBe(true);
  });
});

describe('remember', () => {
  it('records a filled field only when a ledger is attached', async () => {
    const input = locator('input#name');
    await remember({}, { key: 'name', input, value: 'Ada', refill: vi.fn() });
    const guard = {};
    const ledger = attachLedger(guard);
    await remember(guard, { key: 'name', input, value: 'Ada', refill: vi.fn() });
    await remember(guard, { key: 'account.password', input: locator('input#pw'), value: 'x', refill: vi.fn() });
    expect(ledger.entries().map(({ key }) => key)).toEqual(['name']);
  });

  it('skips a field whose element is already gone', async () => {
    const guard = {};
    const ledger = attachLedger(guard);
    await remember(guard, { key: 'name', input: locator('input#name', { element: null }), value: 'Ada', refill: vi.fn() });
    expect(ledger.entries()).toEqual([]);
  });
});

describe('verifyFilled', () => {
  it('fills again what the page changed and reports keys, never values', async () => {
    const ledger = createFillLedger();
    const same = entry('contact.firstName', locator('#first'), 'Ada');
    const changed = entry('contact.email', locator('#email'), 'ada@example.com', 'autofill@example.com');
    const stubborn = entry('contact.phone', locator('#phone'), '555', '000',
      vi.fn(async (): Promise<FieldStatus> => ({ key: 'contact.phone', step: 'page', status: 'mismatch', reason: 'read-back differs' })));
    for (const item of [same, changed, stubborn]) ledger.record(item);
    const check = await verifyFilled(ledger);
    expect(check).toEqual({ corrected: ['contact.email'], failed: ['contact.phone'] });
    expect(same.refill).not.toHaveBeenCalled();
    // An unchanged field costs one read: its locator is not asked again.
    expect(same.input.count).not.toHaveBeenCalled();
    expect(changed.refill).toHaveBeenCalledOnce();
    expect(JSON.stringify(check)).not.toContain('example.com');
  });

  it('drops fields that left the page, and changed ones its locator no longer finds', async () => {
    const ledger = createFillLedger();
    const left = entry('a', locator('#a'), 'y', null);
    const unreadable = entry('b', locator('#b'), 'y', new Error('detached'));
    const gone = entry('c', locator('#c', { count: 0 }), 'y', 'x');
    const many = entry('d', locator('#d', { count: 2 }), 'y', 'x');
    const countFails = entry('e', { ...locator('#e'), toString: () => '#e', count: vi.fn(async () => { throw new Error('detached'); }) } as unknown as Locator, 'y', 'x');
    const vanished = entry('f', locator('#f', { element: null }), 'y', 'x');
    const other = { ...entry('g', locator('#g'), 'y', 'x'), handle: handle(undefined, false, 'x') };
    const evalFails = { ...entry('h', locator('#h'), 'y', 'x'), handle: { ...handle(undefined, true, 'x'), evaluate: vi.fn(async () => { throw new Error('gone'); }) } as unknown as ElementHandle };
    const all = [left, unreadable, gone, many, countFails, vanished, other, evalFails];
    for (const item of all) ledger.record(item);
    expect(await verifyFilled(ledger)).toEqual({ corrected: [], failed: [] });
    expect(ledger.entries()).toEqual([]);
    for (const item of all) expect(item.refill).not.toHaveBeenCalled();
  });
});

describe('prefilledBySite', () => {
  it('names the prefilled fields once, passing the handles the tool filled in that frame', async () => {
    const main = {} as Frame;
    const page = { mainFrame: () => main } as unknown as Page;
    const ledger = createFillLedger();
    ledger.record({ ...entry('a', locator('#a'), ''), handle: handle(main) });
    ledger.record({ ...entry('b', locator('#b'), ''), handle: handle({}) });
    ledger.record({ ...entry('c', locator('#c'), ''), handle: { ...handle(), ownerFrame: vi.fn(async () => { throw new Error('gone'); }) } as unknown as ElementHandle });
    expect(await prefilledBySite(page, ledger)).toEqual(['Referral code', 'ours:1']);
    expect(await prefilledBySite(main, undefined)).toEqual(['Referral code', 'ours:0']);
  });

  it('reports nothing, rather than failing the review, when the page cannot be read', async () => {
    const { prefilledLabels } = await import('../../../src/fill/page-scripts/prefilled.ts');
    vi.mocked(prefilledLabels).mockRejectedValueOnce(new Error('Target page, context or browser has been closed'));
    expect(await prefilledBySite({} as Frame, createFillLedger())).toEqual([]);
  });
});
