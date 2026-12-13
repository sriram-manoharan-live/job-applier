import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Page } from 'playwright';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createActionGuard } from '../../src/browser/guard.ts';
import { dangerousActions } from '../../src/drivers/workday/index.ts';
import { createWorkdayDriver } from '../../src/drivers/workday/index.ts';
import myExperience, { ResumeParseTimeout } from '../../src/drivers/workday/steps/my-experience.ts';
import type { StepContext } from '../../src/drivers/workday/steps/types.ts';
import { ProfileSchema } from '../../src/profile/index.ts';
import type { FieldStatus, RunContext, StepResult } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

const server = useFixtureServer();
const { openFixture } = useFixtureBrowser(server);

let directory: string;
let resume: string;
beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), 'workday-experience-'));
  resume = path.join(directory, 'resume.pdf');
  await writeFile(resume, '%PDF-1.4 synthetic');
});
afterEach(() => rm(directory, { recursive: true, force: true }));

const experience = [
  { title: 'Staff Engineer', company: 'Example Corp', location: 'Springfield', start: '2018-03', end: '2021-06', description: 'Led the platform team.' },
  { title: 'Engineer', company: 'Sample Inc', start: '2021-07', current: true },
];
const education = [
  { school: 'Example University', degree: 'Bachelor of Science', field: 'Computer Science', start: '2010', end: '2014', gpa: '3.9' },
  { school: 'Sample College' },
];
const links = { website: 'https://sandbox.example/qa-one', github: 'https://sandbox.example/qa-two' };

const profile = (overrides: Record<string, unknown> = {}) => ProfileSchema.parse({
  ...syntheticProfile({ experience, education, links, skills: ['TypeScript', 'Python', 'Underwater Basketweaving'], ...overrides }),
  resumePath: resume,
});

const guard = () => createActionGuard({ mode: 'dry-run', logger: { warn: vi.fn() }, dangerousActions });
const open = async (query = '') => {
  const { page } = await openFixture(`/workday/apply.html?step=my-experience${query.replace('?', '&')}`);
  // The navigator waits for the step's marker; calling `fill` directly must too.
  await page.locator('[data-automation-id="applyFlowMyExpPage"]').waitFor();
  return page;
};
const context = (page: Page, overrides: Record<string, unknown> = {}, timeoutMs = 3_000): StepContext => ({
  root: page,
  fill: { guard: guard(), step: 'my-experience', timeoutMs },
  profile: profile(overrides), mode: 'dry-run', tenantHost: 'fixture.test', answerTimeoutMs: 1_000,
});
const fillStep = async (page: Page, overrides: Record<string, unknown> = {}, timeoutMs?: number) => {
  const result = await myExperience.fill(context(page, overrides, timeoutMs));
  return (result as { fields: FieldStatus[] }).fields;
};

interface Panels {
  experience: Record<string, unknown>[];
  education: Record<string, unknown>[];
  websites: Record<string, unknown>[];
  skills: string[];
}
const panels = async (page: Page) => page.evaluate<Panels>('window.__fixture.experience()');
const clicks = (page: Page) => page.evaluate<string[]>('window.__fixture.clicks');
const statusOf = (fields: FieldStatus[], key: string) => fields.find((field) => field.key === key)?.status;
const sorted = <T extends Record<string, unknown>>(items: T[], key: string) =>
  [...items].sort((a, b) => String(a[key]).localeCompare(String(b[key])));

const expectedExperience = [
  { title: 'Engineer', company: 'Sample Inc', location: '', current: true, start: '07/2021', end: '', description: '' },
  { title: 'Staff Engineer', company: 'Example Corp', location: 'Springfield', current: false, start: '03/2018', end: '06/2021', description: 'Led the platform team.' },
];
const expectedEducation = [
  { school: 'Example University', degree: 'Bachelor of Science', field: 'Computer Science', gpa: '3.9', startYear: '2010', endYear: '2014' },
  { school: 'Sample College', degree: '', field: '', gpa: '', startYear: '', endYear: '' },
];

