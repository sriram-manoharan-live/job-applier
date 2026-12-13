/* eslint-disable @typescript-eslint/no-explicit-any -- JSON files are asserted on loosely */
import { readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { resumeOnly } from '../support/llm.ts';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commandRegistry } from '../../src/cli/commands/index.ts';
import { createImportCommand } from '../../src/cli/commands/import.ts';
import { main } from '../../src/cli/main.ts';
import { importsDir } from '../../src/importer/index.ts';
import { LlmError, type LlmProvider } from '../../src/llm/provider.ts';
import { createLogger, memorySink, stringLeaves } from '../../src/log/index.ts';
import { fileSource } from '../../src/profile/index.ts';
import { JobRunner, startPortal, type Portal } from '../../src/portal/index.ts';
import { defaultResumePath } from '../../src/resume/index.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { syntheticResume } from '../support/pdf.ts';
import { fakeChild, seedHome, type Seeded } from '../unit/portal/helpers.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';
import { fakeExtraction } from '../unit/resume/extraction.ts';

// R45 end to end: a synthetic resume PDF is read (fake model) from the CLI and from the portal, the proposed changes
// come with their source quotes, values the resume does not back are dropped, and only what the candidate accepts
// reaches the profile. No resume text reaches the logs.

const { newPage } = useFixtureBrowser();
const FABRICATED = ['Hooli', 'Rust', 'invented-avery'];

