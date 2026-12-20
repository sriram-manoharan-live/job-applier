import { appendFile, chmod, link, mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as atomicFiles from '../../../src/home/atomic.ts';
import { ensureHome } from '../../../src/home/layout.ts';
import type { HomePaths } from '../../../src/home/layout.ts';
import { applicationProfileFingerprint } from '../../../src/profile/fingerprint.ts';
import { parseProfile } from '../../../src/profile/load.ts';
import * as stateFiles from '../../../src/state/files.ts';
import {
  acquireApplicationLock, appendAudit, applicationId, ApplicationLockBusy, ApplicationStore, resumePoint,
} from '../../../src/state/index.ts';
import { syntheticProfile } from '../profile/fixture.ts';

const now = new Date('2026-01-01T00:00:00Z');
const fingerprint = `p2:${'1'.repeat(64)}`;
const target = { ats: 'greenhouse', jobId: '101', boardToken: 'fixture', applyUrl: 'https://jobs.example.test/apply' } as const;
const input = { target, mode: 'dry-run', profileFingerprint: fingerprint, currentStep: 'fill' } as const;
const appId = applicationId(target);
let home: HomePaths;
let store: ApplicationStore;

beforeEach(async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ja-store-'));
  // Run locks live under the user's home directory: point it at the temp tree.
  vi.stubEnv('HOME', root);
  home = await ensureHome(path.join(root, '.job-applier'));
  store = new ApplicationStore(home, { now: () => now });
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(path.dirname(home.root), { recursive: true, force: true });
});

it('keeps corrected fields and the labels the site prefilled, and drops them on a restart (SRI-124)', async () => {
  await store.create(input);
  const field = { key: 'email', step: 'fill', status: 'filled', corrected: true } as const;
  const updated = await store.update(appId, { fields: [field], prefilled: ['Referral code'] });
  expect(updated).toMatchObject({ fields: [field], prefilled: ['Referral code'] });
  expect(await store.load(appId)).toEqual(updated);
  // Kept when an update does not name them.
  expect(await store.update(appId, { currentStep: 'review' })).toMatchObject({ prefilled: ['Referral code'] });
  expect((await store.restart(appId, input)).prefilled).toBeUndefined();
});

it('creates, updates, and reloads private versioned state with value-free field and result records', async () => {
  expect(await store.load(appId)).toBeUndefined();
  const initial = await store.create(input);
  expect(initial).toMatchObject({ schemaVersion: 1, appId, ats: target.ats, finished: false });
  const later = new ApplicationStore(home, { now: () => new Date('2026-01-02T00:00:00Z') });
  const field = { key: 'contact', step: 'fill', status: 'skipped', reason: 'private' } as const;
  const question = { key: 'choice', label: 'Choice?', type: 'select', required: true, options: ['a'], value: 'private' } as const;
  const result = { status: 'needs-input', step: 'fill', detail: 'private' } as const;
  const updated = await later.update(appId, {
    fields: [field], pendingQuestions: [{ ...question, options: ['a'] }], lastResult: result,
  });
  expect(await store.load(appId)).toEqual(updated);
  expect(updated.createdAt).toBe(initial.createdAt);
  expect(updated.updatedAt).toBe('2026-01-02T00:00:00.000Z');
  expect((await store.update(appId, {})).updatedAt).toBe(updated.updatedAt);
  const paths = store.paths(appId);
  expect(await readFile(paths.state, 'utf8')).not.toContain('private');
  expect(await readFile(paths.stepsLog, 'utf8')).toBe('');
  const logger = await store.stepLogger(appId, { sensitiveValues: ['sample-secret'] });
  logger.info({ step: 'fill', msg: 'Loaded sample-secret' });
  const log = await readFile(paths.stepsLog, 'utf8');
  expect(log).toContain('Loaded [REDACTED]');
  expect(log).not.toContain('sample-secret');
  await store.saveScreenshot(appId, '01-fill.png', Uint8Array.of(2, 3));
  expect(await readFile(path.join(paths.screenshots, '01-fill.png'))).toEqual(Buffer.from([2, 3]));
  for (const dir of [paths.directory, paths.screenshots]) expect((await stat(dir)).mode & 0o777).toBe(0o700);
  for (const file of [paths.state, paths.stepsLog, path.join(paths.screenshots, '01-fill.png')]) {
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  }
});

