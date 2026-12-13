import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ensureHome, type HomePaths } from '../../../src/home/layout.ts';
import { inboxId, MAX_INBOX, MAX_SEEN, MonitorStore, seenKey, type InboxItem } from '../../../src/monitor/store.ts';

let home: HomePaths;
let store: MonitorStore;
const now = () => new Date('2026-12-13T10:00:00.000Z');
const file = () => path.join(home.root, 'mail-monitor.json');

const item = (ref: string, receivedAt = '2026-12-01T00:00:00.000Z'): InboxItem => ({
  id: inboxId('gmail', ref), provider: 'gmail', ref, receivedAt, senderDomain: 'greenhouse-mail.io', subject: 'Interview',
  class: 'interview', rule: 'interview.subject', reason: 'unmatched', candidates: [],
});

beforeEach(async () => {
  home = await ensureHome(path.join(await mkdtemp(path.join(tmpdir(), 'ja-monitor-')), '.job-applier'));
  store = new MonitorStore(home, { now });
});
afterEach(async () => { await rm(path.dirname(home.root), { recursive: true, force: true }); });

describe('MonitorStore', () => {
  it('starts empty and keeps handled refs, inbox items and the last pass time in a private file', async () => {
    expect(await store.inbox()).toEqual([]);
    expect(await store.lastSyncAt()).toBeUndefined();
    await store.record([seenKey('gmail', 'a')], [item('a')]);
    await store.record([seenKey('gmail', 'a'), seenKey('gmail', 'b')], [item('a'), item('b', '2026-12-02T00:00:00.000Z')]);
    expect(await store.seen(['gmail:a', 'gmail:b', 'gmail:c'])).toEqual(new Set(['gmail:a', 'gmail:b']));
    expect((await store.inbox()).map((entry) => entry.ref)).toEqual(['b', 'a']);
    expect(await store.lastSyncAt()).toBe('2026-12-13T10:00:00.000Z');
    expect((await stat(file())).mode & 0o777).toBe(0o600);
  });

  it('keeps the window cursor, a backlog being paged through and read failure counts', async () => {
    expect(await store.cursor()).toEqual({ failures: new Map() });
    const backlog = { before: '2026-12-12T00:00:00.000Z', startedAt: '2026-12-13T09:00:00.000Z' };
    await store.record([], [], { backlog, failed: ['gmail:a', 'gmail:b'] });
    await store.record([], [], { failed: ['gmail:a'], read: ['gmail:b'] });
    expect(await store.cursor()).toEqual({ backlog, failures: new Map([['gmail:a', 2]]) });
    // Recording without a cursor change keeps it.
    await store.record([], []);
    expect((await store.cursor()).backlog).toEqual(backlog);
    await store.record([], [], { syncedThrough: backlog.startedAt, backlog: null, read: ['gmail:a'] });
    expect(await store.cursor()).toEqual({ syncedThrough: backlog.startedAt, failures: new Map() });
    expect(JSON.parse(await readFile(file(), 'utf8'))).not.toHaveProperty('failures');
  });

  it('bounds what it remembers', async () => {
    await store.record(Array.from({ length: MAX_SEEN + 10 }, (_, n) => `gmail:${n}`), []);
    const seen = await store.seen(['gmail:0', `gmail:${MAX_SEEN + 9}`]);
    expect(seen).toEqual(new Set([`gmail:${MAX_SEEN + 9}`]));
  });

  it('keeps every inbox item and holds the window while the inbox is full', async () => {
    const items = Array.from({ length: MAX_INBOX + 1 }, (_, n) => item(`r${n}`, new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString()));
    const keys = items.map((entry) => seenKey('gmail', entry.ref));
    expect(await store.record(keys, items, { syncedThrough: '2026-12-13T10:00:00.000Z', backlog: { before: '2026-12-01T00:00:00.000Z', startedAt: '2026-12-13T10:00:00.000Z' }, scope: 's1' })).toEqual({ full: true });
    expect(await store.inbox()).toHaveLength(MAX_INBOX);
    // The one that did not fit is not marked handled, and the window did not move.
    expect(await store.seen(keys)).toEqual(new Set(keys.slice(0, MAX_INBOX)));
    expect(await store.cursor('s1')).toMatchObject({});
    expect((await store.cursor('s1')).syncedThrough).toBeUndefined();
    expect((await store.cursor('s1')).backlog).toBeUndefined();
    // A cleared place lets it in.
    await store.remove(items[0]!.id);
    expect(await store.record(keys, [items[MAX_INBOX]!])).toEqual({ full: false });
    expect((await store.inbox()).some((entry) => entry.ref === `r${MAX_INBOX}`)).toBe(true);
  });

  it('gives a cursor only to the search it was made for', async () => {
    const cursor = { syncedThrough: '2026-12-13T10:00:00.000Z', backlog: { before: '2026-12-01T00:00:00.000Z', startedAt: '2026-12-13T09:00:00.000Z' }, scope: 'a', failed: ['gmail:x'] };
    await store.record([], [], cursor);
    expect(await store.cursor('a')).toMatchObject({ syncedThrough: cursor.syncedThrough, backlog: cursor.backlog });
    const other = await store.cursor('b');
    expect(other.syncedThrough).toBeUndefined();
    expect(other.backlog).toBeUndefined();
    expect(other.failures.get('gmail:x')).toBe(1);
  });

  it('finds items by an unambiguous ID prefix and removes them', async () => {
    await store.record([], [item('a')]);
    const { id } = item('a');
    expect((await store.get(id.slice(0, 6).toUpperCase())).ref).toBe('a');
    await expect(store.get('abc')).rejects.toThrow('Give at least 6 characters of the inbox ID');
    await expect(store.get('ffffffffffffffff')).rejects.toThrow('No inbox item has that ID');
    await store.remove(id);
    expect(await store.inbox()).toEqual([]);
  });

  it('refuses an ID prefix shared by two items', async () => {
    const twins = [item('x'), { ...item('y'), id: `${item('x').id.slice(0, 8)}00000000` }];
    await store.record([], twins);
    await expect(store.get(item('x').id.slice(0, 8))).rejects.toThrow('matches more than one');
  });

  it('moves a damaged file aside and starts over', async () => {
    await writeFile(file(), '{"schemaVersion":1,"seen":[],"inbox":[{"body":"x"}]}', { mode: 0o600 });
    expect(await store.inbox()).toEqual([]);
    expect((await readdir(home.root)).some((name) => name.startsWith('mail-monitor.json.corrupt-'))).toBe(true);
    await writeFile(file(), 'not json', { mode: 0o600 });
    await store.record(['gmail:z'], []);
    expect(JSON.parse(await readFile(file(), 'utf8'))).toEqual({ schemaVersion: 1, seen: ['gmail:z'], inbox: [], lastSyncAt: '2026-12-13T10:00:00.000Z' });
  });
});
