import { constants } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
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

export async function appendAudit(home: HomePaths, entry: AuditEntry): Promise<void> {
  const data = Buffer.from(JSON.stringify(validate(auditSchema, entry, 'audit entry')) + '\n');
  const file = await openPrivateFile(
    path.join(home.root, 'audit.log'),
    constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT,
  );
  try {
    // Write the entire line in one append so concurrent records cannot interleave.
    if ((await file.write(data)).bytesWritten !== data.byteLength) {
      throw new Error('Incomplete audit log append');
    }
    await file.sync();
  } finally {
    await file.close();
  }
}
