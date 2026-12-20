// [R48] The driver kit in a browser: a spec driver with a field map, button rules and a widget hook,
// and `apply new-driver`'s scaffold loading as a working driver that walks its own fixture to review.
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActionGuard } from '../../src/browser/guard.ts';
import { defineDriver, type KitDriver } from '../../src/drivers/kit/define.ts';
import { defineSpec, validateSpec } from '../../src/drivers/kit/spec.ts';
import { loadDriver } from '../../src/drivers/registry.ts';
import { ProfileSchema } from '../../src/profile/index.ts';
import { repoRoot, scaffoldDriver } from '../../src/scaffold/new-driver.ts';
import type { AtsDriver, FieldStatus, RunContext, StepResult } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const server = useFixtureServer();
const { openFixture, newPage } = useFixtureBrowser(server);

let temp: string;
beforeEach(async () => { temp = await mkdtemp(path.join(tmpdir(), 'ja-kit-')); });
afterEach(async () => { await rm(temp, { recursive: true, force: true }); });

function context(page: Page, driver: AtsDriver, data: Record<string, unknown>): RunContext {
  return {
    page, mode: 'dry-run', appId: 'app',
    guard: createActionGuard({ mode: 'dry-run', logger: { warn: vi.fn() }, dangerousActions: driver.dangerousActions }),
    target: { ats: driver.ats, jobId: '1', applyUrl: page.url() }, profile: ProfileSchema.parse(data),
  };
}

async function drive(driver: AtsDriver, ctx: RunContext) {
  const results: StepResult[] = [];
  for await (const result of driver.steps(ctx)) results.push(result);
  return results;
}

const statuses = (results: StepResult[]) => Object.fromEntries(results.flatMap((result) => result.kind === 'filled' ? result.fields : [])
  .map(({ label, key, status, reason }: FieldStatus) => [label ?? key, reason ? `${status}: ${reason}` : status]));

describe('[R48] a driver built from a spec', () => {
  const widget = vi.fn(async (ctx: { step: string }) => ({ key: 'primary skill', step: ctx.step, status: 'filled' as const }));
  const kit = (): KitDriver => defineDriver(defineSpec({
    ats: 'kit-test',
    name: 'Kit test',
    markers: { selectors: ['form#apply'] },
    fields: { labels: { 'I need visa sponsorship': 'workAuthorization.requiresSponsorship' } },
    pages: { review: ['#never-there'] },
    buttons: { final: ['Submit application'], dangerous: [{ class: 'submit', selector: '#send' }] },
    verificationSenders: [],
  }), { widgets: [{ selector: '#skill', fill: widget }], walk: { fillTimeoutMs: 2_000, timeoutMs: 3_000, idleMs: 200 } });

  it('fills through its field map, a widget hook, a select and the resume upload, then stops at review', async () => {
    const resume = path.join(temp, 'resume.pdf');
    await writeFile(resume, '%PDF-1.4 fake');
    const { page } = await openFixture('/unfamiliar/single.html');
    const driver = kit();
    expect(await driver.confirm(page)).toBe(true);
    const results = await drive(driver, context(page, driver, syntheticProfile({
      dummy: true, resume, address: { line1: '1 Example Way', city: 'Springfield', state: 'ON', postalCode: 'K1A 0B1', country: 'Canada' }, answers: { 'primary skill': 'Pipelines' },
    })));
    expect(results.at(-1)).toEqual({ kind: 'review', step: 'review' });
    expect(statuses(results)).toMatchObject({
      Country: 'filled', 'Primary skill': 'filled', Resume: 'filled', 'I need visa sponsorship': 'filled',
      'Earliest start date': 'skipped: custom control',
    });
    expect(widget).toHaveBeenCalledWith(expect.objectContaining({ step: 'apply-data-engineer' }), expect.anything(), 'Pipelines',
      expect.objectContaining({ label: 'Primary skill', kind: 'custom' }), 'primary skill');
    expect(await page.locator('#country').inputValue()).toBe('Canada');
    // The spec maps the box to "requires sponsorship: no": it is cleared, not left as the page had it.
    expect(await page.locator('#sponsor').isChecked()).toBe(false);
    expect(await page.locator('#resume').evaluate((input) => (input as unknown as { files: { name: string }[] }).files[0]?.name)).toBe('resume.pdf');
    expect(await page.evaluate('window.__fixture.clicks')).toEqual([]);
  });

  it('leaves the upload alone when the resume file is missing', async () => {
    const { page } = await openFixture('/unfamiliar/single.html');
    const driver = kit();
    const results = await drive(driver, context(page, driver, syntheticProfile({ dummy: true, resume: path.join(temp, 'gone.pdf') })));
    expect(statuses(results)).toMatchObject({ Resume: 'skipped: resume file not found' });
  });

  it('ends the walk where its review marker shows, clicking nothing more', async () => {
    const { page } = await openFixture('/unfamiliar/multi.html');
    // A spec that knows page 2 (with its LinkedIn field) is this portal's review page.
    const driver = defineDriver(defineSpec({
      ats: 'kit-review', name: 'Kit review', markers: { selectors: ['main'] }, pages: { review: ['#li'] },
      buttons: { dangerous: [{ class: 'submit', selector: '#send' }] }, verificationSenders: [],
    }), { walk: { timeoutMs: 3_000, idleMs: 200 } });
    const results = await drive(driver, context(page, driver, syntheticProfile({ dummy: true })));
    expect(results.map((result) => result.kind)).toEqual(['filled', 'filled', 'review']);
    expect(await page.evaluate('window.__fixture.clicks')).toEqual(['next']);
  });

  it('refuses its own final names in any mode', async () => {
    const driver = kit();
    expect(driver.dangerousActions).toContainEqual({ class: 'submit', name: /^\s*Submit application\s*$/i });
  });
});

describe('[R48] apply new-driver scaffolds a working stub', () => {
  it('loads as a valid driver and walks its own fixture to review without submitting', async () => {
    // The scaffold in a scratch checkout that shares the real kit.
    await mkdir(path.join(temp, 'src', 'drivers'), { recursive: true });
    await symlink(path.join(repoRoot, 'src', 'drivers', 'kit'), path.join(temp, 'src', 'drivers', 'kit'), 'dir');
    await scaffoldDriver('acme-hire', temp);
    const driver = await loadDriver('acme-hire', path.join(temp, 'src', 'drivers')) as KitDriver;
    expect(validateSpec(driver.spec)).toMatchObject({ ok: true });
    expect(driver.matches(new URL('https://jobs.acme-hire.example/widgets/jobs/42'))).toBe(true);
    expect(driver.matches(new URL('https://jobs.acme-hire.example/widgets/jobs/42')) && driver.spec.urls!.target('jobs.acme-hire.example', ['widgets', '42'], new URLSearchParams()))
      .toMatchObject({ tenant: 'widgets', jobId: '42', applyUrl: 'https://jobs.acme-hire.example/widgets/jobs/42' });

    const page = await newPage();
    await page.goto(pathToFileURL(path.join(temp, 'test', 'fixtures', 'acme-hire', 'apply.html')).href);
    expect(await driver.confirm(page)).toBe(true);
    const results = await drive(driver, context(page, driver, syntheticProfile({ dummy: true })));
    expect(results.at(-1)).toEqual({ kind: 'review', step: 'review' });
    expect(statuses(results)).toEqual({ 'First name': 'filled', 'Last name': 'filled', Email: 'filled' });
    expect(await page.locator('#first-name').inputValue()).toBe('Taylor');
    expect(driver.dangerousActions).toEqual([{ class: 'submit', selector: '#acme-hire-submit' }]);
  });
});