let portal: Portal | undefined;
let seeded: Seeded;
afterEach(async () => {
  await portal?.close();
  portal = undefined;
  await rm(seeded.home.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

const onDisk = async () => JSON.parse(await readFile(seeded.profilePath, 'utf8')) as Record<string, any>;
const model = (answer: () => Promise<unknown> = async () => fakeExtraction()): LlmProvider => ({ label: 'fake model', ...resumeOnly, extractResume: answer });

async function importResume(...extra: string[]) {
  const out = { write: vi.fn() };
  const err = { write: vi.fn() };
  const code = await main(['import', 'resume', '--json', '--profile', seeded.profilePath, ...extra], out, err, {
    start: async () => undefined,
    registry: { ...commandRegistry, import: createImportCommand({ home: async () => seeded.home, provider: () => model() }) },
  });
  return { code, stdout: out.write.mock.calls.map(([chunk]) => chunk as string).join(''), stderr: err.write.mock.calls.map(([chunk]) => chunk as string).join('') };
}

async function openPortal(llm: () => LlmProvider = () => model()) {
  const child = fakeChild();
  const log = memorySink();
  portal = await startPortal({
    home: seeded.home, profileSource: fileSource(seeded.profilePath), mode: 'dry-run', headless: true,
    runner: new JobRunner({ spawn: () => child.child }), logger: createLogger({ sink: log, sensitiveValues: stringLeaves(syntheticProfile()) }), llm,
  });
  const page = await newPage({ baseURL: portal.origin });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto(portal.url);
  await page.getByText(/tracked application/).waitFor();
  await page.locator('#nav-profile').click();
  await page.locator('#field-person-firstName').waitFor();
  return { page, errors, log };
}

describe('importing a resume from the command line', () => {
  it('proposes the verified changes with their quotes, drops the rest, and writes nothing to the profile [R45]', async () => {
    seeded = await seedHome();
    await writeFile(defaultResumePath(seeded.home), syntheticResume());
    const before = await readFile(seeded.profilePath, 'utf8');
    const { code, stdout, stderr } = await importResume();
    expect(code).toBe(0);
    expect(await readFile(seeded.profilePath, 'utf8')).toBe(before);
    const result = JSON.parse(stdout);
    expect(result).toMatchObject({ status: 'review', step: 'import-resume', imported: { applied: [], dropped: { experience: 3, skills: 1, links: 1 } } });
    expect(stderr).toContain('Sending your resume to fake model to read it…');
    expect(stderr).toContain('from your resume: "Kubernetes"');
    for (const value of FABRICATED) { expect(stdout).not.toContain(value); expect(stderr).not.toContain(value); }
    expect(await readdir(importsDir(seeded.home))).toEqual(['resume-proposal.json']);
  });

  it('applies exactly the accepted ids, and never touches the EEO answers [R45]', async () => {
    seeded = await seedHome();
    await writeFile(defaultResumePath(seeded.home), syntheticResume());
    const before = await onDisk();
    const first = JSON.parse((await importResume()).stdout);
    const skills = first.imported.changes.filter(({ section }: any) => section === 'skills').map(({ id }: any) => id);
    const { code } = await importResume('--accept', skills.join(','));
    expect(code).toBe(0);
    const after = await onDisk();
    expect(after.skills).toEqual(['TypeScript', 'Kubernetes']);
    expect(after.voluntary).toEqual(before.voluntary);
    expect(after.workAuthorization).toEqual(before.workAuthorization);
    expect(after.person).toEqual(before.person);
  });
});

describe('importing a resume in the portal', () => {
  it('reads the resume on the button, shows each change with its quote, and applies only what is accepted [R45]', async () => {
    seeded = await seedHome();
    await writeFile(defaultResumePath(seeded.home), syntheticResume());
    const before = await readFile(seeded.profilePath, 'utf8');
    const { page, errors, log } = await openPortal();
    const panel = page.locator('#resume-import');
    expect(await panel.isHidden()).toBe(true);
    await page.getByRole('button', { name: 'Import resume' }).click();
    await panel.getByRole('heading', { name: 'Proposed from your resume' }).waitFor();
    const text = (await panel.textContent())!;
    expect(text).toContain('Add experience: Staff Engineer at Initech Example');
    expect(text).toContain('Staff Engineer … Initech Example … Jan 2021 … Present'); // the resume's own words
    expect(text).toContain('5 value(s) were left out');
    for (const value of FABRICATED) expect(text).not.toContain(value);
    expect(await readFile(seeded.profilePath, 'utf8')).toBe(before); // reading changes nothing
    // Name and contact are offered but unticked; the rest is ticked.
    expect(await panel.getByLabel(/^Email:/).isChecked()).toBe(false);
    expect(await panel.getByLabel('Add skill: Kubernetes').isChecked()).toBe(true);

    await panel.getByLabel('Add skill: TypeScript').uncheck();
    await panel.getByLabel(/^Add experience:/).uncheck();
    await panel.getByRole('button', { name: 'Accept selected' }).click();
    await panel.getByText(/^Applied \d+ change\(s\)/).waitFor();
    const saved = await onDisk();
    expect(saved.skills).toEqual(['Kubernetes']);
    expect(saved.experience).toBeUndefined();
    expect(saved.education).toEqual([expect.objectContaining({ school: 'Example State University', start: '2013', end: '2017' })]);
    expect(saved.voluntary).toEqual(JSON.parse(before).voluntary);
    expect(saved.person).toEqual(JSON.parse(before).person); // unticked
    expect(await readFile(`${seeded.profilePath}.bak`, 'utf8')).toBe(before);
    await expect.poll(() => page.locator('#field-education-0-school').inputValue()).toBe('Example State University');

    // Dismiss what is still ticked: the profile is not touched.
    const afterAccept = await readFile(seeded.profilePath, 'utf8');
    await panel.getByRole('button', { name: 'Dismiss selected' }).click();
    await panel.getByText(/^Dismissed \d+ change\(s\)/).waitFor();
    expect(await readFile(seeded.profilePath, 'utf8')).toBe(afterAccept);
    expect(errors).toEqual([]);

    // No resume text in the request log.
    const logged = log.lines.join('\n');
    for (const value of ['Avery', 'Initech', 'Kubernetes', 'example.test', '555-0188', 'Brooklyn']) expect(logged).not.toContain(value);
  });

  it('shows a proposal made from the command line, with its quotes [R45]', async () => {
    seeded = await seedHome();
    await writeFile(defaultResumePath(seeded.home), syntheticResume());
    await importResume();
    const { page } = await openPortal();
    const panel = page.locator('#resume-import');
    await panel.getByRole('heading', { name: 'Proposed from your resume' }).waitFor();
    expect(await panel.locator('q.quote').count()).toBeGreaterThan(3);
    expect(await page.locator('#linkedin-import').isHidden()).toBe(true);
  });

  it('disables the button with a hint when there is no resume, and shows a model failure as an alert [R45]', async () => {
    seeded = await seedHome();
    const { page } = await openPortal();
    expect(await page.getByRole('button', { name: 'Import resume' }).isDisabled()).toBe(true);
    expect(await page.locator('#resume-hint').textContent()).toContain('~/.job-applier/resume.pdf');
    await portal!.close();
    portal = undefined;

    await writeFile(defaultResumePath(seeded.home), syntheticResume());
    const failing = await openPortal(() => model(async () => { throw new LlmError('auth'); }));
    await failing.page.getByRole('button', { name: 'Import resume' }).click();
    await failing.page.getByText(/ant auth login/).waitFor();
    expect(await failing.page.locator('#resume-result').getAttribute('class')).toContain('error');
    expect(await failing.page.getByRole('button', { name: 'Import resume' }).isEnabled()).toBe(true);
    expect(path.basename(defaultResumePath(seeded.home))).toBe('resume.pdf');
  });

  it('says so when the resume holds nothing new [R45]', async () => {
    seeded = await seedHome();
    await writeFile(defaultResumePath(seeded.home), syntheticResume());
    const { page } = await openPortal(() => model(async () => ({ ...fakeExtraction(), person: { firstName: null, lastName: null }, contact: { email: null, phone: null }, location: null, links: { linkedin: null, github: null, website: null }, experience: [], education: [], skills: [] })));
    await page.getByRole('button', { name: 'Import resume' }).click();
    await page.getByText('Nothing in your resume differs from your profile.').waitFor();
  });
});
