import { constants } from 'node:fs';
import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '../home/atomic.ts';
import type { AtomicDeps } from '../home/atomic.ts';
import type { HomePaths } from '../home/layout.ts';
import { createLogger } from '../log/index.ts';
import type { LoggerOptions } from '../log/index.ts';
import type { AtsTarget, RunMode } from '../types.ts';
import {
  appendPrivateFileSync, hasCode, ifPresent, openPrivateFile, privateDirectory, readPrivateFile, UnsafeStatePath,
} from './files.ts';
import { acquireApplicationLock, acquireCreationLock, ApplicationLockBusy } from './locks.ts';
import { appIdSchema, applicationId, parseJson, stateSchema, validate } from './schema.ts';
import type { ApplicationState } from './schema.ts';

type Progress = Pick<ApplicationState, 'currentStep' | 'fields' | 'pendingQuestions' | 'lastResult' | 'finished' | 'session' | 'walker' | 'aiAnswers' | 'prefilled'>;
type CompletedStep = {
  step: string;
  nextStep: string;
  fields: ApplicationState['fields'];
};

interface CreateApplication {
  target: AtsTarget;
  mode: RunMode;
  profileFingerprint: string;
  currentStep: string;
  role?: string;
}

export class InvalidApplicationState extends Error {}

function isPrunable(state: ApplicationState | undefined, cutoff: number): state is ApplicationState {
  return state?.finished === true && Date.parse(state.updatedAt) < cutoff;
}

function assertSameTarget(existing: ApplicationState, { tenant, boardToken, applyUrl }: AtsTarget): void {
  if (existing.target.tenant !== tenant || existing.target.boardToken !== boardToken ||
    new URL(existing.target.applyUrl).hostname !== new URL(applyUrl).hostname) {
    throw new Error('Application ID belongs to a different target');
  }
}

export function resumePoint(state: ApplicationState, profileFingerprint: string, mode: RunMode): string {
  if (state.profileFingerprint !== profileFingerprint) throw new Error('Application profile changed');
  if (state.mode !== mode) throw new Error('Application run mode changed');
  if (state.finished) throw new Error('Application is finished');
  return state.currentStep;
}

/** What a run has not yet done: the start of a new application, and of a restarted one. */
const noProgress = () => ({ completedSteps: [], fields: [], pendingQuestions: [], lastResult: null, walker: undefined, aiAnswers: undefined, prefilled: undefined });

/** Call mutations in sequence while holding the application host lock. */
export class ApplicationStore {
  private readonly home: HomePaths;
  private readonly now: () => Date;
  private readonly atomic: Partial<AtomicDeps>;

  constructor(home: HomePaths, options: { now?: () => Date; atomic?: Partial<AtomicDeps> } = {}) {
    this.home = home;
    this.now = options.now ?? (() => new Date());
    this.atomic = options.atomic ?? {};
  }

  paths(appId: string) {
    const directory = path.join(this.home.applications, validate(appIdSchema, appId, 'application ID'));
    return {
      directory,
      state: path.join(directory, 'state.json'),
      screenshots: path.join(directory, 'screenshots'),
      stepsLog: path.join(directory, 'steps.log'),
    };
  }

  async create(input: CreateApplication): Promise<ApplicationState> {
    const timestamp = this.now().toISOString();
    const state = validate(stateSchema, {
      ...input,
      schemaVersion: 1,
      appId: applicationId(input.target),
      ats: input.target.ats,
      ...noProgress(),
      finished: false,
      createdAt: timestamp,
      updatedAt: timestamp,
    }, 'application state');
    const release = await acquireCreationLock(this.home, state.appId);
    try {
      return await this.initialize(state);
    } finally {
      await release();
    }
  }

  private async initialize(state: ApplicationState): Promise<ApplicationState> {
    const paths = this.paths(state.appId);
    await privateDirectory(this.home.applications);
    await privateDirectory(paths.directory, true);
    const existing = await this.load(state.appId);
    if (existing) {
      assertSameTarget(existing, state.target);
      throw new Error('Application already exists');
    }
    await privateDirectory(paths.screenshots, true);
    const stepsLog = await ifPresent(openPrivateFile(paths.stepsLog, constants.O_RDONLY));
    if (stepsLog) {
      await stepsLog.close();
    } else {
      await writeFileAtomic(paths.stepsLog, '', this.atomic);
    }
    return this.write(state);
  }

  /** A new browser session refills from the start, so earlier progress is dropped. */
  async restart(appId: string, input: CreateApplication): Promise<ApplicationState> {
    const state = await this.requireState(appId);
    if (state.finished) throw new Error('Application is finished');
    assertSameTarget(state, input.target);
    return this.write({
      ...state, ...input, ...noProgress(),
      // The run that restarts it says which role it uses now; none for a single-file profile.
      role: input.role,
      session: undefined, updatedAt: this.touch(state),
    });
  }

  async load(appId: string): Promise<ApplicationState | undefined> {
    const paths = this.paths(appId);
    await privateDirectory(this.home.applications);
    if (!await ifPresent(privateDirectory(paths.directory))) return undefined;
    const raw = await readPrivateFile(paths.state);
    if (raw === undefined) return undefined;
    try {
      const state = validate(stateSchema, parseJson(raw), 'application state');
      if (state.appId !== appId) throw new Error('Application ID mismatch');
      return state;
    } catch {
      throw new InvalidApplicationState('Invalid stored application state');
    }
  }

