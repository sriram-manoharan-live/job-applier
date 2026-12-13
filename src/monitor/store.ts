import { createHash } from 'node:crypto';
import { rename } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { writeFileAtomic } from '../home/atomic.ts';
import type { HomePaths } from '../home/layout.ts';
import { readPrivateFile, withFileLock } from '../state/files.ts';
import { appIdSchema, parseJson, timestamp, validate } from '../state/schema.ts';
import { MAIL_CLASSES } from './classify.ts';

/** Message refs remembered as handled; older ones fall out (the tracker also refuses a ref it already has). */
export const MAX_SEEN = 5000;
export const MAX_INBOX = 500;
export const SUBJECT_KEPT = 200;
/** Reads of one ref that may fail before it stops holding the search window back. */
export const MAX_READ_ATTEMPTS = 3;
const MAX_FAILURES = 200;
const MIN_ID = 6;

export const INBOX_REASONS = ['unmatched', 'unverified-sender', 'ambiguous-match', 'ambiguous-class'] as const;

/**
 * A message waiting for the candidate: which application it is about, or whether its class is right. What it
 * says is never kept: only its ref, date, sender domain and a clipped subject without links, so the candidate can
 * recognise it in their mailbox.
 */
export const inboxItemSchema = z.strictObject({
  id: z.string().regex(/^[a-f0-9]{16}$/),
  provider: z.enum(['gmail', 'outlook']),
  ref: z.string().min(1).max(500),
  receivedAt: timestamp,
  senderDomain: z.string().max(253),
  subject: z.string().max(SUBJECT_KEPT),
  class: z.enum(MAIL_CLASSES),
  rule: z.string().min(1).max(100).optional(),
  reason: z.enum(INBOX_REASONS),
  candidates: z.array(appIdSchema).max(5),
});

const monitorFileSchema = z.strictObject({
  schemaVersion: z.literal(1),
  seen: z.array(z.string().min(1).max(520)).max(MAX_SEEN),
  inbox: z.array(inboxItemSchema).max(MAX_INBOX),
  lastSyncAt: timestamp.optional(),
  /** The mailbox and domains the cursor below belongs to: a different search starts from the window's beginning. */
  scope: z.string().max(100).optional(),
  /** When the last complete pass started: later passes only search from shortly before it. */
  syncedThrough: timestamp.optional(),
  /**
   * A window with more mail than one pass reads, being paged back through: the next pass searches mail before
   * `before`. `startedAt` is when the first of those passes began; once the backlog is done, it becomes `syncedThrough`.
   */
  backlog: z.strictObject({ before: timestamp, startedAt: timestamp }).optional(),
  /** Refs whose reads failed, with how many times. */
  failures: z.array(z.strictObject({ ref: z.string().min(1).max(520), count: z.number().int().min(1) })).max(MAX_FAILURES).optional(),
});

export type InboxItem = z.infer<typeof inboxItemSchema>;
export type Backlog = { before: string; startedAt: string };

/** How a pass moves the search window on. */
export interface PassCursor {
  /** Set when the pass saw everything in the window. */
  syncedThrough?: string;
  /** The mailbox and domains searched: the cursor only holds for the same search. */
  scope?: string;
  /** The backlog still to page through; `null` clears it. */
  backlog?: Backlog | null;
  /** Keys (`seenKey` of the ref) whose read failed in this pass. */
  failed?: readonly string[];
  /** Keys read in this pass: their failure counts are forgotten. */
  read?: readonly string[];
}
type MonitorFile = z.infer<typeof monitorFileSchema>;

/** The inbox ID of a message: stable across passes, so a message is never listed twice. */
export const inboxId = (provider: string, ref: string): string =>
  createHash('sha256').update(`${provider}:${ref}`).digest('hex').slice(0, 16);

export const seenKey = (provider: string, ref: string): string => `${provider}:${ref}`;

const empty = (): MonitorFile => ({ schemaVersion: 1, seen: [], inbox: [] });

/**
 * `mail-monitor.json` in the home directory (0600, atomic, one writer at a time): which messages were handled,
 * and the inbox of messages the candidate decides about. Losing it costs a re-read, never a double update: the
 * tracker keeps every applied message's ref.
 */
export class MonitorStore {
  private readonly file: string;
  private readonly now: () => Date;

  constructor(home: HomePaths, options: { now?: () => Date } = {}) {
    this.file = path.join(home.root, 'mail-monitor.json');
    this.now = options.now ?? (() => new Date());
  }

