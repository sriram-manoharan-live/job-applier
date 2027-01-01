export const STATUSES = [
  'draft', 'needs-input', 'blocked', 'at-review', 'cancelled', 'interrupted', 'submitted', 'confirmed', 'assessment', 'interview',
  'offer', 'rejected', 'withdrawn', 'applied-elsewhere',
] as const;

export type Status = (typeof STATUSES)[number];

export const isStatus = (value: unknown): value is Status => STATUSES.includes(value as Status);

/**
 * The statuses of an application nothing has been sent for yet; a run can go back and forth between them. A run the
 * candidate cancelled, or one whose process went away, can be started again (SRI-126).
 */
export const BEFORE_SUBMIT = ['draft', 'needs-input', 'blocked', 'at-review', 'cancelled', 'interrupted'] as const;
const AFTER_SEND = ['confirmed', 'assessment', 'interview', 'offer', 'rejected', 'withdrawn'] as const;

const from = (...statuses: readonly Status[]): readonly Status[] => statuses;
const beforeSubmit = (self: Status): readonly Status[] =>
  from(...BEFORE_SUBMIT.filter((status) => status !== self), 'submitted', 'withdrawn');

/**
 * The only moves between two different statuses. Moving to the status an application already has is not a
 * move: it only adds an event (a second interview, a repeated request for input). `applied-elsewhere` is where
 * an imported application starts, never a place to go.
 */
export const TRANSITIONS: Readonly<Record<Status, readonly Status[]>> = {
  draft: beforeSubmit('draft'),
  'needs-input': beforeSubmit('needs-input'),
  blocked: beforeSubmit('blocked'),
  'at-review': beforeSubmit('at-review'),
  cancelled: beforeSubmit('cancelled'),
  interrupted: beforeSubmit('interrupted'),
  submitted: from(...AFTER_SEND),
  confirmed: from('assessment', 'interview', 'offer', 'rejected', 'withdrawn'),
  assessment: from('interview', 'offer', 'rejected', 'withdrawn'),
  interview: from('assessment', 'offer', 'rejected', 'withdrawn'),
  // A rescinded offer is the employer's rejection.
  offer: from('rejected', 'withdrawn'),
  rejected: from(),
  withdrawn: from(),
  'applied-elsewhere': from('confirmed', 'assessment', 'interview', 'offer', 'rejected', 'withdrawn'),
};

export class InvalidTransition extends Error {}

export const canTransition = (current: Status, next: Status): boolean => TRANSITIONS[current].includes(next);

export function assertTransition(appId: string, current: Status, next: Status): void {
  if (canTransition(current, next)) return;
  const allowed = TRANSITIONS[current].join(', ') || 'none (final)';
  throw new InvalidTransition(`Cannot move ${appId.slice(0, 8)} from ${current} to ${next}; allowed: ${allowed}`);
}

/**
 * What a pipeline result means for the lifecycle. An error says nothing about where the application is, and
 * a run that stops after filling (`fill`, not `review`) leaves a draft.
 */
export function statusForOutcome(result: { status: string; step: string }): Status | undefined {
  switch (result.status) {
    case 'needs-input': return 'needs-input';
    case 'blocked':
    case 'unsupported': return 'blocked';
    case 'review': return result.step === 'review' ? 'at-review' : 'draft';
    case 'submitted': return 'submitted';
    case 'cancelled': return 'cancelled';
    case 'interrupted': return 'interrupted';
    default: return undefined;
  }
}
