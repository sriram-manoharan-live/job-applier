import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensureHome, type HomePaths } from '../../../src/home/layout.ts';
import { ApplicationStore } from '../../../src/state/index.ts';
import { assistedAppId, Tracker } from '../../../src/tracker/index.ts';

// [R52] Assisted (in-board) applications in the tracker: one entry per board posting, "I applied", and board mail
// that says an application was viewed.

let clock = new Date('2026-12-14T09:00:00.000Z');
const now = () => clock;
let home: HomePaths;
let tracker: Tracker;
const offer = { board: 'indeed' as const, jobUrl: 'https://www.indeed.com/viewjob?jk=abc&from=serp', title: ' Platform Engineer ', company: 'Example Robotics' };

beforeEach(async () => {
  clock = new Date('2026-12-14T09:00:00.000Z');
  home = await ensureHome(await mkdtemp(path.join(tmpdir(), 'ja-assisted-')));
  tracker = new Tracker(home, { now, applications: new ApplicationStore(home, { now }) });
});
afterEach(async () => {
  await rm(home.root, { recursive: true, force: true });
});

describe('[R52] assisted applications', () => {
  it('tracks a board posting at review, with job data only, once per posting', async () => {
    const entry = await tracker.startAssisted(offer, { role: 'lead' });
    expect(entry).toEqual({
      appId: assistedAppId('indeed', 'https://www.indeed.com/viewjob?jk=abc'), ats: 'indeed', company: 'Example Robotics', title: 'Platform Engineer',
      jobUrl: 'https://www.indeed.com/viewjob?jk=abc', status: 'at-review', role: 'lead',
      createdAt: '2026-12-14T09:00:00.000Z', updatedAt: '2026-12-14T09:00:00.000Z',
      events: [{ type: 'assisted', at: '2026-12-14T09:00:00.000Z', source: 'cli', status: 'at-review', ref: 'indeed' }],
    });
    clock = new Date('2026-12-14T10:00:00.000Z');
    // The same posting under another tracking link is the same application.
    expect(await tracker.startAssisted({ ...offer, jobUrl: 'https://www.indeed.com/viewjob?jk=abc&vjs=3' })).toEqual(entry);
    expect(await tracker.list()).toHaveLength(1);
  });

  it('names the board when the posting did not say who the employer is', async () => {
    const entry = await tracker.startAssisted({ board: 'dice', jobUrl: 'https://www.dice.com/job-detail/1', company: '  ' }, { source: 'portal' });
    expect(entry).toMatchObject({ company: 'Dice', title: null, events: [{ source: 'portal' }] });
    expect(entry.role).toBeUndefined();
  });

  it('lets the candidate correct the company and title of an assisted application only', async () => {
    const { appId } = await tracker.startAssisted({ board: 'linkedin', jobUrl: 'https://www.linkedin.com/jobs/view/9' });
    expect(await tracker.describe(appId, { company: ' Example Co ', title: ' Engineer ' })).toMatchObject({ company: 'Example Co', title: 'Engineer' });
    expect(await tracker.describe(appId, { company: '', title: '' })).toMatchObject({ company: 'Example Co', title: null });
    expect(await tracker.describe(appId, {})).toMatchObject({ company: 'Example Co' });
    await expect(tracker.describe(appId, { title: 'x'.repeat(501) })).rejects.toThrow('at most 500 characters');
    await tracker.importApplied([{ company: 'Imported', title: 'Role', jobUrl: null }]);
    const imported = (await tracker.list()).find((entry) => entry.company === 'Imported')!;
    // `linkedin` imports are job-board entries too, but they are the candidate's own history, kept as imported.
    await expect(tracker.describe(imported.appId, { title: 'x' })).resolves.toMatchObject({ title: 'x' });
  });

  it('records "I applied" as a submission with the board, and refuses it once sent', async () => {
    const { appId } = await tracker.startAssisted(offer);
    clock = new Date('2026-12-14T11:00:00.000Z');
    const entry = await tracker.mark(appId, 'applied', { source: 'portal' });
    expect(entry.status).toBe('submitted');
    expect(entry.events.at(-1)).toEqual({ type: 'applied', at: '2026-12-14T11:00:00.000Z', source: 'portal', status: 'submitted', ref: 'indeed' });
    expect((await tracker.mark(appId, 'applied')).events.at(-1)).toMatchObject({ type: 'applied', status: 'submitted' });
    await tracker.mark(appId, 'rejected');
    await expect(tracker.mark(appId, 'applied')).rejects.toThrow('Cannot move');
  });

  it('records "applied" on an ATS application as a plain mark', async () => {
    const applications = new ApplicationStore(home, { now });
    const state = await applications.create({
      target: { ats: 'greenhouse', jobId: '1', boardToken: 'acme', applyUrl: 'https://boards.greenhouse.io/acme/jobs/1' },
      mode: 'dry-run', profileFingerprint: `p2:${'1'.repeat(64)}`, currentStep: 'start',
    });
    await tracker.upsert(state);
    expect((await tracker.mark(state.appId, 'applied')).events.at(-1)).toMatchObject({ type: 'applied', ref: 'mark', status: 'submitted' });
    await expect(tracker.describe(state.appId, { title: 'Renamed' })).rejects.toThrow('Only an assisted application can be renamed');
  });

  it('adds a board\'s "viewed" mail to the timeline without moving the status, once per message', async () => {
    const { appId } = await tracker.startAssisted(offer);
    await tracker.mark(appId, 'applied');
    const mail = { ref: 'msg-1', at: '2026-12-15T08:00:00.000Z', class: 'viewed', rule: 'indeed.viewed' };
    const first = await tracker.applyMail(appId, mail);
    expect(first.outcome).toBe('same');
    expect(first.entry.status).toBe('submitted');
    expect(first.entry.events.at(-1)).toEqual({ type: 'mail', at: '2026-12-15T08:00:00.000Z', source: 'mail', status: 'submitted', ref: 'msg-1', note: 'viewed by indeed.viewed' });
    expect((await tracker.applyMail(appId, mail)).outcome).toBe('duplicate');
    expect((await tracker.applyMail(appId, { ...mail, ref: 'msg-2' }, { source: 'cli' })).entry.events.at(-1)).toMatchObject({ source: 'cli' });
  });
});
