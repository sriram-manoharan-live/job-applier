import { describe, expect, it } from 'vitest';
import { blockers, isActive, isOpen, positions, startable, type Slot } from '../../../src/portal/queue.ts';

const q = (id: string, extra: Partial<Slot> = {}): Slot => ({ id, state: 'queued', host: `${id}.test`, mode: 'dry-run', ...extra });

describe('the portal queue [SRI-126]', () => {
  it('starts up to the limit, first asked first, and queues the rest', () => {
    expect(startable([q('a'), q('b'), q('c'), q('d')], 3)).toEqual(['a', 'b', 'c']);
    expect(startable([q('a', { state: 'running' }), q('b'), q('c')], 2)).toEqual(['b']);
    expect(startable([q('a'), q('b')], 0)).toEqual([]);
  });

  it('does not count a run waiting at review against the limit', () => {
    const slots = [q('a', { state: 'at-review' }), q('b', { state: 'at-review' }), q('c', { state: 'running' }), q('d'), q('e')];
    expect(startable(slots, 2)).toEqual(['d']);
    expect(startable(slots, 3)).toEqual(['d', 'e']);
  });

  it('never overlaps two runs on one host, nor two real applications, and lets later runs past a held one', () => {
    const slots = [q('a', { state: 'at-review', host: 'ats.test' }), q('b', { host: 'ats.test' }), q('c', { host: 'other.test' })];
    expect(startable(slots, 3)).toEqual(['c']);
    // Two queued on one free host: only the first.
    expect(startable([q('a', { host: 'ats.test' }), q('b', { host: 'ats.test' })], 3)).toEqual(['a']);
    expect(startable([q('a', { mode: 'live' }), q('b', { mode: 'live' }), q('c')], 3)).toEqual(['a', 'c']);
    expect(startable([q('a', { mode: 'live', state: 'at-review' }), q('b', { mode: 'live' })], 3)).toEqual([]);
    // Without a known host nothing holds it back but the limit.
    expect(startable([q('a', { host: undefined, state: 'running' }), q('b', { host: undefined })], 3)).toEqual(['b']);
  });

  it('waits for the runs it was put behind, whatever their host', () => {
    const slots = [q('a', { state: 'running' }), q('b', { after: ['a'] }), q('c', { after: ['gone'] })];
    expect(startable(slots, 3)).toEqual(['c']);
    expect(blockers(slots[1]!, slots).map(({ id }) => id)).toEqual(['a']);
    expect(blockers(slots[2]!, slots)).toEqual([]);
    // Finished and cancelled runs are in nobody's way.
    expect(blockers(q('x', { host: 'f.test' }), [q('f', { state: 'finished' }), q('g', { state: 'cancelled', host: 'x.test' })])).toEqual([]);
  });

  it('numbers the queue from 1 and tells open runs from ended ones', () => {
    const slots = [q('a', { state: 'running' }), q('b'), q('c', { state: 'finished' }), q('d')];
    expect([...positions(slots)]).toEqual([['b', 1], ['d', 2]]);
    expect(slots.map(isActive)).toEqual([true, false, false, false]);
    expect(slots.map(isOpen)).toEqual([true, true, false, true]);
    expect(isActive({ state: 'at-review' })).toBe(true);
    expect(isOpen({ state: 'cancelled' })).toBe(false);
  });
});
