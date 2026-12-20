import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ensureHome, type HomePaths } from '../../../src/home/layout.ts';
import { appendAudit, ApplicationStore, type ApplicationState } from '../../../src/state/index.ts';
import { InvalidTransition } from '../../../src/tracker/lifecycle.ts';
import { Tracker } from '../../../src/tracker/index.ts';
import type { AtsTarget } from '../../../src/types.ts';

const fingerprint = `p2:${'1'.repeat(64)}`;
let clock = new Date('2026-01-01T00:00:00Z');
const now = () => clock;
const tick = (minutes = 1) => { clock = new Date(clock.getTime() + minutes * 60_000); };
let home: HomePaths;
let applications: ApplicationStore;
let tracker: Tracker;

const targetFor = (jobId: string): AtsTarget =>
  ({ ats: 'greenhouse', jobId, boardToken: 'Acme-Corp', applyUrl: `https://boards.example/acme/jobs/${jobId}?gh_jid=${jobId}` });

async function application(jobId = '101'): Promise<ApplicationState> {
  return applications.create({ target: targetFor(jobId), mode: 'dry-run', profileFingerprint: fingerprint, currentStep: 'start' });
}

async function withResult(state: ApplicationState, status: 'needs-input' | 'blocked' | 'unsupported' | 'review' | 'error' | 'submitted', step: string) {
  tick();
  return applications.update(state.appId, { lastResult: { status, step }, ...(status === 'submitted' && { finished: true }) });
}

const file = () => path.join(home.root, 'tracker.json');
const stored = async () => JSON.parse(await readFile(file(), 'utf8')) as { applications: Record<string, unknown>[] };

beforeEach(async () => {
  clock = new Date('2026-01-01T00:00:00Z');
  const root = await mkdtemp(path.join(tmpdir(), 'ja-tracker-'));
  // Pruning takes a run lock under the user's home directory: point it at the temp tree.
  vi.stubEnv('HOME', root);
  home = await ensureHome(path.join(root, '.job-applier'));
  applications = new ApplicationStore(home, { now });
  tracker = new Tracker(home, { now, applications });
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(path.dirname(home.root), { recursive: true, force: true });
});

