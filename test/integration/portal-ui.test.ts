/* eslint-disable @typescript-eslint/no-explicit-any -- JSON files are asserted on loosely */
import { spawn } from 'node:child_process';
import { fileSource } from '../../src/profile/index.ts';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { Page } from 'playwright';
import { afterEach, describe, expect, inject, it, vi } from 'vitest';
import { launchBrowser } from '../../src/browser/launcher.ts';
import { commandRegistry } from '../../src/cli/commands/index.ts';
import { createRunCommand } from '../../src/cli/commands/run.ts';
import { main } from '../../src/cli/main.ts';
import { detect } from '../../src/detect/index.ts';
import { loadDriver } from '../../src/drivers/registry.ts';
import type { EngineDeps } from '../../src/engine/run.ts';
import { createLogger, memorySink } from '../../src/log/index.ts';
import { JobRunner, startPortal, type Portal } from '../../src/portal/index.ts';
import type { Spawner } from '../../src/portal/jobs.ts';
import { applicationId } from '../../src/state/index.ts';
import { Tracker } from '../../src/tracker/index.ts';
import type { AtsTarget } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { fakeChild, QUESTIONS, seedHome, type Seeded } from '../unit/portal/helpers.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

// The portal's editor and resume flow in a real browser (R39): the page as the candidate uses it.

const { newPage } = useFixtureBrowser();
const CHILD = fileURLToPath(new URL('../support/portal-resume-child.ts', import.meta.url));

