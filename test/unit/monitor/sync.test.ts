import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_ATS_SENDER_DOMAINS, type MonitorConfig } from '../../../src/config/index.ts';
import { ensureHome, type HomePaths } from '../../../src/home/layout.ts';
import { inboxId, MAX_INBOX, MAX_READ_ATTEMPTS, MonitorStore } from '../../../src/monitor/store.ts';
import { searchRefs } from '../../../src/email/provider.ts';
import { messageKey, PASS_LIMIT, resolveInboxItem, syncMail, type SyncDeps } from '../../../src/monitor/sync.ts';
import { ApplicationStore } from '../../../src/state/index.ts';
import { Tracker } from '../../../src/tracker/index.ts';
import type { AtsTarget } from '../../../src/types.ts';
import { fakeMailbox, mail, type FakeMailbox } from '../../support/fake-mailbox.ts';

const fingerprint = `p2:${'1'.repeat(64)}`;
const now = () => new Date('2026-12-13T10:00:00.000Z');
const settings: MonitorConfig = { atsSenderDomains: [...DEFAULT_ATS_SENDER_DOMAINS], intervalMinutes: 10, companyDomains: {} };
const GH = 'no-reply@us.greenhouse-mail.io';
let home: HomePaths;
let applications: ApplicationStore;
let tracker: Tracker;
let store: MonitorStore;
let box: FakeMailbox;

async function submitted(target: AtsTarget): Promise<string> {
  const state = await applications.create({ target, mode: 'dry-run', profileFingerprint: fingerprint, currentStep: 'start' });
  const done = await applications.update(state.appId, { lastResult: { status: 'submitted', step: 'submit' }, finished: true });
  await tracker.upsert(done);
  return state.appId;
}

const acmeTarget: AtsTarget = { ats: 'greenhouse', jobId: '4012345', boardToken: 'acme', applyUrl: 'https://job-boards.greenhouse.io/acme/jobs/4012345' };
const initechTarget: AtsTarget = { ats: 'greenhouse', jobId: '5550001', boardToken: 'initech', applyUrl: 'https://job-boards.greenhouse.io/initech/jobs/5550001' };

const deps = (extra: Partial<SyncDeps> = {}): SyncDeps => ({ provider: box, tracker, store, settings, now, ...extra });
const status = async (appId: string) => (await tracker.get(appId)).status;

beforeEach(async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'ja-sync-'));
  vi.stubEnv('HOME', root);
  home = await ensureHome(path.join(root, '.job-applier'));
  applications = new ApplicationStore(home, { now: () => new Date('2026-12-13T07:00:00.000Z') });
  tracker = new Tracker(home, { now, applications });
  store = new MonitorStore(home, { now });
  box = fakeMailbox();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(path.dirname(home.root), { recursive: true, force: true });
});

