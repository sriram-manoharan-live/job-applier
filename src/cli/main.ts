import { parseArgs } from 'node:util';
import { formatVersion } from '../version.ts';

const USAGE = 'usage: apply [--version]\n';

export async function main(
  argv: string[],
  out: { write(s: string): unknown } = process.stdout,
  err: { write(s: string): unknown } = process.stderr,
): Promise<number> {
  let values;
  try {
    ({ values } = parseArgs({ args: argv, options: { version: { type: 'boolean' } } }));
  } catch (e) {
    err.write(`${(e as Error).message}\n${USAGE}`);
    return 1;
  }
  if (values.version) {
    out.write(`${formatVersion()}\n`);
    return 0;
  }
  err.write(USAGE);
  return 1;
}
