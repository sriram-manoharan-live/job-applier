/**
 * The portal with role profiles in a real Chromium (R55): the Apply page (job URL + role dropdown pre-selected to the
 * default), the profile editor per role and copying answers between roles. Runs go to a fake job runner: nothing
 * reaches an ATS, and every value is synthetic.
 */
import { fakeExtraction } from '../unit/resume/extraction.ts';
import { fakeModel } from '../unit/ai/fixture.ts';
import { syntheticResume } from '../support/pdf.ts';
import type { StructuredInput } from '../../src/llm/provider.ts';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Page } from 'playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLogger, memorySink } from '../../src/log/index.ts';
import { JobRunner, startPortal, type Portal } from '../../src/portal/index.ts';
import type { Spawner } from '../../src/portal/jobs.ts';
import { profilesRoot, roleSource, setDefaultRole, splitProfile } from '../../src/profile/index.ts';
import { writeNewLayer } from '../../src/profile/roles.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { fakeChild, seedHome, type Seeded } from '../unit/portal/helpers.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const { newPage } = useFixtureBrowser();

let portal: Portal | undefined;
let seeded: Seeded;
afterEach(async () => {
  await portal?.close();
  portal = undefined;
  await rm(seeded.home.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const layer = (name: string, file = 'profile.json') => path.join(profilesRoot(seeded.home.root), name, file);
const json = async (file: string) => JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;

/** A base, the roles `lead` (the default) and `ic`, a portal over them with faked runs, and a signed-in page. */
async function openPortal(batch = false): Promise<{ page: Page; spawner: ReturnType<typeof vi.fn<Spawner>>; children: ReturnType<typeof fakeChild>[]; errors: string[] }> {
  seeded = await seedHome();
  const root = seeded.home.root;
  await writeNewLayer(path.join(profilesRoot(root), 'base'), splitProfile(syntheticProfile()).base, { 'veteran status': 'No' });
  await writeNewLayer(path.join(profilesRoot(root), 'ic'), { title: 'Individual Contributor', location: 'Springfield' }, {});
  await writeNewLayer(path.join(profilesRoot(root), 'lead'), { title: 'Engineering Lead', location: 'Shelbyville' }, { 'why this role': 'To lead' });
  await setDefaultRole(root, 'lead');
  const children: ReturnType<typeof fakeChild>[] = [];
  const spawner = vi.fn<Spawner>(() => {
    const child = fakeChild();
    children.push(child);
    return child.child;
  });
  const model = fakeModel((input: StructuredInput<unknown>) => ({
    headline: input.prompt.includes('Director') ? 'Director' : 'Staff',
    summary: 'I use TypeScript.', skills: ['TypeScript'], confidence: 'high',
    sources: [{ kind: 'resume', quote: 'Staff Engineer, Initech Example' }],
  }));
  model.extractResume = async () => fakeExtraction();
  if (batch) {
    await writeFile(path.join(root, 'resume.pdf'), syntheticResume());
    await writeNewLayer(path.join(profilesRoot(root), 'base'), { dummy: true }, {});
  }
  portal = await startPortal({
    llm: () => model,
    home: seeded.home, profileSource: roleSource(root, 'lead'), mode: 'dry-run', headless: true,
    runner: new JobRunner({ spawn: spawner }), logger: createLogger({ sink: memorySink() }),
  });
  const page = await newPage({ baseURL: portal.origin });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(portal.url);
  if (batch) await page.locator('#onboarding').waitFor();
  else await page.getByText(/tracked application/).waitFor();
  return { page, spawner, children, errors };
}

describe('the Apply page with role profiles [R55]', () => {
  it('pre-selects the default role, and starts a dry run of the URL with the role chosen', async () => {
    const { page, spawner, children, errors } = await openPortal();
    await page.getByRole('link', { name: 'Apply' }).click();
    const role = page.locator('#apply-role');
    await expect.poll(() => role.locator('option').allTextContents()).toEqual(['Individual Contributor (ic)', 'Engineering Lead (lead)']);
    expect(await role.inputValue()).toBe('lead');
    expect(await page.locator('#dry-run').isVisible()).toBe(false);

    await page.getByLabel('Job URL').fill('https://boards.jobhost.test/acme/jobs/7');
    await page.getByRole('button', { name: 'Start dry run' }).click();
    await expect.poll(() => page.locator('#apply-status').textContent()).toBe('Started a dry run with the lead role profile. Follow it in Running now; it stops at review.');
    expect(spawner.mock.calls[0]![1].slice(-5)).toEqual(['https://boards.jobhost.test/acme/jobs/7', '--json', '--role', 'lead', '--headless']);
    expect(spawner.mock.calls[0]![1]).not.toContain('submit');

    // SRI-126: a second run on the same site waits its turn; cancelled from Running now, it never starts.
    await page.getByRole('button', { name: 'Start dry run' }).click();
    await expect.poll(() => page.locator('#apply-status').textContent())
      .toBe('Queued a dry run with the lead role profile (#1): it starts when it can. See Running now; it stops at review.');
    await page.locator('#running-now .run[data-state="queued"] .run-cancel').click();
    await expect.poll(() => page.locator('#running-now .run[data-state="queued"]').count()).toBe(0);
    expect(spawner).toHaveBeenCalledTimes(1);
    children[0]!.finish(0, '{"status":"review"}\n');
    await expect.poll(() => page.locator('#job-status').textContent()).toBe('Application run finished for the new application: review');

    await role.selectOption('ic');
    await page.getByLabel('Job URL').fill('https://boards.jobhost.test/acme/jobs/8');
    await page.getByRole('button', { name: 'Start dry run' }).click();
    await expect.poll(() => spawner.mock.calls.length).toBe(2);
    expect(spawner.mock.calls[1]![1].slice(-5)).toEqual(['https://boards.jobhost.test/acme/jobs/8', '--json', '--role', 'ic', '--headless']);
    // Coming back keeps the choice.
    await page.getByRole('link', { name: 'Applications' }).click();
    await page.getByRole('link', { name: 'Apply' }).click();
    await expect.poll(() => role.inputValue()).toBe('ic');
    children[1]!.finish(0, '{"status":"review"}\n');
    expect(errors).toEqual([]);
  });
});

describe('the profile editor and answers per role [R55]', () => {
  it('edits the chosen role over the shared base, and names the file of an invalid field', async () => {
    const { page, errors } = await openPortal();
    await page.getByRole('link', { name: 'Profile' }).click();
    await page.locator('#field-person-firstName').waitFor();
    expect(await page.locator('#profile-role').inputValue()).toBe('lead');
    expect(await page.locator('#profile-shared').isVisible()).toBe(true);
    await expect.poll(() => page.locator('#field-location').inputValue()).toBe('Shelbyville');
    await page.locator('#profile-role').selectOption('ic');
    await expect.poll(() => page.locator('#field-location').inputValue()).toBe('Springfield');

    await page.locator('#field-location').fill('Capital City');
    await page.locator('#field-pronouns').fill('they/them');
    await page.getByRole('button', { name: 'Save profile' }).click();
    // SRI-124: every change is confirmed before it is written.
    await page.getByRole('button', { name: 'Save these changes' }).click();
    await expect.poll(() => page.locator('#profile-status').textContent()).toContain('Profile saved');
    expect(await json(layer('ic'))).toMatchObject({ title: 'Individual Contributor', location: 'Capital City' });
    expect((await json(layer('base')))['pronouns']).toBe('they/them');
    expect((await json(layer('lead')))['location']).toBe('Shelbyville');

    await page.locator('#field-contact-email').fill('not-an-email');
    await page.getByRole('button', { name: 'Save profile' }).click();
    // SRI-124: every change is confirmed before it is written.
    await page.getByRole('button', { name: 'Save these changes' }).click();
    await expect.poll(() => page.locator('#profile-errors li').allTextContents()).toEqual(['base/profile.json contact.email: expected an email address']);
    // The refused save is the only failed request.
    expect(errors).toEqual(['Failed to load resource: the server responded with a status of 400 (Bad Request)']);
  });

  it('shows where each answer is kept and copies one to another role', async () => {
    const { page, errors } = await openPortal();
    await page.getByRole('link', { name: 'Answers' }).click();
    const lead = page.locator('li.answer[data-key="why this role"]');
    await lead.waitFor();
    expect(await page.locator('#answers-role').inputValue()).toBe('lead');
    expect(await lead.locator('.scope').textContent()).toBe('This role only');
    expect(await page.locator('li.answer[data-key="veteran status"] .scope').textContent()).toBe('Shared by every role');
    await lead.locator('.copy-to').selectOption('ic');
    await lead.getByRole('button', { name: 'Copy to role' }).click();
    await expect.poll(() => page.locator('#answers-status').textContent()).toBe('Answer copied to ic.');
    expect(await json(layer('ic', 'answers.json'))).toEqual({ 'why this role': 'To lead' });

    await page.locator('#answers-role').selectOption('ic');
    await expect.poll(() => page.locator('li.answer').count()).toBe(2);
    await page.locator('#new-answer-key').fill('Years of Go');
    await page.locator('#new-answer-value').fill('5');
    await page.getByRole('button', { name: 'Add answer' }).click();
    await expect.poll(() => page.locator('#answers-status').textContent()).toBe('Answer saved.');
    expect((await json(layer('ic', 'answers.json')))['years of go']).toBe('5');
    await page.locator('li.answer[data-key="years of go"]').getByRole('button', { name: 'Delete' }).click();
    await expect.poll(() => page.locator('#answers-status').textContent()).toBe('Answer deleted.');
    expect(await json(layer('ic', 'answers.json'))).not.toHaveProperty('years of go');
    expect(await json(layer('lead', 'answers.json'))).toEqual({ 'why this role': 'To lead' });
    await writeFile(layer('ic'), '{ broken');
    await page.locator('#answers-role').selectOption('lead');
    await page.locator('#answers-role').selectOption('ic');
    await expect.poll(() => page.locator('#answers-status').textContent()).toBe('Invalid profile');
    expect(errors.filter((error) => !error.includes('400'))).toEqual([]);
  });
});

it('reviews two roles from one resume and keeps shared details after a save', async () => {
  const { page } = await openPortal(true);
  page.on('dialog', (dialog) => void dialog.accept());
  await page.getByRole('link', { name: 'Profile' }).click();
  await page.getByText('Create role profiles from my resume').click();
  await page.getByLabel('Role titles').fill('Director,Staff');
  await page.getByText('Prepare drafts').click();
  for (const title of ['Director', 'Staff']) await page.getByLabel('Save ' + title, { exact: true }).check();
  await page.getByText('Save selected roles and shared changes').click();
  await page.getByText('Roles saved.').waitFor();
  for (const slug of ['director', 'staff']) {
    await page.locator('#profile-role').selectOption(slug);
    await expect.poll(() => page.locator('#field-headline').inputValue()).toBe(slug === 'director' ? 'Director' : 'Staff');
    expect(await page.locator('#field-person-firstName').inputValue()).toBe('Avery');
    expect(await page.locator('#field-summary').inputValue()).toContain('TypeScript');
    // SRI-124: a save lists its changes first, so change something to save.
    // The role's load can re-render the form after the first fill, so retry until the confirmation opens.
    await vi.waitFor(async () => {
      await page.locator('#field-location').fill('Capital City ' + slug);
      await page.locator('#save-profile').click();
      await page.locator('#confirm-save').click({ timeout: 2000 });
    }, { timeout: 20000, interval: 200 });
    await expect.poll(() => page.locator('#profile-status').textContent()).toContain('Saved.');
  }
  expect((await json(layer('base')))['experience']).toHaveLength(1);
  expect((await json(layer('base')))['dummy']).toBe(true);
});

it('manages roles from all three pages', async () => {
  const { page } = await openPortal();
  page.on('dialog', (dialog) => void dialog.accept());
  for (const name of ['Profile', 'Answers', 'Apply']) {
    await page.getByRole('link', { name }).click();
    const picker = page.locator('#' + name.toLowerCase() + '-role');
    const controls = picker.locator('..');
    await controls.locator('summary').click();
    for (const [action, title] of [['Create role', 'New'], ['Rename', 'Manager'], ['Copy role', 'Copy'], ['Set as default', 'Copy'], ['Delete role', 'Copy']] as const) {
      if (action === 'Delete role') await picker.selectOption('manager' + name.toLowerCase());
      await controls.getByLabel('New role name').fill(title + name);
      await controls.getByRole('button', { name: action, exact: true }).click();
      await expect.poll(() => picker.inputValue()).toBe((title + name).toLowerCase());
    }
    await expect.poll(() => controls.locator('summary').textContent()).toContain('default: copy' + name.toLowerCase());

  }
});
