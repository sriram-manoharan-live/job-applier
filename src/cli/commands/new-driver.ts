import { repoRoot, scaffoldDriver } from '../../scaffold/new-driver.ts';
import type { CommandOutcome } from './types.ts';

/** `apply new-driver <name>` (R48): scaffolds a driver. It needs no profile and opens no browser. */
export async function newDriverCommand(args: string[], root: string = repoRoot): Promise<CommandOutcome> {
  try {
    const { files, next } = await scaffoldDriver(args[0]!, root);
    return {
      kind: 'review', step: 'new-driver',
      message: ['Created:', ...files.map((file) => `  ${file}`), 'Next:', ...next.map((line) => `  - ${line}`)].join('\n'),
    };
  } catch (error) {
    return { kind: 'error', step: 'new-driver', message: (error as Error).message };
  }
}
