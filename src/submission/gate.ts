import { createSubmitAuthority } from '../browser/authorization.ts';
import type { ApplicationState } from '../state/index.ts';
import type { AtsTarget, RunMode } from '../types.ts';

/** Issues the one-time tokens the guard accepts for a submit; held by the run, used only by this gate's callers. */
export type SubmissionAuthority = ReturnType<typeof createSubmitAuthority>;
export const createSubmissionAuthority = (): SubmissionAuthority => createSubmitAuthority();

/** What the candidate retypes to confirm a submission (R17). */
export interface Confirmation {
  company: string;
  jobId: string;
}

/** The employer name the ATS link carries: a board token, a Workday tenant, or the link's own host. */
export function expectedCompany(target: AtsTarget): string {
  return target.boardToken ?? target.tenant ?? new URL(target.applyUrl).hostname.split('.')[0]!;
}

const simplify = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s_-]+/g, '');

/** Case, spacing and `-`/`_` do not matter in a company name; a job ID is compared as typed. */
export function confirms(target: AtsTarget, { company, jobId }: Confirmation): boolean {
  return simplify(company) === simplify(expectedCompany(target)) && jobId.trim() === target.jobId;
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
}

/** R17: why this submission must be refused, or `undefined` when every condition holds. */
export function refusal({ profile, mode, state, confirmation, isAlive, current }: Submission): string | undefined {
  if (profile.dummy === true) return 'A dummy profile never submits. Use your real profile.';
  if (mode !== 'live') return 'Submitting needs --live.';
  if (!state) return 'No stored application has that ID.';
  if (state.finished) return 'This application was already submitted.';
  const { session } = state;
  if (!session || session.endedAt !== undefined || !isAlive(session.pid) ||
    (current && (session.id !== current.id || session.pid !== current.pid))) {
    return 'No review session is open for this application. Run it again and submit from its review window.';
  }
  if (session.reviewReachedAt === null) return 'Review has not been reached in this session yet.';
  if (confirmation && !confirms(state.target, confirmation)) {
    return 'The company name and job ID do not match this application.';
  }
  return undefined;
}
