// [R49] The SmartRecruiters driver in Chromium against its fixtures: from the posting page into the
// oneclick form, single and multi-page flows (with validation after Next) to review, the privacy
// consent asked once per company, the profile import never used, an account wall that stops the run,
// and Submit that is never pressed.
import type { Page } from 'playwright';
import { describe, expect, it, vi } from 'vitest';
import { createActionGuard } from '../../src/browser/guard.ts';
import { confirmAts, detect } from '../../src/detect/index.ts';
import smartrecruiters, { consentKey } from '../../src/drivers/smartrecruiters/index.ts';
import { loadDriver } from '../../src/drivers/registry.ts';
import { ProfileSchema } from '../../src/profile/index.ts';
import type { FieldStatus, RunContext, StepResult } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const server = useFixtureServer();
const { openFixture } = useFixtureBrowser(server);

const company = 'Quillfeather';
const candidate = (overrides: Record<string, unknown> = {}) => syntheticProfile({
  dummy: true, answers: { [consentKey(company)]: true }, ...overrides,
});

function context(page: Page, data = candidate()): RunContext {
  return {
    page, mode: 'dry-run', appId: 'app',
    guard: createActionGuard({ mode: 'dry-run', logger: { warn: vi.fn() }, dangerousActions: smartrecruiters.dangerousActions }),
    target: { ats: 'smartrecruiters', boardToken: company, jobId: '743999912345678', applyUrl: page.url() },
    profile: ProfileSchema.parse(data),
  };
}

async function drive(ctx: RunContext) {
  const results: StepResult[] = [];
  for await (const result of smartrecruiters.steps(ctx)) results.push(result);
  return results;
}

const fields = (results: StepResult[]): FieldStatus[] => results.flatMap((result) => result.kind === 'filled' ? result.fields : []);
const byLabel = (results: StepResult[]) =>
  Object.fromEntries(fields(results).map(({ label, key, status, reason }) => [label ?? key, reason ? `${status}: ${reason}` : status]));
const clicks = (page: Page) => page.evaluate<string[]>('window.__fixture.clicks');
const posts = () => server().requests.filter((request) => request.method === 'POST');
const privacy = 'I consent to the processing of my personal data as described in the Privacy Policy';

