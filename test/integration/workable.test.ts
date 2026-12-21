import { expect, it, vi } from 'vitest';
import { createActionGuard } from '../../src/browser/guard.ts';
import { detect } from '../../src/detect/index.ts';
import driver from '../../src/drivers/workable/index.ts';
import { ProfileSchema } from '../../src/profile/index.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const server = useFixtureServer();
const { openFixture } = useFixtureBrowser(server);

async function dryRun(query: string, answers = {}, resume: string | null = 'test/fixtures/workable/sample.txt') {
  const { page } = await openFixture('/workable/apply.html' + query);
  expect(await detect(page, { timeoutMs: 10_000 })).toMatchObject({ kind: 'detected', ats: 'workable' });
  expect(await driver.confirm(page)).toBe(true);
  const results = [];
  for await (const result of driver.steps({
    page, mode: 'dry-run', appId: 'app',
    guard: createActionGuard({ mode: 'dry-run', logger: { warn: vi.fn() }, dangerousActions: driver.dangerousActions }),
    target: { ats: 'workable', tenant: 'mockco', jobId: 'ABC1234567', applyUrl: page.url() },
    profile: ProfileSchema.parse(syntheticProfile({ dummy: true, answers, resume: resume ?? undefined })),
  })) results.push(result);
  expect(server().requests.filter(request => request.method === 'POST')).toEqual([]);
  return { page, outcome: results.at(-1), actions: await page.evaluate('window.actions') };
}

it.each([['', 0], ['?multi', 1], ['?multi&validate', 2]] as const)(
  '[R49] Workable %s reconciles parsed values and reaches review safely', async (query, count) => {
    const { page, outcome, actions } = await dryRun(query, { 'why do you want to join us': 'Curiosity' });
    expect(outcome).toMatchObject({ kind: 'review' });
    expect(actions).toEqual(Array(count).fill('Next'));
    expect(await page.locator('#firstname').inputValue()).toBe('Taylor');
    expect(await page.locator('[name=resume]').inputValue()).toContain('sample.txt');
    expect(await page.locator('[name=QA_1]').first().isChecked()).toBe(true);
    expect(await page.locator('[name=gender]').inputValue()).toBe('Decline');
    expect(await page.locator('textarea').inputValue()).toBe('Curiosity');
  });

it.each(['', 'missing-resume.pdf'])('[R49] Workable requests a missing required answer without an upload (%s)', async resume => {
  const { outcome, actions } = await dryRun('', {}, resume || null);
  expect(outcome).toMatchObject({ kind: 'needs-input' });
  expect(actions).toEqual([]);
});

it('[R49] Workable stops at the filled account wall without creating or verifying', async () => {
  const { page, outcome, actions } = await dryRun('?account');
  expect(outcome).toMatchObject({ kind: 'blocked', reason: 'account-required' });
  expect(await page.locator('#account-email').inputValue()).toBe('taylor@example.com');
  expect(actions).toEqual([]);
});
