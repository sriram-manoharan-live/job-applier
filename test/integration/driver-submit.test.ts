/**
 * The drivers' shared `submitApplication` (R17, R32): it clicks submit only with the gate's token, then
 * reads what the ATS shows: a confirmation, a verification-code step, an error, or nothing.
 */
import type { Page } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { createSubmitAuthority } from '../../src/browser/authorization.ts';
import { createActionGuard } from '../../src/browser/guard.ts';
import { createSubmitter } from '../../src/drivers/submit.ts';
import type { SubmitContext } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';

const server = useFixtureServer();
const { newPage } = useFixtureBrowser(server);

/** A page whose Submit (and Verify) do what `script` says. */
async function open(script: string, body = '<form><button type="submit" id="go">Submit application</button></form>'): Promise<Page> {
  const page = await newPage();
  await page.context().route(server().url('/apply.html'), (route) => route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><html><body>${body}<script>
      const show = (html) => document.body.insertAdjacentHTML('beforeend', html);
      document.addEventListener('submit', (event) => event.preventDefault());
      ${script}
    </script></body></html>`,
  }));
  await page.goto(server().url('/apply.html'));
  return page;
}

function context(page: Page) {
  const authority = createSubmitAuthority();
  const guard = createActionGuard({ mode: 'live', logger: { warn: vi.fn() }, consumeAuthorization: authority.consume });
  const issued: string[] = [];
  const ctx = {
    page, guard, authorize: async (target, operation = 'click') => {
      issued.push(operation);
      return authority.issue(target, operation);
    },
  } as SubmitContext;
  return { ctx, issued, authorize: ctx.authorize };
}

const submitter = createSubmitter((root) => root.locator('#go'), { timeoutMs: 1_500, pollMs: 50, alertGraceMs: 100 });
const codeStep = `
  document.getElementById('go').addEventListener('click', () => show(
    '<label for="c">Verification code</label><input id="c"><button type="button" id="v">Verify</button>'));`;

describe('the shared submitter', () => {
  it('submits with the token and reads a confirmation', async () => {
    const page = await open(`document.getElementById('go').addEventListener('click', () => show('<h1>Application submitted</h1>'));`);
    const { ctx, issued } = context(page);
    expect(await submitter(ctx)).toEqual({ kind: 'submitted' });
    expect(issued).toEqual(['click']);
  });

  it('enters the code at a verification step, and reports a refused code', async () => {
    const page = await open(`${codeStep}
      document.addEventListener('click', (event) => {
        if (event.target.id !== 'v') return;
        show(document.getElementById('c').value === 'AB12CD' ? '<p>Thank you for applying</p>' : '<p role="alert">Wrong code</p>');
      });`);
    const { ctx, authorize } = context(page);
    const result = await submitter(ctx);
    if (result.kind !== 'verification') throw new Error(`expected a verification step, got ${result.kind}`);
    expect(await result.enter('ZZZZZZ', authorize)).toEqual({ kind: 'failed', detail: 'The code was not accepted.' });
    expect(await result.enter('AB12CD', authorize)).toEqual({ kind: 'submitted' });
  });

  it('reports a verification step that never answers, or that has no Verify button', async () => {
    const silent = await open(codeStep);
    const first = context(silent);
    const result = await submitter(first.ctx);
    if (result.kind !== 'verification') throw new Error('expected a verification step');
    expect(await result.enter('AB12CD', first.authorize)).toMatchObject({ kind: 'failed', detail: expect.stringContaining('nothing recognisable') });

    const bare = await open(`document.getElementById('go').addEventListener('click', () => {
      document.getElementById('go').remove();
      show('<label for="c">Security code</label><input id="c">');
    });`);
    const second = context(bare);
    const step = await submitter(second.ctx);
    if (step.kind !== 'verification') throw new Error('expected a verification step');
    expect(await step.enter('AB12CD', second.authorize)).toEqual({ kind: 'failed', detail: 'The verification step has no Verify button.' });
  });

  it('reports an error the page shows, and a page that shows nothing', async () => {
    const rejected = await open(`document.getElementById('go').addEventListener('click', () => show('<p role="alert">Missing field</p>'));`);
    expect(await submitter(context(rejected).ctx)).toMatchObject({ kind: 'failed', detail: expect.stringContaining('showed an error') });
    const patient = createSubmitter((root) => root.locator('#go'), { timeoutMs: 300, pollMs: 50, alertGraceMs: 10_000 });
    const late = await open(`document.getElementById('go').addEventListener('click', () => show('<p role="alert">Missing field</p>'));`);
    expect(await patient(context(late).ctx)).toMatchObject({ kind: 'failed', detail: expect.stringContaining('showed an error') });
    const silent = await open('');
    expect(await submitter(context(silent).ctx)).toMatchObject({ kind: 'failed', detail: expect.stringContaining('nothing recognisable') });
  });

  it('asks for no token when there is no submit button', async () => {
    const page = await open('', '<p>Nothing to submit</p>');
    const { ctx, issued } = context(page);
    expect(await submitter(ctx)).toEqual({ kind: 'failed', detail: 'The submit button is not on the page.' });
    expect(issued).toEqual([]);
  });

  it('works inside the application\'s own frame', async () => {
    const page = await open(`document.getElementById('go').addEventListener('click', () => show('<h1>Application received</h1>'));`);
    const { ctx } = context(page);
    expect(await submitter({ ...ctx, frame: page.mainFrame() })).toEqual({ kind: 'submitted' });
  });
  it('reads only visible cues, and other wordings of a confirmation', async () => {
    for (const text of ['Your application has been submitted', 'Thanks for applying', 'Thank you for your application']) {
      const page = await open(`document.querySelector('form #go').addEventListener('click', () => show('<h1>${text}</h1>'));`,
        '<p hidden>Thank you for applying</p><button type="submit" id="go" hidden>Submit</button><form><button type="submit" id="go">Submit application</button></form>');
      expect(await submitter(context(page).ctx)).toEqual({ kind: 'submitted' });
    }
  });

  it('ignores an empty alert region, and an alert a confirmation follows', async () => {
    const empty = await open(`document.getElementById('go').addEventListener('click', () => {
      show('<div role="alert"></div>');
      setTimeout(() => show('<h1>Application received</h1>'), 300);
    });`);
    expect(await submitter(context(empty).ctx)).toEqual({ kind: 'submitted' });
    const transient = await open(`document.getElementById('go').addEventListener('click', () => {
      show('<p role="alert">Sending…</p>');
      setTimeout(() => show('<h1>Application submitted</h1>'), 30);
    });`);
    expect(await submitter(context(transient).ctx)).toEqual({ kind: 'submitted' });
  });

  it('clicks the submit control again when a code step has no Verify button', async () => {
    const page = await open(`document.getElementById('go').addEventListener('click', () => {
      const code = document.getElementById('c');
      if (!code) return show('<label for="c">Security code*</label><input id="c">');
      if (code.value === 'AB12CD') show('<p>Thank you for applying</p>');
    });`);
    const { ctx, authorize, issued } = context(page);
    const result = await submitter(ctx);
    if (result.kind !== 'verification') throw new Error(`expected a verification step, got ${result.kind}`);
    expect(await result.enter('AB12CD', authorize)).toEqual({ kind: 'submitted' });
    expect(issued).toEqual(['click', 'click']);
  });

  it('reads the page when the application frame detaches after Submit', async () => {
    const page = await open('', '<iframe id="app" srcdoc="<form><button type=submit id=go>Submit application</button></form>"></iframe>');
    await page.evaluate(`(() => {
      const frame = document.getElementById('app');
      frame.contentDocument.addEventListener('submit', (event) => event.preventDefault());
      frame.contentDocument.getElementById('go').addEventListener('click', () => setTimeout(() => {
        frame.remove();
        document.body.insertAdjacentHTML('beforeend', '<h1>Thank you for applying</h1>');
      }, 0));
    })()`);
    const frame = page.frames().find((f) => f !== page.mainFrame());
    if (!frame) throw new Error('no application frame');
    expect(await submitter({ ...context(page).ctx, frame })).toEqual({ kind: 'submitted' });
  });

  it('does not take a confirmation that was already on the page for the answer to Submit', async () => {
    const page = await open(`document.getElementById('go').addEventListener('click', () => show('<p role="alert">Missing field</p>'));`,
      '<p>Thank you for applying (to our newsletter)</p><form><button type="submit" id="go">Submit application</button></form>');
    expect(await submitter(context(page).ctx)).toMatchObject({ kind: 'failed', detail: expect.stringContaining('showed an error') });
  });

  it('types no code once the application frame is gone or its document was replaced', async () => {
    const page = await open('', '<iframe id="app" srcdoc="<form><button type=submit id=go>Submit application</button></form>"></iframe>');
    await page.evaluate(`(() => {
      const frame = document.getElementById('app');
      frame.contentDocument.addEventListener('submit', (event) => event.preventDefault());
      frame.contentDocument.getElementById('go').addEventListener('click', () => {
        frame.contentDocument.body.insertAdjacentHTML('beforeend', '<label for="c">Security code</label><input id="c">');
      });
    })()`);
    await page.evaluate(`document.body.insertAdjacentHTML('beforeend', '<label for="other">Verification code</label><input id="other">')`);
    const frame = page.frames().find((f) => f !== page.mainFrame());
    if (!frame) throw new Error('no application frame');
    const { ctx, authorize } = context(page);
    const result = await submitter({ ...ctx, frame });
    if (result.kind !== 'verification') throw new Error(`expected a verification step, got ${result.kind}`);
    await page.evaluate(`document.getElementById('app').remove()`);
    expect(await result.enter('AB12CD', authorize)).toMatchObject({ kind: 'failed', detail: expect.stringContaining('no longer on the page') });
    expect(await page.inputValue('#other')).toBe('');
  });

  it('types no code into a document that replaced the code step', async () => {
    const page = await open(`document.getElementById('go').addEventListener('click', () => show('<label for="c">Security code</label><input id="c">'));`);
    const { ctx, authorize } = context(page);
    const result = await submitter(ctx);
    if (result.kind !== 'verification') throw new Error(`expected a verification step, got ${result.kind}`);
    await page.context().route(server().url('/other.html'), (route) => route.fulfill({
      contentType: 'text/html', body: '<label for="c">Verification code</label><input id="c"><button>Verify</button>',
    }));
    await page.goto(server().url('/other.html'));
    expect(await result.enter('AB12CD', authorize)).toMatchObject({ kind: 'failed', detail: expect.stringContaining('no longer on the page') });
    expect(await page.inputValue('#c')).toBe('');
  });

  it('measures the page against its own earlier confirmation when the frame goes', async () => {
    const page = await open('', '<p>Thank you for applying (newsletter)</p><iframe id="app" srcdoc="<form><button type=submit id=go>Submit application</button></form>"></iframe>');
    await page.evaluate(`(() => {
      const frame = document.getElementById('app');
      frame.contentDocument.addEventListener('submit', (event) => event.preventDefault());
      frame.contentDocument.getElementById('go').addEventListener('click', () => setTimeout(() => frame.remove(), 0));
    })()`);
    const frame = page.frames().find((f) => f !== page.mainFrame());
    if (!frame) throw new Error('no application frame');
    expect(await submitter({ ...context(page).ctx, frame })).toMatchObject({ kind: 'failed', detail: expect.stringContaining('nothing recognisable') });
  });

  it('looks again when the frame goes between choosing it and reading it', async () => {
    const page = await open('', '<iframe id="app" srcdoc="<form><button type=submit id=go>Submit application</button></form>"></iframe>');
    const frame = page.frames().find((f) => f !== page.mainFrame());
    if (!frame) throw new Error('no application frame');
    await page.evaluate(`(() => {
      const f = document.getElementById('app');
      f.contentDocument.addEventListener('submit', (event) => event.preventDefault());
      f.contentDocument.getElementById('go').addEventListener('click', () => setTimeout(() => {
        f.remove();
        document.body.insertAdjacentHTML('beforeend', '<h1>Thank you for applying</h1>');
      }, 0));
    })()`);
    // The frame reports itself attached for one look after it is gone: reading it throws.
    let clicked = false;
    let stale = 1;
    const flaky = new Proxy(frame, {
      get(target, key) {
        if (key === 'isDetached') return () => (clicked && stale-- <= 0 ? target.isDetached() : false);
        const value = Reflect.get(target, key) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    const { ctx } = context(page);
    const guard: SubmitContext['guard'] = async (...args) => { await ctx.guard(...args); clicked = true; await frame.waitForFunction('true').catch(() => undefined); await page.waitForSelector('h1'); };
    expect(await submitter({ ...ctx, guard, frame: flaky })).toEqual({ kind: 'submitted' });
  });
});