describe('syncMail', () => {
  it('does not search at all while no application waits on an employer', async () => {
    expect(await syncMail(deps())).toEqual({ scanned: 0, applied: [], inboxed: 0, failed: 0, truncated: false, inboxFull: false });
    expect(box.queries).toEqual([]);
    expect(await store.lastSyncAt()).toBe('2026-12-13T10:00:00.000Z');
  });

  it('searches ATS and employer domains since a day before the oldest open application', async () => {
    const appId = await submitted(acmeTarget);
    await submitted({ ...initechTarget, applyUrl: 'https://careers.initech.example/jobs/1' });
    await syncMail(deps());
    const created = Date.parse((await tracker.get(appId)).createdAt);
    expect(box.queries).toEqual([{ senders: [], senderDomains: [...DEFAULT_ATS_SENDER_DOMAINS, 'initech.example'], since: created - 86_400_000, limit: 100 }]);
  });

  it('moves a card forward on a clear message and records only ref, date, class and rule', async () => {
    const appId = await submitted(acmeTarget);
    const message = mail(GH, 'Thank you for applying to Acme', '<p>We received it. <a href="https://evil.example">x</a></p>', '2026-12-13T09:00:00.000Z');
    box.deliver(message);
    const report = await syncMail(deps());
    expect(report).toEqual({ scanned: 1, applied: [{ appId, class: 'confirmed', status: 'confirmed', outcome: 'moved' }], inboxed: 0, failed: 0, truncated: false, inboxFull: false });
    expect((await tracker.get(appId)).events.at(-1)).toEqual({
      type: 'mail', at: '2026-12-13T09:00:00.000Z', source: 'mail', status: 'confirmed', ref: messageKey(message),
      note: 'confirmed by confirmed.thanks-for-applying',
    });
    // Handled: a second pass does nothing.
    expect(await syncMail(deps())).toEqual({ scanned: 0, applied: [], inboxed: 0, failed: 0, truncated: false, inboxFull: false });
  });

  it('records a message the lifecycle forbids without moving the status', async () => {
    const appId = await submitted(acmeTarget);
    box.deliver(
      mail('talent@acme.example', 'Acme: an update', 'We have decided to pursue other candidates.', '2026-12-13T08:00:00.000Z'),
      mail(GH, 'Interview invitation from Acme', '', '2026-12-13T09:00:00.000Z'),
    );
    const report = await syncMail(deps({ settings: { ...settings, companyDomains: { acme: ['acme.example'] } } }));
    expect(report.applied.map(({ class: kind, outcome }) => [kind, outcome])).toEqual([['rejected', 'moved'], ['interview', 'refused']]);
    expect(await status(appId)).toBe('rejected');
  });

  it('puts unclear messages in the inbox and applies nothing', async () => {
    const acme = await submitted(acmeTarget);
    const acme2 = await submitted({ ...acmeTarget, jobId: '4019999', applyUrl: 'https://job-boards.greenhouse.io/acme/jobs/4019999' });
    const initech = await submitted(initechTarget);
    box.deliver(
      mail(GH, 'Thank you for applying to Acme', '', '2026-12-13T08:00:00.000Z'),
      mail(GH, 'Interview invitation', 'see https://evil.example/x', '2026-12-13T08:30:00.000Z'),
      mail(GH, 'Initech update', 'We are pleased to offer you the position.', '2026-12-13T09:00:00.000Z'),
      mail(GH, 'Initech: offer letter', '', '2026-12-13T09:30:00.000Z', { authenticatedSender: 'spoof@evil.example' }),
    );
    const report = await syncMail(deps());
    expect(report).toMatchObject({ scanned: 4, applied: [], inboxed: 4, failed: 0 });
    for (const appId of [acme, acme2, initech]) expect(await status(appId)).toBe('submitted');
    const inbox = await store.inbox();
    expect(inbox.map(({ reason, class: kind, candidates }) => ({ reason, kind, candidates: [...candidates].sort() }))).toEqual([
      { reason: 'unverified-sender', kind: 'offer', candidates: [] },
      { reason: 'ambiguous-class', kind: 'offer', candidates: [initech] },
      { reason: 'unmatched', kind: 'interview', candidates: [] },
      { reason: 'ambiguous-match', kind: 'confirmed', candidates: [acme, acme2].sort() },
    ]);
    expect(inbox[0]).toMatchObject({ provider: 'gmail', senderDomain: 'us.greenhouse-mail.io', subject: 'Initech: offer letter', rule: 'offer.letter' });
  });

  it('never rejects or offers on mail nobody verified, but still moves forward on it', async () => {
    const appId = await submitted(acmeTarget);
    box.deliver(
      mail(GH, 'Thank you for applying to Acme', '', '2026-12-13T08:00:00.000Z', { unverified: true }),
      mail(GH, 'Acme: an update', 'Unfortunately we will not be moving forward.', '2026-12-13T09:00:00.000Z', { unverified: true }),
    );
    const report = await syncMail(deps());
    expect(report.applied.map(({ class: kind }) => kind)).toEqual(['confirmed']);
    expect(await status(appId)).toBe('confirmed');
    expect((await store.inbox()).map(({ reason, class: kind, candidates }) => [reason, kind, candidates])).toEqual([['unverified-sender', 'rejected', [appId]]]);
  });

  it('asks before acting on a one-word subject when only the sender domain links it to the application', async () => {
    const appId = await submitted({ ...initechTarget, applyUrl: 'https://careers.initech.example/jobs/1' });
    box.deliver(
      mail('events@initech.example', 'Interviewing tips for everyone', '', '2026-12-13T08:00:00.000Z'),
      mail('talent@initech.example', 'Interview invitation', '', '2026-12-13T09:00:00.000Z'),
    );
    const report = await syncMail(deps());
    expect(report.applied.map(({ class: kind }) => kind)).toEqual(['interview']);
    expect((await store.inbox()).map(({ reason, rule, candidates }) => [reason, rule, candidates])).toEqual([['ambiguous-match', 'interview.subject', [appId]]]);
  });

  it('tells apart replies in one thread that share the thread ref', async () => {
    const appId = await submitted(acmeTarget);
    box.deliver(mail(GH, 'Thank you for applying to Acme', '', '2026-12-13T08:00:00.000Z', { ref: 'thread-1' }));
    await syncMail(deps());
    box.deliver(mail(GH, 'Re: Acme', 'We would like to invite you to an interview.', '2026-12-13T09:00:00.000Z', { ref: 'thread-1' }));
    expect((await syncMail(deps())).applied.map(({ class: kind }) => kind)).toEqual(['interview']);
    expect(await status(appId)).toBe('interview');
  });

  it('searches only recent mail after a complete pass, and the whole window again after a cut-short one', async () => {
    const appId = await submitted(acmeTarget);
    const created = Date.parse((await tracker.get(appId)).createdAt);
    let clock = new Date('2026-12-20T10:00:00.000Z');
    const later = () => clock;
    await syncMail(deps({ now: later }));
    clock = new Date('2026-12-21T10:00:00.000Z');
    await syncMail(deps({ now: later }));
    expect(box.queries.map((query) => query.since)).toEqual([created - 86_400_000, Date.parse('2026-12-19T10:00:00.000Z')]);
    // A pass that hits the limit leaves the cursor where it was and says so.
    box.deliver(...Array.from({ length: PASS_LIMIT }, (_, index) => mail(GH, 'Acme newsletter', '', new Date(Date.parse('2026-12-21T12:00:00.000Z') + index * 1000).toISOString())));
    clock = new Date('2026-12-22T10:00:00.000Z');
    expect(await syncMail(deps({ now: later }))).toMatchObject({ truncated: true });
    expect((await store.cursor()).syncedThrough).toBe('2026-12-21T10:00:00.000Z');
  });

  it('pages back through a window with more mail than one search returns, then moves the window on', async () => {
    await submitted(acmeTarget);
    const at = (index: number) => new Date(Date.parse('2026-12-13T08:00:00.000Z') + index * 1000).toISOString();
    box.deliver(...Array.from({ length: PASS_LIMIT + 50 }, (_, index) => mail(GH, 'Acme newsletter', '', at(index))));
    let clock = new Date('2026-12-13T10:00:00.000Z');
    const later = () => clock;
    expect(await syncMail(deps({ now: later }))).toMatchObject({ scanned: PASS_LIMIT, truncated: true });
    // Newest first: the next pass asks only for mail older than the oldest one this pass reached.
    expect((await store.cursor()).backlog).toEqual({ before: new Date(Date.parse(at(50)) + 1).toISOString(), startedAt: '2026-12-13T10:00:00.000Z' });
    clock = new Date('2026-12-13T10:10:00.000Z');
    expect(await syncMail(deps({ now: later }))).toMatchObject({ scanned: 50, truncated: false });
    expect(box.queries.at(-1)?.before).toBe(Date.parse(at(50)) + 1);
    // The backlog is done: the window moves on to when the first pass of it began.
    const cursor = await store.cursor();
    expect(cursor.backlog).toBeUndefined();
    expect(cursor.syncedThrough).toBe('2026-12-13T10:00:00.000Z');
    // The overlap with the last pass still holds more than one search returns, all of it seen: it reaches back past
    // where that pass began, so no new backlog starts.
    expect(await syncMail(deps({ now: later }))).toMatchObject({ scanned: 0 });
    expect(box.queries.at(-1)?.before).toBeUndefined();
    expect(await store.cursor()).toMatchObject({ syncedThrough: '2026-12-13T10:10:00.000Z' });
    expect((await store.cursor()).backlog).toBeUndefined();
  });

  it('stops paging back when a cut-short search makes no progress', async () => {
    await submitted(acmeTarget);
    box.deliver(mail(GH, 'Acme newsletter', '', '2026-12-13T08:00:00.000Z'));
    const search = box.search.bind(box);
    box.search = async (query, ...rest) => searchRefs(await search(query, ...rest), true);
    await syncMail(deps());
    const { backlog } = await store.cursor();
    expect(backlog?.before).toBe('2026-12-13T08:00:00.001Z');
    // The same mail again, nothing older: give up the backlog rather than ask for it forever.
    box.read = async () => [];
    expect(await syncMail(deps())).toMatchObject({ truncated: true });
    expect((await store.cursor()).backlog).toBeUndefined();
  });

  it('treats a search the provider cut short as truncated even with few refs', async () => {
    await submitted(acmeTarget);
    box.deliver(mail(GH, 'Thank you for applying to Acme', '', '2026-12-13T09:00:00.000Z'));
    const search = box.search.bind(box);
    // Outlook's local filter ran out of pages with mail left.
    box.search = async (query, ...rest) => searchRefs(await search(query, ...rest), true);
    expect(await syncMail(deps())).toMatchObject({ scanned: 1, truncated: true });
    expect((await store.cursor()).syncedThrough).toBeUndefined();
  });

  it('searches a long domain list in chunks instead of dropping the rest', async () => {
    await submitted(acmeTarget);
    const many = Array.from({ length: 150 }, (_, index) => `employer${index}.example`);
    box.deliver(mail('hr@employer140.example', 'Thank you for applying to Acme', '', '2026-12-13T09:00:00.000Z'));
    const report = await syncMail(deps({ settings: { ...settings, atsSenderDomains: many } }));
    expect(box.queries.map((query) => query.senderDomains?.length)).toEqual([100, 50]);
    expect(report.scanned).toBe(1);
  });

  it('lets a message that keeps failing to read stop holding the window back after its tries', async () => {
    await submitted(acmeTarget);
    const broken = mail(GH, 'Acme', '', '2026-12-13T09:00:00.000Z');
    box.deliver(broken);
    box.failing.add(broken.ref);
    for (let pass = 1; pass < MAX_READ_ATTEMPTS; pass += 1) {
      expect(await syncMail(deps({ now }))).toMatchObject({ failed: 1 });
      expect((await store.cursor()).syncedThrough).toBeUndefined();
    }
    expect((await store.cursor()).failures.get(`gmail:${broken.ref}`)).toBe(MAX_READ_ATTEMPTS - 1);
    expect(await syncMail(deps({ now }))).toMatchObject({ failed: 1 });
    expect((await store.cursor()).syncedThrough).toBe('2026-12-13T10:00:00.000Z');
    // Readable again: it is handled and its count forgotten.
    box.failing.clear();
    expect(await syncMail(deps())).toMatchObject({ scanned: 1, failed: 0 });
    expect((await store.cursor()).failures.size).toBe(0);
  });

  it('never applies a class read from part of a body: it waits in the inbox', async () => {
    const appId = await submitted(acmeTarget);
    box.deliver(mail(GH, 'Thank you for applying to Acme', 'We received a large number of applications and', '2026-12-13T09:00:00.000Z', { complete: false }));
    expect(await syncMail(deps())).toMatchObject({ applied: [], inboxed: 1 });
    expect(await status(appId)).toBe('submitted');
    expect((await store.inbox()).map(({ reason, class: kind }) => [reason, kind])).toEqual([['ambiguous-class', 'confirmed']]);
  });

  it('keeps going when a stored job URL is damaged', async () => {
    const appId = await submitted(acmeTarget);
    const list = tracker.list.bind(tracker);
    vi.spyOn(tracker, 'list').mockImplementation(async () => (await list()).map((entry) => ({ ...entry, jobUrl: 'not a url' })));
    box.deliver(mail(GH, 'Thank you for applying to Acme', '', '2026-12-13T08:00:00.000Z'));
    expect((await syncMail(deps())).applied).toEqual([{ appId, class: 'confirmed', status: 'confirmed', outcome: 'moved' }]);
  });

  it('ignores stage-less mail, mail from other domains and mail older than the window', async () => {
    await submitted(acmeTarget);
    const reply = mail('candidate@personal.example', 'Re: Acme interview', '', '2026-12-13T09:00:00.000Z');
    const old = mail(GH, 'Interview with Acme', '', '2020-01-01T00:00:00.000Z');
    box.deliver(mail(GH, 'Acme newsletter', 'Life at Acme', '2026-12-13T09:00:00.000Z'), reply, old);
    // A thread read returns the candidate's own reply and an old message with the one searched for.
    const read = box.read.bind(box);
    box.read = async (ref) => [...(await read(ref)), reply, old];
    expect(await syncMail(deps())).toEqual({ scanned: 1, applied: [], inboxed: 0, failed: 0, truncated: false, inboxFull: false });
    expect(await store.seen(['gmail:' + messageKey(reply), 'gmail:' + messageKey(old)])).toEqual(new Set(['gmail:' + messageKey(reply)]));
  });

  it('retries unreadable messages and tracker failures on the next pass', async () => {
    const appId = await submitted(acmeTarget);
    const first = mail(GH, 'Thank you for applying to Acme', '', '2026-12-13T09:00:00.000Z');
    box.deliver(first);
    box.failing.add(first.ref);
    expect(await syncMail(deps())).toMatchObject({ scanned: 0, failed: 1 });
    box.failing.clear();
    const applyMail = vi.spyOn(tracker, 'applyMail').mockRejectedValueOnce(new Error('locked'));
    expect(await syncMail(deps())).toMatchObject({ scanned: 1, failed: 1, applied: [] });
    expect(await syncMail(deps())).toMatchObject({ scanned: 1, failed: 0, applied: [{ appId, status: 'confirmed' }] });
    expect(applyMail).toHaveBeenCalledTimes(2);
  });

  it('stops at once when aborted during a read', async () => {
    await submitted(acmeTarget);
    const controller = new AbortController();
    box.deliver(mail(GH, 'Acme', '', '2026-12-13T09:00:00.000Z'));
    box.read = async () => {
      controller.abort();
      throw new Error('aborted');
    };
    await expect(syncMail(deps({ signal: controller.signal }))).rejects.toThrow('aborted');
  });

  it('uses a read scope and the requisition IDs of stored applications', async () => {
    const appId = await submitted({ ...acmeTarget, boardToken: 'zz' });
    const scope = fakeMailbox();
    scope.deliver(mail('acme@myworkday.com', 'Interview for 4012345', '', '2026-12-13T09:00:00.000Z', { ref: 'scoped' }));
    box.deliver(mail('acme@myworkday.com', 'x', '', '2026-12-13T09:00:00.000Z', { ref: 'scoped' }));
    box.createReadScope = () => scope;
    const report = await syncMail(deps({ jobIds: async () => new Map([[appId, '4012345']]) }));
    expect(report.applied).toEqual([{ appId, class: 'interview', status: 'interview', outcome: 'moved' }]);
    expect(box.reads).toEqual([]);
  });
});

