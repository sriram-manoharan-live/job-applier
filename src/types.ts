// Type-only shared contracts (scope §Data and interfaces).
// Extend these; do not fork them in other modules. No enums: erasable syntax only.
import type { Frame, Locator, Page } from 'playwright';
import type { SubmitAuthorization } from './browser/authorization.ts';
import type { ActionGuard } from './browser/guard.ts';
import type { EmailCodeResult } from './email/index.ts';
import type { TenantKeychain } from './secrets/index.ts';

/** The ATSes with markers of their own. */
export type DetectableAts = 'workday' | 'greenhouse' | 'ashby' | 'jobvite' | 'lever' | 'smartrecruiters' | 'icims'
  | 'bamboohr' | 'rippling' | 'recruitee' | 'teamtailor'
  | 'ukg' | 'adp' | 'paylocity' | 'dayforce' | 'workable' | 'successfactors'
  | 'zohorecruit' | 'manatal' | 'comeet' | 'freshteam' | 'paycom' | 'paycor' | 'clearcompany' | 'applicantpro' | 'bullhorn' | 'ceipal';
/** `generic` is the conservative driver for a portal no driver recognises (R48): it is never detected. */
export type AtsName = DetectableAts | 'generic';

export interface AtsTarget {
  ats: AtsName;
  /** Workday tenant, Jobvite careersite, UKG or Dayforce tenant, ADP client id (`cid`), or SuccessFactors company id. */
  tenant?: string;
  /** Greenhouse board token, Ashby org, UKG job board or Dayforce career site. */
  boardToken?: string;
  jobId: string;
  applyUrl: string;
}

/** A target a URL rule or a marker names: never the generic driver's. */
export type KnownTarget = AtsTarget & { ats: DetectableAts };

export interface ExpectedQuestion {
  label: string;
  required: boolean;
  source: 'questions' | 'location_questions' | 'compliance' | 'demographic_questions';
}

export interface JobHints {
  open: boolean | 'unknown';
  expectedQuestions: ExpectedQuestion[];
  includeResumeParsing?: boolean;
  questionnaireId?: string;
}

export type BlockedReason =
  | 'login-required'
  | 'account-required'
  | 'captcha'
  | 'challenge'
  | 'needs-employer-link'
  /** R52: the posting can only be applied to inside a job board (Easy Apply, Indeed Apply): assisted mode. */
  | 'in-board-apply';

export interface FieldStatus {
  key: string;
  step: string;
  /** The page's own label for the field, for the review summary. Never a value. */
  label?: string;
  status: 'filled' | 'mismatch' | 'skipped';
  /**
   * Whether the page marks the field required, when the driver can tell. A required field must never be left
   * `skipped` at review: the engine asks for it (or has it answered live) instead (R12). Uploads are not flagged:
   * a typed answer cannot attach a file, so a missing one is shown at review.
   */
  required?: boolean;
  /** Filled with an AI answer the candidate has not reviewed yet (R56): highlighted in the report. */
  ai?: true;
  /** SRI-124: the page (browser or ATS autofill) changed it after it was filled; it was filled again from the profile. */
  corrected?: true;
  /** Stored by the engine for a field skipped for want of an answer (`reason: 'no answer'`); reasons are not stored. */
  unanswered?: true;
  /** Why a field was skipped or mismatched. Never contains the field value. */
  reason?: string;
}

/** What a run did with the form's fields, by count, for its report (R12). Labels only, never values. */
export interface FillSummary {
  filled: number;
  /** Filled with an AI answer the candidate has not reviewed yet (R56). */
  aiAnswered: number;
  /** Questions the run stopped to ask the candidate. */
  pending: number;
  /** Optional fields nothing in the profile or the saved answers covers. */
  leftEmpty: number;
  /** The page's labels of the optional fields left empty. */
  leftEmptyLabels: string[];
}

export interface PendingQuestion {
  /** Normalized question key used in profile.answers. */
  key: string;
  label: string;
  type: 'text' | 'textarea' | 'select' | 'multiselect' | 'radio' | 'checkbox' | 'date' | 'file';
  options?: string[];
  required: boolean;
}

export type ActionClass = 'submit' | 'create-account' | 'sign-in' | 'send-verification' | 'sign-up' | 'safe';

/** A driver's explicit description of a dangerous control (feeds the guard, R15). */
export interface ActionMatcher {
  class: Exclude<ActionClass, 'safe'>;
  selector?: string;
  role?: string;
  name?: string | RegExp;
}

export type RunMode = 'dry-run' | 'live';

/**
 * What a driver needs to get past an ATS account wall. Only a live run with the real profile has it:
 * a dry run never reads the Keychain, creates an account or reads the candidate's email (R20).
 */
export interface AccountServices {
  /** The per-tenant password store; it throws where no Keychain exists. */
  keychain(): TenantKeychain;
  /** The candidate's explicit yes to creating an account for `email` on this tenant, accepting its terms. */
  confirmCreate(tenantHost: string, email: string): Promise<boolean>;
  /** The ATS's account verification mail sent after `since` (R21, Q5). */
  verificationEmail(since: Date): Promise<EmailCodeResult>;
}