  /** The keys (`seenKey`) already handled, of the ones asked about. */
  async seen(keys: readonly string[]): Promise<Set<string>> {
    const { seen } = await this.read();
    const known = new Set(seen);
    return new Set(keys.filter((key) => known.has(key)));
  }

  /** Newest first. */
  async inbox(): Promise<InboxItem[]> {
    const { inbox } = await this.read();
    return [...inbox].sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
  }

  async lastSyncAt(): Promise<string | undefined> {
    return (await this.read()).lastSyncAt;
  }

  /** Where the next pass searches from, any backlog being paged through, and how often each ref's read failed. */
  async cursor(scope?: string): Promise<{ syncedThrough?: string; backlog?: Backlog; failures: ReadonlyMap<string, number> }> {
    const { syncedThrough, backlog, failures = [], scope: stored } = await this.read();
    if (scope !== undefined && stored !== scope) return { failures: new Map(failures.map((entry) => [entry.ref, entry.count])) };
    return {
      ...(syncedThrough === undefined ? {} : { syncedThrough }),
      ...(backlog === undefined ? {} : { backlog }),
      failures: new Map(failures.map((entry) => [entry.ref, entry.count])),
    };
  }

  /** One pass's result: handled keys, new inbox items, when the pass ran, and how the window moves on. */
  async record(seen: readonly string[], items: readonly InboxItem[], cursor: PassCursor = {}): Promise<{ full: boolean }> {
    let full = false;
    await this.update((file) => {
      const listed = new Set(file.inbox.map((item) => item.id));
      // A full inbox takes no more: what does not fit is not marked handled, and the window stays where it is until
      // the candidate has cleared some room, so nothing is lost.
      const room = MAX_INBOX - file.inbox.length;
      const fresh = items.filter((item) => !listed.has(item.id));
      const refused = fresh.slice(Math.max(room, 0));
      full = refused.length > 0;
      file.inbox.push(...fresh.slice(0, Math.max(room, 0)));
      const left = new Set(refused.map((item) => seenKey(item.provider, item.ref)));
      const known = new Set(file.seen);
      file.seen.push(...seen.filter((key) => !known.has(key) && !left.has(key)));
      file.seen = file.seen.slice(-MAX_SEEN);
      file.lastSyncAt = this.now().toISOString();
      if (cursor.scope !== undefined) file.scope = cursor.scope;
      if (!full && cursor.syncedThrough !== undefined) file.syncedThrough = cursor.syncedThrough;
      if (full) { /* the window stays */ } else if (cursor.backlog === null) delete file.backlog;
      else if (cursor.backlog !== undefined) file.backlog = cursor.backlog;
      const failures = new Map((file.failures ?? []).map((entry) => [entry.ref, entry.count]));
      for (const key of cursor.read ?? []) failures.delete(key);
      for (const key of cursor.failed ?? []) failures.set(key, (failures.get(key) ?? 0) + 1);
      if (failures.size > 0) file.failures = [...failures].map(([ref, count]) => ({ ref, count })).slice(-MAX_FAILURES);
      else delete file.failures;
    });
    return { full };
  }

  /** An inbox item by its ID or an unambiguous start of it. */
  async get(id: string): Promise<InboxItem> {
    return findItem((await this.read()).inbox, id);
  }

  async remove(id: string): Promise<void> {
    await this.update((file) => {
      file.inbox = file.inbox.filter((item) => item.id !== id);
    });
  }

  private async update(change: (file: MonitorFile) => void): Promise<void> {
    await withFileLock(this.file, async () => {
      const file = await this.read();
      change(file);
      await writeFileAtomic(this.file, `${JSON.stringify(validate(monitorFileSchema, file, 'mail monitor state'))}\n`);
    });
  }

  /** Missing → empty; damaged → moved aside (kept for inspection) and empty. */
  private async read(): Promise<MonitorFile> {
    const raw = await readPrivateFile(this.file);
    if (raw === undefined) return empty();
    try {
      return validate(monitorFileSchema, parseJson(raw), 'mail monitor state');
    } catch {
      await rename(this.file, `${this.file}.corrupt-${this.now().getTime()}`);
      return empty();
    }
  }
}

function findItem(inbox: readonly InboxItem[], id: string): InboxItem {
  const wanted = id.toLowerCase();
  if (wanted.length < MIN_ID) throw new Error(`Give at least ${MIN_ID} characters of the inbox ID`);
  const matches = inbox.filter((item) => item.id.startsWith(wanted));
  if (matches.length > 1) throw new Error('That ID matches more than one inbox item; use more of it');
  if (!matches[0]) throw new Error('No inbox item has that ID');
  return matches[0];
}