describe('syncMail: out-of-order mail, paging and a full inbox', () => {
  it('never reads mail older than an application as being about it', async () => {
    const earlier = new ApplicationStore(home, { now: () => new Date('2026-12-01T07:00:00.000Z') });
    const first = await earlier.create({ target: acmeTarget, mode: 'dry-run', profileFingerprint: fingerprint, currentStep: 'start' });
    await tracker.upsert(await earlier.update(first.appId, { lastResult: { status: 'submitted', step: 'submit' }, finished: true }));
    const again = await submitted({ ...acmeTarget, jobId: '4099999', applyUrl: 'https://job-boards.greenhouse.io/acme/jobs/4099999' });
    box.deliver(mail(GH, 'Thank you for applying to Acme', 'We have received your application.', '2026-12-05T09:00:00.000Z'));
    await syncMail(deps());
    expect(await status(first.appId)).toBe('confirmed');
    expect(await status(again)).toBe('submitted');
    expect(await store.inbox()).toEqual([]);
  });

  it('pages back past a cut-short search that found nothing, from how far it looked', async () => {
    await submitted(acmeTarget);
    const oldest = Date.parse('2026-12-13T08:00:00.000Z');
    box.search = async () => searchRefs([], true, oldest);
    await syncMail(deps());
    expect((await store.cursor()).backlog?.before).toBe(new Date(oldest + 1).toISOString());
  });

  it('goes back to the start of the second when a page of mail from one instant would repeat', async () => {
    await submitted(acmeTarget);
    const same = '2026-12-13T08:00:00.500Z';
    box.deliver(...Array.from({ length: PASS_LIMIT + 50 }, () => mail(GH, 'Acme newsletter', '', same)));
    await syncMail(deps());
    expect((await store.cursor()).backlog?.before).toBe('2026-12-13T08:00:00.501Z');
    await syncMail(deps());
    expect((await store.cursor()).backlog?.before).toBe('2026-12-13T08:00:00.000Z');
    expect(await syncMail(deps())).toMatchObject({ truncated: false });
    expect((await store.cursor()).backlog).toBeUndefined();
  });

  it('starts over when the mailbox or the domains searched change', async () => {
    await submitted(acmeTarget);
    await syncMail(deps());
    await syncMail(deps());
    const since = box.queries.at(-1)!.since;
    await syncMail(deps({ settings: { ...settings, companyDomains: { acme: ['acme.example'] } } }));
    expect(box.queries.at(-1)!.since).toBeLessThan(since!);
  });

  it('holds the window and says so while the inbox is full', async () => {
    await submitted(acmeTarget);
    const filler = Array.from({ length: MAX_INBOX }, (_, n) => ({
      id: inboxId('gmail', `f${n}`), provider: 'gmail' as const, ref: `f${n}`, receivedAt: '2026-12-02T00:00:00.000Z', senderDomain: 'x.example', subject: 's',
      class: 'interview' as const, reason: 'unmatched' as const, candidates: [],
    }));
    await store.record([], filler);
    box.deliver(mail(GH, 'Interview invitation', '', '2026-12-13T09:00:00.000Z'));
    expect(await syncMail(deps())).toMatchObject({ inboxFull: true });
    expect((await store.cursor()).syncedThrough).toBeUndefined();
    const [stuck] = await store.inbox();
    await store.remove(stuck!.id);
    expect(await syncMail(deps())).toMatchObject({ inboxFull: false, inboxed: 1 });
  });
});