describe('[R49] the SmartRecruiters driver', () => {
  it('is a registered driver for SmartRecruiters URLs only', async () => {
    const driver = (await loadDriver('smartrecruiters'))!;
    expect(driver.ats).toBe('smartrecruiters');
    expect(driver.matches(new URL('https://jobs.smartrecruiters.com/Acme/743999912345678-engineer'))).toBe(true);
    expect(driver.matches(new URL('https://jobs.lever.co/Acme/743999912345678'))).toBe(false);
  });

  it('detects the posting page and the oneclick form as SmartRecruiters', async () => {
    const posting = (await openFixture('/smartrecruiters/posting.html')).page;
    expect(await detect(posting, { timeoutMs: 8_000 })).toMatchObject({ kind: 'detected', ats: 'smartrecruiters', via: 'page' });
    expect(await confirmAts(posting, 'smartrecruiters')).toBe(true);
    const form = (await openFixture('/smartrecruiters/oneclick-ui/apply.html')).page;
    expect(await detect(form, { timeoutMs: 8_000 })).toMatchObject({ kind: 'detected', ats: 'smartrecruiters' });
  });

  it('opens the form from the posting page, fills it from the profile and stops at review without submitting', async () => {
    const { page } = await openFixture('/smartrecruiters/posting.html');
    const results = await drive(context(page));
    expect(results.at(-1)).toEqual({ kind: 'review', step: 'review' });
    expect(byLabel(results)).toMatchObject({
      start: 'skipped: opened the application form',
      'First name': 'filled', 'Last name': 'filled', 'Email': 'filled', 'Phone number': 'filled',
      'Are you authorized to work in the United States?': 'filled',
      [privacy]: 'filled',
      'Why do you want to join us?': 'skipped: no answer',
    });
    expect(page.url()).toMatch(/\/oneclick-ui\/apply\.html$/);
    expect(await page.locator('#first').inputValue()).toBe('Taylor');
    expect(await page.locator('#privacy').isChecked()).toBe(true);
    // The profile import and Submit were never pressed; nothing was sent.
    expect(await clicks(page)).toEqual([]);
    expect(posts()).toEqual([]);
  });

  it('works on the oneclick page directly, without the first step', async () => {
    const { page } = await openFixture('/smartrecruiters/oneclick-ui/apply.html');
    const results = await drive(context(page));
    expect(results.at(-1)).toEqual({ kind: 'review', step: 'review' });
    expect(byLabel(results)).not.toHaveProperty('start');
    expect(await clicks(page)).toEqual([]);
  });

  it('asks the privacy consent first time, naming the company, and fills nothing the candidate has not answered', async () => {
    const { page } = await openFixture('/smartrecruiters/oneclick-ui/apply.html');
    const results = await drive(context(page, candidate({ answers: {} })));
    expect(results.at(-1)).toMatchObject({
      kind: 'needs-input',
      questions: [{ key: consentKey(company), label: privacy, type: 'checkbox', required: true }],
    });
    expect(await page.locator('#privacy').isChecked()).toBe(false);
    expect(posts()).toEqual([]);
  });

  it('does not reuse another company\'s consent', async () => {
    const { page } = await openFixture('/smartrecruiters/oneclick-ui/apply.html');
    const results = await drive(context(page, candidate({ answers: { [consentKey('Elsewhere')]: true } })));
    expect(results.at(-1)).toMatchObject({ kind: 'needs-input', questions: [{ key: consentKey(company) }] });
    expect(await page.locator('#privacy').isChecked()).toBe(false);
  });

  it('leaves a declined consent unticked and stops at review for the candidate', async () => {
    const { page } = await openFixture('/smartrecruiters/oneclick-ui/apply.html');
    const results = await drive(context(page, candidate({ answers: { [consentKey(company)]: false } })));
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(byLabel(results)[privacy]).toBe('mismatch: privacy consent not given: tick it yourself');
    expect(await page.locator('#privacy').isChecked()).toBe(false);
  });

  it('walks the multi-step form to review: personal information, screening, consent', async () => {
    const { page } = await openFixture('/smartrecruiters/oneclick-ui/multi.html');
    const results = await drive(context(page));
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    // One filled step per page, the review page's (nothing to fill) included.
    expect(results.map(({ kind }) => kind)).toEqual(['filled', 'filled', 'filled', 'filled', 'review']);
    expect(byLabel(results)).toMatchObject({
      'First name': 'filled', 'Email': 'filled', 'Are you authorized to work in the United States?': 'filled', [privacy]: 'filled',
    });
    expect(await clicks(page)).toEqual(['next', 'next', 'next']);
    expect(posts()).toEqual([]);
  });

  it('survives a validation error after Next: the screening answer is refilled', async () => {
    const { page } = await openFixture('/smartrecruiters/oneclick-ui/multi.html?inject=2');
    const results = await drive(context(page));
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(await page.locator('[data-test="oneclick-review"]').isVisible()).toBe(true);
    // The first Next on the screening page was rejected, so it was pressed once more.
    expect((await clicks(page)).filter((name) => name === 'next').length).toBe(4);
    expect(posts()).toEqual([]);
  });

  it('asks the consent on its own page of the multi-step form', async () => {
    const { page } = await openFixture('/smartrecruiters/oneclick-ui/multi.html');
    const results = await drive(context(page, candidate({ answers: {} })));
    expect(results.at(-1)).toMatchObject({ kind: 'needs-input', questions: [{ key: consentKey(company) }] });
    expect(await page.locator('#privacy').isChecked()).toBe(false);
    expect(await clicks(page)).toEqual(['next', 'next']);
  });

  it('stops at a SmartProfile sign-in wall without typing a password or clicking anything', async () => {
    const { page } = await openFixture('/smartrecruiters/oneclick-ui/account-wall.html');
    const results = await drive(context(page));
    expect(results.at(-1)).toMatchObject({ kind: 'blocked', reason: 'account-required' });
    expect(await page.locator('#pass').inputValue()).toBe('');
    expect(await page.locator('#user').inputValue()).toBe('');
    expect(await clicks(page)).toEqual([]);
  });

  it('stops when the apply link does not open the application', async () => {
    const { page } = await openFixture('/smartrecruiters/posting.html');
    await page.evaluate("document.querySelector('a[data-test=apply-link]').setAttribute('href', '#')");
    const results = await drive(context(page));
    expect(results).toEqual([{ kind: 'blocked', reason: 'login-required', detail: expect.stringContaining('did not open the application') }]);
  }, 30_000);

  it('goes straight to the kit when the page has neither form nor apply link', async () => {
    const { page } = await openFixture('/detect/plain.html');
    const results = await drive(context(page));
    expect(fields(results)).toEqual([]);
    expect(posts()).toEqual([]);
  });
});
