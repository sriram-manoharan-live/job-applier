import { createInterface } from 'node:readline';
import { AnswerError, checkAnswer, takesMany, type Answer } from '../engine/answers.ts';
import type { PendingQuestion } from '../types.ts';
import type { CommandIo } from './commands/types.ts';

const ATTEMPTS = 3;

/** Page text must not be able to move the cursor or recolour the terminal. */
export const plain = (text: string) => text.replace(/\p{Cc}/gu, ' ');

export function describe(question: PendingQuestion): string {
  const optional = question.required ? '' : ' (optional, Enter to skip)';
  const { options, type } = question;
  if (options?.length) {
    const list = options.map((value, index) => `  ${index + 1}. ${plain(value)}\n`).join('');
    return `${plain(question.label)}${optional}\n${list}${takesMany(question) ? 'Numbers, separated by commas' : 'Number'}: `;
  }
  const hint = { checkbox: ' [yes/no]', date: ' [YYYY-MM-DD]', file: ' [absolute file path]' } as Record<string, string>;
  return `${plain(question.label)}${optional}${hint[type] ?? ''}: `;
}

/** Turns option numbers into their text; anything else is judged as typed. */
export function chosen(question: PendingQuestion, line: string): unknown {
  const { options } = question;
  // A number is always the position shown in the list, even when an option's text is a number;
  // one out of range matches no option.
  const pick = (entry: string) => options?.length && /^\d+$/.test(entry) ? options[Number(entry) - 1] : entry;
  // An option may itself contain a comma, so the whole line is tried as one option first.
  if (!takesMany(question) || options?.includes(line.trim())) return options?.length ? pick(line.trim()) : line;
  return line.split(',').map((entry) => entry.trim()).filter(Boolean).map(pick);
}

export type LineAsker = ReturnType<typeof createLineAsker>;

/**
 * Asks one line at a time on the terminal; `undefined` once the input has ended or `close` was called. One asker per
 * conversation: lines that arrive early (pasted input) wait in it, and a second reader on the same input would lose them.
 */
export function createLineAsker(io: CommandIo) {
  const reader = createInterface({ input: io.input, terminal: false });
  const lines = reader[Symbol.asyncIterator]();
  return {
    async ask(prompt: string): Promise<string | undefined> {
      io.output.write(prompt);
      const next = await lines.next();
      return next.done ? undefined : next.value;
    },
    close: () => reader.close(),
  };
}

/** Asks each question on the terminal until its answer is valid; on the given asker, or one of its own. */
export async function promptAnswers(questions: PendingQuestion[], io: CommandIo, shared?: LineAsker): Promise<Answer[]> {
  // The asker keeps lines that arrive before they are asked for, as pasted input does.
  const asker = shared ?? createLineAsker(io);
  try {
    const answers: Answer[] = [];
    for (const question of questions) {
      for (let attempt = 1; ; attempt++) {
        const line = await asker.ask(describe(question));
        if (line === undefined) throw new AnswerError('Input ended before every question was answered');
        try {
          const value = await checkAnswer(question, chosen(question, line));
          if (value !== undefined) answers.push({ key: question.key, value });
          break;
        } catch (error) {
          if (!(error instanceof AnswerError) || attempt === ATTEMPTS) throw error;
          io.output.write(`${error.message}\n`);
        }
      }
    }
    return answers;
  } finally {
    if (!shared) asker.close();
  }
}
