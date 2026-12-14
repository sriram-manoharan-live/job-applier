import { createSubmitAuthority } from '../browser/authorization.ts';
import { mockAtsAllows, type MockAtsGrant } from '../browser/mock-ats.ts';
import type { OwnedLimit } from './owned.ts';
import { ownedTargetRefusal } from './owned.ts';
import type { ApplicationState } from '../state/index.ts';
import type { AtsTarget, RunMode } from '../types.ts';

/** Issues the one-time tokens the guard accepts for a submit; held by the run, used only by this gate's callers. */
export type SubmissionAuthority = ReturnType<typeof createSubmitAuthority>;
export const createSubmissionAuthority = (): SubmissionAuthority => createSubmitAuthority();

/** What the candidate retypes to confirm a submission (R17). */
export interface Confirmation {
  company: string;
  jobId: string;
  /** The review session the candidate was shown; a different one never accepts it. */
  sessionId?: string;
}

/** The employer name the ATS link carries: a board token, a Workday tenant, or the link's own host. */
export function expectedCompany(target: AtsTarget): string {
  return target.boardToken ?? target.tenant ?? new URL(target.applyUrl).hostname.split('.')[0]!;
}

/** Both are compared exactly as shown: no case, spacing or punctuation is forgiven. */
export function confirms(target: AtsTarget, { company, jobId }: Confirmation): boolean {
  return company === expectedCompany(target) && jobId === target.jobId;
}

export function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Not permitted means the process exists.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export interface Submission {
  /** Only the dummy flag matters here. */
  profile: { dummy?: boolean };
  mode: RunMode;
  state: ApplicationState | undefined;
  /** Absent while the command only decides whether to ask for one. */
  confirmation?: Confirmation;
  isAlive: (pid: number) => boolean;
  /** Set by the review session itself: the stored session must be this one. */
  current?: { id: string; pid: number };
  /** R32: the loopback mock ATS a test harness started; only its own applications are exempt. */
  mock?: MockAtsGrant;
  /** R33: set for the test-owned profile: it submits only to the board it is bound to. */
  owned?: OwnedLimit;
  /** The application's AI answers that still need the candidate (R56). */
  ai?: { unreviewed: readonly string[]; stale: readonly string[] };
}

const listed = (labels: readonly string[]) => labels.slice(0, 10).map((label) => `\n  - ${label}`).join('') + (labels.length > 10 ? `\n  … and ${labels.length - 10} more` : '');

/** R17: why this submission must be refused, or `undefined` when every condition holds. */
export function refusal({ profile, mode, state, confirmation, isAlive, current, mock, ai, owned }: Submission): string | undefined {
  // The dummy profile submits to the loopback mock ATS and nowhere else; every other condition still holds.
  const mockRun = profile.dummy === true && state !== undefined && mockAtsAllows(mock, state.target.applyUrl);
  if (profile.dummy === true && !mockRun) return 'A dummy profile never submits. Use your real profile.';
  if (mode !== 'live' && !mockRun) return 'Submitting needs --live.';
  if (!state) return 'No stored application has that ID.';
  const wrongBoard = ownedTargetRefusal(owned, state.target);
  if (wrongBoard) return wrongBoard;
  if (state.finished) return 'This application was already submitted.';
  const { session } = state;
  if (!session || session.endedAt !== undefined || !isAlive(session.pid) ||
    (current && (session.id !== current.id || session.pid !== current.pid)) ||
    (confirmation?.sessionId !== undefined && confirmation.sessionId !== session.id)) {
    return 'No review session is open for this application. Run it again and submit from its review window.';
  }
  // Review counts only when it happened inside this session.
  const reached = session.reviewReachedAt === null ? Number.NaN : Date.parse(session.reviewReachedAt);
  if (!(reached >= Date.parse(session.startedAt) && reached <= Date.now())) return 'Review has not been reached in this session yet.';
  if (ai?.unreviewed.length) {
    return `${ai.unreviewed.length} AI answer(s) in this application are not reviewed yet. Accept or edit them first ` +
      `(in this window's prompt, \`apply answers review\`, or the portal):${listed(ai.unreviewed)}`;
  }
  if (ai?.stale.length) {
    return `AI answer(s) were edited after this form was filled, so the page still holds the old text. ` +
      `Run \`apply resume <appId>\` to refill them:${listed(ai.stale)}`;
  }
  if (confirmation && !confirms(state.target, confirmation)) {
    return 'The company name and job ID do not match this application.';
  }
  return undefined;
}
