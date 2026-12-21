import type { RunMode } from '../types.ts';

/**
 * Where a portal run is (SRI-126): waiting for a slot, filling, stopped at review with its window open (waiting for the
 * candidate, so it takes no slot), ended, or cancelled.
 */
export type JobState = 'queued' | 'running' | 'at-review' | 'finished' | 'cancelled';

/** What the scheduler needs to know about a run. */
export interface Slot {
  id: string;
  state: JobState;
  /** The job's ATS host: two runs on one host never overlap (R19: each takes the host's run lock). */
  host?: string | undefined;
  /** One real application at a time: a live run holds the machine-wide live lock until its window closes. */
  mode?: RunMode | undefined;
  /** Runs this one waits for, whatever their host: set when its own lock turned out to be taken by one of them. */
  after?: readonly string[] | undefined;
}

/** A run whose process is going: filling, or holding its window open at review. */
export const isActive = (slot: Pick<Slot, 'state'>): boolean => slot.state === 'running' || slot.state === 'at-review';

/** A run that has not ended: queued or going. */
export const isOpen = (slot: Pick<Slot, 'state'>): boolean => slot.state === 'queued' || isActive(slot);

/** The going runs a queued one must not overlap: same host, both live, or one it was told to wait for. */
export function blockers(slot: Slot, slots: readonly Slot[]): Slot[] {
  return slots.filter((other) => other.id !== slot.id && isActive(other) && (
    (slot.host !== undefined && other.host === slot.host) ||
    (slot.mode === 'live' && other.mode === 'live') ||
    (slot.after ?? []).includes(other.id)));
}

/**
 * The queued runs to start now, first asked first: while fewer than `limit` runs are filling (a run at review does not
 * count), each that nothing going is in the way of. A run held back by its host does not hold back the ones after it.
 */
export function startable(slots: readonly Slot[], limit: number): string[] {
  const going = slots.filter(isActive);
  let filling = slots.filter((slot) => slot.state === 'running').length;
  const chosen: string[] = [];
  for (const slot of slots) {
    if (filling >= limit) break;
    if (slot.state !== 'queued' || blockers(slot, going).length) continue;
    chosen.push(slot.id);
    going.push({ ...slot, state: 'running' });
    filling += 1;
  }
  return chosen;
}

/** Each queued run's place in the queue, from 1. */
export function positions(slots: readonly Slot[]): Map<string, number> {
  return new Map(slots.filter((slot) => slot.state === 'queued').map((slot, index) => [slot.id, index + 1]));
}