describe('My Experience: the parser injects duplicates and stale entries', () => {
  it('ends with exactly the profile entries after the upload is parsed', async () => {
    const page = await open();
    const fields = await fillStep(page);
    // Everything but the one skill the option list does not have.
    expect(fields.filter((field) => field.status !== 'filled').map((field) => field.key)).toEqual(['skills[2]']);
    const found = await panels(page);
    expect(sorted(found.experience, 'title')).toEqual(expectedExperience);
    expect(sorted(found.education, 'school')).toEqual(expectedEducation);
    expect(found.websites.map((site) => site['url']).sort()).toEqual(['https://sandbox.example/qa-one', 'https://sandbox.example/qa-two']);
    expect(await page.locator('[data-automation-id^="workExperience-"]').count()).toBe(2);
    expect(await page.locator('[data-automation-id^="education-"]').count()).toBe(2);
    expect(await page.locator('[data-automation-id="file-upload-successful"]').innerText()).toBe('resume.pdf');
    // The parser's duplicate and stale entries were deleted or overwritten; the missing ones added.
    expect(await clicks(page)).toContain('delete');
    expect(await clicks(page)).toContain('add');
  });

  it('does the same when the parser had already filled the page before the step started', async () => {
    const page = await open('?parsed=1');
    await fillStep(page);
    const found = await panels(page);
    expect(sorted(found.experience, 'title')).toEqual(expectedExperience);
    expect(sorted(found.education, 'school')).toEqual(expectedEducation);
    expect(found.websites).toHaveLength(2);
  });

  it('adds every entry when the parser found nothing', async () => {
    const page = await open('?noparse=1');
    await fillStep(page);
    const found = await panels(page);
    expect(sorted(found.experience, 'title')).toEqual(expectedExperience);
    expect(await clicks(page)).not.toContain('delete');
  });

  it('removes everything parsed when the profile has no entries, links or skills', async () => {
    const page = await open();
    const fields = await fillStep(page, { experience: [], education: [], links: undefined, skills: [] });
    expect(await panels(page)).toEqual({ experience: [], education: [], websites: [], skills: [] });
    expect(fields.map((field) => field.key)).toEqual(['resume', 'experience', 'education', 'websites', 'skills']);
  });

  it('is idempotent: a second pass changes nothing and does not upload or parse again', async () => {
    const page = await open();
    await fillStep(page);
    const before = await panels(page);
    const clicksBefore = (await clicks(page)).length;
    const second = await fillStep(page);
    expect(statusOf(second, 'resume')).toBe('skipped');
    expect(await panels(page)).toEqual(before);
    expect((await clicks(page)).length).toBe(clicksBefore);
  });

  it('deletes a stale entry that matches nothing and adds a fresh one, so none of its fields survive', async () => {
    const page = await open('?parsed=1');
    await fillStep(page, { experience: [experience[1]!], education: [], links: undefined });
    const found = await panels(page);
    expect(found.experience).toEqual([expectedExperience[0]]);
    expect(await clicks(page)).toContain('add');
  });
});

describe('My Experience: dates and "currently work here"', () => {
  it('reads every split date and checkbox back as filled', async () => {
    const page = await open();
    const fields = await fillStep(page);
    for (const key of [
      'experience[0].start', 'experience[0].end', 'experience[0].current',
      'experience[1].start', 'experience[1].current', 'education[0].start', 'education[0].end',
    ]) expect(statusOf(fields, key), key).toBe('filled');
    // A current job has no end date to report.
    expect(statusOf(fields, 'experience[1].end')).toBeUndefined();
  });

  it('unchecks a stale "currently work here" and fills the end date the profile has', async () => {
    const page = await open();
    const fields = await fillStep(page, { experience: [{ title: 'Intern', company: 'Defunct LLC', start: '2010-06', end: '2011-01' }] });
    expect(statusOf(fields, 'experience[0].current')).toBe('filled');
    expect(statusOf(fields, 'experience[0].end')).toBe('filled');
    expect((await panels(page)).experience).toEqual([
      { title: 'Intern', company: 'Defunct LLC', location: '', current: false, start: '06/2010', end: '01/2011', description: '' },
    ]);
  });

  it('reports a date it cannot read instead of typing it', async () => {
    const page = await open('?noparse=1');
    const fields = await fillStep(page, { experience: [{ title: 'Engineer', company: 'Sample Inc', start: 'sometime' }] });
    expect(fields.find((field) => field.key === 'experience[0].start')).toMatchObject({ status: 'skipped', reason: 'unrecognised date' });
  });
});

