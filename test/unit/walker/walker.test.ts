import { describe, expect, it } from 'vitest';
import type { ValidationError } from '../../../src/engine/walker/identify.ts';
import {
  advanceQuestion, walkPages, WalkStop, withErrors, type Advance, type PageAdapter, type PageFill, type WalkOptions, type WalkPage,
} from '../../../src/engine/walker/walker.ts';
import { normalizeQuestionKey } from '../../../src/profile/normalize.ts';
import type { FieldStatus, StepResult } from '../../../src/types.ts';

const field = (key: string, step: string, label?: string): FieldStatus => ({ key, step, status: 'filled', ...(label && { label }) });

/**
 * A scripted application: `flow` is the pages in order; `advance` answers Next on a page (each call
 * takes the next answer, the last repeats). `back` steps back through the pages actually visited.
 */
function app(flow: WalkPage[], script: {
  fields?: Record<string, FieldStatus[]>;
  advance?: Record<string, Advance[]>;
  fill?: Record<string, PageFill>;
  errors?: Record<string, ValidationError[]>;
  back?: boolean;
  signedOut?: string;
} = {}) {
  let at = 0;
  const history: number[] = [];
  const calls = { fills: [] as string[], advances: [] as (string | undefined)[], backs: 0 };
  const answers = new Map<string, number>();
  const adapter: PageAdapter<WalkPage> = {
    identify: async () => flow[at]!,
    fill: async (page) => {
      calls.fills.push(page.key);
      return script.fill?.[page.key] ?? { kind: 'filled', steps: [{ step: page.key, fields: script.fields?.[page.key] ?? [] }] };
    },
    advance: async (page, chosen) => {
      calls.advances.push(chosen);
      const list = script.advance?.[page.key] ?? [{ kind: 'advanced' }];
      const n = answers.get(page.key) ?? 0;
      answers.set(page.key, n + 1);
      const answer = list[Math.min(n, list.length - 1)]!;
      if (answer.kind === 'advanced') {
        history.push(at);
        at += 1;
      }
      return answer;
    },
    errors: async (page) => script.errors?.[page.key] ?? [],
    ...(script.back && {
      back: async () => {
        calls.backs += 1;
        if (history.length === 0) return false;
        at = history.pop()!;
        return true;
      },
    }),
    ...(script.signedOut && { signedOut: (page) => page.key === script.signedOut }),
  };
  return { adapter, calls, jump: (to: number) => { at = to; } };
}

async function walk(adapter: PageAdapter<WalkPage>, options: Partial<WalkOptions> = {}) {
  const results: StepResult[] = [];
  let error: unknown;
  try {
    for await (const result of walkPages(adapter, { label: 'Test', ...options })) results.push(result);
  } catch (caught) {
    error = caught;
  }
  return { results, error };
}

const pages = (...keys: string[]): WalkPage[] => keys.map((key) => ({ key }));
const kinds = (results: StepResult[]) => results.map((result) => result.kind === 'blocked' ? 'blocked' : `${result.kind}:${result.step}`);

