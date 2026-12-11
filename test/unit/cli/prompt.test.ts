import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { promptAnswers } from '../../../src/cli/prompt.ts';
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
  it('selects an option by its own text before its position', async () => {
    const answers = await promptAnswers([q('years', 'select', { options: ['0', '1', '2'] })], io('1\n'));
    expect(answers).toEqual([{ key: 'years', value: '1' }]);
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
