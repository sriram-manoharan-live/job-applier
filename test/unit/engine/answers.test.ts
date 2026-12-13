import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkAnswer, checkAnswers, readAnswersFile } from '../../../src/engine/answers.ts';
import type { PendingQuestion } from '../../../src/types.ts';

let directory: string;
beforeAll(async () => { directory = await mkdtemp(path.join(tmpdir(), 'ja-answers-')); });
afterAll(async () => { await rm(directory, { recursive: true, force: true }); });

const q = (type: PendingQuestion['type'], extra: Partial<PendingQuestion> = {}): PendingQuestion =>
  ({ key: 'k', label: 'K', type, required: true, ...extra });

describe('checkAnswer', () => {
  it.each<[PendingQuestion, unknown, unknown]>([
    [q('text'), '  hi ', 'hi'],
    [q('textarea'), 'a\nb', 'a\nb'],
    [q('select', { options: ['Yes, now', 'No'] }), 'yes now', 'Yes, now'],
    [q('radio', { options: ['No'] }), 'No', 'No'],
    [q('radio'), 'free', 'free'],
    [q('multiselect', { options: ['A', 'B'] }), ['b', 'B', 'A'], ['B', 'A']],
    [q('multiselect'), 'solo', ['solo']],
    [q('checkbox', { options: ['A'] }), 'a', ['A']],
    [q('checkbox'), ' Yes ', true],
    [q('checkbox'), false, false],
    [q('checkbox', { options: [] }), 'no', false],
    [q('date'), '2024-02-29', '2024-02-29'],
    [q('text'), 5, '5'],
    [q('select', { options: ['0', '1'] }), 1, '1'],
    [q('multiselect', { options: ['1', '2'] }), [2], ['2']],
    [q('text', { required: false }), '  ', undefined],
    [q('multiselect', { required: false }), [], undefined],
  ])('accepts %o', async (question, raw, value) => {
    expect(await checkAnswer(question, raw)).toEqual(value);
  });

  it.each<[PendingQuestion, unknown]>([
    [q('text'), ''],
    [q('text'), Number.NaN],
    [q('select', { options: ['A'] }), 'B'],
    [q('select', { options: ['A'] }), true],
    [q('select', { options: ['+', '-'] }), '*'],
    [q('select', { options: ['A.', 'a'] }), 'A!'],
    [q('multiselect'), [true]],
    [q('checkbox'), 'maybe'],
    [q('checkbox'), 1],
    [q('date'), '2023-02-29'],
    [q('date'), '2023-13-01'],
    [q('date'), 'May 1'],
    [q('file'), 'relative.pdf'],
    [q('file'), '/no/such/file'],
  ])('rejects %o %o', async (question, raw) => {
    await expect(checkAnswer(question, raw)).rejects.toThrow('Answer for "k"');
  });

  it('accepts a readable file but not a directory', async () => {
    const file = path.join(directory, 'cv.pdf');
    await writeFile(file, 'x');
    expect(await checkAnswer(q('file'), file)).toBe(file);
    await expect(checkAnswer(q('file'), directory)).rejects.toThrow('readable file');
  });
});

describe('readAnswersFile', () => {
  const questions = [q('text', { key: 'notice period' }), q('text', { key: 'nickname', required: false })];
  const read = async (content: string) => {
    const file = path.join(directory, 'answers.json');
    await writeFile(file, content);
    return readAnswersFile(file, questions);
  };

  it('normalizes keys and omits skipped optional questions', async () => {
    expect(await read('{"Notice Period!":"2 weeks"}')).toEqual([{ key: 'notice period', value: '2 weeks' }]);
  });

  it.each([
    ['nope', 'not valid JSON'],
    ['[]', 'JSON object'],
    ['null', 'JSON object'],
    ['3', 'JSON object'],
    ['{"secret value":"x"}', 'not a pending question'],
    ['{"notice period":"a","Notice period":"b"}', 'two answers to one question'],
    ['{}', 'is required'],
  ])('rejects %s', async (content, message) => {
    await expect(read(content)).rejects.toThrow(message);
  });

  it('reports an unreadable file', async () => {
    await expect(readAnswersFile(path.join(directory, 'none'), questions)).rejects.toThrow('Cannot read');
  });
});

describe('checkAnswers', () => {
  const pending = [q('text', { key: 'Years' }), q('text', { key: 'Optional', required: false })];

  it('checks an object of answers against the pending questions, as the portal sends them', async () => {
    expect(await checkAnswers({ years: ' 3 ' }, pending, 'The answers')).toEqual([{ key: 'Years', value: '3' }]);
  });

  it('names its source in refusals', async () => {
    await expect(checkAnswers([], pending, 'The answers')).rejects.toThrow('The answers must be a JSON object');
    await expect(checkAnswers({ other: 'x' }, pending, 'The answers')).rejects.toThrow('The answers has a key that is not a pending question');
    await expect(checkAnswers({ Years: '1', years: '2' }, pending)).rejects.toThrow('The answers file: two answers to one question');
  });
});
