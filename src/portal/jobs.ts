import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import type { RunMode } from '../types.ts';
import { HttpError } from './http.ts';
import { blockers, isActive, isOpen, positions, startable, type JobState, type Slot } from './queue.ts';

export type { JobState } from './queue.ts';

/** What a job does: finish an application after answers, fill it again from a changed profile, or start one (R55). */
export type JobKind = 'resume' | 'refill' | 'apply';

export interface Job {
  /** The run's own ID: a new application has no appId until its run names it. */
  id: string;
  /** Null for a new application until the run's result (or its stored state) names it. */
  appId: string | null;
  kind: JobKind;
  /** The mode this run was started in: a dry run, or a real application that stops at review. */
  mode?: RunMode;
  state: JobState;
  /** The CLI result's status once it has one (`review`, `needs-input`, …); never its output text. */
  status?: string;
  exitCode?: number;
  /** The role profile it fills with. */
  role?: string;
  /** The job's host: runs on one host wait for each other. */
  host?: string;
  /** Who it is for and where it is, from the tracker and the stored state once the run names its application. */
  company?: string;
  title?: string;
  ats?: string;
  step?: string;
  /** When it was asked for, and when its process started. */
  queuedAt: string;
  startedAt?: string;
  /** Its place in the queue, from 1, while queued. */
  position?: number;
  /** While queued: the runs in its way (none when it only waits for a free slot). */
  waitingFor?: string[];
  /** Set once Cancel was asked for, until its process has ended. */
  stopping?: true;
  /** Whether Open window can bring its browser window to the front. */
  window?: true;
}

/** The part of a child process the runner uses. */
export interface ChildLike {
  pid?: number | undefined;
  stdout: NodeJS.ReadableStream | null;
  once(event: 'close', listener: (code: number | null) => void): unknown;
  once(event: 'error', listener: (error: Error) => void): unknown;
  kill(signal: NodeJS.Signals): unknown;
}

export type Spawner = (command: string, args: string[]) => ChildLike;

/** What the portal adds to the runner: where a run stands, and the record of a cancelled one. */
export interface RunnerHooks {
  /** What the stored state and the tracker say about a going run (whose process is `pid`), if anything. */
  observe?: (job: Readonly<Job>, pid: number | undefined) => Promise<Observation | undefined>;
  /** Records a cancelled run in its state and the tracker, once its process has ended. */
  cancelled?: (appId: string) => Promise<unknown>;
}

export type Observation = Partial<Pick<Job, 'appId' | 'company' | 'title' | 'ats' | 'step' | 'host' | 'window'>>;

/** The CLI entry point, run by the same Node binary as the portal. */
export const CLI = fileURLToPath(new URL('../../bin/apply.ts', import.meta.url));

const MAX_OUTPUT = 64 * 1024;
/** Finished runs kept for the page to show how they ended. */
const KEEP_FINISHED = 10;
export const DEFAULT_LIMIT = 3;

const defaultSpawn: Spawner = (command, args) =>
  spawn(command, args, { stdio: ['ignore', 'pipe', 'ignore'] });

/** The status, step and application ID of the CLI's `--json` result line, if it printed one. */
function resultOf(output: string): { status?: string; step?: string; appId?: string } {
  try {
    const { status, step, appId } = JSON.parse(output.trim().split('\n').at(-1)!) as { status?: unknown; step?: unknown; appId?: unknown };
    return {
      ...(typeof status === 'string' && { status }),
      ...(typeof step === 'string' && { step }),
      ...(typeof appId === 'string' && /^[a-f0-9]{64}$/.test(appId) && { appId }),
    };
  } catch {
    return {};
  }
}

interface Run {
  job: Job;
  args: string[];
  done: () => Promise<void>;
  child?: ChildLike | undefined;
  /** Runs it waits for, whatever their host (see Slot.after). */
  after?: string[];
  cancelling?: boolean;
  killTimer?: NodeJS.Timeout;
  /** Settles once the run has ended and its cleanup has run. */
  ended: Promise<void>;
  settle: () => void;
}

const slot = ({ job, after }: Run): Slot => ({ id: job.id, state: job.state, host: job.host, mode: job.mode, after });

/**
 * Runs `apply <args>` in child processes, up to `limit` filling at once (SRI-126); more wait in a queue. Each child has
 * its own browser and takes the host's run lock itself (R19), so the runner never starts two on one host, nor two
 * real applications, together. A run stopped at review keeps its window (and its locks) open but takes no slot. The
 * child records the outcome in the tracker itself; the portal only reports where it stands, and records a cancel.
 */
