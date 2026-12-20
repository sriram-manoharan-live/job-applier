// SRI-124: the profile's values, never browser autofill or a site's "autofill from resume". Every text field the
// tool filled is read back after each page and before review, filled again when the page changed it, and fields
// the site prefilled that the profile did not fill are reported by label (never value).
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActionGuard } from '../../src/browser/guard.ts';
import { detect } from '../../src/detect/index.ts';
import ashby from '../../src/drivers/ashby/index.ts';
import { loadDriver } from '../../src/drivers/registry.ts';
import { run, type EngineDeps } from '../../src/engine/run.ts';
import { attachLedger, ledgerOf, prefilledBySite, verifyFilled } from '../../src/fill/ledger.ts';
import { parseProfile, ProfileSchema } from '../../src/profile/index.ts';
import { applicationId } from '../../src/state/index.ts';
import type { AtsDriver, AtsTarget, FieldStatus, RunContext, StepResult } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const server = useFixtureServer();
const { openFixture } = useFixtureBrowser(server);

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'ja-recheck-'));
  vi.stubEnv('JOB_APPLIER_HOME', home);
  await writeFile(path.join(home, 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

/** A dummy profile, so nothing here can ever act for real. */
const ashbyProfile = () => syntheticProfile({
  dummy: true,
  person: { firstName: 'Zebulon', lastName: 'Quillfeather' },
  contact: { email: 'zeb@quill.example', phone: '+1 555-0142' },
  pronouns: 'They/them',
  location: 'Springfield, Exampleland',
  links: { linkedin: 'https://quill.example/in/zebulon' },
  resume: path.join(home, 'resume.pdf'),
  answers: { 'why do you want to work here': 'It fits what I build.', 'which languages do you work in': ['TypeScript', 'Go'] },
});
const genericProfile = () => syntheticProfile({ dummy: true });

async function drive(driver: AtsDriver, ctx: RunContext): Promise<StepResult[]> {
  const results: StepResult[] = [];
  for await (const result of driver.steps(ctx)) results.push(result);
  return results;
}

function context(page: Page, driver: AtsDriver, target: AtsTarget, profile: unknown): RunContext {
  const guard = createActionGuard({ mode: 'dry-run', logger: { warn: () => undefined }, dangerousActions: driver.dangerousActions });
  attachLedger(guard);
  return { page, guard, target, mode: 'dry-run', appId: 'app', profile: ProfileSchema.parse(profile) };
}

const stored = async (appId: string) => JSON.parse(await readFile(path.join(home, 'applications', appId, 'state.json'), 'utf8')) as {
  fields: FieldStatus[]; prefilled?: string[];
};
const stepsLog = (appId: string) => readFile(path.join(home, 'applications', appId, 'steps.log'), 'utf8');

const ashbyTarget = (query = ''): AtsTarget =>
  ({ ats: 'ashby', boardToken: 'fixtureco', jobId: 'job-1', applyUrl: `${server().origin}/ashby/application.html${query}` });
const genericTarget = (): AtsTarget => ({ ats: 'generic', jobId: 'g-fixture', applyUrl: server().url('/unfamiliar/prefilled.html') });

describe('the read-back against the page, in the browser', () => {
  it('fills the profile email over a prefilled one, catches an autofill rewrite and names what the site prefilled', async () => {
    const { page } = await openFixture('/unfamiliar/prefilled.html');
    const driver = (await loadDriver('generic'))!;
    const ctx = context(page, driver, genericTarget(), genericProfile());
    const ledger = ledgerOf(ctx.guard)!;
    // Stop after the page is filled: the walker yields it before anything else happens.
    for await (const result of driver.steps(ctx)) if (result.kind === 'filled') break;
    // The phone's change event made the page rewrite the email after the tool had filled it.
    expect(await page.locator('#mail').inputValue()).toBe('autofill@example.net');
    expect(await verifyFilled(ledger)).toEqual({ corrected: ['email'], failed: [] });
    expect(await page.locator('#mail').inputValue()).toBe('taylor@example.com');
    // Nothing more to correct: a second read-back changes nothing.
    expect(await verifyFilled(ledger)).toEqual({ corrected: [], failed: [] });
    // Only the field the profile did not fill and the site did: not the empty textarea, not the hidden token.
    expect(await prefilledBySite(page, ledger)).toEqual(['Referral code']);
    expect(await page.locator('#ref').inputValue()).toBe('SITECODE-1234');
  });

  it('puts back name, email and phone that an Ashby-style resume parse overwrote after the fill', async () => {
    const { page } = await openFixture('/ashby/application.html');
    const ctx = context(page, ashby, ashbyTarget(''), ashbyProfile());
    const results = await drive(ashby, ctx);
    expect(results.at(-1)).toMatchObject({ kind: 'review' });
    expect(await page.locator('#_systemfield_email').inputValue()).toBe('zeb@quill.example');
    // The parse result lands late, after the driver's own reconcile has finished.
    await page.evaluate('window.__fixture.sweep()');
    expect(await page.locator('#_systemfield_email').inputValue()).toBe('parsed@example.invalid');
    const check = await verifyFilled(ledgerOf(ctx.guard)!);
    expect(check.failed).toEqual([]);
    expect(check.corrected.sort()).toEqual(['email', 'name', 'phone']);
    expect(await page.locator('#_systemfield_name').inputValue()).toBe('Zebulon Quillfeather');
    expect(await page.locator('#_systemfield_email').inputValue()).toBe('zeb@quill.example');
    expect(await page.locator('#phone').inputValue()).toBe('+1 555-0142');
    // The page's own state took the refill, not just the DOM.
    expect(await page.evaluate('window.__fixture.model._systemfield_email')).toBe('zeb@quill.example');
    expect(await prefilledBySite(page, ledgerOf(ctx.guard))).toEqual([]);
  });
});

// Each case launches the real browser through the engine.
describe('the read-back through the engine', { timeout: 180_000 }, () => {
  const deps = (target: AtsTarget): Partial<EngineDeps> => ({
    resolve: async () => target,
    getJobHints: async () => ({ open: 'unknown', expectedQuestions: [] }),
    detect: (page, options) => detect(page, { ...options, timeoutMs: 1_000 }),
    acquireLock: async () => async () => undefined,
  });
  const apply = async (target: AtsTarget, profile: Record<string, unknown>) => {
    const file = path.join(home, 'profile.json');
    await writeFile(file, JSON.stringify(profile), { mode: 0o600 });
    return run(target.applyUrl, { until: 'review', mode: 'dry-run', headless: true, profile: parseProfile(profile, file) }, deps(target));
  };

  it('corrects the email the page rewrote, logs only the key, and reports the site-prefilled field by label', async () => {
    const outcome = await apply(genericTarget(), genericProfile());
    expect(outcome).toMatchObject({ kind: 'review', step: 'review' });
    expect(outcome.message).toContain('Email: filled (changed by the page, filled again from your profile)');
    expect(outcome.message).toContain('Prefilled by the site, not from your profile (check these):\n  Referral code');
    const appId = applicationId({ ats: 'generic', jobId: 'g-fixture' });
    const state = await stored(appId);
    expect(state.fields.find(({ key }) => key === 'email')).toMatchObject({ status: 'filled', corrected: true });
    expect(state.prefilled).toEqual(['Referral code']);
    const log = await stepsLog(appId);
    expect(log.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>))
      .toContainEqual(expect.objectContaining({ fieldKey: 'email', status: 'corrected' }));
    for (const value of ['autofill@example.net', 'site-prefill@example.net', 'SITECODE-1234', 'taylor@example.com']) {
      expect(log + JSON.stringify(state) + outcome.message).not.toContain(value);
    }
  });
});
