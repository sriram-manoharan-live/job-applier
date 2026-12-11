import { expect, it, vi } from 'vitest';
import { createSubmitAuthority, type SubmitAuthorization } from '../../src/browser/authorization.ts';
import { createActionGuard, GuardStop, type BrowserAction } from '../../src/browser/guard.ts';
import { createLogger, memorySink } from '../../src/log/index.ts';
import { useFixtureBrowser } from '../support/browser.ts';

const { openFixture, newPage } = useFixtureBrowser();

it('stops and logs dry-run dangerous actions before the browser dispatches', async () => {
  const { page } = await openFixture('/generic/form.html');
  const sink = memorySink();
  const authority = createSubmitAuthority();
  const guard = createActionGuard({
    mode: 'dry-run', logger: createLogger({ sink }), consumeAuthorization: authority.consume,
  });
  const submit = page.getByRole('button', { name: 'Submit', exact: true });
  await expect(guard(submit, { kind: 'click' }, await authority.issue(submit, 'click')))
    .rejects.toMatchObject({ actionClass: 'submit' });
  await expect(guard(page.getByRole('button', { name: 'Create Account' }), { kind: 'click' }))
    .rejects.toMatchObject({ actionClass: 'create-account' });
  await expect(guard(page.locator('#fullName'), { kind: 'press', key: 'Enter' }))
    .rejects.toMatchObject({ actionClass: 'submit' });
  await expect(guard(page.locator('#fullName'), { kind: 'press', key: 'NumpadEnter' }))
    .rejects.toMatchObject({ actionClass: 'submit' });
  expect(await page.evaluate('window.__fixture.clicks')).toEqual([]);
  expect(sink.lines.map((line) => (JSON.parse(line) as { msg: string }).msg)).toEqual([
    'submit: Dangerous action refused in dry-run',
    'create-account: Dangerous action refused in dry-run',
    'submit: Dangerous action refused in dry-run',
    'submit: Dangerous action refused in dry-run',
  ]);
});

it('uses accessible names, driver matchers and native submission semantics', async () => {
  const page = await newPage();
  await page.setContent(`
    <span id="label">Resend verification code</span>
    <button aria-labelledby="label">Continue</button>
    <button>Sign up</button>
    <button class="driver">Finish</button><button class="driver">Next</button>
    <button id="custom">Save</button>
    <form><button id="native">Continue</button></form>
  `);
  const guard = createActionGuard({
    mode: 'dry-run', logger: { warn: vi.fn() },
    dangerousActions: [
      { selector: '.driver', role: 'button', name: /Finish/g, class: 'submit' },
      { selector: '#custom', class: 'create-account' },
      { selector: '#native', class: 'sign-up' },
      { role: 'link', class: 'submit' },
    ],
  });
  for (const [target, actionClass] of [
    [page.getByRole('button', { name: 'Resend verification code' }), 'send-verification'],
    [page.getByRole('button', { name: 'Sign up' }), 'sign-up'],
    [page.getByRole('button', { name: 'Finish' }), 'submit'],
    [page.locator('#custom'), 'create-account'],
    [page.locator('#native'), 'submit'],
  ] as const) {
    await expect(guard(target, { kind: 'click' })).rejects.toMatchObject({ actionClass });
  }
  await expect(guard(page.getByRole('button', { name: 'Next' }), { kind: 'click' })).resolves.toBeUndefined();
  await page.setContent('<button>Continue</button><button role="link">Continue</button>');
  await expect(guard(page.getByRole('link'), { kind: 'click' })).rejects.toBeInstanceOf(GuardStop);
});

it('accepts live submit authorization once and scopes it to the target and operation', async () => {
  const { page } = await openFixture('/generic/form.html');
  const authority = createSubmitAuthority();
  const logger = { warn: vi.fn() };
  const guard = createActionGuard({ mode: 'live', logger, consumeAuthorization: authority.consume });
  const submit = page.locator('#submit');
  const click = { kind: 'click' } as const;
  await expect(guard(submit, click)).rejects.toThrow('Submit authorization required');
  await expect(guard(submit, click, {} as SubmitAuthorization)).rejects.toBeInstanceOf(GuardStop);
  await expect(guard(submit, click, await authority.issue(page.locator('#submit'), 'click')))
    .rejects.toBeInstanceOf(GuardStop);
  await expect(guard(submit, click, await authority.issue(submit, 'press:Enter'))).rejects.toBeInstanceOf(GuardStop);
  await expect(guard(submit, { kind: 'dblclick' }, await authority.issue(submit, 'dblclick')))
    .rejects.toThrow('Submit requires a single action');
  const token = await authority.issue(submit, 'click');
  await expect(createActionGuard({ mode: 'live', logger })(submit, click, token))
    .rejects.toBeInstanceOf(GuardStop);
  const results = await Promise.allSettled([guard(submit, click, token), guard(submit, click, token)]);
  expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
  await expect(guard(submit, click, token)).rejects.toBeInstanceOf(GuardStop);
  expect(await page.evaluate('window.__fixture.clicks')).toEqual(['submit']);
  await expect(guard(page.locator('#createAccount'), click)).resolves.toBeUndefined();
  const stale = await authority.issue(submit, 'click');
  await submit.evaluate((node) => node.replaceWith(node.cloneNode(true)));
  await expect(guard(submit, click, stale)).rejects.toBeInstanceOf(GuardStop);
  const previousDocument = await authority.issue(submit, 'click');
  await page.reload();
  await expect(guard(submit, click, previousDocument)).rejects.toBeInstanceOf(GuardStop);
});

