/* eslint-disable @typescript-eslint/no-explicit-any -- JSON files are asserted on loosely */
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commandRegistry } from '../../src/cli/commands/index.ts';
import { createImportCommand } from '../../src/cli/commands/import.ts';
import { main } from '../../src/cli/main.ts';
import { createLogger, memorySink } from '../../src/log/index.ts';
import { fileSource } from '../../src/profile/index.ts';
import { JobRunner, startPortal, type Portal } from '../../src/portal/index.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { zipOfDirectory } from '../support/zip.ts';
import { fakeChild, seedHome, type Seeded } from '../unit/portal/helpers.ts';

// R42 end to end: a synthetic LinkedIn export is imported with the CLI, the portal shows the proposed profile
// changes and the imported applications, and only what the candidate accepts reaches the profile.

const { newPage } = useFixtureBrowser();
const FULL = path.join(fileURLToPath(new URL('../fixtures/linkedin/', import.meta.url)), 'full');

let portal: Portal | undefined;
let seeded: Seeded;
afterEach(async () => {
  await portal?.close();
  portal = undefined;
  await rm(seeded.home.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const onDisk = async () => JSON.parse(await readFile(seeded.profilePath, 'utf8')) as Record<string, any>;

/** `apply import linkedin <zip>` against the seeded home, as the candidate runs it from a terminal without answering. */
async function importExport(...extra: string[]) {
  const zip = path.join(seeded.home.root, 'Basic_LinkedInDataExport.zip');
  await writeFile(zip, await zipOfDirectory(FULL));
  const out = { write: vi.fn() };
  const err = { write: vi.fn() };
  const code = await main(['import', 'linkedin', zip, '--json', '--profile', seeded.profilePath, ...extra], out, err, {
    start: async () => undefined,
    registry: { ...commandRegistry, import: createImportCommand({ home: async () => seeded.home }) },
  });
  return { code, result: JSON.parse(out.write.mock.calls[0]![0] as string) as Record<string, any> };
}

async function openPortal() {
  const child = fakeChild();
  portal = await startPortal({
    home: seeded.home, profileSource: fileSource(seeded.profilePath), mode: 'dry-run', headless: true,
    runner: new JobRunner({ spawn: () => child.child }), logger: createLogger({ sink: memorySink() }),
  });
  const page = await newPage({ baseURL: portal.origin });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(portal.url);
  await page.getByText(/tracked application/).waitFor();
  return { page, errors };
}

describe('importing a LinkedIn export', () => {
  it('shows the imported applications on the board as applied elsewhere, once each', async () => {
    seeded = await seedHome();
    const first = await importExport();
    expect(first.code).toBe(0);
    expect(first.result.imported.applications).toMatchObject({ added: 2, duplicates: 1 });
    const second = await importExport();
    expect(second.result.imported.applications).toMatchObject({ added: 0, duplicates: 3 });

    const { page, errors } = await openPortal();
    await expect.poll(() => page.locator('#summary').textContent()).toContain('3 tracked applications');
    const column = page.locator('#board').getByRole('region', { name: /Applied elsewhere/ });
    await column.waitFor();
    const text = (await column.textContent())!;
    expect(text).toContain('Hooli Example, Inc.');
    expect(text).toContain('Pied Piper Example');
    expect(text.match(/Hooli Example/g)).toHaveLength(1);
    expect(text).not.toContain('Umbrella Example'); // a saved job is not an application
    expect(errors).toEqual([]);
  });

  it('shows the proposed profile diff, and applies only what is accepted', async () => {
    seeded = await seedHome();
    const before = await readFile(seeded.profilePath, 'utf8');
    await importExport();
    expect(await readFile(seeded.profilePath, 'utf8')).toBe(before); // nothing applied by importing

    const { page, errors } = await openPortal();
    await page.getByRole('link', { name: 'Profile' }).click();
    const panel = page.locator('#linkedin-import');
    await panel.getByRole('heading', { name: 'Proposed from your LinkedIn export' }).waitFor();
    await expect.poll(() => panel.textContent()).toContain('Add experience: Staff Engineer at Globex Example Corp');
    expect(await panel.textContent()).toContain('2 applied job(s) were added to the board');
    // Name and contact changes are offered but start unticked.
    expect(await panel.getByLabel(/^Email:/).isChecked()).toBe(false);
    expect(await panel.getByLabel('Add skill: Go').count()).toBe(0);
    expect(await panel.getByLabel('Add skill: Testing').isChecked()).toBe(true);

    // Accept everything but one skill and one experience.
    await panel.getByLabel('Add skill: Distributed Systems').uncheck();
    await panel.getByLabel(/^Add experience: Software Engineer at Initech/).uncheck();
    await panel.getByRole('button', { name: 'Accept selected' }).click();
    await panel.getByText(/^Applied \d+ change\(s\)/).waitFor();

    const saved = await onDisk();
    expect(saved['skills']).toEqual(['TypeScript', 'Testing']);
    expect(saved['experience']).toEqual([expect.objectContaining({ title: 'Staff Engineer', company: 'Globex Example Corp', start: '2021-03', current: true })]);
    expect(saved['education']).toEqual([{ school: 'Example State University', degree: 'BS Computer Science', start: '2013', end: '2017' }]);
    expect(saved['person']).toEqual({ firstName: 'Taylor', lastName: 'Example' }); // unticked: unchanged
    expect(saved['contact']).toEqual(JSON.parse(before)['contact']);
    expect((await stat(seeded.profilePath)).mode & 0o777).toBe(0o600);
    expect(await readFile(`${seeded.profilePath}.bak`, 'utf8')).toBe(before);

    // The editor shows the saved profile, and the panel keeps only what was left undecided.
    await expect.poll(() => page.locator('#field-experience-0-company').inputValue()).toBe('Globex Example Corp');
    expect(await panel.getByLabel('Add skill: Testing').count()).toBe(0);
    expect(await panel.getByLabel('Add skill: Distributed Systems').isChecked()).toBe(true);

    // Dismiss what is still ticked: only the unticked name and contact changes stay proposed, and the profile is not touched.
    const afterAccept = await readFile(seeded.profilePath, 'utf8');
    await panel.getByRole('button', { name: 'Dismiss selected' }).click();
    await panel.getByText(/^Dismissed \d+ change\(s\)/).waitFor();
    expect(await readFile(seeded.profilePath, 'utf8')).toBe(afterAccept);
    expect(await panel.locator('input:checked').count()).toBe(0);
    expect(await panel.getByLabel(/^Email:/).count()).toBe(1);
    expect(await panel.getByLabel('Add skill: Distributed Systems').count()).toBe(0);
    expect(errors).toEqual([]);
  });

  it('shows an invalid change as an error and keeps the profile as it was', async () => {
    seeded = await seedHome();
    await importExport();
    const { readProposal, saveProposal } = await import('../../src/importer/index.ts');
    const proposal = (await readProposal(seeded.home))!;
    const email = proposal.changes.find((change) => change.path === 'contact.email')!;
    await saveProposal(seeded.home, { ...proposal, changes: [{ ...email, after: 'not an email' }] });
    const before = await readFile(seeded.profilePath, 'utf8');

    const { page } = await openPortal();
    await page.getByRole('link', { name: 'Profile' }).click();
    const panel = page.locator('#linkedin-import');
    await panel.getByLabel(/^Email:/).check();
    await panel.getByRole('button', { name: 'Accept selected' }).click();
    await panel.getByText('Invalid profile').waitFor();
    expect(await readFile(seeded.profilePath, 'utf8')).toBe(before);
  });

  it('has no panel when nothing was imported', async () => {
    seeded = await seedHome();
    const { page } = await openPortal();
    await page.getByRole('link', { name: 'Profile' }).click();
    await page.locator('#field-person-firstName').waitFor();
    expect(await page.locator('#linkedin-import').isHidden()).toBe(true);
  });
});
