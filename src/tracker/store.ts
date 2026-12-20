import { createHash } from 'node:crypto';
import { rename } from 'node:fs/promises';
import path from 'node:path';
import { writeFileAtomic, type AtomicDeps } from '../home/atomic.ts';
import type { HomePaths } from '../home/layout.ts';
import { expectedCompany } from '../submission/gate.ts';
import { BOARDS, canonicalJobUrl, isBoardName, type AssistOffer } from '../boards/index.ts';
import { ApplicationStore, readAudit, type ApplicationState } from '../state/index.ts';
import { parseJson, validate } from '../state/schema.ts';
import { readPrivateFile, withFileLock } from '../state/files.ts';
import { assertTransition, canTransition, isStatus, statusForOutcome, STATUSES, type Status } from './lifecycle.ts';
import { normalizeCompany, normalizeTitle } from './company.ts';
import { trackerFileSchema, type Source, type TrackerEntry, type TrackerEvent, type TrackerFile } from './schema.ts';

const MIN_ID_PREFIX = 8;
/** A board's "your application was viewed" mail class (R52). */
export const VIEWED = 'viewed';
const MAX_TEXT = 500;
const MAX_NOTE = MAX_TEXT;

class NewerTracker extends Error {}

/** A message's evidence about an application: never its content. */
export interface MailEvidence {
  /** The provider's message ref. */
  ref: string;
  /** When the message was received. */
  at: string;
  /** The status the message points to. */
  class: string;
  /** The classifier rule that matched, or who decided (`candidate`). */
  rule: string;
}

export interface MailApplied {
  entry: TrackerEntry;
  /** moved: status changed; same: event only; refused: the lifecycle forbids the move; duplicate: already recorded. */
  outcome: 'moved' | 'same' | 'refused' | 'duplicate';
}

/** An application made elsewhere (LinkedIn's own record of it): job data only. */
export interface AppliedElsewhere {
  company: string;
  title: string | null;
  jobUrl: string | null;
  /** When it was made (ISO); the import time when the export does not say. */
  appliedAt?: string | undefined;
}

export interface ImportedApplied { added: number; duplicates: number }

/** The status `mark` takes for "I applied on the board myself" (R52): recorded as `submitted`. */
export const APPLIED = 'applied';

/** The tracker ID of an assisted (in-board) application: one per board posting. */
export const assistedAppId = (board: string, jobUrl: string): string =>
  createHash('sha256').update(JSON.stringify(['assisted', board, canonicalJobUrl(jobUrl)])).digest('hex');

export interface TrackerOptions {
  now?: () => Date;
  atomic?: Partial<AtomicDeps>;
  /** The per-application state to rebuild from; defaults to the store under `home`. */
  applications?: ApplicationStore;
}

/** The posting's address without query, fragment or credentials: job data, never anything about the candidate. */
function jobUrl(applyUrl: string): string {
  const url = new URL(applyUrl);
  url.username = '';
  url.password = '';
  url.search = '';
  url.hash = '';
  return url.href;
}

/** What the timeline says about a run's mode. */
const modeNote = (state: Pick<ApplicationState, 'mode'>): string => state.mode === 'live' ? 'Real application' : 'Dry run';

/** The application as its stored state describes it, so an entry made late (or rebuilt) starts where it stands. */
function entryFrom(state: ApplicationState): TrackerEntry {
  const { appId, ats, target, createdAt, lastResult } = state;
  const entry: TrackerEntry = {
    // One odd company name must not make the whole file invalid.
    appId, ats, company: expectedCompany(target).trim().slice(0, MAX_TEXT) || ats, title: null, jobUrl: jobUrl(target.applyUrl),
    status: 'draft', createdAt, updatedAt: createdAt,
    events: [{ type: 'created', at: createdAt, source: 'cli', status: 'draft', note: modeNote(state) }],
    mode: state.mode,
    ...(state.role && { role: state.role }),
  };
  if (lastResult) {
    entry.status = (state.finished ? 'submitted' : statusForOutcome(lastResult)) ?? 'draft';
    addEvent(entry, { type: lastResult.status, at: state.updatedAt, source: 'cli', status: entry.status, ref: lastResult.step.slice(0, MAX_TEXT), note: modeNote(state) });
  }
  return entry;
}

