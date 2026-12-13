// [R47] The walker's reading of a real page: identity, spinners, buttons, errors and going back.
import { describe, expect, it, vi } from 'vitest';
import { createActionGuard } from '../../src/browser/guard.ts';
import { domAdapter, pageFill } from '../../src/engine/walker/dom.ts';
import { readPage } from '../../src/engine/walker/page-scripts/snapshot.ts';
import { WalkStop } from '../../src/engine/walker/walker.ts';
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

describe('[R47] the page adapter, after code review', () => {
  it('stops the walk, not at review, when Next would send its form', async () => {
    const page = await newPage();
    await page.setContent('<h1>Apply</h1><form action="/next"><input id="a"><button>Next</button></form>');
    const adapter = domAdapter({ root: page, guard: guard(), fill: noFill, timeoutMs: 300 });
    const current = await adapter.identify(undefined);
    const error = await adapter.advance(current).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(WalkStop);
    expect((error as Error).message).toMatch(/^"Next" sends its form, which the action guard refuses \(.+\); the pages after it were not reached$/);
    expect(page.url()).toBe('about:blank');
  });

  it('passes on any other refusal of the guard', async () => {
    const page = await newPage();
    await page.setContent('<h1>Apply</h1><input id="a"><button type="button">Next</button>');
    const refusing = (async () => { throw new Error('refused'); }) as unknown as ReturnType<typeof guard>;
    const adapter = domAdapter({ root: page, guard: refusing, fill: noFill, timeoutMs: 300 });
    await expect(adapter.advance(await adapter.identify(undefined))).rejects.toThrow('refused');
  });

  it('takes a disabled Next as a page that cannot go on yet, not as the last page', async () => {
    const page = await newPage();
    await page.setContent('<h1>Details</h1><input id="a"><button type="button" disabled>Next</button><button type="button" disabled>Submit</button>');
    const adapter = domAdapter({ root: page, guard: guard(), fill: noFill, timeoutMs: 300 });
    expect(await adapter.advance(await adapter.identify(undefined))).toEqual({ kind: 'stuck', detail: '"Next" is disabled' });
    await page.setContent('<h1>Details</h1><input id="a"><button type="button">Attach</button>');
    expect(await adapter.advance(await adapter.identify(undefined))).toEqual({ kind: 'final' });
  });

  it('tells apart pages that share a heading by their fields, and keeps a page its name when read again', async () => {
    const page = await newPage();
    await page.setContent(`<h1>Application</h1><div id="one"><input id="first"><input id="last"></div>
      <div id="two" hidden><input id="school"></div>
      <button type="button" onclick="document.getElementById('one').hidden = true; document.getElementById('two').hidden = false">Next</button>`);
    const adapter = domAdapter({ root: page, guard: guard(), fill: noFill, timeoutMs: 2_000, idleMs: 10 });
    const first = await adapter.identify(undefined);
    expect(first.key).toBe('application');
    expect((await adapter.identify(first)).key).toBe('application');
    expect(await adapter.advance(first)).toEqual({ kind: 'advanced' });
    const second = await adapter.identify(first);
    expect(second.key).toMatch(/^application-[a-z\d]+$/);
    expect((await adapter.identify(second)).key).toBe(second.key);
  });

  it('does not take an error summary heading as a new page, nor a step bar with a value as a spinner', async () => {
    const page = await newPage();
    await page.setContent(`<div role="progressbar" aria-valuenow="50"></div><h2>Contact</h2>
      <input id="email" aria-describedby="email-error"><span id="email-error"></span>
      <button type="button" onclick="document.body.insertAdjacentHTML('afterbegin', '<div class=error-summary role=alert><h2>There is a problem</h2><a href=#email>Email is required</a></div>')">Next</button>`);
    const adapter = domAdapter({ root: page, guard: guard(), fill: noFill, timeoutMs: 2_000 });
    const current = await adapter.identify(undefined);
    expect(current.snapshot).toMatchObject({ busy: false, heading: 'Contact' });
    expect(await adapter.advance(current)).toEqual({ kind: 'errors', errors: [{ key: 'email', message: 'There is a problem Email is required' }] });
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

  it('reads a control marked invalid with no message wired to it, but not one whose message is hidden', async () => {
    const page = await newPage();
    await page.setContent(`<h1>Apply</h1><label for="phone">Phone</label><input id="phone" aria-invalid="true">
      <input id="zip" aria-invalid="true" aria-errormessage="zip-error"><span id="zip-error" hidden>Hidden</span>
      <input id="city" aria-label="City" aria-invalid="true"><button>Next</button>`);
    const adapter = domAdapter({ root: page, guard: guard(), fill: noFill });
    const current = await adapter.identify(undefined);
    expect(await adapter.errors!(current)).toEqual([
      { key: 'phone', message: 'Phone is invalid' }, { key: 'city', message: 'City is invalid' },
    ]);
  });
});