export interface RunContext {
  page: Page;
  /** The frame holding the application, when it is not the main one. */
  frame?: Frame;
  /** Every click, key press or selection goes through the guard (R15). */
  guard: ActionGuard;
  target: AtsTarget;
  mode: RunMode;
  appId: string;
  /** Narrowed to the profile schema type by the profile module. */
  profile: unknown;
  /** Optional metadata about the posting (R8): the questions a driver can plan for. */
  hints?: JobHints;
  /**
   * Set when `apply resume` continues a stored application. The browser is new: a driver may skip
   * `completedSteps` only if the ATS itself kept them (a saved draft); otherwise it refills them,
   * which is safe because repeating a step is idempotent (R23). Decide by `completedSteps`: `step`
   * is the step that asked for input, or for a killed run only the checkpoint after the last
   * completed step (`after:<step>`), not the step that was interrupted.
   */
  resume?: {
    step: string;
    completedSteps: readonly string[];
    /** The multi-page walker's progress (R47): the pages walked so far, in order, and the last one's place. */
    pages?: readonly string[];
  };
  /** Live runs only: sign in or create the tenant account. */
  account?: AccountServices;
}

/** What a driver gets when the candidate has confirmed a submission (R17). */
export interface SubmitContext extends RunContext {
  /**
   * The one-time token the guard needs to click the final submit control. Only the submission gate
   * hands this out, after its checks, and it works once: a second call throws.
   */
  authorize(target: Locator, operation?: string): Promise<SubmitAuthorization>;
}

/** The ATS's answer to a submission. `verification` means a code from the candidate's email is needed. */
export type SubmitResult =
  | { kind: 'submitted' }
  | {
    kind: 'verification';
    /**
     * Types the code and finishes. `authorize` is one more single-use token, for a verification step whose
     * own button the guard counts as a submit.
     */
    enter(code: string, authorize: SubmitContext['authorize']): Promise<{ kind: 'submitted' } | { kind: 'failed'; detail: string }>;
  }
  | { kind: 'failed'; detail: string };

/** The walker's place in a multi-page application: the 1-based page index and the pages walked so far. */
export interface PageProgress {
  index: number;
  pages: string[];
}

export type StepResult =
  /** `page`: where the multi-page walker is (R47), saved so `apply resume` knows the pages walked. */
  | { kind: 'filled'; step: string; fields: FieldStatus[]; page?: PageProgress }
  | { kind: 'needs-input'; step: string; questions: PendingQuestion[] }
  | { kind: 'blocked'; reason: BlockedReason; detail: string }
  | { kind: 'review'; step: string };

export interface AtsDriver {
  readonly ats: AtsName;
  /** URL rule. */
  matches(url: URL): boolean;
  /** DOM marker. */
  confirm(page: Page): Promise<boolean>;
  /**
   * Fill step by step, yielding after each. Yield a step's `filled` result before clicking anything
   * that leaves the page: the engine only records yielded steps, so a submit refused by the guard
   * mid-step ends at review without that step's fields. Prefer yielding `review` over clicking submit.
   */
  steps(ctx: RunContext): AsyncIterable<StepResult>;
  /** Feeds the guard (R15). */
  dangerousActions: readonly ActionMatcher[];
  /** Email allowlist (R22). */
  verificationSenders: readonly string[];
  /**
   * Selectors of the ATS's own page-step controls that post their form natively (a server-rendered
   * Next). The guard lets such a control's form submit happen as a page step; how the control is
   * classified (submit by name, sign-in, create-account) is unchanged.
   */
  formNavigation?: readonly string[];
  /** Anchored wording of the ATS's verification mail (R21); without it the candidate is asked for the code. */
  verificationEmail?: { codePattern: RegExp; linkPattern?: RegExp };
  /**
   * Click the final submit control with `ctx.authorize` and report what the ATS shows next. Called
   * only by the submission gate; `steps` must never submit. Without it, the candidate submits in the window.
   */
  submitApplication?(ctx: SubmitContext): Promise<SubmitResult>;
  /**
   * Whether the page is this ATS's own account wall: its sign-in host, or its sign-in step on its own host
   * or the target's. The engine then hands the page to the driver as it is (R20): a sign-in page is not a
   * posting, so detection would not know it, and the generic login check would end the run as login-required.
   */
  accountWall?(page: Page, target: AtsTarget): Promise<boolean>;
}

export type Outcome = 'review' | 'needs-input' | 'blocked' | 'unsupported' | 'error';

/** 0 review, 10 needs input, 20 blocked, 30 unsupported, 1 error (R1). */
export type ExitCode = 0 | 10 | 20 | 30 | 1;

/** Which exit code each outcome maps to. The CLI's runtime map should be typed `satisfies OutcomeExitCode`. */
export type OutcomeExitCode = {
  review: 0;
  'needs-input': 10;
  blocked: 20;
  unsupported: 30;
  error: 1;
};

/** Compile-time guard: OutcomeExitCode has exactly the Outcome keys, each an ExitCode. */
export type OutcomeExitCodeIsComplete = OutcomeExitCode extends Record<Outcome, ExitCode>
  ? Outcome extends keyof OutcomeExitCode
    ? true
    : never
  : never;