describe('[R47] the walker', () => {
  it('fills, yields and advances each page, ending at review on the final one', async () => {
    const { adapter } = app(pages('a', 'b', 'c'), { advance: { c: [{ kind: 'final' }] } });
    const { results, error } = await walk(adapter);
    expect(error).toBeUndefined();
    expect(kinds(results)).toEqual(['filled:a', 'filled:b', 'filled:c', 'review:review']);
    expect(results[1]).toEqual({ kind: 'filled', step: 'b', fields: [], page: { index: 2, pages: ['a', 'b'] } });
  });

  it('ends at a terminal page without filling it', async () => {
    const { adapter, calls } = app([{ key: 'a' }, { key: 'review', terminal: true }]);
    expect(kinds((await walk(adapter)).results)).toEqual(['filled:a', 'review:review']);
    expect(calls.fills).toEqual(['a']);
  });

  it('yields what a page filled before it stopped, then the stop', async () => {
    const stop: PageFill = {
      kind: 'stop', steps: [{ step: 'details', fields: [field('x', 'details')] }],
      result: { kind: 'needs-input', step: 'questions', questions: [{ key: 'q', label: 'Q', type: 'text', required: true }] },
    };
    const { adapter } = app(pages('a'), { fill: { a: stop } });
    expect(kinds((await walk(adapter)).results)).toEqual(['filled:details', 'needs-input:questions']);
  });

  it('does not click Next when the fill left the page itself', async () => {
    const { adapter, calls, jump } = app(pages('account', 'b'), { advance: { b: [{ kind: 'final' }] } });
    adapter.fill = async (page) => {
      if (page.key === 'account') jump(1);
      return { kind: 'filled', steps: [{ step: page.key, fields: [] }], advanced: page.key === 'account' };
    };
    expect(kinds((await walk(adapter)).results)).toEqual(['filled:account', 'filled:b', 'review:review']);
    expect(calls.advances).toHaveLength(1);
  });

  it('gives a section name an earlier page used to this page, prefixed', async () => {
    const { adapter } = app(pages('one', 'two'), { advance: { two: [{ kind: 'final' }] } });
    adapter.fill = async () => ({ kind: 'filled', steps: [{ step: 'questions', fields: [field('k', 'questions')] }] });
    const { results } = await walk(adapter);
    expect(kinds(results)).toEqual(['filled:questions', 'filled:two-questions', 'review:review']);
    expect(results[1]).toMatchObject({ fields: [{ key: 'k', step: 'two-questions' }] });
  });

  it('tries Next once more on a page that did not move, then stops', async () => {
    const once = app(pages('a', 'b'), { advance: { a: [{ kind: 'stuck' }, { kind: 'advanced' }], b: [{ kind: 'final' }] } });
    expect(kinds((await walk(once.adapter)).results)).toEqual(['filled:a', 'filled:b', 'review:review']);
    const twice = app(pages('a'), { advance: { a: [{ kind: 'stuck', detail: 'Next did nothing' }] } });
    const { error } = await walk(twice.adapter);
    expect(error).toBeInstanceOf(WalkStop);
    expect((error as Error).message).toBe('Test stayed on page a after Next twice, with no error shown: Next did nothing');
    expect(twice.calls.advances).toHaveLength(2);
    const plain = app(pages('a'), { advance: { a: [{ kind: 'stuck' }] } });
    expect(String((await walk(plain.adapter)).error)).toBe('WalkStop: Test stayed on page a after Next twice, with no error shown');
  });

  it("asks which button goes forward when it is ambiguous, and passes on the candidate's answer", async () => {
    const { adapter, calls } = app(pages('a'), { advance: { a: [{ kind: 'ambiguous', options: ['Next', 'Continue'] }] } });
    const { results } = await walk(adapter, { answers: { [normalizeQuestionKey(advanceQuestion(1))]: 'Continue' } });
    expect(results.at(-1)).toEqual({
      kind: 'needs-input', step: 'a',
      questions: [{ key: advanceQuestion(1), label: advanceQuestion(1), type: 'select', options: ['Next', 'Continue'], required: true }],
    });
    expect(calls.advances).toEqual(['Continue']);
    const other = app(pages('a'), { advance: { a: [{ kind: 'final' }] } });
    await walk(other.adapter, { answers: { [normalizeQuestionKey(advanceQuestion(1))]: true } });
    expect(other.calls.advances).toEqual([undefined]);
  });

  it('fills a page again after errors on it, and goes on when Next then works', async () => {
    const errors: Advance = { kind: 'errors', errors: [{ key: 'x', message: 'Required' }] };
    const { adapter, calls } = app(pages('a', 'b'), { advance: { a: [errors, { kind: 'advanced' }], b: [{ kind: 'final' }] } });
    expect(kinds((await walk(adapter)).results)).toEqual(['filled:a', 'filled:a', 'filled:b', 'review:review']);
    expect(calls.fills).toEqual(['a', 'a', 'b']);
  });

  it('asks about errors a refill did not fix: each field marked, one question per field', async () => {
    const errors: Advance = { kind: 'errors', errors: [
      { key: 'x', message: 'Too short' }, { key: 'x', message: 'Not a number' }, { key: 'loose', message: 'Something is wrong' },
      { key: 'y', message: 'Bad' },
    ] };
    const { adapter, calls } = app(pages('a'), { advance: { a: [errors] } });
    adapter.fill = async () => ({ kind: 'filled', steps: [
      { step: 'details', fields: [field('x', 'details', 'Phone'), field('z', 'details')] },
      { step: 'more', fields: [field('y', 'more')] },
    ] });
    const { results } = await walk(adapter);
    expect(results.slice(4)).toEqual([
      { kind: 'filled', step: 'details', fields: [
        { key: 'x', step: 'details', status: 'mismatch', reason: 'validation error', label: 'Too short; Not a number' }, field('z', 'details'),
      ] },
      { kind: 'filled', step: 'more', fields: [
        { key: 'y', step: 'more', status: 'mismatch', reason: 'validation error', label: 'Bad' },
        { key: 'loose', step: 'more', status: 'mismatch', reason: 'validation error', label: 'Something is wrong' },
      ] },
      { kind: 'needs-input', step: 'more', questions: [
        { key: 'x', type: 'text', required: true, label: 'Phone: Too short; Not a number' },
        { key: 'loose', type: 'text', required: true, label: 'Something is wrong' },
        { key: 'y', type: 'text', required: true, label: 'Bad' },
      ] },
    ]);
    expect(calls.advances).toHaveLength(2);
  });

  it('goes back to the page an error names, refills it and returns, once per field', async () => {
    const later: Advance = { kind: 'errors', errors: [{ key: 'email', message: 'Email is required' }] };
    const { adapter, calls } = app(pages('a', 'b', 'c'), {
      back: true, fields: { a: [field('email', 'a')] },
      advance: { c: [later, { kind: 'final' }] },
    });
    const { results, error } = await walk(adapter);
    expect(error).toBeUndefined();
    expect(calls.fills).toEqual(['a', 'b', 'c', 'a', 'b', 'c']);
    expect(calls.backs).toBe(2);
    expect(results.at(-1)).toEqual({ kind: 'review', step: 'review' });
  });

  it('asks instead when the error comes back after going back, or there is no way back', async () => {
    const later: Advance = { kind: 'errors', errors: [{ key: 'email', message: 'Email is required' }] };
    const again = app(pages('a', 'b'), { back: true, fields: { a: [field('email', 'a')] }, advance: { b: [later] } });
    const { results } = await walk(again.adapter);
    expect(again.calls.fills).toEqual(['a', 'b', 'a', 'b', 'b']);
    expect(results.at(-1)).toMatchObject({ kind: 'needs-input', step: 'b', questions: [{ key: 'email' }] });

    const stuck = app(pages('a', 'b'), { back: true, fields: { a: [field('email', 'a')] }, advance: { b: [later] } });
    stuck.adapter.back = async () => false;
    expect((await walk(stuck.adapter)).results.at(-1)).toMatchObject({ kind: 'needs-input', step: 'b' });

    const none = app(pages('a', 'b'), { fields: { a: [field('email', 'a')] }, advance: { b: [later] } });
    expect((await walk(none.adapter)).results.at(-1)).toMatchObject({ kind: 'needs-input', step: 'b' });
    expect(none.calls.fills).toEqual(['a', 'b', 'b']);
  });

  it('stops when a page comes back unasked; with errors showing, it asks about them', async () => {
    const loop = app(pages('a', 'a'));
    expect(String((await walk(loop.adapter)).error)).toBe('WalkStop: Test returned to page a after a advanced');

    const rejected = app(pages('a', 'a'), { errors: { a: [{ key: 'x', message: 'Server says no' }] }, fields: { a: [field('x', 'a'), field('y', 'a')] } });
    const { results } = await walk(rejected.adapter);
    expect(results.at(-2)).toEqual({ kind: 'filled', step: 'a', fields: [
      { key: 'x', step: 'a', status: 'mismatch', reason: 'validation error', label: 'Server says no' }, field('y', 'a'),
    ] });

    const earlier = app(pages('a', 'b', 'a'), { errors: { a: [{ key: 'v', message: 'Back again' }] } });
    expect((await walk(earlier.adapter)).results.slice(-2)).toEqual([
      { kind: 'filled', step: 'a', fields: [{ key: 'v', step: 'a', status: 'mismatch', reason: 'validation error', label: 'Back again' }] },
      { kind: 'needs-input', step: 'a', questions: [{ key: 'v', type: 'text', required: true, label: 'Back again' }] },
    ]);

    const quiet = app(pages('a', 'a'));
    delete quiet.adapter.errors;
    expect((await walk(quiet.adapter)).error).toBeInstanceOf(WalkStop);
  });

  it('takes a lower step after a higher one as going back (an ordered flow)', async () => {
    const { adapter } = app([{ key: 'two', order: 2 }, { key: 'one', order: 1 }]);
    expect(String((await walk(adapter)).error)).toBe('WalkStop: Test returned to page one after two advanced');
  });

  it('stops cleanly past the page cap', async () => {
    const many = pages(...Array.from({ length: 30 }, (_, at) => `p${at + 1}`));
    const { adapter, calls } = app(many);
    const { results, error } = await walk(adapter);
    expect((error as Error).message).toBe('Test: more than 25 pages in one application; stopped at p26');
    expect(results).toHaveLength(25);
    expect(calls.fills).toHaveLength(25);
    expect((await walk(app(many).adapter, { cap: 3 })).results).toHaveLength(3);
  });

  it('stops a walk that keeps moving between pages', async () => {
    // Every Next on b names a new field of a, so every round goes back to a and forward again.
    const keys = Array.from({ length: 20 }, (_, at) => `k${at}`);
    const flow = pages('a', 'b');
    let at = 0;
    let round = 0;
    const adapter: PageAdapter<WalkPage> = {
      identify: async () => flow[at]!,
      fill: async (page) => ({ kind: 'filled', steps: [{ step: page.key, fields: page.key === 'a' ? keys.map((key) => field(key, 'a')) : [] }] }),
      advance: async (page) => {
        if (page.key === 'b') return { kind: 'errors', errors: [{ key: keys[round++]!, message: 'Again' }] };
        at = 1;
        return { kind: 'advanced' };
      },
      back: async () => {
        at = 0;
        return true;
      },
    };
    const { error } = await walk(adapter, { cap: 2 });
    expect((error as Error).message).toBe('Test: the walk kept moving between pages; stopped after 7 visits');
  });

  it('stops for a sign-in when the session ends mid-flow, but not on the first page', async () => {
    const { adapter } = app(pages('login', 'a', 'login'), { signedOut: 'login' });
    expect((await walk(adapter)).results.at(-1)).toEqual({
      kind: 'blocked', reason: 'login-required',
      detail: 'Test signed you out after page a. Sign in again in the browser, then run apply resume.',
    });
  });

  it('asks about an error naming a field of a page from before the resume, whose fields it never saw', async () => {
    const { adapter, jump } = app(pages('a', 'b', 'c'), { back: true, advance: { c: [{ kind: 'errors', errors: [{ key: 'email', message: 'Required' }] }] } });
    jump(2);
    const { results } = await walk(adapter, { resume: { step: 'after:b', completedSteps: ['a', 'b'], pages: ['a', 'b', 'c'] } });
    expect(results.at(-1)).toMatchObject({ kind: 'needs-input', step: 'c', questions: [{ key: 'email' }] });
  });

  it('continues a draft the ATS kept at its page, with the pages before it counted', async () => {
    const { adapter, jump } = app(pages('a', 'b', 'c'), { advance: { c: [{ kind: 'final' }] } });
    jump(2);
    const resume = { step: 'after:b', completedSteps: ['a', 'b'], pages: ['a', 'b'] };
    expect((await walk(adapter, { resume: { ...resume, pages: ['a', 'b', 'c'] } })).results[0]).toMatchObject({
      step: 'c', page: { index: 3, pages: ['a', 'b', 'c'] },
    });
    // An ATS that lost the draft starts over at page 1: walked again, from the start.
    const fresh = app(pages('a', 'b'), { advance: { b: [{ kind: 'final' }] } });
    expect(kinds((await walk(fresh.adapter, { resume })).results)).toEqual(['filled:a', 'filled:b', 'review:review']);
  });
});

