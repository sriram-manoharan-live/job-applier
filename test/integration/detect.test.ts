import { readFile } from 'node:fs/promises';
import type { Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { confirmAts, detect } from '../../src/detect/index.ts';
import type { DetectableAts as AtsName } from '../../src/types.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { useFixtureServer } from '../support/use-fixture-server.ts';

const urls: Record<AtsName, string> = {
  workday: 'https://acme.wd5.myworkdayjobs.com/en-US/External/job/Remote/Engineer_R1/apply',
  greenhouse: 'https://job-boards.greenhouse.io/acme/jobs/123',
  ashby: 'https://jobs.ashbyhq.com/acme/11111111-2222-3333-4444-555555555555/application',
  jobvite: 'https://jobs.jobvite.com/acme/job/oAbc1/apply',
  ukg: 'https://recruiting2.ultipro.com/ACM1000ACME/JobBoard/11111111-2222-3333-4444-555555555555/OpportunityDetail?opportunityId=66666666-7777-8888-9999-000000000000',
  adp: 'https://workforcenow.adp.com/mascsr/default/mdf/recruitment/recruitment.html?cid=11111111-2222-3333-4444-555555555555&jobId=9201150089656_1',
  paylocity: 'https://recruiting.paylocity.com/Recruiting/Jobs/Apply/4732101',
  dayforce: 'https://jobs.dayforcehcm.com/en-US/acme/CANDIDATEPORTAL/jobs/239470/apply',
  workable: 'https://apply.workable.com/acme/j/ABC1234567/apply/',
  lever: 'https://jobs.lever.co/acme/58db3f8e-b108-47d1-9e6e-87a1712497cd/apply',
  smartrecruiters: 'https://jobs.smartrecruiters.com/Acme/743999912345678-platform-engineer',
  bamboohr: 'https://acme.bamboohr.com/careers/123',
  teamtailor: 'https://acme.teamtailor.com/jobs/123-designer',
  recruitee: 'https://acme.recruitee.com/o/designer',
  rippling: 'https://ats.rippling.com/acme/jobs/123',
  icims: 'https://careers-acme.icims.com/jobs/1001/robotics-technician/job?mode=apply&apply=yes',
  successfactors: 'https://career10.successfactors.com/career?company=acmeP&career_ns=job_listing&career_job_req_id=108309',
  // R54. Bullhorn's and CEIPAL's portals live on agencies' own domains: only their markers name them.
  zohorecruit: 'https://acme.zohorecruit.com/jobs/Careers/662807000012591151/Machinist',
  manatal: 'https://www.careers-page.com/acme/job/4R8X58YV/apply',
  comeet: 'https://www.comeet.com/jobs/acme/19.000/controller/D0.F6C',
  freshteam: 'https://acme.freshteam.com/jobs/pkEPsllNKrO8/sales-development-representative',
  paycom: 'https://www.paycomonline.net/v4/ats/web.php/portal/715F4103F5E4D572C92AFE85684343DC/jobs/598660',
  paycor: 'https://recruitingbypaycor.com/career/SubmitResume.action?clientId=8a7883c675e27bdc0175fbb3c1a9084d&id=8a7883a888e0b74c018907abb1c87729',
  clearcompany: 'https://acme.clearcompany.com/careers/jobs/bce8bbee-d453-2d23-facf-9cb53a2f9538/apply',
  applicantpro: 'https://acme.applicantpro.com/jobs/4226269',
  bullhorn: 'https://careers.acme-staffing.example/jobs/1234',
  ceipal: 'https://acme.ceipal.com/careers_v3/index.html',
};
const allAts = Object.keys(urls) as AtsName[];

const server = useFixtureServer();
const browser = useFixtureBrowser(server);

// Static pages need a complete marker scan at the deadline. Allow the browser round trips
// for every ATS and frame to finish even when Chromium is busy. Unit tests cover polling.
const detectStatic = (page: Page, timeoutMs: number) => detect(page, { timeoutMs, pollMs: 5_000 });

/** Serves a fixture under a real ATS URL, entirely offline. */
async function openAs(url: string, fixture: string): Promise<Page> {
  const page = await browser.newPage();
  const body = await readFile(new URL(`../fixtures/detect/${fixture}.html`, import.meta.url), 'utf8');
  await page.context().route('**/*', (route) =>
    route.request().url() === url ? route.fulfill({ contentType: 'text/html', body }) : route.abort());
  await page.goto(url);
  return page;
}

describe('detect', () => {
  it.each(allAts)('detects the %s fixture from its marker', async (ats) => {
    const page = await openAs(urls[ats], ats);

    expect(await detect(page)).toEqual({ kind: 'detected', ats, via: 'page', frame: page.mainFrame() });
    for (const other of allAts) expect(await confirmAts(page, other)).toBe(other === ats);
  });

  // SRI-96: live tenants land on "Start Your Application" before any form, and the link is a Workday URL.
  it('detects the Workday start page ("Start Your Application") as Workday', async () => {
    const page = await openAs(urls.workday, 'workday-start');

    expect(await detect(page)).toEqual({ kind: 'detected', ats: 'workday', via: 'page', frame: page.mainFrame() });
    expect(await confirmAts(page, 'workday')).toBe(true);
  });

  it.each([
    ['third-party-greenhouse', 'greenhouse'],
    ['third-party-jobvite', 'jobvite'],
    ['third-party-lever', 'lever'],
    ['grnhse-embed', 'greenhouse'],
    ['nested-frame', 'jobvite'],
  ] as const)('detects the cross-origin frame in %s', async (fixture, ats) => {
    const { page } = await browser.openFixture(`/detect/${fixture}.html`);

    const frameUrl = server().altUrl(`/detect/${ats}.html`);
    const result = await detect(page);

    expect(result).toEqual({ kind: 'detected', ats, via: 'frame', frameUrl, frame: expect.anything() });
    expect(result.kind === 'detected' && result.frame.url()).toBe(frameUrl);
    expect(new URL(page.url()).origin).not.toBe(server().altOrigin);
    expect(await confirmAts(page, ats)).toBe(true);
  });

  it('stops with an explanation when a Greenhouse URL serves Ashby markers', async () => {
    const page = await openAs(urls.greenhouse, 'ashby');

    expect(await detectStatic(page, 1500)).toEqual({
      kind: 'mismatch',
      urlAts: 'greenhouse',
      domAts: ['ashby'],
      detail: expect.stringMatching(/Greenhouse job \(job-boards\.greenhouse\.io\).*Ashby markers/),
    });
  });

  it('does not detect a Jobvite wrapper whose form never loads', async () => {
    const { page } = await browser.openFixture('/detect/jobvite-wrapper.html');

    expect(await detectStatic(page, 500)).toEqual({
      kind: 'unsupported', detail: expect.stringContaining('embedded Jobvite slot'),
    });
    expect(await confirmAts(page, 'jobvite')).toBe(false);
  });

  // SRI-94: `form.jv-form` alone is Jobvite's empty "paste your resume" box, not the application.
  it('does not take Jobvite\'s paste-your-resume form for the application', async () => {
    const { page } = await browser.openFixture('/detect/plain.html');
    await page.setContent('<form class="jv-form"><textarea aria-label="Type or paste your Resume here"></textarea></form>');

    expect(await confirmAts(page, 'jobvite')).toBe(false);
  });

  it('reads an embed slot that is only the careersite iframe as Jobvite', async () => {
    const { page } = await browser.openFixture('/detect/plain.html');
    await page.setContent('<iframe class="jv-careersite-iframe" title="Apply" src="about:blank"></iframe>');

    expect(await detectStatic(page, 500)).toEqual({
      kind: 'unsupported', detail: expect.stringContaining('embedded Jobvite slot'),
    });
  });

  it('stops when a cross-origin Greenhouse frame serves Ashby markers', async () => {
    const { page } = await browser.openFixture('/detect/plain.html');
    const frameUrl = urls.greenhouse;
    const body = await readFile(new URL('../fixtures/detect/ashby.html', import.meta.url), 'utf8');
    await page.context().route(frameUrl, (route) => route.fulfill({ contentType: 'text/html', body }));
    await page.setContent(`<iframe src="${frameUrl}"></iframe>`);

    expect(await detectStatic(page, 1500)).toEqual({
      kind: 'mismatch', urlAts: 'greenhouse', domAts: ['ashby'], detail: expect.stringContaining('embedded frame'),
    });
  });

  // R49: Lever's form is `form#application-form` too, as Greenhouse's is: the Lever marker needs its own question blocks.
  it('[R49] tells Lever\'s form from Greenhouse\'s, both ways', async () => {
    const lever = await openAs(urls.lever, 'lever');
    expect(await confirmAts(lever, 'lever')).toBe(true);
    expect(await confirmAts(lever, 'greenhouse')).toBe(false);
    const greenhouse = await openAs(urls.greenhouse, 'greenhouse');
    expect(await confirmAts(greenhouse, 'lever')).toBe(false);
  });

  it('[R49] stops when a Lever URL serves Greenhouse markers', async () => {
    const page = await openAs(urls.lever, 'greenhouse');

    expect(await detectStatic(page, 5000)).toEqual({
      kind: 'mismatch', urlAts: 'lever', domAts: ['greenhouse'], detail: expect.stringMatching(/Lever job.*Greenhouse markers/),
    });
  });

  it('reports a page without markers as unsupported', async () => {
    const { page } = await browser.openFixture('/detect/plain.html');

    expect(await detectStatic(page, 500)).toMatchObject({ kind: 'unsupported' });
  });

  it('does not trust an ATS URL that shows no marker', async () => {
    const page = await openAs(urls.greenhouse, 'plain');

    expect(await detectStatic(page, 500)).toEqual({
      kind: 'unsupported', detail: expect.stringContaining('Greenhouse'),
    });
  });
});
