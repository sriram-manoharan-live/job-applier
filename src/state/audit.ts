import { constants } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { syncDir } from '../home/atomic.ts';
import type { HomePaths } from '../home/layout.ts';
import { openPrivateFile, readPrivateFile, withFileLock } from './files.ts';
import { appIdSchema, applicationId, atsName, jobId, parseJson, timestamp, validate } from './schema.ts';

const auditSchema = z.object({
  appId: appIdSchema,
  ats: atsName,
  jobId,
  timestamp,
  /** `declined`: the review window closed with nothing sent (R34). */
  outcome: z.enum(['submitted', 'blocked', 'error', 'declined']),
  /** Who clicked Submit: this tool after the confirmation, or the candidate in the open window. Older entries have none. */
  by: z.enum(['tool', 'candidate']).optional(),
}).refine(entry => entry.appId === applicationId(entry));

export type AuditEntry = z.infer<typeof auditSchema>;

/** Size of the log up to its last complete record; a crash can leave a partial one behind. */
async function completeLength(file: FileHandle): Promise<number> {
  const { size } = await file.stat();
  if (size === 0) return 0;
  const last = Buffer.alloc(1);
  await file.read(last, 0, 1, size - 1);
  if (last.toString() === '\n') return size;
  return (await file.readFile()).lastIndexOf('\n') + 1;
}

export async function appendAudit(home: HomePaths, entry: AuditEntry): Promise<void> {
  const data = Buffer.from(JSON.stringify(validate(auditSchema, entry, 'audit entry')) + '\n');
  const logPath = path.join(home.root, 'audit.log');
  await withFileLock(logPath, async () => {
    const file = await openPrivateFile(logPath, constants.O_RDWR | constants.O_APPEND | constants.O_CREAT);
    try {
      const end = await completeLength(file);
      await file.truncate(end);
      if ((await file.write(data)).bytesWritten !== data.byteLength) {
        await file.truncate(end);
        throw new Error('Incomplete audit log append');
      }
      await file.sync();
      // A new log also needs its directory entry on disk; best-effort, as for atomic writes.
      if (end === 0) await syncDir(home.root).catch(() => undefined);
    } finally {
      await file.close();
    }
  });
}

/** Every valid entry in the log, oldest first. A line that does not parse or validate is skipped. */
export async function readAudit(home: HomePaths): Promise<AuditEntry[]> {
  const entries: AuditEntry[] = [];
  for (const line of (await readPrivateFile(path.join(home.root, 'audit.log')) ?? '').split('\n')) {
    try {
      entries.push(validate(auditSchema, parseJson(line), 'audit entry'));
    } catch {
      // A crash can leave a partial record behind; the rest of the log is still good.
    }
  }
  return entries;
}