it('keeps the active checkpoint through a crash and records step completion once', async () => {
  const state = await store.create(input);
  const initialFields = [{ key: 'old', step: 'fill', status: 'skipped' }, { key: 'keep', step: 'prior', status: 'filled' }] as const;
  await store.update(appId, { fields: [...initialFields] });
  const fields = [{ key: 'new', step: 'fill', status: 'filled' }] as const;
  const completion = { step: 'fill', nextStep: 'review', fields: [...fields] };
  const interrupted = new ApplicationStore(home, { atomic: { rename: async () => { throw new Error('interrupted'); } } });
  const before = await readFile(store.paths(appId).state, 'utf8');
  await expect(interrupted.completeStep(appId, completion)).rejects.toThrow('interrupted');
  expect(await readFile(store.paths(appId).state, 'utf8')).toBe(before);
  expect(resumePoint((await store.load(appId))!, fingerprint, 'dry-run')).toBe('fill');
  const complete = await store.completeStep(appId, completion);
  expect(await interrupted.completeStep(appId, completion)).toEqual(complete);
  expect(complete.completedSteps).toEqual(['fill']);
  expect(complete.fields).toEqual([initialFields[1], ...fields]);
  expect(resumePoint(complete, fingerprint, 'dry-run')).toBe('review');
  expect(() => resumePoint(state, `p2:${'2'.repeat(64)}`, 'dry-run')).toThrow('profile changed');
  expect(() => resumePoint(state, fingerprint, 'live')).toThrow('run mode changed');
  await expect(store.update(appId, { currentStep: 'fill' })).rejects.toThrow('Invalid application state');
  await expect(store.update(appId, { lastResult: { status: 'submitted', step: 'review' } }))
    .rejects.toThrow('Invalid application state');
  const finished = await store.update(appId, { finished: true });
  expect(() => resumePoint(finished, fingerprint, 'dry-run')).toThrow('finished');
  await expect(store.update(appId, { finished: false })).rejects.toThrow('finished');
  await expect(store.update(appId, {})).resolves.toMatchObject({ finished: true });
  await expect(store.completeStep(appId, { ...completion, step: 'review' })).rejects.toThrow('Invalid completed step');
});

it('resumes after learning an answer, but not after a profile or résumé change', async () => {
  const profile = parseProfile(syntheticProfile(), path.join(home.root, 'profile.json'));
  await expect(applicationProfileFingerprint(profile)).rejects.toThrow('Cannot read résumé');
  await writeFile(profile.resumePath, 'first');
  const original = await applicationProfileFingerprint(profile);
  const state = await store.create({ ...input, profileFingerprint: original });
  const learned = await applicationProfileFingerprint({ ...profile, answers: { choice: 'a' } });
  expect(resumePoint(state, learned, 'dry-run')).toBe('fill');
  const changed = await applicationProfileFingerprint({ ...profile, skills: ['changed'] });
  expect(() => resumePoint(state, changed, 'dry-run')).toThrow('profile changed');
  await writeFile(profile.resumePath, 'second');
  const replaced = await applicationProfileFingerprint(profile);
  expect(() => resumePoint(state, replaced, 'dry-run')).toThrow('profile changed');
});

it('can retry creation when the first state rename was interrupted', async () => {
  const interrupted = new ApplicationStore(home, {
    atomic: { rename: async (from, to) => {
      if (to === store.paths(appId).state) throw new Error('interrupted');
      // Reuse the real rename for the step log so retry has evidence to preserve.
      await rename(from, to);
    } },
  });
  await expect(interrupted.create(input)).rejects.toThrow('interrupted');
  expect(await store.load(appId)).toBeUndefined();
  await writeFile(store.paths(appId).stepsLog, 'existing log\n');
  await expect(store.create(input)).resolves.toMatchObject({ appId });
  expect(await readFile(store.paths(appId).stepsLog, 'utf8')).toBe('existing log\n');
});

it('prevents simultaneous creation on different hosts with the same application ID', async () => {
  const atRename = Promise.withResolvers<void>();
  const resumeRename = Promise.withResolvers<void>();
  const paused = new ApplicationStore(home, {
    atomic: { rename: async (from, to) => {
      if (to === store.paths(appId).state) {
        atRename.resolve();
        await resumeRename.promise;
      }
      await rename(from, to);
    } },
  });
  const collision = { ...input, target: { ...target, applyUrl: 'https://other.example.test/apply' } };
  const first = paused.create(input);
  try {
    await Promise.race([atRename.promise, first]);
    await expect(store.create(collision)).rejects.toBeInstanceOf(ApplicationLockBusy);
  } finally {
    resumeRename.resolve();
    await first;
  }
  await expect(store.create(collision)).rejects.toThrow('different target');
  expect((await store.load(appId))?.target).toEqual(target);
});

