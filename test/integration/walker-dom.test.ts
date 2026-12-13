// [R47] The walker's reading of a real page: identity, spinners, buttons, errors and going back.
import { describe, expect, it, vi } from 'vitest';
import { createActionGuard } from '../../src/browser/guard.ts';
import { domAdapter, pageFill } from '../../src/engine/walker/dom.ts';
import { readPage } from '../../src/engine/walker/page-scripts/snapshot.ts';
import type { StepResult } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';

const { newPage, openFixture } = useFixtureBrowser();
const guard = () => createActionGuard({ mode: 'dry-run', logger: { warn: vi.fn() } });
const noFill = async () => ({ kind: 'filled' as const, steps: [] });

describe('[R47] the page adapter', () => {
  it('waits for a spinner to go, but not past its deadline', async () => {
    const page = await newPage();
    await page.setContent('<h1>Apply</h1><div class="spinner">Loading</div><input id="a"><button>Next</button>');
    const adapter = domAdapter({ root: page, guard: guard(), fill: noFill, timeoutMs: 300 });
    const started = Date.now();
    expect(await adapter.identify(undefined)).toMatchObject({ key: 'apply', terminal: false, snapshot: { busy: true } });
    expect(Date.now() - started).toBeGreaterThanOrEqual(250);
  });

  it('names a review summary with nothing to fill terminal', async () => {
    const page = await newPage();
    await page.setContent('<h1>Review</h1><section data-review-summary>All set</section><button>Submit</button>');
    const adapter = domAdapter({ root: page, guard: guard(), fill: noFill });
    expect(await adapter.identify(undefined)).toMatchObject({ key: 'review', terminal: true });
    expect(await adapter.advance({ key: 'review' } as never)).toEqual({ kind: 'final' });
  });

  it('has nowhere to go back to on a first page, and reads the errors a page shows', async () => {
    const page = await newPage();
    await page.setContent(`<h1>Apply</h1>
      <div class="field"><label for="email">Email</label><input id="email" aria-invalid="true" aria-describedby="email-error">
      <span id="email-error" class="error">Email is required</span></div>
      <div role="alert">There is <a href="#phone">a problem with your phone</a></div><input id="phone">
      <input id="zip" aria-invalid="true" aria-errormessage="zip-error"><span id="zip-error" hidden>Hidden</span>
      <button>Next</button>`);
    const adapter = domAdapter({ root: page, guard: guard(), fill: noFill });
    const current = await adapter.identify(undefined);
    expect(await adapter.back!(current)).toBe(false);
    expect(await adapter.errors!(current)).toEqual([
      { key: 'email', message: 'Email is required' }, { key: 'phone', message: 'There is a problem with your phone' },
    ]);
    expect(adapter.signedOut!(current)).toBe(false);
  });

  it('reads the step indicator of other languages, page markers and a sign-in wall', async () => {
    const page = await newPage();
    await page.setContent(`<div data-automation-id="applyFlowMyInfoPage"><p>Étape 2 sur 5</p>
      <label>Mot de passe <input type="password"></label></div>`);
    const snapshot = await readPage(page);
    expect(snapshot).toMatchObject({ indicator: { text: 'Étape 2 sur 5', current: 2, total: 5 }, markers: ['applyFlowMyInfoPage'] });
    const { page: signIn } = await openFixture('/multipage/signin.html');
    expect((await readPage(signIn)).signedOut).toBe(true);
  });
});

describe('[R47] a driver fill as one page', () => {
  async function* results(...list: StepResult[]): AsyncIterable<StepResult> {
    yield* list;
  }

  it('collects the sections, ends at the driver’s review and stops on a question or a block', async () => {
    const filled: StepResult = { kind: 'filled', step: 'a', fields: [] };
    expect(await pageFill(results(filled, { kind: 'review', step: 'review' }, filled))).toEqual({
      kind: 'filled', steps: [{ step: 'a', fields: [] }],
    });
    const blocked: StepResult = { kind: 'blocked', reason: 'captcha', detail: 'x' };
    expect(await pageFill(results(filled, blocked))).toEqual({ kind: 'stop', steps: [{ step: 'a', fields: [] }], result: blocked });
  });
});