describe('tracking an application', () => {
  it('adds a draft with job data only, a private file, and a stripped job URL', async () => {
    const state = await application();
    const entry = await tracker.upsert(state);

    expect(entry).toEqual({
      appId: state.appId, ats: 'greenhouse', company: 'Acme-Corp', title: null,
      jobUrl: 'https://boards.example/acme/jobs/101', status: 'draft', mode: 'dry-run',
      createdAt: state.createdAt, updatedAt: state.createdAt,
      events: [{ type: 'created', at: state.createdAt, source: 'cli', status: 'draft', note: 'Dry run' }],
    });
    expect((await stat(file())).mode & 0o777).toBe(0o600);
    expect(Object.keys((await stored()).applications[0]!).sort()).toEqual(
      ['appId', 'ats', 'company', 'createdAt', 'events', 'jobUrl', 'mode', 'status', 'title', 'updatedAt']);
    // Leaves no temp files behind.
    expect((await readdir(home.root)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('keeps the role profile an application was filled with, the latest run\'s, and none for a single file [R55]', async () => {
    const state = await applications.create({ target: targetFor('7'), mode: 'dry-run', profileFingerprint: fingerprint, currentStep: 'start', role: 'lead' });
    expect(state.role).toBe('lead');
    expect((await tracker.upsert(state)).role).toBe('lead');
    // A rerun with another role: the state and the tracker follow it.
    const restarted = await applications.restart(state.appId, { target: targetFor('7'), mode: 'dry-run', profileFingerprint: fingerprint, currentStep: 'start', role: 'ic' });
    expect(restarted.role).toBe('ic');
    expect((await tracker.recordOutcome(await withResult(restarted, 'review', 'review')))!.role).toBe('ic');
    // One with a single profile file has no role.
    const plain = await applications.restart(state.appId, { target: targetFor('7'), mode: 'dry-run', profileFingerprint: fingerprint, currentStep: 'start' });
    expect(plain.role).toBeUndefined();
    expect((await tracker.recordOutcome(await withResult(plain, 'review', 'review')))!.role).toBeUndefined();
    // A tracker file from before roles still reads.
    expect((await stored()).applications[0]).not.toHaveProperty('role');
  });

  it('keeps the existing entry when the same application is added again', async () => {
    const state = await application();
    await tracker.upsert(state);
    await tracker.mark(state.appId, 'submitted');
    expect((await tracker.upsert(state)).status).toBe('submitted');
    expect(await tracker.list()).toHaveLength(1);
  });

  it('moves through the statuses with each pipeline outcome', async () => {
    let state = await application();
    await tracker.upsert(state);

    const seen: [string, string][] = [];
    for (const [status, step] of [
      ['needs-input', 'questions'], ['blocked', 'contact'], ['unsupported', 'contact'],
      ['review', 'fill'], ['review', 'review'], ['error', 'review'], ['submitted', 'submit'],
    ] as const) {
      state = await withResult(state, status, step);
      seen.push([status, (await tracker.recordOutcome(state))!.status]);
    }

    expect(seen).toEqual([
      ['needs-input', 'needs-input'], ['blocked', 'blocked'], ['unsupported', 'blocked'],
      ['review', 'draft'], ['review', 'at-review'], ['error', 'at-review'], ['submitted', 'submitted'],
    ]);
    const entry = await tracker.get(state.appId);
    expect(entry.events.map(({ type, status, ref, source }) => [type, status, ref, source])).toEqual([
      ['created', 'draft', undefined, 'cli'],
      ['needs-input', 'needs-input', 'questions', 'cli'],
      ['blocked', 'blocked', 'contact', 'cli'],
      ['unsupported', 'blocked', 'contact', 'cli'],
      ['review', 'draft', 'fill', 'cli'],
      ['review', 'at-review', 'review', 'cli'],
      ['error', 'at-review', 'review', 'cli'],
      ['submitted', 'submitted', 'submit', 'cli'],
    ]);
    expect(entry.updatedAt).toBe(entry.events.at(-1)!.at);
  });

  it('ignores a state with no result, and adds an application it has not seen as it records its result', async () => {
    // With a tracker file in place, an application created after it is unknown to it.
    await tracker.upsert(await application('102'));
    const state = await application('101');
    expect(await tracker.recordOutcome(state)).toBeUndefined();
    expect(await tracker.list()).toHaveLength(1);

    const entry = await tracker.recordOutcome(await withResult(state, 'blocked', 'contact'));
    expect(entry).toMatchObject({ status: 'blocked', appId: state.appId });
    expect(await tracker.list()).toHaveLength(2);
  });

  it('strips credentials, query and fragment from the job URL', async () => {
    const state = await applications.create({
      target: { ...targetFor('101'), applyUrl: 'https://u:pw@acme.test/careers?utm_source=x&gh_jid=101&email=a#top' },
      mode: 'dry-run', profileFingerprint: fingerprint, currentStep: 'start',
    });
    expect((await tracker.upsert(state)).jobUrl).toBe('https://acme.test/careers');
    expect(await readFile(file(), 'utf8')).not.toMatch(/utm_source|gh_jid|email|pw|#top/);
  });

  it('records a result once when the tracker had to be rebuilt just before it', async () => {
    const state = await withResult(await application(), 'needs-input', 'questions');
    // No tracker file yet: the rebuild already holds this result.
    const entry = (await tracker.recordOutcome(state))!;
    expect(entry.events.map((event) => event.type)).toEqual(['created', 'needs-input']);
    // A genuinely new result is still added.
    const next = await withResult(state, 'blocked', 'contact');
    expect((await tracker.recordOutcome(next))!.events.map((event) => event.type)).toEqual(['created', 'needs-input', 'blocked']);
  });

  it('keeps the whole tracker valid when a step name is longer than an event reference may be', async () => {
    await tracker.upsert(await application('102'));
    const state = await withResult(await application('101'), 'blocked', 's'.repeat(600));
    expect((await tracker.recordOutcome(state))!.events.at(-1)!.ref).toBe('s'.repeat(500));
    await rm(file());
    expect(await tracker.list()).toHaveLength(2);
  });

  it('adds an application it has not seen at the status its stored state shows, without repeating the result', async () => {
    await tracker.upsert(await application('102'));
    const state = await withResult(await application('101'), 'needs-input', 'questions');
    const added = await tracker.upsert(state);
    expect(added).toMatchObject({ status: 'needs-input' });
    expect(added.events.map((event) => event.type)).toEqual(['created', 'needs-input']);

    const sent = await withResult(await application('103'), 'submitted', 'submit');
    const recorded = (await tracker.recordOutcome(sent))!;
    expect(recorded.status).toBe('submitted');
    expect(recorded.events.map((event) => event.type)).toEqual(['created', 'submitted']);
  });

  it('keeps a status the lifecycle will not leave, but still records the result', async () => {
    let state = await application();
    await tracker.upsert(state);
    await tracker.mark(state.appId, 'withdrawn', { note: 'changed my mind' });

    state = await withResult(state, 'needs-input', 'questions');
    const entry = (await tracker.recordOutcome(state))!;

    expect(entry.status).toBe('withdrawn');
    expect(entry.events.at(-1)).toMatchObject({ type: 'needs-input', status: 'withdrawn', ref: 'questions' });
  });

  it('moves a withdrawn draft to submitted when it is really sent, but not one withdrawn after a send', async () => {
    let state = await application();
    await tracker.upsert(state);
    await tracker.mark(state.appId, 'withdrawn');
    state = await withResult(state, 'submitted', 'submit');
    expect((await tracker.recordOutcome(state))!.status).toBe('submitted');

    await tracker.mark(state.appId, 'withdrawn');
    expect((await tracker.recordOutcome(state))!.status).toBe('withdrawn');
  });

  it('keeps a company name the file can hold', async () => {
    const long = await applications.create({ target: { ...targetFor('301'), boardToken: 'x'.repeat(600) }, mode: 'dry-run', profileFingerprint: fingerprint, currentStep: 'start' });
    const blank = await applications.create({ target: { ...targetFor('302'), boardToken: '   ' }, mode: 'dry-run', profileFingerprint: fingerprint, currentStep: 'start' });
    expect((await tracker.upsert(long)).company).toBe('x'.repeat(500));
    expect((await tracker.upsert(blank)).company).toBe('greenhouse');
  });

  it('keeps the latest update time when an event is stamped earlier', async () => {
    const state = await application();
    await tracker.upsert(state);
    clock = new Date('2025-12-31T00:00:00Z');
    const entry = await tracker.mark(state.appId, 'needs-input');
    expect(entry.updatedAt).toBe(state.createdAt);
    expect(entry.events.at(-1)!.at).toBe('2025-12-31T00:00:00.000Z');
  });
});

describe('mark', () => {
  it('records the move, its note and its source, and allows a repeat of the same status', async () => {
    const state = await application();
    await tracker.upsert(state);
    tick();
    await tracker.mark(state.appId, 'submitted');
    tick();
    await tracker.mark(state.appId, 'interview', { note: '  phone screen with Dana  ', source: 'portal' });
    tick();
    const entry = await tracker.mark(state.appId, 'interview', { source: 'mail' });

    expect(entry.status).toBe('interview');
    expect(entry.events.slice(1).map(({ type, status, source, ref, note }) => ({ type, status, source, ref, note }))).toEqual([
      { type: 'mark', status: 'submitted', source: 'cli', ref: 'mark', note: undefined },
      { type: 'mark', status: 'interview', source: 'portal', ref: 'mark', note: 'phone screen with Dana' },
      { type: 'mark', status: 'interview', source: 'mail', ref: 'mark', note: undefined },
    ]);
    expect(await tracker.get(state.appId)).toEqual(entry);
  });

  it('refuses a move the lifecycle does not allow, and changes nothing', async () => {
    const state = await application();
    await tracker.upsert(state);
    const before = await readFile(file(), 'utf8');

    await expect(tracker.mark(state.appId, 'offer')).rejects.toThrow(InvalidTransition);
    await expect(tracker.mark(state.appId, 'offer')).rejects.toThrow(`Cannot move ${state.appId.slice(0, 8)} from draft to offer`);
    await expect(tracker.mark(state.appId, 'applied-elsewhere')).rejects.toThrow('Cannot move');
    expect(await readFile(file(), 'utf8')).toBe(before);
  });

  it('refuses an unknown status and an unusable note before touching anything', async () => {
    const state = await application();
    await tracker.upsert(state);
    await expect(tracker.mark(state.appId, 'hired')).rejects.toThrow('Unknown status "hired"; use one of: applied, draft,');
    await expect(tracker.mark(state.appId, 'submitted', { note: '   ' })).rejects.toThrow('A note must be 1 to 500 characters');
    await expect(tracker.mark(state.appId, 'submitted', { note: 'x'.repeat(501) })).rejects.toThrow('A note must be 1 to 500 characters');
    expect((await tracker.get(state.appId)).status).toBe('draft');
  });

  it('finds an application by an unambiguous start of its ID', async () => {
    const one = await application('101');
    const two = await application('102');
    await tracker.upsert(one);
    await tracker.upsert(two);

    expect((await tracker.get(one.appId.slice(0, 12))).appId).toBe(one.appId);
    await expect(tracker.get(one.appId.slice(0, 4))).rejects.toThrow('Give at least 8 characters of the application ID');
    await expect(tracker.get('f'.repeat(64))).rejects.toThrow('No tracked application has that ID');
    // Two IDs sharing a long start cannot both be told apart by it.
    const shared = one.appId.slice(0, 8);
    const clash = { ...(await stored()) };
    clash.applications[1]!['appId'] = shared + one.appId.slice(8, 9) + two.appId.slice(9);
    await writeFile(file(), JSON.stringify(clash), { mode: 0o600 });
    await expect(tracker.get(shared)).rejects.toThrow('matches more than one application');
  });

  it('serializes concurrent writers', async () => {
    const state = await application();
    await tracker.upsert(state);
    await Promise.all(Array.from({ length: 8 }, (_, index) =>
      new Tracker(home, { now, applications }).mark(state.appId, 'needs-input', { note: `n${index}` })));
    const entry = await tracker.get(state.appId);
    expect(entry.events).toHaveLength(9);
    expect(new Set(entry.events.map((event) => event.note)).size).toBe(9);
  });

  it('adds an application once when two processes start tracking it together', async () => {
    const state = await application();
    const first = await new Tracker(home, { now, applications }).upsert(state);
    // This one looked before the other process added it: the add, under the lock, finds that entry.
    vi.spyOn(tracker as unknown as { run: () => Promise<unknown> }, 'run').mockResolvedValueOnce(undefined);
    tick();
    expect(await tracker.upsert(state)).toEqual(first);
    expect(await tracker.list()).toHaveLength(1);
  });

  it('leaves the old file intact when a write fails before it is renamed into place', async () => {
    const state = await application();
    await tracker.upsert(state);
    const before = await readFile(file(), 'utf8');
    const failing = new Tracker(home, {
      now, applications, atomic: { rename: async () => { throw new Error('disk full'); } },
    });
    await expect(failing.mark(state.appId, 'submitted')).rejects.toThrow('disk full');
    expect(await readFile(file(), 'utf8')).toBe(before);
    expect((await readdir(home.root)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });
});

describe('list', () => {
  it('lists newest first, optionally of one status, without rewriting a healthy file', async () => {
    const one = await application('101');
    const two = await application('102');
    await tracker.upsert(one);
    tick();
    await tracker.upsert(two);
    tick();
    await tracker.mark(one.appId, 'submitted');
    const before = await stat(file());

    expect((await tracker.list()).map((entry) => entry.appId)).toEqual([one.appId, two.appId]);
    expect((await tracker.list('draft')).map((entry) => entry.appId)).toEqual([two.appId]);
    expect(await tracker.list('offer')).toEqual([]);
    expect(tracker.recovered).toBeUndefined();
    expect((await stat(file())).ino).toBe(before.ino);
  });
});

describe('rebuilding', () => {
  it('rebuilds a missing file from per-application state and the audit log', async () => {
    // Created first, so it is the only finished application older than the prune cutoff.
    const pruned = await withResult(await application('105'), 'submitted', 'submit');
    await appendAudit(home, { appId: pruned.appId, ats: 'greenhouse', jobId: '105', timestamp: '2026-01-01T00:07:00.000Z', outcome: 'submitted' });
    const drafted = await application('101');
    const waiting = await withResult(await application('102'), 'needs-input', 'questions');
    const failed = await withResult(await application('103'), 'error', 'contact');
    const sent = await withResult(await application('104'), 'submitted', 'submit');
    await appendAudit(home, { appId: sent.appId, ats: 'greenhouse', jobId: '104', timestamp: '2026-01-01T00:05:00.000Z', outcome: 'submitted' });
    // A refused attempt is not a send.
    await appendAudit(home, { appId: waiting.appId, ats: 'greenhouse', jobId: '102', timestamp: '2026-01-01T00:06:00.000Z', outcome: 'blocked' });
    expect(await applications.prune(new Date(Date.parse(pruned.updatedAt) + 1))).toEqual([pruned.appId]);
    // An application whose state cannot be read is left out.
    await writeFile(applications.paths((await application('106')).appId).state, 'not json', { mode: 0o600 });

    const found = await tracker.list();

    expect(tracker.recovered).toMatch(/missing and has been rebuilt/);
    const byId = new Map(found.map((entry) => [entry.appId, entry]));
    expect(found).toHaveLength(5);
    expect(byId.get(drafted.appId)).toMatchObject({ status: 'draft', company: 'Acme-Corp', events: [{ type: 'created' }] });
    expect(byId.get(waiting.appId)).toMatchObject({ status: 'needs-input' });
    expect(byId.get(waiting.appId)!.events.map((event) => event.type)).toEqual(['created', 'needs-input']);
    expect(byId.get(failed.appId)).toMatchObject({ status: 'draft' });
    const submitted = byId.get(sent.appId)!;
    expect(submitted.status).toBe('submitted');
    expect(submitted.events.filter((event) => event.type === 'submitted')).toHaveLength(1);
    expect(byId.get(pruned.appId)).toEqual({
      appId: pruned.appId, ats: 'greenhouse', company: 'greenhouse', title: null, jobUrl: null, status: 'submitted',
      createdAt: '2026-01-01T00:07:00.000Z', updatedAt: '2026-01-01T00:07:00.000Z',
      events: [{ type: 'submitted', at: '2026-01-01T00:07:00.000Z', source: 'cli', status: 'submitted', ref: 'audit' }],
    });
    // The rebuilt file is written, so the next read finds it.
    expect((await stored()).applications).toHaveLength(5);
    await tracker.list();
    expect(tracker.recovered).toBeUndefined();
  });

  it('rebuilds from an audit entry when the state kept no record of the send', async () => {
    const state = await withResult(await application(), 'review', 'review');
    await appendAudit(home, { appId: state.appId, ats: 'greenhouse', jobId: '101', timestamp: '2026-01-01T00:30:00.000Z', outcome: 'submitted' });
    const [entry] = await tracker.list();
    expect(entry).toMatchObject({ status: 'submitted', updatedAt: '2026-01-01T00:30:00.000Z' });
    expect(entry!.events.map((event) => event.type)).toEqual(['created', 'review', 'submitted']);
  });

  it('builds an empty tracker when there is nothing to build it from', async () => {
    expect(await tracker.list()).toEqual([]);
    expect(await stored()).toEqual({ schemaVersion: 1, applications: [] });
  });

  it.each([
    ['garbage', 'this is not json', 0o600],
    ['a file that fails the schema', JSON.stringify({ schemaVersion: 1, applications: [{ appId: 'x' }] }), 0o600],
    ['a file with no version', JSON.stringify({ applications: [] }), 0o600],
    ['a JSON null', 'null', 0o600],
    ['duplicate applications', '', 0o600],
  ])('moves %s aside and rebuilds', async (_name, contents, mode) => {
    const state = await application();
    await tracker.upsert(state);
    if (!contents) {
      const entry = (await stored()).applications[0]!;
      await writeFile(file(), JSON.stringify({ schemaVersion: 1, applications: [entry, entry] }), { mode: 0o600 });
    } else {
      await writeFile(file(), contents, { mode: 0o600 });
      await chmod(file(), mode);
    }
    clock = new Date('2026-02-01T00:00:00Z');

    const found = await tracker.list();

    expect(found.map((entry) => entry.appId)).toEqual([state.appId]);
    expect(tracker.recovered).toBe(`tracker.json was unreadable and has been rebuilt; the old file is tracker.json.corrupt-${clock.getTime()}.`);
    expect(await readdir(home.root)).toContain(`tracker.json.corrupt-${clock.getTime()}`);
    expect((await stat(file())).mode & 0o777).toBe(0o600);
  });

  it.each([
    ['a file other users can read', JSON.stringify({ schemaVersion: 1, applications: [] }), 0o644, 'Expected a private regular file'],
    ['a file from a newer version', JSON.stringify({ schemaVersion: 2, applications: [] }), 0o600, 'tracker.json is version 2'],
  ])('refuses %s and leaves it as it is', async (_name, contents, mode, message) => {
    await writeFile(file(), contents, { mode: 0o600 });
    await chmod(file(), mode);

    await expect(tracker.list()).rejects.toThrow(message);
    expect(await readFile(file(), 'utf8')).toBe(contents);
    expect(await readdir(home.root)).not.toContain(expect.stringMatching(/corrupt/));
  });
});

describe('applyMail', () => {
  const evidence = (ref: string, kind: string, at = '2026-01-02T00:00:00+01:00') => ({ ref, at, class: kind, rule: `${kind}.rule` });

  it('moves forward, adds a same-status event and keeps only ref, date, class and rule', async () => {
    const state = await application();
    await tracker.upsert(state);
    await tracker.mark(state.appId, 'submitted');
    expect((await tracker.applyMail(state.appId, evidence('m1', 'interview'))).outcome).toBe('moved');
    const { entry, outcome } = await tracker.applyMail(state.appId, evidence('m2', 'interview'));
    expect(outcome).toBe('same');
    expect(entry.status).toBe('interview');
    expect(entry.events.slice(-2)).toEqual([
      { type: 'mail', at: '2026-01-01T23:00:00.000Z', source: 'mail', status: 'interview', ref: 'm1', note: 'interview by interview.rule' },
      { type: 'mail', at: '2026-01-01T23:00:00.000Z', source: 'mail', status: 'interview', ref: 'm2', note: 'interview by interview.rule' },
    ]);
  });

  it('keeps the status on a move the lifecycle forbids, says why, and never records a message twice', async () => {
    const state = await application();
    await tracker.upsert(state);
    await tracker.mark(state.appId, 'submitted');
    await tracker.applyMail(state.appId, evidence('m1', 'rejected'));
    const refused = await tracker.applyMail(state.appId, evidence('m2', 'interview'));
    expect(refused.outcome).toBe('refused');
    expect(refused.entry.status).toBe('rejected');
    expect(refused.entry.events.at(-1)).toMatchObject({ status: 'rejected', note: 'interview by interview.rule; not applied: rejected cannot move to interview' });
    const events = refused.entry.events.length;
    const again = await tracker.applyMail(state.appId, evidence('m2', 'interview'));
    expect(again.outcome).toBe('duplicate');
    expect(again.entry.events).toHaveLength(events);
  });

  it('refuses a forbidden move outright when strict, and an unknown class', async () => {
    const state = await application();
    await tracker.upsert(state);
    await expect(tracker.applyMail(state.appId, evidence('m1', 'offer'), { strict: true, source: 'cli' })).rejects.toThrow(InvalidTransition);
    await expect(tracker.applyMail(state.appId, evidence('m1', 'other'))).rejects.toThrow('Unknown status "other"');
    expect((await tracker.get(state.appId)).events).toHaveLength(1);
  });
});

describe('quietly', () => {
  it('reports nothing on success and the reason on failure', async () => {
    expect(await tracker.quietly(async (target) => { await target.list(); })).toBeUndefined();
    expect(await tracker.quietly(async () => { throw new Error('locked'); })).toBe('locked');
    expect(await tracker.quietly(() => Promise.reject('odd'))).toBe('tracker update failed');
  });
});

describe('defaults', () => {
  it('uses the real clock and the application store under the home directory', async () => {
    const plain = new Tracker(home);
    const state = await applications.create({ target: targetFor('201'), mode: 'dry-run', profileFingerprint: fingerprint, currentStep: 'start' });
    const [entry] = await plain.list();
    expect(entry!.appId).toBe(state.appId);
    const marked = await plain.mark(state.appId, 'submitted');
    expect(Date.parse(marked.events.at(-1)!.at)).toBeGreaterThan(Date.parse('2026-01-01'));
  });

  it('does not let a late assessment mail move an interviewed application back, unless the candidate says so', async () => {
    const evidence = (ref: string, kind: string) => ({ ref, at: '2026-01-02T00:00:00Z', class: kind, rule: `${kind}.rule` });
    const state = await application();
    await tracker.upsert(state);
    await tracker.mark(state.appId, 'submitted');
    await tracker.applyMail(state.appId, evidence('m1', 'interview'));
    const late = await tracker.applyMail(state.appId, evidence('m2', 'assessment'));
    expect(late.outcome).toBe('refused');
    expect(late.entry.status).toBe('interview');
    expect((await tracker.applyMail(state.appId, evidence('m3', 'assessment'), { strict: true })).entry.status).toBe('assessment');
  });
});

describe('importing applications made elsewhere', () => {
  const item = (company: string, title: string | null, jobUrl: string | null = null, appliedAt?: string) => ({ company, title, jobUrl, appliedAt });

  it('adds applied-elsewhere entries from the import source, dated when they were made', async () => {
    const result = await tracker.importApplied([item('Hooli Example', 'Backend Engineer', 'https://www.linkedin.example.test/jobs/view/1/', '2021-03-15T10:05:00.000Z'), item('Pied Piper', null)]);
    expect(result).toEqual({ added: 2, duplicates: 0 });
    const [dated, undated] = (await tracker.list()).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    expect(dated).toMatchObject({
      ats: 'linkedin', company: 'Hooli Example', title: 'Backend Engineer', status: 'applied-elsewhere', createdAt: '2021-03-15T10:05:00.000Z',
      events: [{ type: 'imported', source: 'import', status: 'applied-elsewhere', ref: 'linkedin', at: '2021-03-15T10:05:00.000Z' }],
    });
    expect(undated).toMatchObject({ company: 'Pied Piper', title: null, jobUrl: null, createdAt: clock.toISOString() });
    expect((await stored()).applications).toHaveLength(2);
  });

  it('skips what the tracker already has, by job link or by company and title, and what the list repeats', async () => {
    const state = await application('301');
    await tracker.upsert(state);
    await tracker.mark(state.appId, 'submitted');
    const [mine] = await tracker.list();
    const existing = await tracker.importApplied([item('Acme Corp', 'Dev', 'https://jobs.example.test/dev')]);
    expect(existing.added).toBe(1);
    const result = await tracker.importApplied([
      item('ACME, Inc.', 'dev'),                          // same company and title as the import above
      item('Other', 'Dev', 'https://jobs.example.test/dev'), // same link
      item('Acme', null),                                // no title: only a link could match
      item('Acme', null),                                // ... and the same record again
      item('Globex', 'Ops'), item('globex LLC', 'OPS'),   // twice in one list
    ]);
    expect(result).toEqual({ added: 2, duplicates: 4 });
    expect(await tracker.list()).toHaveLength(4);
    // The tracker's own entry is untouched.
    expect((await tracker.get(mine!.appId)).status).toBe('submitted');
  });

  it('does not match an application the tool made by company alone, and importing again adds nothing', async () => {
    await tracker.upsert(await application('302'));
    const first = await tracker.importApplied([item('Acme-Corp', 'Dev')]);
    const second = await tracker.importApplied([item('Acme-Corp', 'Dev')]);
    expect([first.added, second.added, second.duplicates]).toEqual([1, 0, 1]);
  });

  it('lets an imported application move on like any other, and keeps the entry valid on disk', async () => {
    await tracker.importApplied([item('Hooli', 'Dev')]);
    const [entry] = await tracker.list();
    expect((await tracker.mark(entry!.appId, 'interview', { note: 'phone screen' })).status).toBe('interview');
    await expect(tracker.mark(entry!.appId, 'draft')).rejects.toBeInstanceOf(InvalidTransition);
    expect((await new Tracker(home, { now, applications }).list())[0]!.ats).toBe('linkedin');
  });

  it('keeps over-long names within the schema', async () => {
    await tracker.importApplied([item(' ' + 'c'.repeat(600), 't'.repeat(600))]);
    const [entry] = await tracker.list();
    expect([entry!.company.length, entry!.title!.length]).toEqual([500, 500]);
  });
});

describe('the mode of a run on the timeline [SRI-127]', () => {
  it('records Dry run or Real application on the entry and its events, and the latest run wins', async () => {
    const state = await application();
    const first = await tracker.upsert(state);
    expect(first.mode).toBe('dry-run');
    expect(first.events[0]!.note).toBe('Dry run');
    const real = { ...(await withResult(state, 'review', 'review')), mode: 'live' as const };
    const entry = (await tracker.recordOutcome(real))!;
    expect(entry.mode).toBe('live');
    expect(entry.events.at(-1)).toMatchObject({ type: 'review', note: 'Real application' });
    const again = (await tracker.recordOutcome({ ...real, mode: 'dry-run' }))!;
    expect(again.mode).toBe('dry-run');
    expect(again.events.at(-1)!.note).toBe('Dry run');
  });

  it('still reads a tracker file written before the mode was recorded', async () => {
    const state = await application();
    await tracker.upsert(state);
    const file_ = await stored();
    delete (file_.applications[0] as { mode?: string }).mode;
    await writeFile(file(), JSON.stringify(file_), { mode: 0o600 });
    expect((await tracker.get(state.appId)).mode).toBeUndefined();
  });
});