describe('My Experience: skills', () => {
  it('fills the skills the option list has, reports the others skipped and removes stale ones', async () => {
    const page = await open();
    const fields = await fillStep(page);
    expect(statusOf(fields, 'skills[0]')).toBe('filled');
    expect(statusOf(fields, 'skills[1]')).toBe('filled');
    expect(fields.find((field) => field.key === 'skills[2]')).toMatchObject({ status: 'skipped' });
    // "Rust" was added by the parser and is not in the profile.
    expect((await panels(page)).skills.sort()).toEqual(['Python', 'TypeScript']);
  });

  it('keeps the skills the parser got right', async () => {
    const page = await open('?parsed=1');
    const fields = await fillStep(page, { skills: ['TypeScript'] });
    expect(statusOf(fields, 'skills[0]')).toBe('filled');
    expect((await panels(page)).skills).toEqual(['TypeScript']);
  });

  it('keeps a skill the profile names loosely, as the multiselect would match it', async () => {
    const page = await open('?parsed=1');
    const fields = await fillStep(page, { skills: ['TypeScript.'] });
    expect(statusOf(fields, 'skills[0]')).toBe('filled');
    expect((await panels(page)).skills).toEqual(['TypeScript']);
  });

  it('reads a chip whose name contains its remove control\'s text', async () => {
    const page = await open('?noparse=1');
    // A chip the page drew itself; its remove control does nothing, so deleting it would show.
    await page.evaluate(`document.querySelector('[data-pills]').insertAdjacentHTML('beforeend',
      '<div data-automation-id="selectedItem"><span>×Ray</span><button type="button" data-automation-id="delete-pill">×</button></div>')`);
    const fields = await fillStep(page, { skills: ['×Ray'] }, 600);
    expect(fields.map((field) => field.key)).not.toContain('skills');
    expect(statusOf(fields, 'skills[0]')).toBe('filled');
  });

  it('finds the visible option list when a hidden one comes first on the page', async () => {
    const page = await open('?noparse=1');
    await page.evaluate(`document.body.insertAdjacentHTML('afterbegin', '<ul role="listbox" data-automation-id="promptOptions" hidden></ul>')`);
    const fields = await fillStep(page);
    expect(statusOf(fields, 'skills[0]')).toBe('filled');
    expect(statusOf(fields, 'skills[1]')).toBe('filled');
  });
});

