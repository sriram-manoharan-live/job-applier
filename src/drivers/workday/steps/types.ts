import type { Profile } from '../../../profile/index.ts';
import type { FillContext } from '../../../fill/primitives/index.ts';
import type { AccountServices, BlockedReason, FieldStatus, PendingQuestion, RunMode } from '../../../types.ts';
import { StepNotImplemented } from '../errors.ts';
import type { Root, Selector } from '../selectors.ts';

export interface StepContext {
  root: Root;
  /** Primitives' context: the guard and the step's name. */
  fill: FillContext;
  profile: Profile;
  mode: RunMode;
  /** The tenant's host, from the application URL: what accounts and Keychain entries are named by. */
  tenantHost: string;
  /** How long the page may take to answer the step's own buttons (sign-in, create account): the driver's timeout. */
  answerTimeoutMs: number;
  /** Live runs with the real profile only. */
  account?: AccountServices;
}

/**
 * What filling a step produced: its fields, the questions only the candidate can answer, or a
 * reason the run cannot go on by itself (a sign-in, a verification code, a CAPTCHA).
 */
export type StepFill =
  /** `advanced`: the step left the page with its own button (sign-in, guest apply), so no Next is clicked. */
  | { fields: FieldStatus[]; advanced?: boolean }
  | { questions: PendingQuestion[] }
  | { blocked: { reason: BlockedReason; detail: string } };

export interface WorkdayStep {
  /** Also the step's file name in `steps/`. */
  readonly name: string;
  /** Position in the flow. */
  readonly order: number;
  /** Visible only while this step is the current page. */
  readonly marker: Selector;
  /** This step's own selectors, keyed by what the driver calls the control. */
  readonly selectors: Readonly<Record<string, Selector>>;
  /** The button that leaves the step, when it is not the shared footer Next (sign-in, for one). */
  readonly next?: Selector;
  /** The run ends here: the navigator yields `review` and never fills or advances the step. */
  readonly terminal?: boolean;
  fill(context: StepContext): Promise<StepFill>;
}

/** A step that is in the flow but not written yet: it stops the run, naming itself. */
export function notImplemented(name: string, order: number, marker: Selector): WorkdayStep {
  return {
    name, order, marker, selectors: {},
    fill: () => Promise.reject(new StepNotImplemented(name)),
  };
}
