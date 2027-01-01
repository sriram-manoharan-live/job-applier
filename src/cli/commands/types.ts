import type { AssistOffer } from '../../boards/index.ts';
import type { LoadedProfile, ProfileIssue, ProfileSource, RoleSummary } from '../../profile/index.ts';
import type { ProfileCheck } from '../../profile/check.ts';
import type { InboxItem, SyncReport } from '../../monitor/index.ts';
import type { TrackerEntry } from '../../tracker/index.ts';
import type { AtsName, BlockedReason, FieldStatus, FillSummary, Outcome, PendingQuestion, RunMode } from '../../types.ts';

export interface CommandContext {
  command: string;
  args: string[];
  options: Record<string, string | boolean | undefined>;
  mode: RunMode;
  /** Where `profile` comes from: a file (`--profile`) or a role profile (R55). */
  profileSource: ProfileSource;
  /** The role profile in use, or null for a single-file profile. */
  role: string | null;
  /**
   * The profile the command runs with. For an onboarding command (`portal`, `import`, `setup`) it can be unfinished,
   * or empty when the role does not exist yet: `profileState` says so. Every other command gets a complete one.
   */
  profile: LoadedProfile;
  /** Absent when the profile is complete. */
  profileState?: ProfileState;
  io: CommandIo;
  /** Adds values learned during the run to the ones hidden from the output. */
  protect: (values: string[]) => void;
}

/** How far along an onboarding command's profile is: only the missing paths, never a value. */
export type ProfileState = { kind: 'complete' } | { kind: 'incomplete'; missing: ProfileIssue[] } | { kind: 'no-role' };

export interface CommandIo {
  input: NodeJS.ReadableStream;
  /** Prompts go here (stderr), so stdout stays the result. */
  output: { write(s: string): unknown };
  isTTY: boolean;
}

export interface ApplicationSummary {
  appId: string;
  /** Absent, with `invalid`, when the stored state cannot be read. */
  ats?: AtsName;
  jobId?: string;
  currentStep?: string;
  lastResult?: { status: string; step: string } | null;
  finished?: boolean;
  updatedAt?: string;
  /** Its run is going now (SRI-126): filling, or with its window open at review. */
  running?: true;
  invalid?: true;
}

/** Steps and statuses of one application. Never a value. */
export interface ApplicationDetail {
  appId: string;
  ats: AtsName;
  jobId: string;
  mode: RunMode;
  currentStep: string;
  completedSteps: string[];
  fields: FieldStatus[];
  pendingQuestions: PendingQuestion[];
  lastResult: { status: string; step: string } | null;
  finished: boolean;
  updatedAt: string;
}

/** `import linkedin|resume`: what was read, what was added to the board, and which profile changes still wait. */
export interface ImportSummary {
  files: { found: string[]; missing: string[] };
  /** LinkedIn only. */
  applications?: { added: number; duplicates: number; savedJobs: number };
  /** Resume only: values left out because the resume's text does not back them, by section (no values). */
  dropped?: Record<string, number>;
  changes: { id: string; section: string; op: string; label: string }[];
  applied: string[];
  stale: string[];
  copy?: string;
}

/** One draft as `--json` reports it: never the answer or the quotes, which stay on the terminal and in the portal. */
export interface DraftSummary {
  key: string;
  status: 'drafted' | 'needs-candidate' | 'never-draft' | 'accepted' | 'edited' | 'rejected';
  confidence?: 'low' | 'medium' | 'high';
  category?: string;
  /** How many verified quotes back it. */
  sources: number;
}

/** What `apply report` says about one application for the QA record: no value, company, title or URL. */
export interface ApplicationReport {
  appId: string;
  ats: AtsName;
  mode: RunMode;
  /** The application's last result, `none` when it has none. */
  status: string;
  finished: boolean;
  steps: { step: string; completed: boolean; fields: Partial<Record<FieldStatus['status'], number>> }[];
  /** Who sent it, when, from the audit log (a submission by the candidate's own click says `candidate`). */
  audit: { outcome: string; by?: string; at: string }[];
  /** Absolute local paths. */
  screenshots: string[];
}

export interface CommandOutcome {
  kind: Outcome;
  appId?: string;
  step: string;
  pendingQuestions?: PendingQuestion[];
  /** A run's report: filled, AI-answered, pending and left-empty counts (R12). */
  fillSummary?: FillSummary;
  blocked?: { reason: BlockedReason; detail: string };
  /** R52: the posting is applied to inside a job board; assisted mode can help the candidate do it themselves. */
  assist?: AssistOffer;
  screenshotDir?: string;
  message?: string;
  applications?: ApplicationSummary[];
  application?: ApplicationDetail;
  /** `apply mail`: the configured provider and whether it can read mail. */
  mail?: { provider: 'gmail' | 'outlook'; connected?: boolean };
  /** `mail sync` / `mail watch`: what the pass(es) did. */
  mailSync?: SyncReport;
  /** `mail inbox`: messages waiting for the candidate; `assign`/`confirm`/`dismiss`: the one decided. */
  inbox?: InboxItem[];
  /** `list`: the tracked applications, without their timelines. */
  tracked?: Omit<TrackerEntry, 'events'>[];
  /** `show` and `mark`: one tracked application with its timeline. */
  trackedApplication?: TrackerEntry;
  /** `apply profile`: the role profiles, by slug and title. */
  roles?: RoleSummary[];
  /** `import linkedin`: the result of the import. */
  imported?: ImportSummary;
  /** `apply draft`: each pending question's draft state (R46). */
  drafts?: DraftSummary[];
  /** `apply profile check`. */
  profileCheck?: ProfileCheck;
  /** `apply report`. */
  report?: ApplicationReport;
  /** Applications whose stored progress `prune` removed. */
  pruned?: string[];
  /** Settles when the browser left open at review is done with; the process stays alive until then. */
  hold?: Promise<void>;
}

export type CommandHandler = (context: CommandContext) => Promise<CommandOutcome> | CommandOutcome;