describe('[R47] the walker, when the page moves on by itself or has nothing to fill', () => {
  it('does not click Next again when a page that seemed stuck moved on meanwhile', async () => {
    const { adapter, calls, jump } = app(pages('a', 'b'), { advance: { b: [{ kind: 'final' }] } });
    adapter.advance = async (page, chosen) => {
      calls.advances.push(chosen);
      if (page.key === 'b') return { kind: 'final' };
      jump(1);
      return { kind: 'stuck' };
    };
    expect(kinds((await walk(adapter)).results)).toEqual(['filled:a', 'filled:b', 'review:review']);
    expect(calls.advances).toHaveLength(2);
  });

  it('does not refill when the page moved on after showing errors', async () => {
    const { adapter, calls, jump } = app(pages('a', 'b'));
    adapter.advance = async (page) => {
      calls.advances.push(page.key);
      if (page.key === 'b') return { kind: 'final' };
      jump(1);
      return { kind: 'errors', errors: [{ key: 'saved', message: 'Progress saved' }] };
    };
    expect(kinds((await walk(adapter)).results)).toEqual(['filled:a', 'filled:b', 'review:review']);
    expect(calls.fills).toEqual(['a', 'b']);
  });

  it('yields a page with nothing to fill as a step of its own, and names it in its errors', async () => {
    const { adapter } = app(pages('consent'), { advance: { consent: [{ kind: 'errors', errors: [{ key: 'terms', message: 'Accept the terms' }] }] } });
    adapter.fill = async () => ({ kind: 'filled', steps: [] });
    const { results, error } = await walk(adapter);
    expect(error).toBeUndefined();
    expect(kinds(results)).toEqual(['filled:consent', 'filled:consent', 'filled:consent', 'needs-input:consent']);
    expect(results[0]).toEqual({ kind: 'filled', step: 'consent', fields: [], page: { index: 1, pages: ['consent'] } });
  });

  it("keeps a resumed page's prefixed section names, so an earlier page's section is not replaced", async () => {
    const { adapter, jump } = app(pages('one', 'two', 'three'), { advance: { three: [{ kind: 'final' }] } });
    adapter.fill = async () => ({ kind: 'filled', steps: [{ step: 'questions', fields: [] }] });
    jump(2);
    const resume = { step: 'three-questions', completedSteps: ['questions', 'two-questions', 'three-questions'], pages: ['one', 'two', 'three'] };
    expect(kinds((await walk(adapter, { resume })).results)).toEqual(['filled:three-questions', 'review:review']);
  });
});