function addEvent(entry: TrackerEntry, event: TrackerEvent): void {
  entry.events.push(event);
  entry.updatedAt = event.at > entry.updatedAt ? event.at : entry.updatedAt;
}

/**
 * The tracker of every application on this machine: `tracker.json` in the home directory. It is an index, so it
 * can always be rebuilt from the per-application state and the audit log; what only it knows (manual marks and
 * their notes, later mail events) is lost by a rebuild, which is why a damaged file is moved aside, not deleted.
 */
export class Tracker {
  private readonly file: string;
  private readonly now: () => Date;
  private readonly atomic: Partial<AtomicDeps>;
  private readonly applications: ApplicationStore;
  private readonly home: HomePaths;
  /** Set when the last operation had to make a new file: why. */
  recovered: string | undefined;

  constructor(home: HomePaths, options: TrackerOptions = {}) {
    this.home = home;
    this.file = path.join(home.root, 'tracker.json');
    this.now = options.now ?? (() => new Date());
    this.atomic = options.atomic ?? {};
    this.applications = options.applications ?? new ApplicationStore(home);
  }

  /** Newest first, optionally of one status. */
  async list(status?: Status): Promise<TrackerEntry[]> {
    const { applications } = await this.run((file) => file, false);
    return applications
      .filter((entry) => status === undefined || entry.status === status)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /** An application by its ID, or by an unambiguous start of it (the list shows only the start). */
  async get(id: string): Promise<TrackerEntry> {
    return this.run((file) => find(file, id), false);
  }

  /** Adds the application, at the status its stored state shows, when it is not tracked yet. */
  async upsert(state: ApplicationState): Promise<TrackerEntry> {
    // Most calls find the application already tracked: look first, so those never rewrite the file.
    const known = await this.run((file) => file.applications.find((entry) => entry.appId === state.appId), false);
    return known ?? this.run((file) => ensure(file, state));
  }

  /**
   * A pipeline result. The event is always kept; the status follows it only when the lifecycle allows the move,
   * so the pipeline never fails on tracker grounds (say, a result arriving after a manual `withdrawn`).
   */
  async recordOutcome(state: ApplicationState, source: Source = 'cli'): Promise<TrackerEntry | undefined> {
    const { lastResult } = state;
    if (!lastResult) return undefined;
    return this.run((file) => {
      const entry = file.applications.find((known) => known.appId === state.appId);
      // Not tracked yet: the entry made from the state already ends with this result.
      if (!entry) return ensure(file, state);
      // The role the latest run used.
      if (state.role) entry.role = state.role;
      else delete entry.role;
      entry.mode = state.mode;
      const next = statusForOutcome(lastResult);
      if (next && next !== entry.status && (canTransition(entry.status, next) || sentAfterWithdrawing(entry, next))) {
        entry.status = next;
      }
      const ref = lastResult.step.slice(0, MAX_TEXT);
      // A rebuild just made from this very state already holds the result: it is not recorded a second time.
      if (this.recovered && entry.events.some((event) => event.type === lastResult.status && event.ref === ref && event.at === state.updatedAt)) {
        return entry;
      }
      addEvent(entry, { type: lastResult.status, at: this.stamp(), source, status: entry.status, ref, note: modeNote(state) });
      return entry;
    });
  }

  /** The candidate's (or the portal's, or the mail monitor's) own word on where an application stands. */
  async mark(id: string, given: string, options: { note?: string; source?: Source } = {}): Promise<TrackerEntry> {
    // "applied": the candidate sent it themselves (on a job board, R52). It is a submission like any other.
    const applied = given === APPLIED;
    const status = applied ? 'submitted' : given;
    if (!isStatus(status)) throw new Error(`Unknown status "${status}"; use one of: ${APPLIED}, ${STATUSES.join(', ')}`);
    const note = options.note?.trim();
    if (note !== undefined && (note.length === 0 || note.length > MAX_NOTE)) {
      throw new Error(`A note must be 1 to ${MAX_NOTE} characters`);
    }
    return this.run((file) => {
      const entry = find(file, id);
      if (entry.status !== status) assertTransition(entry.appId, entry.status, status);
      entry.status = status;
      addEvent(entry, {
        type: applied ? APPLIED : 'mark', at: this.stamp(), source: options.source ?? 'cli', status,
        ref: applied && isBoardName(entry.ats) ? entry.ats : 'mark',
        ...(note !== undefined && { note }),
      });
      return entry;
    });
  }

  /**
   * What a classified message says about an application (R41). The status only moves along the lifecycle
   * table: the same status adds an event (a second interview); a move the table refuses keeps the status and
   * records why, unless `strict` (the candidate's own choice), which refuses it like `mark`. A message already on
   * the timeline is not recorded twice. Only the message ref, its date, the class and the rule are kept.
   */
  async applyMail(id: string, mail: MailEvidence, options: { strict?: boolean; source?: Source } = {}): Promise<MailApplied> {
    if (mail.class === VIEWED) return this.viewed(id, mail, options.source ?? 'mail');
    if (!isStatus(mail.class)) throw new Error(`Unknown status "${mail.class}"; use one of: ${STATUSES.join(', ')}`);
    const next = mail.class;
    const at = new Date(mail.at).toISOString();
    const ref = mail.ref.slice(0, MAX_TEXT);
    return this.run((file) => {
      const entry = find(file, id);
      if (entry.events.some((event) => event.type === 'mail' && event.ref === ref)) return { entry, outcome: 'duplicate' };
      // Mail arrives out of order: an assessment invitation delivered after the interview one is old news.
      const allowed = next === entry.status || (canTransition(entry.status, next) && (options.strict || !(entry.status === 'interview' && next === 'assessment')));
      if (!allowed && options.strict) assertTransition(entry.appId, entry.status, next);
      const outcome = !allowed ? 'refused' : next === entry.status ? 'same' : 'moved';
      if (allowed) entry.status = next;
      const why = `${next} by ${mail.rule}`;
      const note = allowed ? why : `${why}; not applied: ${entry.status} cannot move to ${next}`;
      addEvent(entry, { type: 'mail', at, source: options.source ?? 'mail', status: entry.status, ref, note: note.slice(0, MAX_NOTE) });
      return { entry, outcome };
    });
  }

  /**
   * Adds applications made elsewhere as `applied-elsewhere` entries (source `import`), skipping any the tracker already
   * has: the same job link, or the same company and title (case, accents, punctuation and legal suffixes ignored).
   * An entry without a title is matched by its link only. Importing the same list again adds nothing.
   */
  async importApplied(items: readonly AppliedElsewhere[]): Promise<ImportedApplied> {
    return this.run((file) => {
      const result = { added: 0, duplicates: 0 };
      for (const item of items) {
        const company = item.company.trim().slice(0, MAX_TEXT);
        const title = item.title?.trim().slice(0, MAX_TEXT) || null;
        const identity = JSON.stringify(['import', 'linkedin', normalizeCompany(company), title && normalizeTitle(title), item.jobUrl]);
        const appId = createHash('sha256').update(identity).digest('hex');
        const known = file.applications.some((entry) => entry.appId === appId || (item.jobUrl !== null && entry.jobUrl === item.jobUrl)
          || (title !== null && entry.title !== null && normalizeCompany(entry.company) === normalizeCompany(company)
            && normalizeTitle(entry.title) === normalizeTitle(title)));
        if (known) { result.duplicates++; continue; }
        const at = item.appliedAt ?? this.stamp();
        file.applications.push({
          appId, ats: 'linkedin', company, title, jobUrl: item.jobUrl,
          status: 'applied-elsewhere', createdAt: at, updatedAt: at,
          events: [{ type: 'imported', at, source: 'import', status: 'applied-elsewhere', ref: 'linkedin' }],
        });
        result.added++;
      }
      return result;
    });
  }

  /** "Your application was viewed" (a board's mail, R52): news on the timeline, never a move. */
  private async viewed(id: string, mail: MailEvidence, source: Source): Promise<MailApplied> {
    const at = new Date(mail.at).toISOString();
    const ref = mail.ref.slice(0, MAX_TEXT);
    return this.run((file) => {
      const entry = find(file, id);
      if (entry.events.some((event) => event.type === 'mail' && event.ref === ref)) return { entry, outcome: 'duplicate' };
      addEvent(entry, { type: 'mail', at, source, status: entry.status, ref, note: `${VIEWED} by ${mail.rule}`.slice(0, MAX_NOTE) });
      return { entry, outcome: 'same' };
    });
  }

  /**
   * R52: the candidate is applying to a job board posting themselves, with the answer panel. One entry per posting
   * (asking again returns it), at `at-review` until they say they applied. Job data only. Like an imported
   * application it lives in the tracker alone: no stored application state backs it.
   */
  async startAssisted(offer: AssistOffer, options: { role?: string | null; source?: Source } = {}): Promise<TrackerEntry> {
    const jobUrl = canonicalJobUrl(offer.jobUrl);
    const appId = assistedAppId(offer.board, jobUrl);
    return this.run((file) => {
      const known = file.applications.find((entry) => entry.appId === appId);
      if (known) return known;
      const at = this.stamp();
      const entry: TrackerEntry = {
        appId, ats: offer.board, company: (offer.company?.trim() || BOARDS[offer.board].label).slice(0, MAX_TEXT),
        title: offer.title?.trim().slice(0, MAX_TEXT) || null, jobUrl, status: 'at-review', createdAt: at, updatedAt: at,
        events: [{ type: 'assisted', at, source: options.source ?? 'cli', status: 'at-review', ref: offer.board }],
        ...(options.role && { role: options.role }),
      };
      file.applications.push(entry);
      return entry;
    });
  }

  /** The company and title of an assisted application, as the candidate corrects them in the panel (R52). */
  async describe(id: string, job: { company?: string; title?: string }): Promise<TrackerEntry> {
    const company = job.company?.trim();
    const title = job.title?.trim();
    for (const value of [company, title]) {
      if (value !== undefined && value.length > MAX_TEXT) throw new Error(`Company and title must be at most ${MAX_TEXT} characters`);
    }
    return this.run((file) => {
      const entry = find(file, id);
      if (!isBoardName(entry.ats)) throw new Error('Only an assisted application can be renamed');
      if (company) entry.company = company;
      if (title !== undefined) entry.title = title || null;
      return entry;
    });
  }

  /** Runs a tracker action that must never fail its caller; says why it did when it did. */
  async quietly(action: (tracker: Tracker) => Promise<unknown>): Promise<string | undefined> {
    try {
      await action(this);
      return undefined;
    } catch (error) {
      return error instanceof Error ? error.message : 'tracker update failed';
    }
  }

  private stamp(): string {
    return this.now().toISOString();
  }

  /**
   * One read-modify-write under the cross-process lock. A missing or damaged file is rebuilt first. The file is
   * written only when something changed (or was rebuilt), so listing never touches a healthy tracker.
   */
  private async run<T>(operation: (file: TrackerFile) => T, write = true): Promise<T> {
    return withFileLock(this.file, async () => {
      this.recovered = undefined;
      const file = await this.load();
      const result = operation(file);
      if (write) await this.save(file);
      return result;
    });
  }

  /** The stored file; when there is none, a rebuilt one, saved at once so the next reader finds it. */
  private async load(): Promise<TrackerFile> {
    const stored = await this.read();
    if (stored) return stored;
    const file = await this.rebuild();
    await this.save(file);
    return file;
  }

  private async save(file: TrackerFile): Promise<void> {
    await writeFileAtomic(this.file, JSON.stringify(validate(trackerFileSchema, file, 'tracker')) + '\n', this.atomic);
  }

  /**
   * The stored file, or undefined (with `recovered` set) when it is missing or damaged. Only a damaged file is
   * rebuilt: a read or permission error, or a file from a newer version, is refused instead, since a rebuild would
   * lose the marks only the tracker knows.
   */
  private async read(): Promise<TrackerFile | undefined> {
    const raw = await readPrivateFile(this.file);
    if (raw === undefined) {
      this.recovered = 'tracker.json was missing and has been rebuilt from the stored applications.';
      return undefined;
    }
    try {
      const parsed = parseJson(raw);
      const version = (parsed as { schemaVersion?: unknown } | null)?.schemaVersion;
      if (typeof version === 'number' && version > 1) {
        throw new NewerTracker(`tracker.json is version ${version}, newer than this version of apply understands; update apply`);
      }
      return validate(trackerFileSchema, parsed, 'tracker');
    } catch (error) {
      if (error instanceof NewerTracker) throw error;
      // Not JSON, or not a tracker: keep it for inspection and start over from the records.
      const aside = `${this.file}.corrupt-${this.now().getTime()}`;
      await rename(this.file, aside);
      this.recovered = `tracker.json was unreadable and has been rebuilt; the old file is ${path.basename(aside)}.`;
      return undefined;
    }
  }

  /** From each readable application's state and the audit log (which also remembers pruned applications). */
  private async rebuild(): Promise<TrackerFile> {
    const entries = new Map<string, TrackerEntry>();
    for (const { state } of await this.applications.list()) {
      if (state) entries.set(state.appId, entryFrom(state));
    }
    for (const audit of (await readAudit(this.home)).filter((item) => item.outcome === 'submitted')) {
      const entry = entries.get(audit.appId) ?? {
        appId: audit.appId, ats: audit.ats, company: audit.ats, title: null, jobUrl: null,
        status: 'submitted' as const, createdAt: audit.timestamp, updatedAt: audit.timestamp, events: [],
      };
      entries.set(audit.appId, entry);
      entry.status = 'submitted';
      if (!entry.events.some((event) => event.type === 'submitted')) {
        addEvent(entry, { type: 'submitted', at: audit.timestamp, source: 'cli', status: 'submitted', ref: 'audit' });
      }
    }
    for (const entry of entries.values()) entry.events.sort((a, b) => a.at.localeCompare(b.at));
    return { schemaVersion: 1, applications: [...entries.values()] };
  }
}

/** The application's entry, added from its stored state when it is not tracked yet. */
function ensure(file: TrackerFile, state: ApplicationState): TrackerEntry {
  const known = file.applications.find((entry) => entry.appId === state.appId);
  if (known) return known;
  const entry = entryFrom(state);
  file.applications.push(entry);
  return entry;
}

/**
 * A real send overrides a withdrawal made before anything was sent: the tracker must not say "withdrawn" about an
 * application the employer has, and a rebuild from the audit log would say "submitted" anyway.
 */
function sentAfterWithdrawing(entry: TrackerEntry, next: Status): boolean {
  return next === 'submitted' && entry.status === 'withdrawn' &&
    !entry.events.some((event) => event.status === 'submitted');
}

function find(file: TrackerFile, id: string): TrackerEntry {
  const exact = file.applications.find((entry) => entry.appId === id);
  if (exact) return exact;
  if (id.length < MIN_ID_PREFIX) throw new Error(`Give at least ${MIN_ID_PREFIX} characters of the application ID`);
  const matches = file.applications.filter((entry) => entry.appId.startsWith(id));
  if (matches.length > 1) throw new Error('That ID matches more than one application; use more of it');
  if (!matches[0]) throw new Error('No tracked application has that ID');
  return matches[0];
}
