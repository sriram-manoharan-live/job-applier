import type { Locator } from 'playwright';
import { expect, it, vi } from 'vitest';
import { createSubmitAuthority } from '../../src/browser/authorization.ts';
import { createActionGuard } from '../../src/browser/guard.ts';

// Execute the serialized Playwright callbacks in Node as well as exercising them
// in Chromium integration tests. Node coverage cannot see the browser process.
function fixture(options: {
  tagName?: string;
  type?: string;
  form?: boolean;
  attached?: boolean;
  decorated?: boolean;
} = {}) {
  const submit = vi.fn();
  const requestSubmit = vi.fn();
  const form = options.form ? {} : null;
  const node = {
    isConnected: options.attached ?? true,
    tagName: options.tagName ?? 'BUTTON',
    type: options.type ?? 'button',
    textContent: options.decorated ? null : 'Next',
    getAttribute: (name: string) => options.decorated && name === 'aria-labelledby' ? 'label blank missing' : null,
    closest: (selector: string) => selector === 'form' ? form : null,
    querySelector: () => null,
    ownerDocument: {
      getElementById: (id: string) => id === 'missing' ? null : { textContent: id === 'label' ? ' Finish ' : null },
      defaultView: { HTMLFormElement: { prototype: { submit, requestSubmit } } },
    },
  };
  const handle = {
    evaluate: vi.fn(async (fn: (item: unknown, argument: unknown) => unknown, argument: unknown): Promise<unknown> =>
      fn(node, argument === handle ? node : argument)),
    dispose: vi.fn(),
    click: vi.fn(),
    press: vi.fn(),
  };
  const locator = {
    elementHandle: vi.fn().mockResolvedValue(handle),
    ariaSnapshotJSON: vi.fn().mockResolvedValue([]),
    evaluate: async (fn: (item: unknown, argument: unknown) => unknown) => fn(node, node),
  };
  return { locator: locator as unknown as Locator, handle, submit, requestSubmit };
}

it('classifies native submit controls and refuses detached targets', async () => {
  const guard = createActionGuard({ mode: 'dry-run', logger: { warn: vi.fn() } });
  for (const [tagName, type] of [['INPUT', 'submit'], ['INPUT', 'image'], ['BUTTON', 'submit']] as const) {
    const { locator } = fixture({ tagName, type, form: true });
    await expect(guard(locator, { kind: 'click' })).rejects.toMatchObject({ actionClass: 'submit' });
  }
  const checkbox = fixture({ tagName: 'INPUT', type: 'checkbox', form: true });
  await guard(checkbox.locator, { kind: 'press', key: 'Space' });
  expect(checkbox.handle.press).toHaveBeenCalled();
  await expect(guard(fixture({ attached: false }).locator, { kind: 'click' }))
    .rejects.toThrow('Action target changed');
});

it('uses labelled text with exact driver names and ignores selectors that do not match', async () => {
  const { locator, handle } = fixture({ decorated: true });
  const guard = createActionGuard({
    mode: 'dry-run', logger: { warn: vi.fn() },
    dangerousActions: [
      { selector: '.missing', class: 'submit' },
      { role: 'link', class: 'submit' },
      { name: 'Finish', class: 'sign-up' },
    ],
  });
  await expect(guard(locator, { kind: 'click' })).rejects.toMatchObject({ actionClass: 'sign-up' });
  expect(handle.click).not.toHaveBeenCalled();
});

it('dispatches the authorized form method and binds press authorization to its key', async () => {
  const authority = createSubmitAuthority();
  const guard = createActionGuard({
    mode: 'live', logger: { warn: vi.fn() }, consumeAuthorization: authority.consume,
  });
  const form = fixture({ tagName: 'FORM' });
  await guard(form.locator, { kind: 'submit' }, await authority.issue(form.locator, 'submit'));
  await guard(form.locator, { kind: 'requestSubmit' }, await authority.issue(form.locator, 'requestSubmit'));
  expect(form.submit).toHaveBeenCalledOnce();
  expect(form.requestSubmit).toHaveBeenCalledOnce();
  const input = fixture({ tagName: 'INPUT', type: 'text', form: true });
  await guard(input.locator, { kind: 'press', key: 'Enter' }, await authority.issue(input.locator, 'press:Enter'));
  expect(input.handle.press).toHaveBeenCalledOnce();
  const wrong = fixture();
  await expect(guard(wrong.locator, { kind: 'submit' }, await authority.issue(wrong.locator, 'submit')))
    .rejects.toThrow('Expected a form');
  const unavailable = await authority.issue(form.locator, 'submit');
  form.handle.evaluate.mockImplementationOnce(form.handle.evaluate.getMockImplementation()!).mockImplementationOnce(
    async () => { throw new Error('Target document was replaced'); },
  );
  await expect(guard(form.locator, { kind: 'submit' }, unavailable)).rejects.toThrow('Submit authorization required');
});