it('validates IDs, steps, schema versions, and stored identity without echoing invalid data', async () => {
  expect(() => store.paths('../state')).toThrow('Invalid application ID');
  await expect(store.update(appId, {})).rejects.toThrow('missing');
  await expect(store.saveScreenshot(appId, '../x.png', Buffer.alloc(0))).rejects.toThrow('filename');
  const state = await store.create(input);
  await expect(store.completeStep(appId, { step: 'review', nextStep: 'end', fields: [] })).rejects.toThrow('Invalid completed step');
  await expect(store.completeStep(appId, {
    step: 'fill', nextStep: 'review', fields: [{ key: 'x', step: 'other', status: 'filled' }],
  })).rejects.toThrow('Invalid completed step');
  await expect(store.update(appId, { currentStep: '' })).rejects.toThrow('Invalid application state');
  await expect(store.create(input)).rejects.toThrow('already exists');
  for (const changed of [{ tenant: 'other' }, { boardToken: 'other' }, { applyUrl: 'https://other.example.test/' }]) {
    await expect(store.create({ ...input, target: { ...target, ...changed } })).rejects.toThrow('different target');
  }
  const another = await store.create({ ...input, target: { ...target, jobId: '102' } });
  for (const record of [
    '{private-invalid-json', JSON.stringify({ ...state, schemaVersion: 2 }),
    JSON.stringify({ ...state, ats: 'ashby' }), JSON.stringify({ ...state, appId: another.appId }),
    JSON.stringify({ ...state, completedSteps: ['fill', 'fill'] }),
    JSON.stringify({ ...state, updatedAt: '2025-01-01T00:00:00Z' }), JSON.stringify(another),
  ]) {
    await writeFile(store.paths(appId).state, record);
    await expect(store.load(appId)).rejects.toThrow(/^Invalid stored application state$/);
  }
});

it('preserves only ATS routing parameters on stored apply URLs', async () => {
  const cases = [
    ['greenhouse', 'https://user:token@jobs.example.test/jobs?gh_jid=103&p=job/a/apply#token', '?gh_jid=103'],
    ['jobvite', 'https://jobs.example.test/jobs?p=job/a/apply&secret=1', '?p=job%2Fa%2Fapply'],
    ['greenhouse', 'https://jobs.example.test/jobs?gh_jid=bad', ''],
    ['jobvite', 'https://jobs.example.test/jobs?p=redirect&gh_jid=103', ''],
  ] as const;
  for (const [index, [ats, applyUrl, query]] of cases.entries()) {
    const jobId = ['103', 'a', '2', '3'][index]!;
    const next = await store.create({ ...input, target: { ats, applyUrl, jobId } });
    expect(next.target.applyUrl).toBe(`https://jobs.example.test/jobs${query}`);
  }
  // [R49] iCIMS opens its application only with its exact apply route; anything else is dropped.
  for (const [index, [query, kept]] of ([['mode=apply&apply=yes&in_iframe=1&hashed=1', '?mode=apply&apply=yes'], ['mode=apply&apply=no', ''], ['mode=job', '']] as const).entries()) {
    const jobId = `100${index}`;
    const next = await store.create({ ...input, target: { ats: 'icims', applyUrl: `https://careers-acme.icims.com/jobs/${jobId}/x/job?${query}`, jobId } });
    expect(next.target.applyUrl).toBe(`https://careers-acme.icims.com/jobs/${jobId}/x/job${kept}`);
  }
  for (const [ats, query] of [['greenhouse', 'gh_jid=103'], ['jobvite', 'p=job/a/apply']] as const) {
    const applyUrl = `https://jobs.example.test/jobs?${query}`;
    await expect(store.create({ ...input, target: { ats, applyUrl, jobId: 'other' } }))
      .rejects.toThrow('different job ID');
  }
  await expect(store.create({ ...input, target: { ...target, applyUrl: 'file:///tmp/x' } })).rejects.toThrow('Invalid application state');
});

