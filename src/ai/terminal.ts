import type { CommandIo } from '../cli/commands/types.ts';
import { chosen, describe, plain, type LineAsker } from '../cli/prompt.ts';
import type { AnswerValue } from '../engine/answers.ts';
import type { HomePaths } from '../home/layout.ts';
import type { ProfileSource } from '../profile/source.ts';
import { decideAiAnswer, ReviewError, type AiAnswerItem } from './review.ts';

const SOURCE_NAMES = { profile: 'your profile', answers: 'your saved answers', resume: 'your resume', linkedin: 'your LinkedIn export' } as const;
const ATTEMPTS = 3;

export const shownValue = (value: AnswerValue): string =>
  plain(Array.isArray(value) ? value.join(', ') : typeof value === 'boolean' ? (value ? 'yes' : 'no') : value);

export interface ReviewTally { accepted: number; edited: number; rejected: number; skipped: number }

/**
 * Walks AI answers on the terminal (R56): shows each with the quotes that back it and asks accept / edit / reject /
 * skip. `allowReject` is off in a review window, where the form already holds the answer. Every decision is saved as
 * it is made; quitting keeps what was decided.
 */
export async function reviewOnTerminal(items: readonly AiAnswerItem[], options: {
  home: HomePaths; source: ProfileSource; io: CommandIo; asker: LineAsker; allowReject?: boolean; now?: () => Date;
}): Promise<ReviewTally> {
  const { home, source, io, asker, allowReject = true, now } = options;
  const tally: ReviewTally = { accepted: 0, edited: 0, rejected: 0, skipped: 0 };
  for (const [index, item] of items.entries()) {
    const decide = (action: 'accept' | 'edit' | 'reject', value?: unknown) =>
      decideAiAnswer({ home, source, scope: item.scope, key: item.key, action, value, ...(now && { now }) });
    io.output.write(`\n${index + 1}. ${plain(item.question.label)}${item.company ? ` (for ${plain(item.company)})` : ''}\n`);
    io.output.write(`   AI answer: ${shownValue(item.value)}\n`);
    for (const { kind, quote } of item.sources) io.output.write(`     from ${SOURCE_NAMES[kind]}: "${plain(quote)}"\n`);
    const choice = (await asker.ask(`   [a]ccept / [e]dit${allowReject ? ' / [r]eject' : ''} / [s]kip / [q]uit: `))?.trim().toLowerCase();
    if (choice === undefined || choice === 'q') {
      tally.skipped += items.length - index;
      return tally;
    }
    if (choice === 'a') {
      await decide('accept');
      tally.accepted += 1;
    } else if (choice === 'r' && allowReject) {
      await decide('reject');
      tally.rejected += 1;
    } else if (choice === 'e' && await typeEdit(item, decide, asker, io)) {
      tally.edited += 1;
    } else {
      tally.skipped += 1;
    }
  }
  return tally;
}

async function typeEdit(item: AiAnswerItem, decide: (action: 'edit', value: unknown) => Promise<void>, asker: LineAsker, io: CommandIo): Promise<boolean> {
  const question = { key: item.key, ...item.question, required: true };
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const line = await asker.ask(describe(question));
    if (line === undefined) return false;
    try {
      await decide('edit', chosen(question, line));
      return true;
    } catch (error) {
      if (!(error instanceof ReviewError)) throw error;
      io.output.write(`${error.message}\n`);
    }
  }
  return false;
}
