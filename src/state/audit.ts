import { constants } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { tryLock } from 'fs-native-extensions';
import { z } from 'zod';
import { syncDir } from '../home/atomic.ts';
import type { HomePaths } from '../home/layout.ts';
import { openPrivateFile } from './files.ts';
import { appIdSchema, applicationId, atsName, jobId, timestamp, validate } from './schema.ts';

const auditSchema = z.object({
  appId: appIdSchema,
  ats: atsName,
  jobId,
  timestamp,
  outcome: z.enum(['submitted', 'blocked', 'error']),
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
  const guard = await openPrivateFile(`${logPath}.guard`, constants.O_CREAT | constants.O_RDWR);
  try {
    // Poll: a blocking lock wait would occupy the threadpool the holder needs for its I/O.
    while (!tryLock(guard.fd)) await setTimeout(10);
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
  } finally {
    await guard.close();
  }
}