describe('resolveInboxItem', () => {
  async function inboxed(subject: string, body = '') {
    box.deliver(mail(GH, subject, body, '2026-12-13T09:00:00.000Z'));
    await syncMail(deps());
    return (await store.inbox())[0]!;
  }

  it('assigns a message to an application, with its proposed class or a chosen status', async () => {
    const appId = await submitted(acmeTarget);
    const item = await inboxed('Interview invitation');
    const { entry } = await resolveInboxItem({ tracker, store }, item.id, { kind: 'assign', appId });
    expect(entry).toMatchObject({ appId, status: 'interview' });
    expect(entry!.events.at(-1)).toMatchObject({ type: 'mail', source: 'cli', ref: item.ref, note: `interview by candidate (${item.rule})` });
    expect(await store.inbox()).toEqual([]);
    const next = await inboxed('Interview invitation round 2');
    await resolveInboxItem({ tracker, store }, next.id, { kind: 'assign', appId: appId.slice(0, 8), status: 'offer' });
    expect(await status(appId)).toBe('offer');
  });

  it('refuses a move the lifecycle forbids and keeps the item', async () => {
    const appId = await submitted(acmeTarget);
    const item = await inboxed('Interview invitation');
    await tracker.mark(appId, 'rejected');
    await expect(resolveInboxItem({ tracker, store }, item.id, { kind: 'assign', appId })).rejects.toThrow('Cannot move');
    expect(await store.inbox()).toHaveLength(1);
  });

  it('confirms a suggestion linked to one application, and refuses otherwise', async () => {
    const appId = await submitted(acmeTarget);
    const suggestion = await inboxed('Acme update', 'We are pleased to offer you the position.');
    const { entry } = await resolveInboxItem({ tracker, store }, suggestion.id, { kind: 'confirm' });
    expect(entry).toMatchObject({ appId, status: 'offer' });
    const loose = await inboxed('Interview invitation');
    await expect(resolveInboxItem({ tracker, store }, loose.id, { kind: 'confirm' })).rejects.toThrow('not linked to one application');
  });

  it('records who decided when the suggestion carries no rule', async () => {
    const appId = await submitted(acmeTarget);
    const bare = { id: inboxId('gmail', 'bare'), provider: 'gmail' as const, ref: 'bare', receivedAt: '2026-12-13T09:00:00.000Z', senderDomain: 'x.example', subject: 's', class: 'interview' as const, reason: 'ambiguous-match' as const, candidates: [appId] };
    await store.record([], [bare]);
    const { entry } = await resolveInboxItem({ tracker, store }, bare.id, { kind: 'confirm' });
    expect(entry!.events.at(-1)).toMatchObject({ note: 'interview by candidate' });
  });

  it('needs a status for stage-less messages and dismisses items', async () => {
    const appId = await submitted(acmeTarget);
    const item = await inboxed('Interview invitation');
    const other = { ...item, class: 'other' as const };
    vi.spyOn(store, 'get').mockResolvedValueOnce(other);
    await expect(resolveInboxItem({ tracker, store }, item.id, { kind: 'assign', appId })).rejects.toThrow('Say which status');
    expect(await resolveInboxItem({ tracker, store }, item.id, { kind: 'dismiss' })).toEqual({ item });
    expect(await store.inbox()).toEqual([]);
    expect(await status(appId)).toBe('submitted');
  });
});
