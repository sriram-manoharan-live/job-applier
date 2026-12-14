import { describe, expect, it } from 'vitest';
import { acceptsPrompt, assistChoice, assistedModeFor } from '../../../src/assist/mode.ts';

const offer = { board: 'indeed' as const, jobUrl: 'https://www.indeed.com/viewjob?jk=1', title: 'Engineer' };

describe('[R52] mode selection', () => {
  it.each(['in-board-apply', 'login-required', 'challenge'] as const)('offers assisted mode for a board posting stopped by %s', (reason) => {
    expect(assistedModeFor({ kind: 'blocked', blocked: { reason }, assist: offer })).toBe(offer);
  });

  it('offers nothing for other stops, other outcomes, or a link off the board', () => {
    expect(assistedModeFor({ kind: 'blocked', blocked: { reason: 'needs-employer-link' }, assist: offer })).toBeUndefined();
    expect(assistedModeFor({ kind: 'blocked', blocked: { reason: 'captcha' }, assist: offer })).toBeUndefined();
    expect(assistedModeFor({ kind: 'blocked', blocked: { reason: 'in-board-apply' } })).toBeUndefined();
    expect(assistedModeFor({ kind: 'blocked', assist: offer })).toBeUndefined();
    expect(assistedModeFor({ kind: 'review', blocked: { reason: 'in-board-apply' }, assist: offer })).toBeUndefined();
    for (const jobUrl of ['https://example.test/viewjob', 'http://www.indeed.com/viewjob', 'https://www.linkedin.com/jobs/view/1']) {
      expect(assistedModeFor({ kind: 'blocked', blocked: { reason: 'in-board-apply' }, assist: { ...offer, jobUrl } }), jobUrl).toBeUndefined();
    }
  });

  it('says yes for --assisted, asks on a terminal, and leaves scripts and --json to decide', () => {
    expect(assistChoice({ assisted: true, json: true, isTTY: false })).toBe('yes');
    expect(assistChoice({ isTTY: true })).toBe('ask');
    expect(assistChoice({ isTTY: true, json: true })).toBe('no');
    expect(assistChoice({ isTTY: false })).toBe('no');
  });

  it.each([
    ['', true], ['y', true], ['Yes', true], ['n', false], [' No ', false], [undefined, false], ['nope', false], ['yes please', false],
  ])('a terminal answer of %j accepts: %s', (line, expected) => {
    expect(acceptsPrompt(line)).toBe(expected);
  });
});