describe('My Experience: resume and a tenant\'s own form', () => {
  it('skips the upload when the resume path is a directory, not a file', async () => {
    const page = await open('?noparse=1');
    const step = context(page);
    (step.profile as { resumePath?: string }).resumePath = directory;
    const { fields } = await myExperience.fill(step) as { fields: FieldStatus[] };
    expect(fields[0]).toMatchObject({ key: 'resume', status: 'skipped', reason: 'no resume file' });
  });

  it('skips the upload and carries on when the resume file is gone', async () => {
    const page = await open('?noparse=1');
    const step = context(page);
    (step.profile as { resumePath?: string }).resumePath = path.join(directory, 'missing.pdf');
    const { fields } = await myExperience.fill(step) as { fields: FieldStatus[] };
    expect(fields[0]).toMatchObject({ key: 'resume', status: 'skipped', reason: 'no resume file' });
    expect(statusOf(fields, 'experience')).toBe('filled');
  });

  it('uses the profile\'s resume path as given when the loader did not resolve one', async () => {
    const page = await open('?noparse=1');
    const step = context(page);
    const loose = step.profile as { resumePath?: string; resume?: string };
    delete loose.resumePath;
    loose.resume = resume;
    const { fields } = await myExperience.fill(step) as { fields: FieldStatus[] };
    expect(statusOf(fields, 'resume')).toBe('filled');
  });

  it('leaves out a field the tenant\'s form does not have', async () => {
    const page = await open('?hide=location');
    const fields = await fillStep(page);
    expect(fields.some((field) => field.key.endsWith('.location'))).toBe(false);
  });

  it('omits the upload and reports a section the page lacks as skipped', async () => {
    const page = await open();
    await page.evaluate(`for (const id of ['file-upload-input-ref', 'websiteSection', 'skillsSection']) {
      document.querySelector('[data-automation-id="' + id + '"]')?.remove();
    }`);
    const fields = await fillStep(page);
    expect(fields.find((field) => field.key === 'resume')).toMatchObject({ status: 'skipped', reason: 'upload field not found' });
    expect(fields.find((field) => field.key === 'websites')).toMatchObject({ status: 'skipped', reason: 'section not found' });
    expect(fields.find((field) => field.key === 'skills')).toMatchObject({ status: 'skipped', reason: 'section not found' });
    // With nothing in the profile for it, a missing section is not worth a status.
    const step = context(page, { links: undefined, skills: [] });
    (step.profile as { resumePath?: string }).resumePath = path.join(directory, 'missing.pdf');
    const { fields: again } = await myExperience.fill(step) as { fields: FieldStatus[] };
    expect(statusOf(again, 'experience')).toBe('filled');
    for (const key of ['resume', 'websites', 'skills']) expect(again.map((field) => field.key)).not.toContain(key);
  });

  it('counts only whole entries, not controls inside them whose ids share the prefix', async () => {
    const page = await open('?parsed=1');
    await page.evaluate(`for (const panel of document.querySelectorAll('[data-panel]')) {
      const inner = document.createElement('span');
      inner.setAttribute('data-automation-id', panel.getAttribute('data-automation-id') + '-header');
      panel.append(inner);
    }`);
    const fields = await fillStep(page);
    expect(statusOf(fields, 'experience')).toBe('filled');
    expect(sorted((await panels(page)).experience, 'title')).toEqual(expectedExperience);
  });

  it('leaves out a "currently work here" box the tenant does not have, and reports a missing start date', async () => {
    let page = await open('?noparse=1&hide=currentlyWorkHere');
    let fields = await fillStep(page, {}, 600);
    expect(fields.some((field) => field.key.endsWith('.current'))).toBe(false);
    expect(statusOf(fields, 'experience[0].start')).toBe('filled');
    page = await open('?noparse=1&hide=startDate');
    fields = await fillStep(page, {}, 600);
    expect(fields.find((field) => field.key === 'experience[0].start')).toMatchObject({ status: 'mismatch', reason: 'field not found' });
  });

  it('clears the end date the parser read for a past job the profile gives none', async () => {
    const page = await open('?parsed=1');
    const fields = await fillStep(page, {
      experience: [{ title: 'Staff Engineer', company: 'Example Corp', start: '2018-03', current: false }], education: [], links: undefined,
    });
    expect(statusOf(fields, 'experience[0].end')).toBe('filled');
    expect((await panels(page)).experience).toEqual([
      { title: 'Staff Engineer', company: 'Example Corp', location: '', current: false, start: '03/2018', end: '', description: '' },
    ]);
  });

  it('leaves a past job without an end date alone when the form has no end date', async () => {
    const page = await open('?noparse=1&hide=endDate');
    const fields = await fillStep(page, { experience: [{ title: 'Engineer', company: 'Sample Inc', start: '2021-07', current: false }] });
    expect(fields.some((field) => field.key === 'experience[0].end')).toBe(false);
  });

  it('finishes the parse and fills the rest when a parsed field is absent from the form', async () => {
    const page = await open('?hide=location');
    const fields = await fillStep(page);
    expect(await page.locator('[data-automation-id="applyFlowMyExpPage"]').getAttribute('aria-busy')).toBe('false');
    expect(statusOf(fields, 'experience')).toBe('filled');
    expect(sorted((await panels(page)).experience, 'title').map((item) => item['company'])).toEqual(['Sample Inc', 'Example Corp']);
  });

  it('reports a website entry without its URL field', async () => {
    const page = await open('?noparse=1&hide=url');
    const fields = await fillStep(page);
    expect(fields.find((field) => field.key === 'websites[0].url')).toMatchObject({ status: 'mismatch', reason: 'field not found' });
  });

  it('keeps a degree the dropdown picked loosely: a second pass deletes and adds nothing', async () => {
    const page = await open('?parsed=1');
    const overrides = { education: [{ school: 'Example University', degree: 'Bachelor-of-Science' }], links: undefined };
    await fillStep(page, overrides);
    expect((await panels(page)).education).toEqual([
      { school: 'Example University', degree: 'Bachelor of Science', field: '', gpa: '', startYear: '', endYear: '' },
    ]);
    const before = (await clicks(page)).length;
    await fillStep(page, overrides);
    expect((await clicks(page)).length).toBe(before);
  });

  it('reports the entry count as a mismatch and fills nothing when an entry cannot be deleted', async () => {
    const page = await open('?parsed=1&stuck=1');
    const fields = await fillStep(page, { links: undefined }, 600);
    expect(fields.find((field) => field.key === 'experience')).toMatchObject({ status: 'mismatch' });
    expect(fields.some((field) => field.key.startsWith('experience['))).toBe(false);
    // The stale parsed skill cannot be removed either, and that is reported, not hidden.
    expect(fields.find((field) => field.key === 'skills')).toMatchObject({ status: 'mismatch', reason: 'stale skills remain' });
  });

  it('reports a required entry field the form lacks, since the parsed value it holds would stay', async () => {
    const page = await open('?noparse=1&hide=jobTitle');
    const fields = await fillStep(page);
    expect(fields.find((field) => field.key === 'experience[0].title')).toMatchObject({ status: 'mismatch', reason: 'field not found' });
    expect(statusOf(fields, 'experience[0].company')).toBe('filled');
  });

  it('leaves no stale degree when the profile entry has none: the parsed entry is replaced, not reused', async () => {
    const page = await open('?parsed=1');
    await fillStep(page, { education: [{ school: 'Example University' }] });
    expect((await panels(page)).education).toEqual([
      { school: 'Example University', degree: '', field: '', gpa: '', startYear: '', endYear: '' },
    ]);
  });
});