it.each(['dry-run', 'live'] as const)('dispatches safe controls in %s mode', async (mode) => {
  const { page } = await openFixture('/generic/form.html');
  const guard = createActionGuard({ mode, logger: { warn: vi.fn() } });
  await page.locator('body').evaluate((body) => body.insertAdjacentHTML('beforeend', `
    <button type="button">Next</button><button type="button">Add</button>
    <button aria-haspopup="listbox">Open dropdown</button><input id="filter">
  `));
  await page.evaluate(`document.addEventListener('click', (event) => event.target.setAttribute('data-seen', 'yes'))`);
  for (const name of ['Next', 'Add', 'Open dropdown']) {
    const button = page.getByRole('button', { name });
    await guard(button, { kind: 'click' });
    expect(await button.getAttribute('data-seen')).toBe('yes');
  }
  await guard(page.locator('#filter'), { kind: 'press', key: 'Enter' });
  const checkbox = page.locator('#consent');
  await guard(checkbox, { kind: 'check' });
  expect(await checkbox.isChecked()).toBe(true);
  await guard(checkbox, { kind: 'uncheck' });
  expect(await checkbox.isChecked()).toBe(false);
  await guard(checkbox, { kind: 'setChecked', checked: true });
  expect(await checkbox.isChecked()).toBe(true);
  const select = page.locator('#country');
  const value = await select.locator('option').nth(1).getAttribute('value');
  expect(await guard(select, { kind: 'selectOption', value: value! })).toEqual([value]);
  await guard(checkbox, { kind: 'dispatchEvent', event: 'change', init: { bubbles: true } });
  await guard(page.getByRole('button', { name: 'Next' }), { kind: 'dblclick' });
});

it('guards direct form submission and synthetic activation', async () => {
  const page = await newPage();
  await page.setContent('<form><button type="button">Next</button></form>');
  await page.route('https://fixture.invalid/**', (route) => route.fulfill({ body: 'ok' }));
  const form = page.locator('form');
  const button = page.getByRole('button');
  const authority = createSubmitAuthority();
  const logger = { warn: vi.fn() };
  const dry = createActionGuard({ mode: 'dry-run', logger });
  const live = createActionGuard({ mode: 'live', logger, consumeAuthorization: authority.consume });
  const synthetic = { kind: 'dispatchEvent', event: 'click' } as const;
  await expect(dry(button, synthetic)).rejects.toMatchObject({ actionClass: 'submit' });
  await expect(live(button, synthetic, await authority.issue(button, 'dispatchEvent:click'))).resolves.toBeUndefined();
  await form.evaluate((node) => {
    node.setAttribute('action', 'https://fixture.invalid/form');
    node.setAttribute('target', 'sink');
    node.addEventListener('submit', (event: Event) => event.preventDefault());
    node.insertAdjacentHTML('afterend', '<iframe name="sink"></iframe>');
  });
  for (const kind of ['submit', 'requestSubmit'] as const) {
    await expect(dry(form, { kind })).rejects.toMatchObject({ actionClass: 'submit' });
    await expect(live(form, { kind }, await authority.issue(form, kind))).resolves.toBeUndefined();
  }
  const bad = { kind: 'requestSubmit' } satisfies BrowserAction;
  const token = await authority.issue(button, bad.kind);
  await expect(live(button, bad, token)).rejects.toThrow('Expected a form');
  await expect(live(button, bad, token)).rejects.toBeInstanceOf(GuardStop);
});

it('taps safe controls in a touch context', async () => {
  const page = await newPage({ hasTouch: true });
  await page.setContent('<button onclick="this.disabled = true">Next</button>');
  const button = page.getByRole('button');
  await createActionGuard({ mode: 'dry-run', logger: { warn: vi.fn() } })(button, { kind: 'tap' });
  expect(await button.isDisabled()).toBe(true);
});

it('refuses to dispatch when the locator resolves to a replacement element', async () => {
  const page = await newPage();
  await page.setContent('<button>Next</button>');
  const target = page.getByRole('button');
  vi.spyOn(target, 'ariaSnapshotJSON').mockImplementationOnce(async () => {
    await page.setContent('<button onclick="this.disabled = true">Submit</button>');
    return [{ role: 'button', name: 'Next' }];
  });
  const guard = createActionGuard({ mode: 'dry-run', logger: { warn: vi.fn() } });
  await expect(guard(target, { kind: 'click' })).rejects.toThrow('Action target changed');
  expect(await target.isDisabled()).toBe(false);
  await page.setContent('<button>Next</button><button>Submit</button>');
  await expect(guard(target, { kind: 'click' })).rejects.toThrow('Action target could not be verified');
});
