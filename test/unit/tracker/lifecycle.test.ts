import { describe, expect, it } from 'vitest';
import {
  assertTransition, canTransition, InvalidTransition, isStatus, STATUSES, statusForOutcome, TRANSITIONS,
} from '../../../src/tracker/lifecycle.ts';

const allowed = (from: string, ...to: string[]) => to.map((status) => [from, status] as const);

describe('transition table', () => {
  it('lists exactly the allowed moves', () => {
    const before = ['draft', 'needs-input', 'blocked', 'at-review', 'cancelled', 'interrupted'];
    const moves = [
      ...before.flatMap((from) => allowed(from, ...before.filter((status) => status !== from), 'submitted', 'withdrawn')),
      ...allowed('submitted', 'confirmed', 'assessment', 'interview', 'offer', 'rejected', 'withdrawn'),
      ...allowed('confirmed', 'assessment', 'interview', 'offer', 'rejected', 'withdrawn'),
      ...allowed('assessment', 'interview', 'offer', 'rejected', 'withdrawn'),
      ...allowed('interview', 'assessment', 'offer', 'rejected', 'withdrawn'),
      ...allowed('offer', 'rejected', 'withdrawn'),
      ...allowed('applied-elsewhere', 'confirmed', 'assessment', 'interview', 'offer', 'rejected', 'withdrawn'),
    ];
    for (const from of STATUSES) {
      for (const to of STATUSES) {
        const expected = moves.some(([a, b]) => a === from && b === to);
        expect(canTransition(from, to), `${from} -> ${to}`).toBe(expected);
      }
    }
  });

  it('never moves out of a final status, and never into applied-elsewhere', () => {
    expect(TRANSITIONS.rejected).toEqual([]);
    expect(TRANSITIONS.withdrawn).toEqual([]);
    for (const from of STATUSES) expect(canTransition(from, 'applied-elsewhere')).toBe(false);
  });

  it('cannot skip the send: nothing before submitted reaches an outcome of the employer', () => {
    for (const from of ['draft', 'needs-input', 'blocked', 'at-review', 'cancelled', 'interrupted'] as const) {
      for (const to of ['confirmed', 'assessment', 'interview', 'offer', 'rejected'] as const) {
        expect(canTransition(from, to)).toBe(false);
      }
    }
  });

  it('refuses an invalid move with the allowed ones in the message', () => {
    expect(() => assertTransition('abcdef0123456789', 'draft', 'offer'))
      .toThrow('Cannot move abcdef01 from draft to offer; allowed: needs-input, blocked, at-review, cancelled, interrupted, submitted, withdrawn');
    expect(() => assertTransition('abcdef0123456789', 'rejected', 'offer')).toThrow('allowed: none (final)');
    expect(() => assertTransition('abcdef0123456789', 'rejected', 'offer')).toThrow(InvalidTransition);
    expect(() => assertTransition('abcdef0123456789', 'draft', 'submitted')).not.toThrow();
  });

  it('knows its statuses', () => {
    expect(isStatus('interview')).toBe(true);
    expect(isStatus('hired')).toBe(false);
    expect(isStatus(undefined)).toBe(false);
  });
});

describe('statusForOutcome', () => {
  it.each([
    [{ status: 'needs-input', step: 'questions' }, 'needs-input'],
    [{ status: 'blocked', step: 'contact' }, 'blocked'],
    [{ status: 'unsupported', step: 'contact' }, 'blocked'],
    [{ status: 'review', step: 'review' }, 'at-review'],
    [{ status: 'review', step: 'fill' }, 'draft'],
    [{ status: 'submitted', step: 'submit' }, 'submitted'],
    [{ status: 'error', step: 'contact' }, undefined],
    [{ status: 'cancelled', step: 'fill' }, 'cancelled'],
    [{ status: 'interrupted', step: 'fill' }, 'interrupted'],
  ])('%j is %s', (result, status) => {
    expect(statusForOutcome(result)).toBe(status);
  });
});
