/** Each driver hands the shared submitter its own submit control (R17); without one on the page, nothing is clicked. */
import type { Page } from 'playwright';
import { expect, it, vi } from 'vitest';
import ashby from '../../../src/drivers/ashby/index.ts';
import greenhouse from '../../../src/drivers/greenhouse/index.ts';
import jobvite from '../../../src/drivers/jobvite/index.ts';
import lever from '../../../src/drivers/lever/index.ts';
import smartrecruiters from '../../../src/drivers/smartrecruiters/index.ts';
import workday from '../../../src/drivers/workday/index.ts';
import type { SubmitContext } from '../../../src/types.ts';

it.each([
  ['greenhouse', greenhouse, 'locator', 'form#application-form button[type=submit]'],
  ['ashby', ashby, 'locator', '.ashby-application-form-submit-button'],
  ['workday', workday, 'locator', '[data-automation-id="bottom-navigation-next-button"]'],
  ['lever', lever, 'locator', 'form#application-form #btn-submit'],
  ['smartrecruiters', smartrecruiters, 'locator', '[data-test="oneclick-submit"]'],
  ['jobvite', jobvite, 'getByRole', 'button'],
] as const)('%s looks for its own submit control and asks for no token when it is absent', async (_name, driver, method, selector) => {
  const missing = { first: () => missing, visible: () => missing, isVisible: async () => false };
  const page = { locator: vi.fn(() => missing), getByRole: vi.fn(() => missing) } as unknown as Page;
  const authorize = vi.fn();
  const guard = vi.fn();
  const ctx = { page, guard, authorize } as unknown as SubmitContext;
  expect(await driver.submitApplication!(ctx)).toEqual({ kind: 'failed', detail: 'The submit button is not on the page.' });
  expect((page as unknown as Record<string, ReturnType<typeof vi.fn>>)[method]).toHaveBeenCalledWith(selector, ...(method === 'locator' && _name === 'workday' ? [{ hasText: /\bsubmit\b/i }] : method === 'getByRole' ? [expect.anything()] : []));
  expect(authorize).not.toHaveBeenCalled();
  expect(guard).not.toHaveBeenCalled();
});
