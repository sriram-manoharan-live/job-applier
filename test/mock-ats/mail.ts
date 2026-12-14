/**
 * The mock ATS's verification mail (R32): the candidate's own Gmail sends the code to itself, through
 * `orca gmail draft` and `orca gmail send`. Offline tests point `orca` at a fake executable.
 * The code is never logged and never part of an error message.
 */
import { execFile } from 'node:child_process';
import { MOCK_CODE_SUBJECT } from '../../src/browser/mock-ats.ts';

export const codeBody = (code: string) => `Your job-applier mock verification code is: ${code}`;

function run(orca: string, args: string[]): Promise<unknown> {
  return new Promise((resolve, reject) => {
    execFile(orca, args, { timeout: 30_000, maxBuffer: 1 << 20 }, (error, stdout) => {
      // The arguments carry the code: only which subcommand failed is said.
      if (error) return reject(new Error(`orca gmail ${args[1]} failed`));
      try {
        resolve(JSON.parse(stdout) as unknown);
      } catch {
        reject(new Error(`orca gmail ${args[1]} answered with something other than JSON`));
      }
    });
  });
}

/** The first `gmail:draft:…` reference anywhere in Orca's answer. */
export function draftRef(value: unknown): string | undefined {
  if (typeof value === 'string') return /^gmail:draft:\S+$/.test(value) ? value : undefined;
  if (value === null || typeof value !== 'object') return undefined;
  for (const item of Object.values(value)) {
    const found = draftRef(item);
    if (found) return found;
  }
  return undefined;
}

export async function sendCode(orca: string, mailbox: string, code: string): Promise<void> {
  const draft = draftRef(await run(orca, [
    'gmail', 'draft', '--to', mailbox, '--subject', MOCK_CODE_SUBJECT, '--body', codeBody(code), '--account', mailbox, '--json',
  ]));
  if (!draft) throw new Error('orca gmail draft returned no draft reference');
  await run(orca, ['gmail', 'send', draft, '--account', mailbox, '--json']);
}
