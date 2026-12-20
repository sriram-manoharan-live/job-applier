import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import type { RunMode } from '../types.ts';
import { HttpError } from './http.ts';

/** What a job does: finish an application after answers, fill it again from a changed profile, or start one (R55). */
export type JobKind = 'resume' | 'refill' | 'apply';

export interface Job {
  /** Null for a new application until the run's result names it. */
  appId: string | null;
  kind: JobKind;
  /** The mode this run was started in: a dry run, or a real application that stops at review. */
  mode?: RunMode;
  state: 'running' | 'finished';
  /** The CLI result's status once it has finished (`review`, `needs-input`, …); never its output text. */
  status?: string;
  exitCode?: number;
}

/** The part of a child process the runner uses. */
export interface ChildLike {
  stdout: NodeJS.ReadableStream | null;
  once(event: 'close', listener: (code: number | null) => void): unknown;
  once(event: 'error', listener: (error: Error) => void): unknown;
  kill(signal: NodeJS.Signals): unknown;
}

export type Spawner = (command: string, args: string[]) => ChildLike;

/** The CLI entry point, run by the same Node binary as the portal. */
export const CLI = fileURLToPath(new URL('../../bin/apply.ts', import.meta.url));

const MAX_OUTPUT = 64 * 1024;

const defaultSpawn: Spawner = (command, args) =>
  spawn(command, args, { stdio: ['ignore', 'pipe', 'ignore'] });

/** The status and application ID of the CLI's `--json` result line, if it printed one. */
function resultOf(output: string): { status?: string; appId?: string } {
  try {
    const { status, appId } = JSON.parse(output.trim().split('\n').at(-1)!) as { status?: unknown; appId?: unknown };
    return {
      ...(typeof status === 'string' && { status }),
      ...(typeof appId === 'string' && /^[a-f0-9]{64}$/.test(appId) && { appId }),
    };
  } catch {
    return {};
  }
}

/**
 * Runs `apply <args>` in a child process, one at a time (a run drives a browser, R19). The child takes the
 * application lock and records the outcome in the tracker itself; the portal only reports where it stands.
 */
export class JobRunner {
  current: Job | undefined;
  private readonly command: string;
  private readonly prefix: string[];
  private readonly spawner: Spawner;
  private child: ChildLike | undefined;
  /** Settles once the latest job has ended and its cleanup has run. */
  private ended: Promise<void> = Promise.resolve();
  /** Set by `stop()`: a portal that is closing starts nothing new. */
  private stopped = false;

  constructor(options: { command?: string; prefix?: string[]; spawn?: Spawner } = {}) {
    this.command = options.command ?? process.execPath;
    this.prefix = options.prefix ?? ['--disable-warning=ExperimentalWarning', CLI];
    this.spawner = options.spawn ?? defaultSpawn;
  }

  get busy(): boolean {
    return this.current?.state === 'running';
  }

  /** Starts the job; `done` runs once it has ended, however it ended. */
  start(appId: string | null, args: string[], done: () => Promise<void> = async () => undefined, kind: JobKind = 'resume', mode?: RunMode): Job {
    if (this.stopped) throw new HttpError(503, 'The portal is closing');
    if (this.busy) throw new HttpError(409, 'Another application is already running');
    const job: Job = { appId, kind, ...(mode && { mode }), state: 'running' };
    this.current = job;
    let output = '';
    let settle!: () => void;
    this.ended = new Promise((resolve) => { settle = resolve; });
    const finish = (exitCode: number) => {
      if (job.state === 'finished') return;
      this.child = undefined;
      job.state = 'finished';
      job.exitCode = exitCode;
      const { status, appId: named } = resultOf(output);
      if (status !== undefined) job.status = status;
      job.appId ??= named ?? null;
      void done().catch(() => undefined).finally(settle);
    };
    try {
      const child = this.spawner(this.command, [...this.prefix, ...args]);
      this.child = child;
      // The result is the last line: keep the tail of the output.
      child.stdout?.on('data', (chunk: Buffer) => { output = (output + chunk.toString('utf8')).slice(-MAX_OUTPUT); });
      child.once('error', () => finish(1));
      child.once('close', (code) => finish(code ?? 1));
    } catch {
      finish(1);
    }
    return job;
  }

  /**
   * Stops a running job, refuses any later start, and waits until the job has ended and cleaned up; a portal never
   * leaves a run behind, even one a request already in flight would start after this.
   */
  async stop(): Promise<void> {
    this.stopped = true;
    this.child?.kill('SIGTERM');
    await this.ended;
  }
}
