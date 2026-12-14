import { acceptAll, listAiAnswers } from '../../ai/review.ts';
import { reviewOnTerminal } from '../../ai/terminal.ts';
import { ensureHome, resolveHomeRoot, type HomePaths } from '../../home/layout.ts';
import { createLineAsker } from '../prompt.ts';
import type { CommandHandler, CommandOutcome } from './types.ts';

export interface AnswersCommandDeps {
  home?: () => Promise<HomePaths>;
  now?: () => Date;
}

/**
 * `apply answers review [--role <role>] [--accept all]` (R56): the AI answers saved to this role that the candidate has
 * not reviewed, one by one on a terminal (accept / edit / reject), or all accepted at once.
 */
export function createAnswersCommand(deps: AnswersCommandDeps = {}): CommandHandler {
  return async (context): Promise<CommandOutcome> => {
    const home = await (deps.home ?? (() => ensureHome(resolveHomeRoot())))();
    const source = context.profileSource;
    const now = deps.now ?? (() => new Date());
    if (context.options['accept'] === 'all') {
      const count = await acceptAll(home, source, now);
      return { kind: 'review', step: 'answers', message: `Accepted ${count} AI answer(s).` };
    }
    if (context.options['accept'] !== undefined) return { kind: 'error', step: 'answers', message: '--accept takes `all` here' };
    const items = await listAiAnswers(home, source, { unreviewedOnly: true });
    if (!items.length) return { kind: 'review', step: 'answers', message: 'No AI answers are waiting for review.' };
    if (!context.io.isTTY) {
      return { kind: 'needs-input', step: 'answers', message: `${items.length} AI answer(s) wait for review: run this on a terminal, pass --accept all, or use \`apply portal\`.` };
    }
    const asker = createLineAsker(context.io);
    try {
      const tally = await reviewOnTerminal(items, { home, source, io: context.io, asker, now });
      return {
        kind: 'review', step: 'answers',
        message: `Accepted ${tally.accepted}, edited ${tally.edited}, rejected ${tally.rejected}; ${tally.skipped} still wait for review.`,
      };
    } finally {
      asker.close();
    }
  };
}

export const answersCommand = createAnswersCommand();
