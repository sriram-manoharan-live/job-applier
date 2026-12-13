import { constants } from 'node:fs';
import { access, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { normalizeQuestionKey } from '../profile/normalize.ts';
import type { PendingQuestion } from '../types.ts';

export type AnswerValue = string | boolean | string[];

export interface Answer {
  key: string;
  value: AnswerValue;
}

/** Messages name the question, never the value that was offered. */
export class AnswerError extends Error {}

const booleans = new Map([['true', true], ['yes', true], ['y', true], ['false', false], ['no', false], ['n', false]]);

const textual = (raw: unknown): unknown => {
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw);
  return Array.isArray(raw) ? raw.map(textual) : raw;
};

const isBlank = (raw: unknown) =>
  (typeof raw === 'string' && raw.trim() === '') || (Array.isArray(raw) && raw.length === 0);

function fail(question: PendingQuestion, why: string): never {
  throw new AnswerError(`Answer for "${question.key}" ${why}`);
}

/** The page's own spelling of the chosen option. */
function option(question: PendingQuestion, raw: unknown): string {
  const options = question.options!;
  if (typeof raw !== 'string') return fail(question, 'must be one of the listed options');
  if (options.includes(raw)) return raw;
  const key = normalizeQuestionKey(raw);
  const matches = options.filter((candidate) => key !== '' && normalizeQuestionKey(candidate) === key);
  return matches.length === 1 ? matches[0]! : fail(question, 'must be one of the listed options');
}

function text(question: PendingQuestion, raw: unknown): string {
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : fail(question, 'must be non-empty text');
}

function date(question: PendingQuestion, raw: unknown): string {
  const value = text(question, raw);
  const parsed = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00Z`) : Number.NaN;
  // The round trip rejects days the calendar rolls over, such as 30 February.
  return !Number.isNaN(parsed) && new Date(parsed).toISOString().startsWith(value)
    ? value : fail(question, 'must be a date as YYYY-MM-DD');
}

async function file(question: PendingQuestion, raw: unknown): Promise<string> {
  const value = text(question, raw);
  // Any failure (missing, unreadable, removed between the two checks) is "not readable": this only ever throws AnswerError.
  const readable = path.isAbsolute(value) &&
    await access(value, constants.R_OK).then(() => stat(value)).then((info) => info.isFile(), () => false);
  return readable ? value : fail(question, 'must be the absolute path of a readable file');
}

/** Whether the question takes a list of answers rather than one. */
export const takesMany = ({ type, options }: PendingQuestion): boolean =>
  type === 'multiselect' || (type === 'checkbox' && !!options?.length);

/** The value to save, or `undefined` when an optional question is left blank. */
export async function checkAnswer(question: PendingQuestion, input: unknown): Promise<AnswerValue | undefined> {
  // JSON answers files may give numbers, such as years of experience, without quotes.
  const raw = textual(input);
  if (isBlank(raw)) return question.required ? fail(question, 'is required') : undefined;
  const { type, options } = question;
  if (takesMany(question)) {
    const items = Array.isArray(raw) ? raw as unknown[] : [raw];
    return [...new Set(items.map((item) => options?.length ? option(question, item) : text(question, item)))];
  }
  if (type === 'checkbox') {
    const value = typeof raw === 'string' ? booleans.get(raw.trim().toLowerCase()) : raw;
    return typeof value === 'boolean' ? value : fail(question, 'must be yes or no');
  }
  if (options?.length) return option(question, raw);
  if (type === 'date') return date(question, raw);
  if (type === 'file') return file(question, raw);
  return text(question, raw);
}

/** Reads `--answers`: question keys to answers. All of it is checked before any of it is used. */
export async function readAnswersFile(filePath: string, questions: PendingQuestion[]): Promise<Answer[]> {
  const source = await readFile(filePath, 'utf8').catch(() => {
    throw new AnswerError('Cannot read the answers file');
  });
  let data: unknown;
  try {
    data = JSON.parse(source) as unknown;
  } catch {
    throw new AnswerError('The answers file is not valid JSON');
  }
  return checkAnswers(data, questions);
}

/**
 * Question keys to answers, from a file or the portal: every one must be a pending question, and every pending
 * question is checked (a required one left out fails). All of it is checked before any of it is used.
 */
export async function checkAnswers(
  data: unknown, questions: PendingQuestion[], label = 'The answers file',
): Promise<Answer[]> {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new AnswerError(`${label} must be a JSON object of question keys to answers`);
  }
  const pending = new Map(questions.map((question) => [normalizeQuestionKey(question.key), question]));
  const given = new Map<string, unknown>();
  for (const [name, raw] of Object.entries(data)) {
    const key = normalizeQuestionKey(name);
    // The name is not echoed: a mistyped file can have a value where a key belongs.
    if (!pending.has(key)) throw new AnswerError(`${label} has a key that is not a pending question`);
    if (given.has(key)) throw new AnswerError(`${label}: two answers to one question`);
    given.set(key, raw);
  }
  const answers: Answer[] = [];
  for (const [key, question] of pending) {
    const value = await checkAnswer(question, given.get(key) ?? '');
    if (value !== undefined) answers.push({ key: question.key, value });
  }
  return answers;
}