export class JobRunner {
  /** How many runs may fill at once. */
  limit: number;
  private readonly command: string;
  private readonly prefix: string[];
  private readonly spawner: Spawner;
  private readonly killAfterMs: number;
  private hooks: RunnerHooks = {};
  private readonly runs: Run[] = [];
  private latest: Job | undefined;
  /** Set by `stop()`: a portal that is closing starts nothing new. */
  private stopped = false;

  constructor(options: { command?: string; prefix?: string[]; spawn?: Spawner; limit?: number; killAfterMs?: number } = {}) {
    this.command = options.command ?? process.execPath;
    this.prefix = options.prefix ?? ['--disable-warning=ExperimentalWarning', CLI];
    this.spawner = options.spawn ?? defaultSpawn;
    this.limit = options.limit ?? DEFAULT_LIMIT;
    this.killAfterMs = options.killAfterMs ?? 15_000;
  }

  /** The portal's hooks: where a run stands, and how a cancelled one is recorded. */
  attach(hooks: RunnerHooks): void {
    this.hooks = hooks;
  }

  /** The run asked for last. */
  get current(): Job | undefined {
    return this.latest;
  }

  /** Whether any run is queued, filling or at review. */
  get busy(): boolean {
    return this.runs.some(({ job }) => isOpen(job));
  }

  /** Every run that is queued, filling or waiting at review, in the order they were asked for. */
  list(): Job[] {
    return this.runs.filter(({ job }) => isOpen(job)).map(({ job }) => job);
  }

  /** The PIDs of the runs' own processes. */
  pids(): Set<number> {
    return new Set(this.runs.flatMap(({ child }) => child?.pid === undefined ? [] : [child.pid]));
  }

  /** A run by its run ID, open or one of the last that ended. */
  get(id: string): Job | undefined {
    return this.runs.find(({ job }) => job.id === id)?.job;
  }

  /** The open run with this run ID or application ID. */
  find(id: string): Job | undefined {
    return this.open(id)?.job;
  }

  private open(id: string): Run | undefined {
    return this.runs.find(({ job }) => isOpen(job) && (job.id === id || job.appId === id));
  }

  /**
   * Asks for a run; it starts now when a slot is free and nothing is in its way, else it is queued. `done` runs once it
   * has ended, however it ended. An application already queued or going is refused, naming its run.
   */
  start(
    appId: string | null, args: string[], done: () => Promise<void> = async () => undefined, kind: JobKind = 'resume', mode?: RunMode,
    details: { role?: string | undefined; host?: string | undefined } = {},
  ): Job {
    if (this.stopped) throw new HttpError(503, 'The portal is closing');
    const already = appId === null ? undefined : this.open(appId);
    if (already) throw new HttpError(409, 'This application is already running or queued', { runs: [already.job] });
    const job: Job = {
      // Hex only, like every ID a path takes.
      id: randomUUID().replaceAll('-', ''), appId, kind, ...(mode && { mode }), state: 'queued',
      ...(details.role && { role: details.role }), ...(details.host && { host: details.host }), queuedAt: new Date().toISOString(),
    };
    let settle!: () => void;
    const ended = new Promise<void>((resolve) => { settle = resolve; });
    this.runs.push({ job, args, done, ended, settle });
    this.latest = job;
    this.pump();
    return job;
  }

  /** Starts what can start, and says where each queued run stands. */
  private pump(): void {
    const slots = this.runs.map(slot);
    if (!this.stopped) {
      for (const id of startable(slots, this.limit)) this.launch(this.runs.find(({ job }) => job.id === id)!);
    }
    const places = positions(this.runs.map(slot));
    for (const run of this.runs) {
      const { job } = run;
      const place = places.get(job.id);
      if (place === undefined) {
        delete job.position;
        delete job.waitingFor;
        continue;
      }
      job.position = place;
      job.waitingFor = blockers(slot(run), this.runs.map(slot)).map(({ id }) => id);
    }
  }

