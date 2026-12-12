import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { createLineAsker, promptAnswers } from '../../../src/cli/prompt.ts';
import type { PendingQuestion } from '../../../src/types.ts';

const q = (key: string, type: PendingQuestion['type'], extra: Partial<PendingQuestion> = {}): PendingQuestion =>
  ({ key, label: key, type, required: true, ...extra });

function io(typed: string) {
  const input = new PassThrough();
  input.end(typed);
  const output = { write: vi.fn() };
  return { input, output, isTTY: true, shown: () => output.write.mock.calls.join('') };
}

describe('promptAnswers', () => {
  it('shows page text without its control characters', async () => {
    const terminal = io('1\n\u001b\n');
    await promptAnswers([q('a\u001b[2J', 'select', { options: ['x\ry'] }), q('b\u0007', 'text', { required: false })], terminal);
    expect(terminal.shown()).toContain('a [2J\n  1. x y\n');
    for (const control of ['\u001b', '\u0007', '\r']) expect(terminal.shown()).not.toContain(control);
  });

  it('reads a number as the position shown, even when the options are numbers', async () => {
    const answers = await promptAnswers([q('years', 'select', { options: ['0', '1', '2'] })], io('2\n'));
    expect(answers).toEqual([{ key: 'years', value: '1' }]);
    const terminal = io('5\n3\n');
    expect(await promptAnswers([q('years', 'select', { options: ['5', '6', '7'] })], terminal)).toEqual([{ key: 'years', value: '7' }]);
    expect(terminal.output.write).toHaveBeenCalledWith('Answer for "years" must be one of the listed options\n');
  });

  it('reads choices by number or text, free text, yes/no and skips', async () => {
    const terminal = io('2\n1, c\nSalt, pepper\nyes\n\n2024-01-02\n1\n');
    const answers = await promptAnswers([
      q('one', 'select', { options: ['A', 'B'] }),
      q('many', 'multiselect', { options: ['A', 'B', 'C'] }),
      q('comma', 'checkbox', { options: ['Salt, pepper', 'Oil'] }),
      q('agree', 'checkbox'),
      q('skip', 'text', { required: false }),
      q('when', 'date'),
      q('count', 'text'),
    ], terminal);
    expect(answers).toEqual([
      { key: 'one', value: 'B' },
      { key: 'many', value: ['A', 'C'] },
      { key: 'comma', value: ['Salt, pepper'] },
      { key: 'agree', value: true },
      { key: 'when', value: '2024-01-02' },
      { key: 'count', value: '1' },
    ]);
    expect(terminal.shown()).toContain('Numbers, separated by commas: ');
    expect(terminal.shown()).toContain('skip (optional, Enter to skip): ');
    expect(terminal.shown()).toContain('when [YYYY-MM-DD]: ');
  });

  it('gives up after three invalid answers', async () => {
    const terminal = io('9\nz\n\n1\n');
    await expect(promptAnswers([q('one', 'select', { options: ['A'] })], terminal)).rejects.toThrow('is required');
    expect(terminal.output.write).toHaveBeenCalledTimes(5);
  });

  it('fails when input ends early', async () => {
    await expect(promptAnswers([q('one', 'text')], io(''))).rejects.toThrow('Input ended');
  });
});

describe('createLineAsker', () => {
  it('asks one line at a time, keeping lines that arrive early, and ends with the input', async () => {
    const terminal = io('first\nsecond\n');
    const asker = createLineAsker(terminal);
    expect(await asker.ask('One: ')).toBe('first');
    expect(await asker.ask('Two: ')).toBe('second');
    expect(await asker.ask('Three: ')).toBeUndefined();
    expect(terminal.shown()).toBe('One: Two: Three: ');
    asker.close();
  });

  it('ends a question that is waiting when it is closed', async () => {
    const input = new PassThrough();
    const asker = createLineAsker({ input, output: { write: vi.fn() }, isTTY: true });
    const waiting = asker.ask('Q: ');
    asker.close();
    expect(await waiting).toBeUndefined();
  });
});
