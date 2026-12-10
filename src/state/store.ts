import { readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic } from '../home/atomic.ts';
import type { AtomicDeps } from '../home/atomic.ts';
import type { HomePaths } from '../home/layout.ts';
import type { AtsTarget, RunMode } from '../types.ts';
import { hasCode, privateDirectory, readPrivateFile, UnsafeStatePath } from './files.ts';
import { acquireApplicationLock, ApplicationLockBusy } from './locks.ts';
import { appIdSchema, applicationId, parseJson, stateSchema, validate } from './schema.ts';
import type { ApplicationState } from './schema.ts';

type Progress = Pick<ApplicationState, 'currentStep' | 'fields' | 'pendingQuestions' | 'lastResult' | 'finished'>;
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
}

class InvalidApplicationState extends Error {}

/** Pass the current profile fingerprint when deciding whether a run can resume. */
export function resumePoint(state: ApplicationState, profileFingerprint = state.profileFingerprint): string {
  if (state.profileFingerprint !== profileFingerprint) throw new Error('Application profile changed');
  if (state.finished) throw new Error('Application is finished');
  return state.currentStep;
}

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
      completedSteps: [],
      fields: [],
      pendingQuestions: [],
      lastResult: null,
      finished: false,
      createdAt: timestamp,
      updatedAt: timestamp,
    }, 'application state');
    const paths = this.paths(state.appId);
    await privateDirectory(this.home.applications);
    await privateDirectory(paths.directory, true);
    const existing = await this.load(state.appId);
    if (existing) {
      const { tenant, boardToken, applyUrl } = state.target;
      if (existing.target.tenant !== tenant || existing.target.boardToken !== boardToken ||
        new URL(existing.target.applyUrl).hostname !== new URL(applyUrl).hostname) {
        throw new Error('Application ID belongs to a different target');
      }
      throw new Error('Application already exists');
    }
    await privateDirectory(paths.screenshots, true);
    if (await readPrivateFile(paths.stepsLog) === undefined) {
      await writeFileAtomic(paths.stepsLog, '', this.atomic);
    }
    return this.write(state);
  }

  async load(appId: string): Promise<ApplicationState | undefined> {
    const paths = this.paths(appId);
    await privateDirectory(this.home.applications);
    const exists = await privateDirectory(paths.directory).then(() => true, (error: unknown) => {
      if (hasCode(error, 'ENOENT')) return false;
      throw error;
    });
    if (!exists) return undefined;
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
      finished = state.finished,
    } = progress;
    return this.write({
      ...state, currentStep, fields, pendingQuestions, lastResult, finished, updatedAt: this.touch(state),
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

  /** The cutoff is exclusive. Keep the redacted step log and the home-level audit log. */
  async prune(olderThan: Date): Promise<string[]> {
    const cutoff = olderThan.getTime();
    if (!Number.isFinite(cutoff)) throw new Error('Invalid retention cutoff');
    await privateDirectory(this.home.applications);
    const removed: string[] = [];
    for (const appId of await readdir(this.home.applications)) {
      if (!appIdSchema.safeParse(appId).success) continue;
      const state = await this.loadForPrune(appId);
      if (!state?.finished || Date.parse(state.updatedAt) >= cutoff) continue;
      const hostname = new URL(state.target.applyUrl).hostname;
      const release = await acquireApplicationLock(this.home, hostname, 'dry-run').catch((error: unknown) => {
        if (error instanceof ApplicationLockBusy) return undefined;
        throw error;
      });
      if (!release) continue;
      try {
        const current = await this.loadForPrune(appId);
        if (!current?.finished || Date.parse(current.updatedAt) >= cutoff ||
          new URL(current.target.applyUrl).hostname !== hostname) continue;
        const paths = this.paths(appId);
        await rm(paths.screenshots, { recursive: true, force: true });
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