  private launch(run: Run): void {
    const { job } = run;
    job.state = 'running';
    job.startedAt = new Date().toISOString();
    let output = '';
    let ended = false;
    const finish = (exitCode: number) => {
      if (ended) return;
      ended = true;
      run.child = undefined;
      clearTimeout(run.killTimer);
      const { status, step, appId: named } = resultOf(output);
      job.appId ??= named ?? null;
      if (this.lockTaken(run, status, step)) return;
      delete job.window;
      job.exitCode = exitCode;
      if (status !== undefined) job.status = status;
      // A cancelled run stays open (stopping) until it is recorded, so nothing restarts it before.
      if (!run.cancelling) job.state = 'finished';
      const { appId } = job;
      const record = run.cancelling && appId && this.hooks.cancelled ? this.hooks.cancelled(appId) : Promise.resolve();
      void record.catch(() => undefined)
        .then(() => {
          if (!run.cancelling) return;
          job.state = 'cancelled';
          delete job.stopping;
        })
        .then(() => run.done()).catch(() => undefined)
        .finally(() => {
          run.settle();
          this.trim();
          this.pump();
        });
    };
    try {
      const child = this.spawner(this.command, [...this.prefix, ...run.args]);
      run.child = child;
      child.stdout?.on('data', (chunk: Buffer) => {
        // The result is the last line: keep the tail of the output.
        output = (output + chunk.toString('utf8')).slice(-MAX_OUTPUT);
        // A run that stops at review prints its result, then keeps its window open: it no longer takes a slot. A
        // headless run has no window to keep: it ends there.
        const { status, step, appId } = resultOf(output);
        if (job.state === 'running' && status === 'review' && step === 'review' && !run.args.includes('--headless')) {
          job.state = 'at-review';
          job.status = status;
          job.step = step;
          job.window = true;
          job.appId ??= appId ?? null;
          this.pump();
        }
      });
      child.once('error', () => finish(1));
      child.once('close', (code) => finish(code ?? 1));
    } catch {
      finish(1);
    }
  }

  /**
   * A child that found its host's run lock taken goes back in the queue, behind the runs going now, when one of those
   * is likely to hold it (a posting embedded on another site resolves to an ATS host only in the child). With
   * nothing of the portal's going, another process holds it: that is the run's result.
   */
  private lockTaken(run: Run, status: string | undefined, step: string | undefined): boolean {
    if (status !== 'error' || step !== 'lock' || run.cancelling || this.stopped) return false;
    const going = this.runs.filter((other) => other !== run && isActive(other.job)).map(({ job }) => job.id);
    if (!going.length) return false;
    run.after = going;
    run.job.state = 'queued';
    delete run.job.startedAt;
    this.pump();
    return true;
  }

  /** Keeps every open run and the last few that ended. */
  private trim(): void {
    const ended = this.runs.filter(({ job }) => !isOpen(job));
    for (const old of ended.slice(0, Math.max(0, ended.length - KEEP_FINISHED))) this.runs.splice(this.runs.indexOf(old), 1);
  }

  /**
   * Cancels a run by its run ID or application ID: a queued one is dropped; a going one is stopped (SIGTERM, which
   * closes its browser and releases its locks; SIGKILL if it has not ended in time), then recorded as `cancelled`.
   * Nothing is ever submitted. Resolves with the run, or undefined when no open run has that ID.
   */
  cancel(id: string): Job | undefined {
    const run = this.open(id);
    if (!run) return undefined;
    const { job } = run;
    if (job.state === 'queued') {
      job.state = 'cancelled';
      void run.done().catch(() => undefined).finally(() => {
        run.settle();
        this.trim();
      });
      this.pump();
      return job;
    }
    if (!run.cancelling) {
      run.cancelling = true;
      job.stopping = true;
      run.child?.kill('SIGTERM');
      run.killTimer = setTimeout(() => { run.child?.kill('SIGKILL'); }, this.killAfterMs);
      run.killTimer.unref();
    }
    return job;
  }

  /** Brings a going run's browser window to the front (the child listens for SIGUSR2). Resolves with whether it could. */
  focus(id: string): boolean {
    const run = this.open(id);
    if (!run?.child || !run.job.window || run.cancelling) return false;
    run.child.kill('SIGUSR2');
    return true;
  }

  /** Brings what the portal knows about each going run up to date: its application, step, company and window. */
  async refresh(): Promise<void> {
    const observe = this.hooks.observe;
    if (!observe) return;
    await Promise.all(this.runs.filter(({ job }) => isActive(job)).map(async (run) => {
      const seen = await observe(run.job, run.child?.pid).catch(() => undefined);
      if (!seen || !isActive(run.job)) return;
      const { appId, ...rest } = seen;
      Object.assign(run.job, rest);
      run.job.appId ??= appId ?? null;
    }));
    this.pump();
  }

  /**
   * Stops every run, refuses any later start, and waits until each has ended and cleaned up; a portal never leaves a
   * run behind, even one a request already in flight would start after this.
   */
  async stop(): Promise<void> {
    this.stopped = true;
    for (const run of this.runs) {
      if (run.job.state === 'queued') {
        run.job.state = 'cancelled';
        void run.done().catch(() => undefined).finally(run.settle);
      } else {
        run.child?.kill('SIGTERM');
      }
    }
    await Promise.all(this.runs.map(({ ended }) => ended));
  }
}
