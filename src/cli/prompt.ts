import { createInterface } from 'node:readline';
import { AnswerError, checkAnswer, type Answer } from '../engine/answers.ts';
import type { PendingQuestion } from '../types.ts';
import type { CommandIo } from './commands/types.ts';

const ATTEMPTS = 3;

function describe(question: PendingQuestion): string {
  const optional = question.required ? '' : ' (optional, Enter to skip)';
  const { options, type } = question;
  if (options?.length) {
    const several = type === 'multiselect' || type === 'checkbox';
    const list = options.map((value, index) => `  ${index + 1}. ${value}\n`).join('');
    return `${question.label}${optional}\n${list}${several ? 'Numbers, separated by commas' : 'Number'}: `;
  }
  const hint = { checkbox: ' [yes/no]', date: ' [YYYY-MM-DD]', file: ' [absolute file path]' } as Record<string, string>;
  return `${question.label}${optional}${hint[type] ?? ''}: `;
}

/** Turns option numbers into their text; anything else is judged as typed. */
function chosen(question: PendingQuestion, line: string): unknown {
  const { options, type } = question;
  const several = type === 'multiselect' || (type === 'checkbox' && !!options?.length);
  // An option's own text wins over a position, so options such as "0" or "2" stay selectable by name.
  const pick = (entry: string) =>
    !options?.includes(entry) && /^\d+$/.test(entry) ? options?.[Number(entry) - 1] ?? entry : entry;
  // An option may itself contain a comma, so the whole line is tried as one option first.
  if (!several || options?.includes(line.trim())) return options?.length ? pick(line.trim()) : line;
  return line.split(',').map((entry) => entry.trim()).filter(Boolean).map(pick);
}

/** Asks each question on the terminal until its answer is valid. */
export async function promptAnswers(questions: PendingQuestion[], io: CommandIo): Promise<Answer[]> {
  const reader = createInterface({ input: io.input, terminal: false });
  // The iterator keeps lines that arrive before they are asked for, as pasted input does.
  const lines = reader[Symbol.asyncIterator]();
  try {
    const answers: Answer[] = [];
    for (const question of questions) {
      for (let attempt = 1; ; attempt++) {
        io.output.write(describe(question));
        const next = await lines.next();
        if (next.done) throw new AnswerError('Input ended before every question was answered');
        try {
          const value = await checkAnswer(question, chosen(question, next.value));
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
    reader.close();
  }
}