describe('My Experience: waiting for the resume parser', () => {
  it('stops the run, touching nothing, when the parse never finishes', async () => {
    const page = await open('?busy=1');
    await expect(fillStep(page, {}, 600)).rejects.toThrow(ResumeParseTimeout);
    expect(await clicks(page)).toEqual([]);
    expect((await panels(page)).experience).toEqual([]);
  });

  it('waits for a parse still running from an upload shown earlier, without uploading again', async () => {
    const page = await open('?noparse=1');
    await page.evaluate(`document.querySelector('[data-automation-id="file-upload-successful"]').textContent = 'resume.pdf';
      document.querySelector('[data-automation-id="applyFlowMyExpPage"]').setAttribute('aria-busy', 'true');
      setTimeout(() => document.querySelector('[data-automation-id="applyFlowMyExpPage"]').setAttribute('aria-busy', 'false'), 700)`);
    const fields = await fillStep(page);
    expect(statusOf(fields, 'resume')).toBe('skipped');
    expect(statusOf(fields, 'experience')).toBe('filled');
  });

  it('counts a busy indicator inside the step as the parser still working', async () => {
    const page = await open('?noparse=1');
    await page.evaluate(`document.querySelector('[data-automation-id="file-upload-successful"]').setAttribute('aria-busy', 'true')`);
    await expect(fillStep(page, {}, 600)).rejects.toThrow(ResumeParseTimeout);
  });

  it('still waits for the parse when the page never confirms the upload, so the profile wins', async () => {
    // The confirmation wait runs out before the parser finishes: filling then would be overwritten.
    const page = await open('?noconfirm=1');
    const fields = await fillStep(page, {}, 400);
    expect(fields.find((field) => field.key === 'resume')).toMatchObject({ status: 'mismatch', reason: 'upload not confirmed' });
    expect(sorted((await panels(page)).experience, 'title')).toEqual(expectedExperience);
  });
});

describe('My Experience in the whole flow', () => {
  it('walks from My Information through My Experience and asks at Application Questions', async () => {
    const page = (await openFixture('/workday/apply.html')).page;
    const results: StepResult[] = [];
    let error: unknown;
    const run: RunContext = {
      page, guard: guard(), mode: 'dry-run', appId: 'app',
      target: { ats: 'workday', tenant: 'acme', jobId: 'R1', applyUrl: page.url() },
      profile: ProfileSchema.parse({
        ...syntheticProfile({
          experience, education, links, skills: ['TypeScript'],
          address: { line1: 'Building 1', city: 'Springfield', state: 'NY', postalCode: '00000', country: 'United States' },
          phoneType: 'Mobile',
          answers: { 'how-did-you-hear-about-us': 'Job board', 'have-you-previously-worked-for-this-company': false },
        }),
        resumePath: resume,
      }),
    };
    try {
      for await (const result of createWorkdayDriver({ timeoutMs: 3_000 }).steps(run)) results.push(result);
    } catch (caught) {
      error = caught;
    }
    expect(results.map((result) => result.kind === 'filled' && result.step)).toEqual(['my-information', 'my-experience', false]);
    expect(results[2]).toMatchObject({ kind: 'needs-input', step: 'application-questions' });
    expect(error).toBeUndefined();
    expect(await clicks(page)).not.toContain('submit');
    expect(sorted((await panels(page)).experience, 'title')).toEqual(expectedExperience);
  });
});