it('refuses unsafe application, screenshot, state, and audit paths', async () => {
  const paths = store.paths(appId);
  await symlink(home.root, paths.directory);
  await expect(store.create(input)).rejects.toThrow('private application directory');
  await rm(paths.directory);
  await mkdir(paths.directory);
  await chmod(paths.directory, 0o755);
  await expect(store.create(input)).rejects.toThrow('private application directory');
  await rm(paths.directory, { recursive: true });
  await store.create(input);
  await rm(paths.screenshots, { recursive: true });
  await symlink(home.root, paths.screenshots);
  await expect(store.saveScreenshot(appId, '01-fill.png', Buffer.alloc(0))).rejects.toThrow('private application directory');
  await rm(paths.stepsLog);
  await symlink(paths.state, paths.stepsLog);
  await expect(store.stepLogger(appId)).rejects.toMatchObject({ code: 'ELOOP' });
  await chmod(paths.state, 0o644);
  await expect(store.load(appId)).rejects.toThrow('private regular file');
  const auditPath = path.join(home.root, 'audit.log');
  await symlink(paths.state, auditPath);
  await expect(appendAudit(home, {
    appId, ats: target.ats, jobId: target.jobId, timestamp: now.toISOString(), outcome: 'submitted',
  })).rejects.toMatchObject({ code: 'ELOOP' });
});

it.each([symlink, link])('refuses a linked step log even after creating the logger (%s)', async (makeLink) => {
  await store.create(input);
  const logger = await store.stepLogger(appId);
  const paths = store.paths(appId);
  const retained = await readFile(paths.state, 'utf8');
  await rm(paths.stepsLog);
  await makeLink(paths.state, paths.stepsLog);
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  logger.info({ step: 'fill', msg: 'Step event' });
  expect(stderr).toHaveBeenCalledWith(expect.stringContaining('step log write failed'));
  expect(await readFile(paths.state, 'utf8')).toBe(retained);
});

it('appends only approved audit keys and prunes only old finished evidence outside active runs', async () => {
  await store.create(input);
  await store.update(appId, { lastResult: { status: 'submitted', step: 'review' }, finished: true });
  const paths = store.paths(appId);
  await store.saveScreenshot(appId, '01-fill.png', Buffer.alloc(0));
  const orphan = path.join(paths.directory, '.state.json.123.0123456789ab.tmp');
  await writeFile(orphan, 'orphaned snapshot', { mode: 0o600 });
  const audit = { appId, ats: target.ats, jobId: target.jobId, timestamp: now.toISOString(), outcome: 'submitted' } as const;
  const auditPath = path.join(home.root, 'audit.log');
  const extra = { ...audit, detail: 'private' };
  await appendAudit(home, extra);
  const first = await readFile(auditPath, 'utf8');
  await appendAudit(home, { ...audit, outcome: 'error' });
  await expect(appendAudit(home, { ...audit, jobId: '999' })).rejects.toThrow('Invalid audit entry');
  const log = await readFile(auditPath, 'utf8');
  expect(log.startsWith(first)).toBe(true);
  expect(log.trimEnd().split('\n').map((line) => JSON.parse(line) as unknown)).toEqual([
    audit, { ...audit, outcome: 'error' },
  ]);
  expect((await stat(auditPath)).mode & 0o777).toBe(0o600);

  const unfinished = await store.create({ ...input, target: { ...target, jobId: '201' } });
  await store.update(unfinished.appId, { lastResult: { status: 'review', step: 'review' } });
  const recent = await store.create({ ...input, target: { ...target, jobId: '202' } });
  const cutoff = new Date('2026-01-03T00:00:00Z');
  await new ApplicationStore(home, { now: () => cutoff }).update(recent.appId, { finished: true });
  await mkdir(path.join(home.applications, 'unrecognized'));
  await symlink(paths.directory, store.paths('a'.repeat(64)).directory);
  await mkdir(store.paths('b'.repeat(64)).directory, { mode: 0o700 });
  await writeFile(store.paths('b'.repeat(64)).state, 'invalid', { mode: 0o600 });
  await mkdir(store.paths('c'.repeat(64)).directory, { mode: 0o700 });
  await symlink(paths.state, store.paths('c'.repeat(64)).state);
  const release = await acquireApplicationLock('jobs.example.test', 'dry-run');
  try {
    expect(await store.prune(cutoff)).toEqual([]);
  } finally {
    await release();
  }
  await expect(store.prune(new Date(NaN))).rejects.toThrow('retention cutoff');
  expect(await store.prune(cutoff)).toEqual([appId]);
  expect(await store.load(appId)).toBeUndefined();
  await expect(stat(paths.screenshots)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(paths.stepsLog, 'utf8')).toBe('');
  await expect(stat(orphan)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readFile(auditPath, 'utf8')).toBe(log);
  expect(await store.load(unfinished.appId)).toBeDefined();
  expect(await store.load(recent.appId)).toBeDefined();
  expect(await store.prune(cutoff)).toEqual([]);
  expect(await store.create(input)).toMatchObject({ appId, finished: false });
});

