import { loadConfig, saveOwnedBoard } from '../../config/index.ts';
import { ensureHome, resolveHomeRoot } from '../../home/layout.ts';
import { parseAtsUrl } from '../../resolve/ats-url.ts';
import { createLineAsker } from '../prompt.ts';
import type { CommandHandler, CommandOutcome } from './types.ts';

export interface OwnedCommandDeps {
  home?: () => Promise<string>;
  now?: () => Date;
}

export const OWNED_USAGE = 'owned requires `bind <your test job URL>` or `status`';

/** `apply owned bind <url>` or `apply owned status`. */
export const validOwnedArgs = (args: string[]): boolean =>
  (args[0] === 'bind' && args.length === 2) || (args[0] === 'status' && args.length === 1);

const done = (message: string): CommandOutcome => ({ kind: 'review', step: 'owned', message });
const refused = (message: string): CommandOutcome => ({ kind: 'blocked', step: 'owned', message });

/**
 * R33: binds the test-owned profile to the candidate's own Greenhouse or Ashby board. The candidate gives the URL of
 * one test job and confirms what it resolves to; nothing else can create or change the binding. Messages carry the
 * board and job ID only: no email, path or profile value.
 */
export function createOwnedCommand({ home = async () => (await ensureHome(resolveHomeRoot())).root, now = () => new Date() }: OwnedCommandDeps = {}): CommandHandler {
  return async (context) => {
    const root = await home();
    if (context.args[0] === 'status') {
      const { ownedBoard } = await loadConfig(root);
      return done(ownedBoard
        ? `Test-owned board: ${ownedBoard.ats} ${ownedBoard.board} (bound ${ownedBoard.confirmedAt}).`
        : 'No test-owned board is bound. Run `apply owned bind <your test job URL>`.');
    }
    const url = context.args[1]!;
    const target = parseAtsUrl(url);
    if (target?.ats !== 'greenhouse' && target?.ats !== 'ashby') return refused('Give the URL of a job on your own Greenhouse or Ashby board.');
    if (!context.io.isTTY) return refused('Binding needs you to confirm it: run this on a terminal.');
    const { ats, jobId } = target;
    const boardToken = target.boardToken!;
    context.io.output.write(`This will let the test-owned profile act on ${ats} board "${boardToken}" (job ${jobId}) and nowhere else.\nOnly bind a board you own: applications there must reach nobody but you.\n`);
    const asker = createLineAsker(context.io);
    try {
      const answer = await asker.ask('Type yes to bind this board: ');
      if (answer?.trim() !== 'yes') return refused('Not bound: the board was not confirmed.');
    } finally {
      asker.close();
    }
    const parsed = new URL(url);
    await saveOwnedBoard(root, {
      ats, board: boardToken.toLowerCase(), jobUrl: `${parsed.origin}${parsed.pathname}`, confirmedAt: now().toISOString(),
    });
    return done(`Bound the test-owned profile to ${ats} board ${boardToken.toLowerCase()}.`);
  };
}

export const ownedCommand = createOwnedCommand();
