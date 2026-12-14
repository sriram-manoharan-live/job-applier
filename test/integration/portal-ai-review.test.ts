/**
 * R56 in a real Chromium: the portal's review of the AI answers saved to a role (accept, edit, reject, accept all), the
 * drafted role profile, and the Apply page's "Answer unknown questions with AI" box. Runs go to a fake job runner:
 * nothing reaches an ATS or a model, and every value is synthetic.
 */
import { rm, writeFile } from 'node:fs/promises';
import type { Page } from 'playwright';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { profileDraftPath } from '../../src/ai/setup.ts';
import { configPath } from '../../src/config/config.ts';
import { aiRecords, markAiAnswer, valueHash } from '../../src/draft/provenance.ts';
import { createLogger, memorySink } from '../../src/log/index.ts';
import { JobRunner, startPortal, type Portal } from '../../src/portal/index.ts';
import type { Spawner } from '../../src/portal/jobs.ts';
import { saveAnswer } from '../../src/profile/answers.ts';
import { readRoleFiles, setDefaultRole } from '../../src/profile/index.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { seedRole, type RoleSeed } from '../unit/ai/fixture.ts';
import { fakeChild } from '../unit/portal/helpers.ts';

const { newPage } = useFixtureBrowser();

let portal: Portal | undefined;
let seed: RoleSeed;
afterEach(async () => {
  await portal?.close();
  portal = undefined;
  await rm(seed.home.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

async function aiAnswer(key: string, label: string, value: unknown, type: 'text' | 'radio' = 'text', options?: string[]) {
  await saveAnswer(seed.source, key, value);
  await markAiAnswer(seed.home, 'role:lead', key, {
    at: '2026-12-13T10:00:00.000Z', model: 'claude-opus-5-5', via: 'setup', sources: [{ kind: 'resume', quote: 'Staff Engineer, Initech Example' }],
    question: { label, type, ...(options && { options }) }, valueHash: valueHash(value),
  });
}

async function openPortal(config?: Record<string, unknown>): Promise<{ page: Page; spawner: ReturnType<typeof vi.fn<Spawner>>; errors: string[] }> {
  seed = await seedRole();
  await setDefaultRole(seed.home.root, 'lead');
  if (config) await writeFile(configPath(seed.home.root), JSON.stringify(config), { mode: 0o600 });
  const spawner = vi.fn<Spawner>(() => fakeChild().child);
  portal = await startPortal({
    home: seed.home, profileSource: seed.source, mode: 'dry-run', headless: true,
    runner: new JobRunner({ spawn: spawner }), logger: createLogger({ sink: memorySink() }),
  });
  const page = await newPage({ baseURL: portal.origin });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(portal.url);
  await page.getByText(/tracked application/).waitFor();
  return { page, spawner, errors };
}

describe('[R56] reviewing AI answers in the portal', () => {
  it('shows each AI answer with its quotes; accept, edit, reject and accept all; the drafted profile is used', async () => {
    const { page, errors } = await openPortal();
    await aiAnswer('have you managed people directly', 'Have you managed people directly?', 'Yes', 'radio', ['Yes', 'No']);
    await aiAnswer('what is your notice period', 'What is your notice period?', 'Two weeks');
    await aiAnswer('are you willing to travel', 'Are you willing to travel?', 'Yes');
    await aiAnswer('describe a project you are proud of', 'Describe a project you are proud of', 'The billing pipeline');
    await writeFile(profileDraftPath(seed.source), JSON.stringify({ version: 1, createdAt: '2026-12-13T10:00:00.000Z', model: 'm', headline: 'Platform lead', summary: 'I build Go services.', skills: ['Go'], sources: [] }), { mode: 0o600 });

    await page.getByRole('link', { name: 'Answers' }).click();
    const panel = page.locator('#ai-review');
    const rows = panel.locator('#ai-review-list > li.ai-answer');
    await expect.poll(() => rows.count()).toBe(4);
    const row = (label: string) => rows.filter({ hasText: label });
    expect(await row('What is your notice period?').locator('.badge').textContent()).toBe('AI · setup · not reviewed');
    expect(await row('What is your notice period?').locator('.quotes').textContent()).toContain('From your resume: “Staff Engineer, Initech Example”');
    expect(await panel.locator('#ai-profile-draft').textContent()).toContain('Headline: Platform lead');

    await row('What is your notice period?').getByRole('button', { name: 'Accept' }).click();
    await expect.poll(() => rows.count()).toBe(3);
    // Edit with the field's own options.
    await row('Have you managed people directly?').getByRole('button', { name: 'Edit' }).click();
    await row('Have you managed people directly?').getByLabel('Your answer').selectOption('No');
    await row('Have you managed people directly?').getByRole('button', { name: 'Save' }).click();
    await expect.poll(() => rows.count()).toBe(2);
    await row('Are you willing to travel?').getByRole('button', { name: 'Reject' }).click();
    await expect.poll(() => page.locator('#ai-review-status').textContent()).toContain('will be asked next time');
    await expect.poll(() => rows.count()).toBe(1);
    // Everything, reviewed or not.
    await page.locator('#ai-review-open').uncheck();
    await expect.poll(() => rows.count()).toBe(3);
    await page.locator('#ai-review-open').check();
    await panel.getByRole('button', { name: 'Accept all shown' }).click();
    await expect.poll(() => page.locator('#ai-review-status').textContent()).toBe('Accepted 1 answer(s).');
    await expect.poll(() => panel.locator('#ai-review-list .empty').textContent()).toBe('No AI answers wait for review.');

    const { roleAnswers } = await readRoleFiles(seed.home.root, 'lead');
    expect(roleAnswers['have you managed people directly']).toBe('No');
    expect(roleAnswers).not.toHaveProperty('are you willing to travel');
    expect(Object.values(await aiRecords(seed.home, 'role:lead')).every(({ reviewed }) => reviewed)).toBe(true);

    await panel.getByRole('button', { name: 'Use for this role' }).click();
    await expect.poll(() => page.locator('#ai-review-status').textContent()).toBe('The role profile was updated.');
    expect((await readRoleFiles(seed.home.root, 'lead')).role).toMatchObject({ headline: 'Platform lead' });
    expect(errors).toEqual([]);
  });

  it('shows errors and discards a drafted profile', async () => {
    const { page } = await openPortal();
    await aiAnswer('what is your notice period', 'What is your notice period?', 'Two weeks');
    await aiAnswer('which languages', 'Which languages?', ['Go', 'TypeScript'], 'text');
    await writeFile(profileDraftPath(seed.source), JSON.stringify({ version: 1, createdAt: '2026-12-13T10:00:00.000Z', model: 'm', skills: [], sources: [] }), { mode: 0o600 });
    await page.getByRole('link', { name: 'Answers' }).click();
    const panel = page.locator('#ai-review');
    await expect.poll(() => panel.locator('#ai-review-list > li.ai-answer').count()).toBe(2);
    const row = panel.locator('li.ai-answer', { hasText: 'notice period' });
    await row.getByRole('button', { name: 'Edit' }).click();
    await row.getByLabel('Your answer').fill(' ');
    await row.getByRole('button', { name: 'Save' }).click();
    await expect.poll(() => page.locator('#ai-review-status').getAttribute('class')).toBe('error');
    await panel.getByRole('button', { name: 'Discard' }).click();
    await expect.poll(() => page.locator('#ai-review-status').textContent()).toBe('The drafted profile was discarded.');
    // A role with nothing saved.
    await page.locator('#answers-role').selectOption('ic');
    await expect.poll(() => panel.locator('#ai-review-list .empty').textContent()).toBe('No AI answers wait for review.');
    await page.locator('#ai-review-open').uncheck();
    await expect.poll(() => panel.locator('#ai-review-list .empty').textContent()).toBe('No AI answers saved for this role.');
  });
});

describe('[R56] the Apply page\'s AI box', () => {
  it('follows config.json, and sends a choice only when it differs', async () => {
    const { page, spawner } = await openPortal({ llm: { liveAnswers: true } });
    await page.getByRole('link', { name: 'Apply' }).click();
    const box = page.getByLabel('Answer unknown questions with AI (saved to the role for review)');
    await expect.poll(() => box.isChecked()).toBe(true);
    await box.uncheck();
    await page.getByLabel('Job URL').fill('https://boards.jobhost.test/acme/jobs/7');
    await page.getByRole('button', { name: 'Start dry run' }).click();
    await expect.poll(() => spawner.mock.calls.length).toBe(1);
    expect(spawner.mock.calls[0]![1]).toContain('--no-ai');
  });
});