it('removes a short audit write and keeps earlier records', async () => {
  const audit = { appId, ats: target.ats, jobId: target.jobId, timestamp: now.toISOString(), outcome: 'error' } as const;
  const auditPath = path.join(home.root, 'audit.log');
  await appendAudit(home, audit);
  const first = await readFile(auditPath, 'utf8');
  const openFile = stateFiles.openPrivateFile;
  let log: FileHandle | undefined;
  vi.spyOn(stateFiles, 'openPrivateFile').mockImplementation(async (file, flags) => {
    const handle = await openFile(file, flags);
    if (file === auditPath) {
      log = handle;
      vi.spyOn(handle, 'write').mockImplementationOnce(async () => {
        await appendFile(auditPath, '{"appId');
        return { bytesWritten: 7, buffer: '' };
      });
    }
    return handle;
  });
  await expect(appendAudit(home, audit)).rejects.toThrow('Incomplete audit log append');
  expect(log?.fd).toBe(-1);
  expect(await readFile(auditPath, 'utf8')).toBe(first);
});

it('syncs the directory of a new audit log without failing the append', async () => {
  const sync = vi.spyOn(atomicFiles, 'syncDir').mockRejectedValueOnce(new Error('unsupported'));
  const audit = { appId, ats: target.ats, jobId: target.jobId, timestamp: now.toISOString(), outcome: 'error' } as const;
  await appendAudit(home, audit);
  await appendAudit(home, audit);
  expect(sync).toHaveBeenCalledExactlyOnceWith(home.root);
});

it('drops a partial record left by a crash and serializes concurrent appends', async () => {
  const audit = { appId, ats: target.ats, jobId: target.jobId, timestamp: now.toISOString(), outcome: 'error' } as const;
  const auditPath = path.join(home.root, 'audit.log');
  const line = `${JSON.stringify(audit)}\n`;
  await writeFile(auditPath, '{"appId', { mode: 0o600 });
  await appendAudit(home, audit);
  expect(await readFile(auditPath, 'utf8')).toBe(line);
  await appendFile(auditPath, '{"appId');
  await Promise.all(Array.from({ length: 8 }, () => appendAudit(home, audit)));
  expect(await readFile(auditPath, 'utf8')).toBe(line.repeat(9));
});

it('rechecks prune eligibility and hostname after the lock is acquired', async () => {
  await store.create(input);
  const state = await store.update(appId, { finished: true });
  const cutoff = new Date('2026-01-03T00:00:00Z');
  const load = vi.spyOn(store, 'load');
  for (const changed of [
    undefined,
    { ...state, updatedAt: cutoff.toISOString() },
    { ...state, target: { ...target, applyUrl: 'https://changed.example.test/' } },
  ]) {
    load.mockResolvedValueOnce(state).mockResolvedValueOnce(changed);
    expect(await store.prune(cutoff)).toEqual([]);
  }
  expect(await store.load(appId)).toEqual(state);
});

it('propagates unexpected prune read and locking failures', async () => {
  await store.create(input);
  await store.update(appId, { finished: true });
  const cutoff = new Date('2026-01-03T00:00:00Z');
  vi.spyOn(store, 'load').mockRejectedValueOnce(Object.assign(new Error('read failed'), { code: 'EIO' }));
  await expect(store.prune(cutoff)).rejects.toThrow('read failed');
  const locks = path.join(home.root, 'locks');
  await rm(locks, { recursive: true });
  await symlink(home.applications, locks);
  await expect(store.prune(cutoff)).rejects.toThrow('private application directory');
});

it('preserves evidence on a locked host while pruning other hosts', async () => {
  await store.create(input);
  await store.update(appId, { finished: true });
  const other = await store.create({ ...input, target: {
    ...target, jobId: '801', applyUrl: 'https://other.example.test/',
  } });
  await store.update(other.appId, { finished: true });
  const release = await acquireApplicationLock(new URL(target.applyUrl).hostname, 'dry-run');
  try {
    expect(await store.prune(new Date('2026-01-03T00:00:00Z'))).toEqual([other.appId]);
  } finally {
    await release();
  }
  expect((await store.load(appId))?.finished).toBe(true);
});