let portal: Portal | undefined;
let seeded: Seeded;
afterEach(async () => {
  await portal?.close();
  portal = undefined;
  vi.unstubAllEnvs();
  await rm(seeded.home.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const onDisk = async () => JSON.parse(await readFile(seeded.profilePath, 'utf8')) as Record<string, any>;

/** The portal over a seeded home, its runs faked; the page signed in through the one-time link. */
async function openPortal(options: {
  questions?: typeof QUESTIONS; resume?: boolean; runner?: JobRunner; profile?: Record<string, unknown>;
} = {}) {
  seeded = await seedHome(options.questions);
  if (options.profile) await writeFile(seeded.profilePath, JSON.stringify(options.profile), { mode: 0o600 });
  if (options.resume) await writeFile(path.join(seeded.home.root, 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
  const child = fakeChild();
  const spawner = vi.fn<Spawner>(() => child.child);
  const log = memorySink();
  portal = await startPortal({
    home: seeded.home, profileSource: fileSource(seeded.profilePath), mode: 'dry-run', headless: true,
    runner: options.runner ?? new JobRunner({ spawn: spawner }), logger: createLogger({ sink: log }),
  });
  const page = await newPage({ baseURL: portal.origin });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(portal.url);
  await page.getByText(/tracked application/).waitFor();
  return { page, child, spawner, log, errors };
}

/** Opens an application's detail the way a link does: by the page's address. */
const openApplication = async (page: Page, appId: string) => {
  await page.evaluate(`location.hash = '#/applications/${appId}'`);
  await page.locator('#detail-heading').waitFor();
};

const openProfile = async (page: Page) => {
  await page.getByRole('link', { name: 'Profile' }).click();
  await page.locator('#field-person-firstName').waitFor();
};

describe('the profile editor', () => {
  it('edits a field and saves it: written 0600 with a backup, shown again after a reload', async () => {
    const { page, errors } = await openPortal();
    await openProfile(page);
    await expect.poll(() => page.locator('#field-person-firstName').inputValue()).toBe('Taylor');
    await page.locator('#field-pronouns').fill('they/them');
    await page.getByRole('button', { name: 'Add experience' }).click();
    await page.locator('#field-experience-0-title').fill('Engineer');
    await page.locator('#field-experience-0-company').fill('Example Corp');
    await page.locator('#field-experience-0-start').fill('2020-01');
    await page.locator('#field-skills').fill('Go\nRust');
    await page.getByRole('button', { name: 'Save profile' }).click();
    // SRI-124: every change is confirmed before it is written.
    await page.getByRole('button', { name: 'Save these changes' }).click();
    await page.getByText('Profile saved.').waitFor();
    expect(await onDisk()).toEqual({
      ...syntheticProfile(), pronouns: 'they/them', skills: ['Go', 'Rust'], education: [],
      experience: [{ title: 'Engineer', company: 'Example Corp', start: '2020-01' }],
    });
    expect((await stat(seeded.profilePath)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(`${seeded.profilePath}.bak`, 'utf8'))).toEqual(syntheticProfile());
    await page.reload();
    await openProfile(page);
    await expect.poll(() => page.locator('#field-pronouns').inputValue()).toBe('they/them');
    await expect.poll(() => page.locator('#field-experience-0-company').inputValue()).toBe('Example Corp');
    // Removing the row and saving drops it.
    await page.getByRole('button', { name: 'Remove experience' }).click();
    await page.getByRole('button', { name: 'Save profile' }).click();
    // SRI-124: every change is confirmed before it is written.
    await page.getByRole('button', { name: 'Save these changes' }).click();
    await page.getByText('Profile saved.').waitFor();
    expect((await onDisk())['experience']).toEqual([]);
    expect(errors).toEqual([]);
  });

  it('shows a validation error next to the field and keeps the stored profile', async () => {
    const { page, log } = await openPortal();
    await openProfile(page);
    await expect.poll(() => page.locator('#field-contact-email').inputValue()).toBe('taylor@example.com');
    await page.locator('#field-contact-email').fill('not-an-email-SECRET');
    await page.locator('#field-person-lastName').fill('');
    await page.getByRole('button', { name: 'Save profile' }).click();
    // SRI-124: every change is confirmed before it is written.
    await page.getByRole('button', { name: 'Save these changes' }).click();
    const alert = page.locator('#profile-errors');
    await alert.getByText('contact.email: expected an email address').waitFor();
    await alert.getByText('person.lastName: required').waitFor();
    expect(await page.locator('#field-contact-email').getAttribute('aria-invalid')).toBe('true');
    expect(await page.locator('#field-contact-email + .field-error').textContent()).toBe('expected an email address');
    expect(await page.locator('#profile-status').textContent()).toBe('Invalid profile');
    expect(await page.content()).not.toMatch(/SECRET.*expected|field-error[^<]*SECRET/);
    expect(await onDisk()).toEqual(syntheticProfile());
    expect(log.lines.join('\n')).not.toContain('SECRET');
    // Fixing the field clears the error and saves.
    await page.locator('#field-contact-email').fill('taylor@example.org');
    await page.locator('#field-person-lastName').fill('Example');
    await page.getByRole('button', { name: 'Save profile' }).click();
    // SRI-124: every change is confirmed before it is written.
    await page.getByRole('button', { name: 'Save these changes' }).click();
    await page.getByText('Profile saved.').waitFor();
    expect(await page.locator('.field-error').count()).toBe(0);
    expect((await onDisk())['contact']['email']).toBe('taylor@example.org');
  });

  it('lists every change before saving, so a value changed behind the candidate (autofill) is caught (SRI-124)', async () => {
    const { page, errors } = await openPortal();
    await openProfile(page);
    await expect.poll(() => page.locator('#field-contact-email').inputValue()).toBe('taylor@example.com');
    // What browser autofill does: a script writes the field; the candidate only changes the pronouns.
    await page.locator('#field-contact-email').evaluate((input: { value: string }) => { input.value = 'autofilled@example.net'; });
    await page.locator('#field-pronouns').fill('they/them');
    await page.locator('#field-description').fill('A summary long enough that only its two ends are shown in the list');
    await page.getByRole('button', { name: 'Save profile' }).click();
    const dialog = page.locator('#profile-confirm');
    await dialog.waitFor();
    expect(await dialog.locator('li').allTextContents()).toEqual([
      'Pronouns (pronouns): (empty) -> they/them',
      'Summary (description): (empty) -> A summary long e…the list (66 characters)',
      'Email (contact.email): taylor@example.com -> autofilled@example.net',
    ]);
    // Cancel writes nothing.
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect.poll(() => page.locator('#profile-status').textContent()).toBe('Not saved. Nothing was written.');
    expect(await dialog.isVisible()).toBe(false);
    expect(await onDisk()).toEqual(syntheticProfile());
    // Escape is a cancel too.
    await page.getByRole('button', { name: 'Save profile' }).click();
    await dialog.waitFor();
    await page.keyboard.press('Escape');
    await expect.poll(() => dialog.isVisible()).toBe(false);
    expect(await onDisk()).toEqual(syntheticProfile());
    // The candidate puts the email back; only their own change is listed and saved.
    await page.locator('#field-contact-email').fill('taylor@example.com');
    await page.locator('#field-description').fill('');
    await page.getByRole('button', { name: 'Save profile' }).click();
    expect(await dialog.locator('li').allTextContents()).toEqual(['Pronouns (pronouns): (empty) -> they/them']);
    await page.getByRole('button', { name: 'Save these changes' }).click();
    await page.getByText('Profile saved.').waitFor();
    expect(await onDisk()).toEqual({ ...syntheticProfile(), pronouns: 'they/them', experience: [], education: [], skills: [] });
    // With nothing changed there is nothing to confirm or write.
    await page.getByRole('button', { name: 'Save profile' }).click();
    await expect.poll(() => page.locator('#profile-status').textContent()).toBe('Nothing changed: there is nothing to save.');
    expect(await dialog.isVisible()).toBe(false);
    expect(errors).toEqual([]);
  });

  it('gives the browser no autofill hook on the Profile, Answers and Apply pages (SRI-124)', async () => {
    const { page } = await openPortal();
    const controls = (section: string) => page.locator(`${section} :is(form, input, textarea, select)`).evaluateAll((nodes) =>
      nodes.map((node) => ({ tag: node.tagName, autocomplete: node.getAttribute('autocomplete'), name: node.getAttribute('name') })));
    await openProfile(page);
    const profile = await controls('#view-profile');
    expect(profile.length).toBeGreaterThan(20);
    for (const control of profile) expect(control).toMatchObject({ autocomplete: 'off' });
    expect(profile.filter(({ name }) => name !== null)).toEqual([]);
    expect(await page.locator('#field-contact-email').getAttribute('type')).toBe('text');
    expect(await page.locator('#field-contact-email').getAttribute('inputmode')).toBe('email');
    expect(await page.locator('#field-contact-email').getAttribute('data-path')).toBe('contact.email');
    await page.getByRole('link', { name: 'Answers' }).click();
    await page.locator('#answers-search').waitFor();
    await page.getByRole('link', { name: 'Apply' }).click();
    await page.locator('#apply-url').waitFor();
    for (const section of ['#view-answers', '#view-apply', '#controls']) {
      const found = await controls(section);
      expect(found.length).toBeGreaterThan(0);
      for (const control of found) expect(control, `${section} ${control.tag}`).toMatchObject({ autocomplete: 'off' });
    }
  });

  it('marks the form row a server error belongs to when an earlier row was removed', async () => {
    const { page } = await openPortal();
    await openProfile(page);
    await page.getByRole('button', { name: 'Add experience' }).click();
    await page.getByRole('button', { name: 'Add experience' }).click();
    await page.locator('#field-experience-1-title').fill('Lead');
    await page.locator('#field-experience-1-start').fill('2021');
    await page.getByRole('button', { name: 'Save profile' }).click();
    // SRI-124: every change is confirmed before it is written.
    await page.getByRole('button', { name: 'Save these changes' }).click();
    // Row 0 is blank and left out, so the server's experience[0] is the form's row 1.
    await page.locator('#profile-errors').getByText('experience[0].company: required').waitFor();
    expect(await page.locator('#field-experience-1-company').getAttribute('aria-invalid')).toBe('true');
    expect(await page.locator('#field-experience-0-company').getAttribute('aria-invalid')).toBeNull();
  });

  it('loads the dummy profile into the form behind a DRY-RUN banner, saving it only on Save', async () => {
    const stored = syntheticProfile({
      resume: 'cv/taylor.pdf', workAuthorization: { authorizedUS: false, requiresSponsorship: true, authorizedUK: 'no' },
    });
    const { page } = await openPortal({ profile: stored });
    const banner = page.locator('#dry-run');
    // A real profile: no run has been chosen yet, so the page does not claim one.
    expect(await banner.isHidden()).toBe(true);
    await openProfile(page);
    await page.getByRole('button', { name: 'Load dummy profile' }).click();
    await expect.poll(() => page.locator('#field-person-firstName').inputValue()).toBe('Dummy');
    // The banner follows the stored profile: a dummy only in the form changes nothing yet.
    expect(await banner.isHidden()).toBe(true);
    expect(await onDisk()).toEqual(stored);
    await page.getByRole('button', { name: 'Save profile' }).click();
    // SRI-124: every change is confirmed before it is written.
    await page.getByRole('button', { name: 'Save these changes' }).click();
    await page.getByText('Profile saved.').waitFor();
    await expect.poll(() => banner.textContent()).toBe('DRY-RUN: the dummy profile is loaded; nothing will be submitted.');
    // What the form does not show (the résumé path, other countries' work authorization) is kept.
    expect(await onDisk()).toMatchObject({
      dummy: true, person: { firstName: 'Dummy' }, resume: 'cv/taylor.pdf',
      workAuthorization: { authorizedUS: true, requiresSponsorship: false, authorizedUK: 'no' },
    });
  });
});

describe('the answers bank', () => {
  it('searches, edits, renames and deletes answers, showing which applications asked', async () => {
    const { page } = await openPortal({ questions: QUESTIONS });
    await writeFile(seeded.profilePath, JSON.stringify(syntheticProfile({
      answers: { 'years of experience': '7', 'notice period': '2 weeks', 'willing to relocate': true },
    })), { mode: 0o600 });
    await page.getByRole('link', { name: 'Answers' }).click();
    const rows = page.locator('#answers-list .answer');
    await expect.poll(() => rows.count()).toBe(3);
    const years = page.locator('.answer[data-key="years of experience"]');
    expect(await years.locator('.used-by').textContent()).toBe('Asked by: acme (needs-input)');

    await page.locator('#answers-search').fill('notice');
    await expect.poll(() => rows.count()).toBe(1);
    await page.locator('#answers-search').fill('2 WEEKS');
    await expect.poll(() => rows.count()).toBe(1);
    await page.locator('#answers-search').fill('nothing like it');
    await page.getByText('No answer matches.').waitFor();
    await page.locator('#answers-search').fill('');

    await page.locator('.answer[data-key="notice period"] .edit').click();
    await page.locator('.edit-key').fill('Notice period (weeks)');
    await page.locator('.edit-form textarea[aria-label="Answer"]').fill('3\nweeks');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await page.locator('.answer[data-key="notice period weeks"]').waitFor();
    await page.locator('.answer[data-key="willing to relocate"] .edit').click();
    await page.locator('.edit-form select').selectOption('false');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect.poll(() => page.locator('.answer[data-key="willing to relocate"] .value').textContent()).toBe('No');

    await page.locator('.answer[data-key="years of experience"] .delete').click();
    await page.getByText('Answer deleted.').waitFor();
    await page.locator('#new-answer-key').fill('Start date?');
    await page.locator('#new-answer-value').fill('2027-01-04');
    await page.getByRole('button', { name: 'Add answer' }).click();
    await page.locator('.answer[data-key="start date"]').waitFor();
    expect((await onDisk())['answers']).toEqual({ 'notice period weeks': '3\nweeks', 'willing to relocate': false, 'start date': '2027-01-04' });

    // "Asked by" opens the application.
    await page.locator('.answer[data-key="willing to relocate"] .used-by button').click();
    await page.locator('#detail-heading').waitFor();
    expect(page.url()).toMatch(/#\/applications\/\w+$/);
  });
});

describe('profile changed since fill', () => {
  it('flags an open application filled from an older profile and re-fills it with one click', async () => {
    const { page, child, spawner } = await openPortal({ resume: true, questions: QUESTIONS });
    await page.locator('#board .badge-profile-changed').getByText('Profile changed since fill').waitFor();
    await openApplication(page, seeded.appId);
    await page.locator('#refill').waitFor();
    // A resume would be refused for a stale fill, so only the re-fill is offered.
    expect(await page.locator('#resume, #pending-questions').count()).toBe(0);
    await page.getByRole('button', { name: 'Re-fill from the current profile' }).click();
    await expect.poll(() => page.locator('#job-status').textContent()).toMatch(/^Re-fill running for/);
    expect(spawner.mock.calls[0]![1]).toEqual(expect.arrayContaining([(await seeded.store.load(seeded.appId))!.target.applyUrl, '--json', '--headless']));
    child.finish(0, '{"status":"review"}\n');
    await expect.poll(() => page.locator('#job-status').textContent(), { timeout: 10_000 }).toMatch(/^Re-fill finished for \w+: review$/);
  });

  it('never offers a re-fill for a submitted application', async () => {
    const { page } = await openPortal({ resume: true });
    await new Tracker(seeded.home).mark(seeded.appId, 'submitted', { source: 'cli' });
    await page.reload();
    await openApplication(page, seeded.appId);
    await page.getByText(/Status: Submitted/).waitFor();
    expect(await page.locator('.badge-profile-changed').count()).toBe(0);
    expect(await page.locator('#refill').count()).toBe(0);
  });
});

describe('pending questions and Resume against the fixture ATS', () => {
  const applyUrl = () => `${inject('fixtureOrigin')}/greenhouse/extra.html`;
  const target = (): AtsTarget => ({ ats: 'greenhouse', boardToken: 'acme', jobId: '1', applyUrl: applyUrl() });

  /** `apply <url>` as the candidate ran it: stops at needs-input with the fixture's two unknown questions. */
  async function applyToFixture(profilePath: string) {
    const engine: Partial<EngineDeps> = {
      resolve: async () => target(),
      getJobHints: async () => ({ open: 'unknown', expectedQuestions: [] }),
      detect, loadDriver: (ats) => loadDriver(ats), acquireLock: async () => async () => undefined, launch: launchBrowser,
    };
    const input = new PassThrough();
    input.end();
    const out = { write: vi.fn() };
    const code = await main([applyUrl(), '--json', '--headless', '--profile', profilePath], out, { write: vi.fn() },
      { registry: { ...commandRegistry, apply: createRunCommand('review', engine) }, io: { input, isTTY: false } });
    return { code, result: JSON.parse(out.write.mock.calls.map(([text]) => String(text)).join('')) as Record<string, unknown> };
  }

  it('answers each question in the portal, saves them to the bank, and Resume drives needs-input to review', async () => {
    seeded = await seedHome();
    vi.stubEnv('JOB_APPLIER_HOME', seeded.home.root);
    await writeFile(path.join(seeded.home.root, 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
    await writeFile(seeded.profilePath, JSON.stringify(syntheticProfile({
      dummy: true, links: { linkedin: 'https://linkedin.example/in/taylor' }, location: 'Shelbyville, Exampleland',
      answers: { 'why do you want to work here': 'Synthetic enthusiasm.' },
    })), { mode: 0o600 });
    const stopped = await applyToFixture(seeded.profilePath);
    expect(stopped.code).toBe(10);
    const appId = applicationId(target());
    expect(stopped.result).toMatchObject({ status: 'needs-input', appId });
    expect((await new Tracker(seeded.home).get(appId)).status).toBe('needs-input');

    // The real CLI in a child process, its URL resolved to the fixture: nothing reaches a real ATS.
    const runner = new JobRunner({
      prefix: ['--disable-warning=ExperimentalWarning', CHILD],
      spawn: (command, args) => spawn(command, args, {
        stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, JA_TEST_APPLY_URL: applyUrl() },
      }),
    });
    const log = memorySink();
    portal = await startPortal({ home: seeded.home, profileSource: fileSource(seeded.profilePath), mode: 'dry-run', headless: true, runner, logger: createLogger({ sink: log }) });
    const page = await newPage({ baseURL: portal.origin });
    await page.goto(portal.url);
    await page.getByText(/tracked application/).waitFor();
    await openApplication(page, appId);
    const form = page.locator('#pending-questions');
    await form.waitFor();
    await form.getByLabel('How did you hear about us? *').selectOption('Referral');
    // Resume refuses while a required question is unanswered.
    await page.locator('#answers-resume').click();
    await expect.poll(() => page.locator('#answers-result').textContent()).toMatch(/preferred work arrangement/i);
    await form.getByLabel('Preferred work arrangement *').selectOption('Hybrid');
    await page.locator('#answers-resume').click();
    await expect.poll(() => page.locator('#job-status').textContent(), { timeout: 30_000 }).toMatch(/^Resume (running|finished) for/);
    await expect.poll(() => page.locator('#job-status').textContent(), { timeout: 150_000 })
      .toBe(`Resume finished for ${appId.slice(0, 8)}: review`);
    await page.getByText(/Status: At review/).waitFor();
    expect(await page.locator('#pending-questions').count()).toBe(0);

    expect((await new Tracker(seeded.home).get(appId)).status).toBe('at-review');
    expect((await onDisk())['answers']).toMatchObject({ 'how did you hear about us': 'Referral', 'preferred work arrangement': 'Hybrid' });
    const state = JSON.parse(await readFile(path.join(seeded.home.applications, appId, 'state.json'), 'utf8')) as Record<string, any>;
    expect(state['lastResult']).toEqual({ status: 'review', step: 'review' });
    expect(state['finished']).toBe(false);
    const lines = log.lines.join('\n');
    for (const value of ['Referral', 'Hybrid', 'Taylor', 'taylor@example.com']) expect(lines).not.toContain(value);
  }, 240_000);
});