describe('[R47] the walker, after code review', () => {
  it('does not ask again about a field the candidate answered that the page still rejects: review, fields marked', async () => {
    const errors: Advance = { kind: 'errors', errors: [{ key: 'phone', message: 'Invalid' }, { key: 'zip', message: 'Required' }] };
    const { adapter } = app(pages('a'), { advance: { a: [errors] }, fields: { a: [field('phone', 'a'), field('zip', 'a')] } });
    const some = await walk(adapter, { answers: { phone: '555', zip: '' } });
    expect(some.results.at(-1)).toEqual({ kind: 'needs-input', step: 'a', questions: [{ key: 'zip', type: 'text', required: true, label: 'Required' }] });

    const again = app(pages('a'), { advance: { a: [errors] }, fields: { a: [field('phone', 'a'), field('zip', 'a')] } });
    const all = await walk(again.adapter, { answers: { phone: '555', zip: '10001' } });
    expect(all.results.slice(-2)).toEqual([
      { kind: 'filled', step: 'a', fields: [
        { key: 'phone', step: 'a', status: 'mismatch', reason: 'validation error', label: 'Invalid' },
        { key: 'zip', step: 'a', status: 'mismatch', reason: 'validation error', label: 'Required' },
      ] },
      { kind: 'review', step: 'a' },
    ]);
    const unset = app(pages('a'), { advance: { a: [errors] } });
    expect((await walk(unset.adapter, { answers: { phone: null } })).results.at(-1)).toMatchObject({ kind: 'needs-input' });
  });

  it('reports the errors on an unknown page it got back to with nothing of its own filled', async () => {
    const later: Advance = { kind: 'errors', errors: [{ key: 'email', message: 'Email is required' }] };
    const { adapter, jump } = app(pages('a', 'b', 'c', 'elsewhere'), { back: true, fields: { a: [field('email', 'a')] }, advance: { c: [later] } });
    let backs = 0;
    adapter.back = async () => {
      jump(3);
      return backs++ === 0;
    };
    expect((await walk(adapter)).results.slice(-2)).toEqual([
      { kind: 'filled', step: 'elsewhere', fields: [{ key: 'email', step: 'elsewhere', status: 'mismatch', reason: 'validation error', label: 'Email is required' }] },
      { kind: 'needs-input', step: 'elsewhere', questions: [{ key: 'email', type: 'text', required: true, label: 'Email is required' }] },
    ]);
  });

  it('reports the errors on the page it got back to when going back stops part of the way', async () => {
    const later: Advance = { kind: 'errors', errors: [{ key: 'email', message: 'Email is required' }] };
    const { adapter, calls } = app(pages('a', 'b', 'c'), { back: true, fields: { a: [field('email', 'a')], b: [field('city', 'b')] }, advance: { c: [later] } });
    const back = adapter.back!;
    adapter.back = async (page) => calls.backs === 0 && await back(page);
    const { results, error } = await walk(adapter);
    expect(error).toBeUndefined();
    expect(results.slice(-2)).toEqual([
      { kind: 'filled', step: 'b', fields: [field('city', 'b'), { key: 'email', step: 'b', status: 'mismatch', reason: 'validation error', label: 'Email is required' }] },
      { kind: 'needs-input', step: 'b', questions: [{ key: 'email', type: 'text', required: true, label: 'Email is required' }] },
    ]);
  });
});

describe('[R47] marking fields with errors', () => {
  it('marks the fields named and adds the ones it does not know', () => {
    expect(withErrors([field('a', 's')], [{ key: 'a', message: 'Bad' }, { key: 'b', message: 'Missing' }], 's')).toEqual([
      { key: 'a', step: 's', status: 'mismatch', reason: 'validation error', label: 'Bad' },
      { key: 'b', step: 's', status: 'mismatch', reason: 'validation error', label: 'Missing' },
    ]);
  });
});