  /** Every stored application, newest first. Unreadable state is reported, not thrown. */
  async list(): Promise<{ appId: string; state?: ApplicationState }[]> {
    await privateDirectory(this.home.applications);
    const found: { appId: string; state?: ApplicationState }[] = [];
    for (const appId of (await readdir(this.home.applications)).sort()) {
      if (!appIdSchema.safeParse(appId).success) continue;
      try {
        const state = await this.load(appId);
        // A pruned application keeps its directory and log, but no state.
        if (state) found.push({ appId, state });
      } catch {
        found.push({ appId });
      }
    }
    const updated = (entry: { state?: ApplicationState }) => entry.state?.updatedAt ?? '';
    return found.sort((a, b) => updated(b).localeCompare(updated(a)));
  }

  private async requireState(appId: string): Promise<ApplicationState> {
    const state = await this.load(appId);
    if (!state) throw new Error('Application state is missing');
    return state;
  }

  private async write(state: ApplicationState): Promise<ApplicationState> {
    const checked = validate(stateSchema, state, 'application state');
    await writeFileAtomic(this.paths(checked.appId).state, JSON.stringify(checked) + '\n', this.atomic);
    return checked;
  }

  private touch(state: ApplicationState): string {
    return new Date(Math.max(this.now().getTime(), Date.parse(state.updatedAt))).toISOString();
  }

  async update(appId: string, progress: Partial<Progress>): Promise<ApplicationState> {
    const state = await this.requireState(appId);
    // Select the mutable keys even for untyped callers.
    const {
      currentStep = state.currentStep, fields = state.fields,
      pendingQuestions = state.pendingQuestions, lastResult = state.lastResult,
      finished = state.finished, session = state.session, walker = state.walker, aiAnswers = state.aiAnswers,
      prefilled = state.prefilled,
    } = progress;
    if (state.finished && !finished) throw new Error('Application is finished');
    return this.write({
      ...state, currentStep, fields, pendingQuestions, lastResult, finished, session, walker, aiAnswers, prefilled, updatedAt: this.touch(state),
    });
  }

  async completeStep(appId: string, completion: CompletedStep): Promise<ApplicationState> {
    const state = await this.requireState(appId);
    const { step, nextStep, fields } = completion;
    if (state.completedSteps.includes(step)) return state;
    if (state.finished || state.currentStep !== step || fields.some((field) => field.step !== step)) {
      throw new Error('Invalid completed step');
    }
    return this.write({
      ...state,
      completedSteps: [...state.completedSteps, step],
      currentStep: nextStep,
      fields: [...state.fields.filter((field) => field.step !== step), ...fields],
      pendingQuestions: [],
      lastResult: null,
      updatedAt: this.touch(state),
    });
  }

  async saveScreenshot(appId: string, filename: string, data: Uint8Array): Promise<void> {
    if (!/^\d{2,}-[\w-]+\.png$/.test(filename)) throw new Error('Invalid screenshot filename');
    await this.requireState(appId);
    const { screenshots } = this.paths(appId);
    await privateDirectory(screenshots);
    await writeFileAtomic(path.join(screenshots, filename), data, this.atomic);
  }

  async stepLogger(appId: string, options: Omit<LoggerOptions, 'sink'> = {}) {
    await this.requireState(appId);
    const { stepsLog } = this.paths(appId);
    await (await openPrivateFile(stepsLog, constants.O_WRONLY)).close();
    return createLogger({ ...options, sink: { write: (line) => appendPrivateFileSync(stepsLog, line) } });
  }

  /** The cutoff is exclusive. Keep the redacted step log and the home-level audit log. */
  async prune(olderThan: Date): Promise<string[]> {
    const cutoff = olderThan.getTime();
    if (!Number.isFinite(cutoff)) throw new Error('Invalid retention cutoff');
    await privateDirectory(this.home.applications);
    const removed: string[] = [];
    for (const appId of await readdir(this.home.applications)) {
      if (!appIdSchema.safeParse(appId).success) continue;
      const state = await this.loadForPrune(appId);
      if (!isPrunable(state, cutoff)) continue;
      const hostname = new URL(state.target.applyUrl).hostname;
      const release = await acquireApplicationLock(hostname, 'dry-run').catch((error: unknown) => {
        if (error instanceof ApplicationLockBusy) return undefined;
        throw error;
      });
      if (!release) continue;
      try {
        const current = await this.loadForPrune(appId);
        if (!isPrunable(current, cutoff) ||
          new URL(current.target.applyUrl).hostname !== hostname) continue;
        const paths = this.paths(appId);
        await rm(paths.screenshots, { recursive: true, force: true });
        for (const name of await readdir(paths.directory)) {
          if (/^\.state\.json\.\d+\.[a-f0-9]{12}\.tmp$/.test(name)) {
            await rm(path.join(paths.directory, name), { force: true });
          }
        }
        await rm(paths.state, { force: true });
        removed.push(appId);
      } finally {
        await release();
      }
    }
    return removed;
  }

  private async loadForPrune(appId: string): Promise<ApplicationState | undefined> {
    try {
      return await this.load(appId);
    } catch (error) {
      if (error instanceof InvalidApplicationState || error instanceof UnsafeStatePath ||
        hasCode(error, 'ELOOP')) return undefined;
      throw error;
    }
  }
}
