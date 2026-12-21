import { describe, expect, it, vi } from 'vitest';
import { detectChallenge } from '../../src/browser/challenge.ts';
import { createActionGuard } from '../../src/browser/guard.ts';
import { detect } from '../../src/detect/index.ts';
import { loadDriver } from '../../src/drivers/registry.ts';
import { ProfileSchema } from '../../src/profile/index.ts';
import type { StepResult } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const server = useFixtureServer();
const { openFixture } = useFixtureBrowser(server);

async function drive(ats: string, query: string) {
  const { page } = await openFixture('/' + ats + '/apply.html?' + query);
  const driver = (await loadDriver(ats))!;
  expect(await detect(page)).toMatchObject({ kind: 'detected', ats });
  expect(await driver.confirm(page)).toBe(true);
  const results: StepResult[] = [];
  for await (const result of driver.steps({
    page, mode: 'dry-run', appId: 'app',
    guard: createActionGuard({ mode: 'dry-run', logger: { warn: vi.fn() }, dangerousActions: driver.dangerousActions }),
    target: { ats: driver.ats, jobId: '1', applyUrl: page.url() },
    profile: ProfileSchema.parse(syntheticProfile({ dummy: true })),
  })) results.push(result);
  expect(server().requests.filter(request => request.method === 'POST')).toEqual([]);
  return { results, clicks: await page.evaluate<string[]>('window.clicks') };
}

describe.each(['bamboohr', 'recruitee', 'teamtailor', 'rippling'])('[R49] %s', (ats) => {
  it.each(['', 'multi', 'multi&validate', 'multi&wall'])('fills before stopping safely on %s', async query => {
    const { results, clicks } = await drive(ats, query);
    expect(results.at(-1)).toMatchObject(query.includes('wall')
      ? { kind: 'blocked', reason: 'account-required' } : { kind: 'review' });
    expect(results.flatMap(step => step.kind === 'filled' ? step.fields : []))
      .toContainEqual(expect.objectContaining({ label: 'Email', status: 'filled' }));
    expect(clicks).toEqual(query.includes('validate') ? ['Next', 'Next'] : query ? ['Next'] : []);
  });
});

it('[R49] does not claim an unbranded form or a Rippling newsletter', async () => {
  const { page } = await openFixture('/rippling/apply.html');
  const driver = (await loadDriver('rippling'))!;
  await page.setContent('<form><input type=email><input type=file></form>');
  expect(await driver.confirm(page)).toBe(false);
  await page.setContent('<footer><a href="https://www.rippling.com/">Rippling</a></footer><form><input type=email></form>');
  expect(await driver.confirm(page)).toBe(false);
});

it('[R49] stops on the captured Rippling challenge before touching a form', async () => {
  const { page } = await openFixture('/rippling/challenge.html');
  expect(await detectChallenge(page)).toBe('challenge');
  expect(await (await loadDriver('rippling'))!.confirm(page)).toBe(false);
});

it('[R49] only opens the BambooHR posting form', async () => {
  const { results, clicks } = await drive('bamboohr', 'open');
  expect(clicks).toEqual(['Apply for This Job']);
  expect(results.at(-1)).toMatchObject({ kind: 'review' });
  expect((await drive('bamboohr', 'open-failed')).results.at(-1)).toMatchObject({ kind: 'blocked' });
});
