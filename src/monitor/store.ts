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
  /** When the last complete pass started: later passes only search from shortly before it. */
  syncedThrough: timestamp.optional(),
});

export type InboxItem = z.infer<typeof inboxItemSchema>;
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

  async syncedThrough(): Promise<string | undefined> {
    return (await this.read()).syncedThrough;
  }

  /** One pass's result: handled keys, new inbox items, when the pass ran, and (when it was complete) when it began. */
  async record(seen: readonly string[], items: readonly InboxItem[], syncedThrough?: string): Promise<void> {
    await this.update((file) => {
      const known = new Set(file.seen);
      file.seen.push(...seen.filter((key) => !known.has(key)));
      file.seen = file.seen.slice(-MAX_SEEN);
      const listed = new Set(file.inbox.map((item) => item.id));
      file.inbox.push(...items.filter((item) => !listed.has(item.id)));
      file.inbox = file.inbox.sort((a, b) => a.receivedAt.localeCompare(b.receivedAt)).slice(-MAX_INBOX);
      file.lastSyncAt = this.now().toISOString();
      if (syncedThrough !== undefined) file.syncedThrough = syncedThrough;
    });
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
