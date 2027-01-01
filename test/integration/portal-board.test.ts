/**
 * The portal board in a real Chromium, against a real portal on a seeded temp home (R38). Nothing reaches an ATS:
 * resume goes to a fake job runner, and every application is synthetic.
 */
import { readFile, rm, writeFile } from 'node:fs/promises';
import { fileSource } from '../../src/profile/index.ts';
import path from 'node:path';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContextOptions, Page } from 'playwright';
import { afterAll, afterEach, describe, expect, it, vi, type RunnerTask } from 'vitest';
import { writeFileAtomic } from '../../src/home/atomic.ts';
import { JobRunner, startPortal, type Portal } from '../../src/portal/index.ts';
import type { Spawner } from '../../src/portal/jobs.ts';
import { Tracker, type TrackerEntry } from '../../src/tracker/index.ts';
import { useFixtureBrowser } from '../support/browser.ts';
import { fakeChild, QUESTIONS, seedHome, type Seeded } from '../unit/portal/helpers.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';
import { fakeModel, typed } from '../unit/ai/fixture.ts';
import type { LlmProvider } from '../../src/llm/provider.ts';

/** A real 1×1 PNG, so the gallery's image actually decodes. */
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const HOSTILE = '<img src=x onerror="document.title=\'pwned\'">';

const { newPage } = useFixtureBrowser();

interface Board {
  seeded: Seeded;
  portal: Portal;
  page: Page;
  /** The application with stored progress, pending questions and two screenshots. */
  questions: string;
  /** The application with stored progress and nothing pending: it can resume. */
  ready: string;
  submitted: string;
  rejected: string;
  hostile: string;
}

const opened: Board[] = [];
/** Each function in app.ts (by its start offset) and whether any page ran it. */
const functions = new Map<number, { name: string; ran: boolean }>();

/** This test file, so the coverage check can tell whether every test in it ran. */
let file: RunnerTask | undefined;

afterEach(async ({ task }) => {
  file = task.file;
  for (const { page, portal, seeded } of opened.splice(0)) {
    if (!page.isClosed()) {
      for (const entry of await page.coverage.stopJSCoverage()) {
        if (!entry.url.endsWith('/app.ts')) continue;
        for (const fn of entry.functions) {
          const start = fn.ranges[0]!.startOffset;
          const known = functions.get(start) ?? { name: fn.functionName || `anonymous@${start}`, ran: false };
          known.ran ||= fn.ranges[0]!.count > 0;
          functions.set(start, known);
        }
      }
    }
    await portal.close();
    await rm(seeded.home.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

const event = (type: string, at: string, source: TrackerEntry['events'][number]['source'], status: TrackerEntry['status'], note?: string) =>
  ({ type, at, source, status, ...(note && { note }) });

const entry = (appId: string, fields: Partial<TrackerEntry>): TrackerEntry => ({
  appId, ats: 'greenhouse', company: 'Acme', title: 'Engineer', jobUrl: null, status: 'draft',
  createdAt: '2026-12-01T09:00:00.000Z', updatedAt: '2026-12-01T09:00:00.000Z', events: [], ...fields,
});

/** A temp home with five applications across statuses, ATSes and event sources, a portal over it, and a page signed in. */
async function openBoard(options: {
  runner?: JobRunner; before?: (page: Page) => Promise<void>; context?: BrowserContextOptions; llm?: () => LlmProvider;
} = {}): Promise<Board> {
  const seeded = await seedHome(QUESTIONS);
  const shots = seeded.store.paths(seeded.appId).screenshots;
  await writeFile(path.join(shots, '01-start.png'), PIXEL, { mode: 0o600 });
  await writeFile(path.join(shots, '02-review.png'), PIXEL, { mode: 0o600 });
  const ready = await seeded.store.create({
    target: { ats: 'ashby', jobId: '7', boardToken: 'globex', applyUrl: 'https://jobs.ashby.test/globex/7' },
    mode: 'dry-run', profileFingerprint: `p2:${'1'.repeat(64)}`, currentStep: 'fill',
  });
  const ids = { questions: seeded.appId, ready: ready.appId, submitted: 'b'.repeat(64), rejected: 'c'.repeat(64), hostile: 'd'.repeat(64) };
  const applications: TrackerEntry[] = [
    entry(ids.questions, {
      company: 'Acme Robotics', title: 'Platform Engineer', status: 'needs-input', jobUrl: 'https://boards.jobhost.test/acme/jobs/42', role: 'lead',
      updatedAt: '2026-12-05T10:00:00.000Z',
      events: [
        event('created', '2026-12-01T09:00:00.000Z', 'cli', 'draft'),
        event('needs-input', '2026-12-05T10:00:00.000Z', 'cli', 'needs-input'),
      ],
    }),
    entry(ids.ready, { ats: 'ashby', company: 'Globex', title: 'Data Engineer', status: 'at-review', updatedAt: '2026-12-04T10:00:00.000Z', role: 'ic' }),
    entry(ids.submitted, {
      ats: 'workday', company: 'Initech', title: null, status: 'submitted', jobUrl: 'https://initech.wd1.test/job/9',
      updatedAt: '2026-12-06T10:00:00.000Z',
      events: [
        event('imported', '2026-11-20T08:00:00.000Z', 'import', 'draft'),
        event('submitted', '2026-12-02T08:00:00.000Z', 'cli', 'submitted'),
        event('mail', '2026-12-03T08:00:00.000Z', 'mail', 'submitted', 'confirmation received'),
        event('mark', '2026-12-06T10:00:00.000Z', 'portal', 'submitted', 'followed up'),
      ],
    }),
    entry(ids.rejected, { company: 'Umbrella', title: 'SRE', status: 'rejected', updatedAt: '2026-12-02T10:00:00.000Z' }),
    entry(ids.hostile, { company: HOSTILE, title: 'Tester', status: 'draft', updatedAt: '2026-12-03T10:00:00.000Z', jobUrl: null }),
  ];
  await writeFileAtomic(path.join(seeded.home.root, 'tracker.json'), JSON.stringify({ schemaVersion: 1, applications }));
  const portal = await startPortal({
    home: seeded.home, profileSource: fileSource(seeded.profilePath), mode: 'dry-run', ...(options.runner && { runner: options.runner }),
    ...(options.llm && { llm: options.llm }),
    logger: { info: () => undefined } as never,
  });
  const page = await newPage(options.context);
  await page.coverage.startJSCoverage({ resetOnNavigation: false });
  await options.before?.(page);
  const board = { seeded, portal, page, ...ids };
  opened.push(board);
  await page.goto(portal.url);
  return board;
}

const column = (page: Page, status: string) => page.locator(`section.column[data-status="${status}"]`);
// Strings, so they run in the page: this file is type-checked without the DOM types.
const focusedCompany = (page: Page) => page.evaluate<string | undefined>("document.activeElement?.querySelector('.company')?.textContent");
const focusedId = (page: Page) => page.evaluate<string | undefined>('document.activeElement?.id');
/** The decoded width of an image, once it has loaded (0 before). Runs in the page. */
const decoded = (img: unknown) => {
  const image = img as { complete: boolean; naturalWidth: number };
  return image.complete ? image.naturalWidth : 0;
};
const tracked = async (board: Board, appId: string) => new Tracker(board.seeded.home).get(appId);

describe('portal board', () => {
  it('shows every application in its status column, with counts, badges and every column present', async () => {
    const { page } = await openBoard();
    await expect.poll(() => page.locator('#summary').textContent()).toBe('5 tracked applications');
    expect(await page.locator('section.column').count()).toBe(14);
    expect(await page.locator('section.column h2').first().textContent()).toBe('Draft 1 applications'); // "applications" is for screen readers only
    for (const [status, companies] of Object.entries({
      'needs-input': ['Acme Robotics'], 'at-review': ['Globex'], submitted: ['Initech'], rejected: ['Umbrella'], draft: [HOSTILE], offer: [],
    })) {
      expect(await column(page, status).locator('.company').allTextContents(), status).toEqual(companies);
      expect(await column(page, status).locator('.count').textContent(), status).toBe(String(companies.length));
    }
    const card = column(page, 'needs-input').locator('.card');
    expect(await card.locator('.badge-needs-input').textContent()).toBe('Needs input');
    expect(await card.locator('.title').textContent()).toBe('Platform Engineer');
    expect(await card.locator('.meta').textContent()).toBe('greenhouse · 2026-12-05 10:00');
    expect(await column(page, 'submitted').locator('.title').textContent()).toBe('Untitled role');
    // The hostile company is text, not markup.
    expect(await page.locator('#board img').count()).toBe(0);
    expect(await page.title()).toBe('Job Applier');
    expect(await page.locator('#mode').textContent()).toBe('Choose Dry run or Real application on the Apply page.');
  });

  it('filters by status, ATS and text, with counts, and shows the same rows as a table', async () => {
    const { page } = await openBoard();
    await page.locator('.card').first().waitFor();
    expect(await page.locator('#status-filters label').allTextContents()).toContain(' Needs input (1)');
    await page.getByLabel('ATS').selectOption('greenhouse');
    expect(await page.locator('.card .company').allTextContents()).toEqual([HOSTILE, 'Acme Robotics', 'Umbrella']);
    expect(await page.locator('#summary').textContent()).toBe('3 of 5 tracked applications shown');
    await page.getByRole('checkbox', { name: /Rejected/ }).check();
    expect(await page.locator('.card .company').allTextContents()).toEqual(['Umbrella']);
    expect(await column(page, 'rejected').locator('.count').textContent()).toBe('1');
    expect(await column(page, 'draft').locator('.count').textContent()).toBe('0');
    await page.getByRole('button', { name: 'Clear filters' }).click();
    await page.getByLabel('Search').fill('ENGINEER');
    expect(await page.locator('.card .company').allTextContents()).toEqual(['Acme Robotics', 'Globex']);

    await page.getByRole('button', { name: 'Table' }).click();
    await page.waitForURL(/#\/table$/);
    await expect.poll(() => page.getByRole('button', { name: 'Table' }).getAttribute('aria-pressed')).toBe('true');
    expect(await page.locator('#board').isHidden()).toBe(true);
    const rows = page.locator('#table tbody tr');
    expect(await rows.count()).toBe(2);
    expect(await rows.first().locator('th').textContent()).toBe('Acme Robotics');
    expect(await rows.first().locator('td').allTextContents()).toEqual(['Platform Engineer', 'greenhouse', 'lead', 'Needs inputNeeds input', '2026-12-05 10:00']);
    await page.getByRole('button', { name: 'Clear filters' }).click();
    expect(await rows.count()).toBe(5);
    expect(await page.locator('#table tbody tr th').allTextContents()).toContain(HOSTILE);
    await page.getByRole('button', { name: 'Board' }).click();
    await page.waitForURL(/#\/$/);
    await expect.poll(() => page.locator('#board').isVisible()).toBe(true);
  });

  it('is usable from the keyboard, with landmarks and roles', async () => {
    const { page } = await openBoard();
    await page.locator('.card').first().waitFor();
    expect(await page.getByRole('region', { name: /Needs input/ }).count()).toBe(1);
    expect(await page.getByRole('search').count()).toBe(1);
    expect(await page.getByRole('listitem').count()).toBe(5);
    const first = column(page, 'draft').locator('.card');
    await first.focus();
    await page.keyboard.press('ArrowRight');
    expect(await focusedCompany(page)).toBe('Acme Robotics');
    await page.keyboard.press('ArrowDown'); // the column has one card: focus stays
    await page.keyboard.press('x'); // not a navigation key
    expect(await focusedCompany(page)).toBe('Acme Robotics');
    await page.keyboard.press('ArrowLeft');
    expect(await focusedCompany(page)).toBe(HOSTILE);
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    await page.waitForURL(/#\/applications\/[0-9a-f]{64}$/);
    await expect.poll(() => focusedId(page)).toBe('detail-heading');
  });

  it('opens a card into its detail: timeline, pending questions, job link and screenshots', async () => {
    const board = await openBoard();
    const { page } = board;
    await column(page, 'needs-input').locator('.card').click();
    await page.waitForURL(new RegExp(`#/applications/${board.questions}$`));
    await page.locator('#questions').waitFor();
    expect(await page.locator('#detail-heading').textContent()).toBe('Acme Robotics — Platform Engineer');
    expect(await page.locator('#questions li').allTextContents()).toEqual([
      'Years of experience (required · text)', 'Willing to relocate? (optional · select · options: Yes, No)',
    ]);
    const link = page.locator('#job-link');
    expect(await link.getAttribute('href')).toBe('https://boards.jobhost.test/acme/jobs/42');
    expect(await link.getAttribute('target')).toBe('_blank');
    expect(await link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(await page.locator('#timeline li').allTextContents()).toEqual([
      '2026-12-05 10:00 · CLI · Needs input · needs-input', '2026-12-01 09:00 · CLI · Draft · created',
    ]);
    const images = page.locator('.gallery img');
    expect(await images.count()).toBe(2);
    expect(await images.first().getAttribute('alt')).toBe('Step 1: start');
    await expect.poll(() => images.first().evaluate(decoded)).toBe(1);
    await page.getByRole('button', { name: 'Enlarge Step 2: review' }).click();
    const viewer = page.locator('#viewer');
    expect(await viewer.getAttribute('open')).toBe('');
    expect(await page.locator('#viewer-caption').textContent()).toBe('Step 2: review');
    await expect.poll(() => page.locator('#viewer-image').evaluate(decoded)).toBe(1);
    await page.getByRole('button', { name: 'Close' }).click();
    await expect.poll(() => viewer.getAttribute('open')).toBeNull();

    // Every event source shows on the timeline; an application without screenshots or link says so.
    await page.goto(`${board.portal.origin}/#/applications/${board.submitted}`);
    await expect.poll(() => page.locator('#timeline li').allTextContents()).toEqual([
      '2026-12-06 10:00 · Portal · Submitted · mark: followed up',
      '2026-12-03 08:00 · Mail · Submitted · mail: confirmation received',
      '2026-12-02 08:00 · CLI · Submitted · submitted',
      '2026-11-20 08:00 · Import · Draft · imported',
    ]);
    expect(await page.getByText('No screenshots yet.').count()).toBe(1);
    expect(await page.getByText('No questions are pending.').count()).toBe(1);
    expect(await page.locator('#resume').count()).toBe(0); // no stored progress
    await page.goto(`${board.portal.origin}/#/applications/${board.hostile}`);
    await expect.poll(() => page.locator('#detail-heading').textContent()).toBe(`${HOSTILE} — Tester`);
    expect(await page.getByText('No job page link.').count()).toBe(1);
    expect(await page.locator('#detail img').count()).toBe(0);
    await page.locator('#back').click();
    await page.waitForURL(/#\/$/);
    await expect.poll(() => page.locator('#detail').isHidden()).toBe(true);
  });

  it('marking a status moves the card and is recorded as a portal event', async () => {
    const board = await openBoard();
    const { page } = board;
    await column(page, 'submitted').locator('.card').click();
    await page.locator('#mark-status').waitFor();
    expect(await page.locator('#mark-status option').allTextContents()).toEqual(['Confirmed', 'Assessment', 'Interview', 'Offer', 'Rejected']);
    await page.getByLabel('Mark as').selectOption('interview');
    await page.getByLabel('Note (optional)').fill('phone screen booked');
    // A double click sends one request: the controls are disabled until it settles.
    await page.getByRole('button', { name: 'Mark status' }).dblclick();
    await expect.poll(() => page.locator('#action-status').textContent()).toBe('Marked as Interview');
    await expect.poll(() => focusedId(page)).toBe('detail-heading');
    expect((await tracked(board, board.submitted)).events.filter(({ status }) => status === 'interview')).toHaveLength(1);
    expect(await page.locator('#timeline li').first().textContent()).toMatch(/· Portal · Interview · mark: phone screen booked$/);
    const stored = await tracked(board, board.submitted);
    expect(stored.status).toBe('interview');
    expect(stored.events.at(-1)).toMatchObject({ source: 'portal', status: 'interview', note: 'phone screen booked' });
    await page.locator('#back').click();
    await expect.poll(() => column(page, 'interview').locator('.company').allTextContents()).toEqual(['Initech']);
    expect(await column(page, 'submitted').locator('.card').count()).toBe(0);
    expect(await page.locator('#status-filters label').allTextContents()).toContain(' Interview (1)');

    // A closed application offers no moves at all.
    await column(page, 'rejected').locator('.card').click();
    await expect.poll(() => page.getByText('No actions: this application is closed.').count()).toBe(1);
    expect(await page.locator('#mark-form, #withdraw, #resume').count()).toBe(0);
  });

  it('withdraws only after a confirm step', async () => {
    const board = await openBoard();
    const { page } = board;
    await page.goto(`${board.portal.origin}/#/applications/${board.submitted}`);
    await page.getByRole('button', { name: 'Withdraw…' }).click();
    await expect.poll(() => focusedId(page)).toBe('withdraw-confirm');
    await page.getByRole('button', { name: 'Cancel' }).click();
    expect(await page.locator('#withdraw-confirm').isHidden()).toBe(true);
    expect((await tracked(board, board.submitted)).status).toBe('submitted');
    await page.getByRole('button', { name: 'Withdraw…' }).click();
    await page.getByRole('button', { name: 'Confirm withdraw' }).click();
    await expect.poll(() => page.locator('#action-status').textContent()).toBe('Withdrawn');
    expect((await tracked(board, board.submitted)).events.at(-1)).toMatchObject({ source: 'portal', status: 'withdrawn' });
    await page.locator('#back').click();
    await expect.poll(() => column(page, 'withdrawn').locator('.company').allTextContents()).toEqual(['Initech']);

    // Withdrawing an application with unfinished stored progress takes Resume away with it.
    await page.goto(`${board.portal.origin}/#/applications/${board.ready}`);
    await page.getByRole('button', { name: 'Resume application' }).waitFor();
    await page.getByRole('button', { name: 'Withdraw…' }).click();
    await page.getByRole('button', { name: 'Confirm withdraw' }).click();
    await expect.poll(() => page.getByText('No actions: this application is closed.').count()).toBe(1);
    expect(await page.locator('#resume').count()).toBe(0);
  });

  it('shows each application\'s role and filters by it [R55]', async () => {
    const { page, ...board } = await openBoard();
    await page.locator('.card').first().waitFor();
    expect(await page.locator('#role-filter option').allTextContents()).toEqual(['All', 'ic', 'lead']);
    await page.locator('#role-filter').selectOption('ic');
    expect(await page.locator('.card .company').allTextContents()).toEqual(['Globex']);
    expect(await page.locator('.card .role').allTextContents()).toEqual(['Role: ic']);
    expect(await page.locator('#summary').textContent()).toBe('1 of 5 tracked applications shown');
    await page.getByRole('button', { name: 'Clear filters' }).click();
    expect(await page.locator('.card').count()).toBe(5);
    await page.goto(`${board.portal.origin}/#/applications/${board.questions}`);
    await expect.poll(() => page.locator('.facts').textContent()).toContain('Role: lead');
  });

  it('starts a dry run of a job URL from the Apply page with the one profile file [R55]', async () => {
    const child = fakeChild();
    const spawn = vi.fn<Spawner>(() => child.child as never);
    const board = await openBoard({ runner: new JobRunner({ spawn }) });
    const { page } = board;
    await page.locator('.card').first().waitFor();
    await page.getByRole('link', { name: 'Apply' }).click();
    await page.waitForURL(/#apply$/);
    await expect.poll(() => page.locator('#view-apply').isVisible()).toBe(true);
    expect(await page.locator('#board').isHidden()).toBe(true);
    // One profile file: there is no role to choose.
    expect(await page.locator('#apply-role').isHidden()).toBe(true);
    await page.getByLabel('Job URL').fill('javascript:alert(1)');
    await page.getByRole('button', { name: 'Start dry run' }).click();
    await expect.poll(() => page.locator('#apply-status').textContent()).toBe("Enter the job's http(s) address");
    expect(spawn).not.toHaveBeenCalled();

    await page.getByLabel('Job URL').fill('https://boards.jobhost.test/acme/jobs/77');
    await page.getByRole('button', { name: 'Start dry run' }).click();
    await expect.poll(() => page.locator('#apply-status').textContent()).toBe('Started a dry run. Follow it in Running now; it stops at review.');
    expect(spawn.mock.calls[0]![1].slice(-4)).toEqual(['https://boards.jobhost.test/acme/jobs/77', '--json', '--profile', board.seeded.profilePath]);
    await expect.poll(() => page.locator('#job-status').textContent()).toBe('Application run running for the new application…');
    // The run adds an application; once it ends the board shows it.
    const tracker = new Tracker(board.seeded.home);
    const added = 'e'.repeat(64);
    const file = path.join(board.seeded.home.root, 'tracker.json');
    const current = JSON.parse(await readFile(file, 'utf8')) as { schemaVersion: 1; applications: TrackerEntry[] };
    current.applications.push(entry(added, { company: 'Hooli', status: 'at-review', role: undefined, updatedAt: '2026-12-07T10:00:00.000Z' }));
    await writeFileAtomic(file, JSON.stringify(current));
    child.finish(0, `{"status":"review","appId":"${added}"}\n`);
    await expect.poll(() => page.locator('#job-status').textContent()).toBe('Application run finished for eeeeeeee: review');
    await page.getByRole('link', { name: 'Applications' }).click();
    await expect.poll(() => page.locator('#summary').textContent()).toBe('6 tracked applications');
    expect((await tracker.get(added)).company).toBe('Hooli');
  });

  it('[R52] assisted apply: a job board posting opens its answer panel; copy, answer, draft, "I applied"; the board is never touched', async () => {
    // The "board": a loopback page standing in for Indeed, opened in the candidate's own browser. It records every request.
    const requests: { method: string; url: string }[] = [];
    const boardServer = createServer((request: IncomingMessage, response) => {
      requests.push({ method: request.method!, url: request.url! });
      response.setHeader('content-type', 'text/html');
      response.end('<form method="post" action="/apply"><input name="email"><button>Submit your application</button></form>');
    });
    await new Promise<void>((done) => boardServer.listen(0, '127.0.0.1', done));
    const boardOrigin = `http://127.0.0.1:${(boardServer.address() as AddressInfo).port}`;
    try {
      const child = fakeChild();
      const spawn = vi.fn<Spawner>(() => child.child as never);
      const model = fakeModel(typed('I like building Go services.', 'profile', 'skills: Go, TypeScript'));
      const board = await openBoard({
        runner: new JobRunner({ spawn }), llm: () => model,
        context: { permissions: ['clipboard-read', 'clipboard-write'] },
      });
      const { page, seeded } = board;
      await writeFile(seeded.profilePath, JSON.stringify(syntheticProfile({
        skills: ['Go', 'TypeScript'], answers: { 'Desired salary': '$150,000', 'Cover letter': 'Dear hiring team,\nI would love to join.' },
      })), { mode: 0o600 });
      const portalRequests: string[] = [];
      page.on('request', (request) => portalRequests.push(request.url()));

      // Apply page: an Indeed link runs `apply --assisted`; the run tracks the posting and the page opens its panel.
      await page.locator('.card').first().waitFor();
      await page.getByRole('link', { name: 'Apply' }).click();
      await page.getByLabel('Job URL').fill('https://www.indeed.com/viewjob?jk=abc');
      await page.getByRole('button', { name: 'Start dry run' }).click();
      await expect.poll(() => spawn.mock.calls.length).toBe(1);
      expect(spawn.mock.calls[0]![1]).toContain('--assisted');
      const { appId } = await new Tracker(seeded.home).startAssisted({ board: 'indeed', jobUrl: 'https://www.indeed.com/viewjob?jk=abc', company: 'Contoso Robotics' });
      child.finish(0, `{"status":"review","step":"assisted","appId":"${appId}"}\n`);
      await page.waitForURL(new RegExp(`#/applications/${appId}$`));
      await page.locator('#assist-intro').waitFor();
      expect(await page.locator('#assist-intro').textContent()).toContain('Apply on Indeed yourself');

      // The candidate's own browser, on the board's page (the opener's one visit).
      const candidate = await newPage();
      await candidate.goto(`${boardOrigin}/viewjob?jk=abc`);

      // Every value with a Copy button: the click puts it on the clipboard.
      const row = (id: string) => page.locator(`li.assist-field[data-field="${id}"]`);
      await expect.poll(() => row('profile.email').locator('input').inputValue()).toBe('taylor@example.com');
      await row('profile.email').getByRole('button', { name: 'Copy Email' }).click();
      await expect.poll(() => page.locator('#assist-status').textContent()).toBe('Copied Email.');
      expect(await page.evaluate<string>('navigator.clipboard.readText()')).toBe('taylor@example.com');
      await row('answer.Cover letter').getByRole('button', { name: 'Copy Cover letter' }).click();
      expect(await page.evaluate<string>('navigator.clipboard.readText()')).toBe('Dear hiring team,\nI would love to join.');
      expect(await row('answer.Desired salary').locator('input').inputValue()).toBe('$150,000');
      expect(await page.locator('section.assist-group h4').allTextContents()).toEqual(['Contact', 'Work and eligibility', 'Resume and cover letter']);

      // The job's own details, as the board shows them.
      await page.locator('#assist-title').fill('Widget Specialist');
      await page.getByRole('button', { name: 'Save job details' }).click();
      await expect.poll(() => page.locator('#detail-heading').textContent()).toBe('Contoso Robotics — Widget Specialist');

      // A question the board asks that nothing covers: answered here and saved to the profile.
      await page.locator('#assist-question').fill('Do you have a driving licence?');
      await page.locator('#assist-answer').fill('Yes');
      await page.getByRole('button', { name: 'Save answer' }).click();
      await expect.poll(() => page.locator('#assist-status').textContent()).toBe('Answer saved to your profile.');
      expect(JSON.parse(await readFile(seeded.profilePath, 'utf8')).answers).toMatchObject({ 'do you have a driving licence': 'Yes' });
      await expect.poll(() => row('answer.do you have a driving licence').count()).toBe(1);

      // An AI draft is only saved once the candidate accepts it.
      await page.locator('#assist-question').fill('Why do you want this job?');
      await page.getByRole('button', { name: 'Draft with AI' }).click();
      await expect.poll(() => page.locator('#assist-answer').inputValue()).toBe('I like building Go services.');
      await page.locator('#assist-draft-note').waitFor();
      await page.getByRole('button', { name: 'Reject draft' }).click();
      await expect.poll(() => page.locator('#assist-status').textContent()).toBe('Draft rejected.');
      await page.getByRole('button', { name: 'Draft with AI' }).click();
      await expect.poll(() => page.locator('#assist-answer').inputValue()).toBe('I like building Go services.');
      await page.locator('#assist-answer').fill('I like building Go services for robots.');
      await page.getByRole('button', { name: 'Accept draft' }).click();
      await expect.poll(() => page.locator('#assist-status').textContent()).toBe('Answer saved to your profile.');
      expect(JSON.parse(await readFile(seeded.profilePath, 'utf8')).answers).toMatchObject({ 'why do you want this job': 'I like building Go services for robots.' });

      // The candidate submits on the board themselves, then says so here.
      await page.getByRole('button', { name: 'I applied' }).click();
      await expect.poll(() => page.locator('#action-status').textContent()).toBe('Marked as applied');
      const entry = await new Tracker(seeded.home).get(appId);
      expect(entry.status).toBe('submitted');
      expect(entry.events.at(-1)).toMatchObject({ type: 'applied', source: 'portal', ref: 'indeed' });
      expect(await page.locator('#assist-applied').count()).toBe(0);

      // No automation touched the board: one page load by the candidate, no form post, and the portal never asked for it.
      expect(requests).toEqual([{ method: 'GET', url: '/viewjob?jk=abc' }]);
      expect(portalRequests.filter((url) => !url.startsWith(board.portal.origin))).toEqual([]);
    } finally {
      await new Promise((done) => boardServer.close(done));
    }
  });

  it('resumes through the job runner, and says why when it cannot', async () => {
    const child = fakeChild();
    const spawn = vi.fn<Spawner>(() => child.child as never);
    const board = await openBoard({ runner: new JobRunner({ spawn }) });
    const { page } = board;
    await page.goto(`${board.portal.origin}/#/applications/${board.questions}`);
    await page.getByRole('button', { name: 'Resume application' }).click();
    await expect.poll(() => page.locator('#action-status').textContent()).toBe('Answer the pending questions first');
    expect(spawn).not.toHaveBeenCalled();

    await page.goto(`${board.portal.origin}/#/applications/${board.ready}`);
    await page.getByRole('button', { name: 'Resume application' }).click();
    await expect.poll(() => page.locator('#action-status').textContent()).toBe('Resume started');
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]![1]).toEqual(expect.arrayContaining(['resume', board.ready, '--json']));
    await page.getByRole('button', { name: 'Resume application' }).click();
    // SRI-126: the refusal names the run going, with Cancel right there.
    await expect.poll(() => page.locator('#action-status').textContent()).toMatch(/^This application is already running or queued/);
    // Cancel there stops it.
    await page.locator('#action-status .run-cancel').click();
    await expect.poll(() => page.locator('#action-status .run-result').textContent()).toBe('Cancelled: nothing was submitted. You can resume it later.');
    expect(child.child.kill).toHaveBeenCalledWith('SIGTERM');
  });

  it('re-fills an application filled from an older profile, with the job status live and the detail redrawn at its end', async () => {
    const child = fakeChild();
    const spawn = vi.fn<Spawner>(() => child.child as never);
    const board = await openBoard({ runner: new JobRunner({ spawn }) });
    const { page } = board;
    // With a résumé the profile's fingerprint can be told: every seeded application was filled from another one.
    await writeFile(path.join(board.seeded.home.root, 'resume.pdf'), '%PDF-1.4 fake', { mode: 0o600 });
    await page.reload();
    await page.locator('#board .badge-profile-changed').first().waitFor();
    await page.goto(`${board.portal.origin}/#/applications/${board.ready}`);
    await page.locator('#refill').waitFor();
    expect(await page.locator('#resume').count()).toBe(0);
    await page.locator('#refill').click();
    await expect.poll(() => page.locator('#action-status').textContent()).toBe('Re-fill started');
    await expect.poll(() => page.locator('#job-status').textContent()).toMatch(/^Re-fill running for/);
    child.finish(0, '{"status":"review"}\n');
    await expect.poll(() => page.locator('#job-status').textContent(), { timeout: 10_000 }).toMatch(/^Re-fill finished for \w+: review$/);
  });

  it('answers the pending questions into the bank and resumes; the profile and answers views feed the board', async () => {
    const child = fakeChild();
    const spawn = vi.fn<Spawner>(() => child.child as never);
    const board = await openBoard({ runner: new JobRunner({ spawn }) });
    const { page } = board;
    await page.goto(`${board.portal.origin}/#/applications/${board.questions}`);
    await page.locator('#pending-questions').waitFor();
    await page.getByLabel('Years of experience *').fill('7');
    await page.locator('#answers-resume').click();
    await expect.poll(() => page.locator('#action-status').textContent()).toBe('Resume started');
    expect(spawn).toHaveBeenCalledTimes(1);
    child.finish(0, '{"status":"review"}\n');
    await expect.poll(() => page.locator('#job-status').textContent(), { timeout: 10_000 }).toMatch(/^Resume finished/);

    // The answers bank shows who asked; "Asked by" opens that application on the board.
    await page.getByRole('link', { name: 'Answers' }).click();
    await page.locator('.answer[data-key="years experience"] .used-by button').click();
    await page.locator('#detail-heading').waitFor();
    // The profile view: the dummy profile raises the banner, and saving redraws the board's flags.
    await page.getByRole('link', { name: 'Profile' }).click();
    await page.getByRole('button', { name: 'Load dummy profile' }).click();
    await page.getByRole('button', { name: 'Save profile' }).click();
    // SRI-124: every change is confirmed before it is written.
    await page.getByRole('button', { name: 'Save these changes' }).click();
    await page.getByText(/Profile saved/).waitFor();
    expect(await page.locator('#dry-run').textContent()).toMatch(/dummy profile is loaded/);
  });

  it('reports a missing application and a failed load', async () => {
    const board = await openBoard();
    await board.page.goto(`${board.portal.origin}/#/applications/${board.ready}`);
    await expect.poll(() => board.page.locator('#detail-heading').count()).toBe(1);
    await board.page.goto(`${board.portal.origin}/#/applications/${'e'.repeat(64)}`);
    await expect.poll(() => board.page.locator('#error').textContent()).toMatch(/^No tracked application/);
    expect(await board.page.locator('#error').isVisible()).toBe(true);
    // The previously opened application must not stay on screen under the missing one's URL.
    expect(await board.page.locator('#detail-heading').count()).toBe(0);
    expect(await board.page.locator('#detail button').count()).toBe(0);

    const broken = await openBoard({
      before: async (page) => {
        await page.route('**/api/applications', (route) => route.fulfill({ status: 502, body: 'upstream down' }));
      },
    });
    await expect.poll(() => broken.page.locator('#error').textContent()).toBe('Request failed (502)');

    // An action that succeeds but whose refresh fails says both, and leaves the controls usable.
    const refresh = await openBoard();
    await refresh.page.goto(`${refresh.portal.origin}/#/applications/${refresh.submitted}`);
    await refresh.page.locator('#mark-status').waitFor();
    await refresh.page.route('**/api/applications', (route) => route.fulfill({ status: 502, body: 'upstream down' }));
    await refresh.page.getByLabel('Mark as').selectOption('confirmed');
    await refresh.page.getByRole('button', { name: 'Mark status' }).click();
    await expect.poll(() => refresh.page.locator('#action-status').textContent())
      .toBe('Marked as Confirmed, but the page could not refresh: Request failed (502)');
    expect((await tracked(refresh, refresh.submitted)).status).toBe('confirmed');
    expect(await refresh.page.getByRole('button', { name: 'Mark status' }).isEnabled()).toBe(true);
  });

  /** Holds every request whose URL matches until `release()`, so a test can navigate while it is in flight. */
  const hold = async (page: Page, pattern: string) => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await page.route(pattern, async (route) => { await gate; await route.continue(); });
    return release;
  };

  it('does not draw a finished action over a view the user has since moved to', async () => {
    // Away to another application: the first one's refresh must not appear under the second one's URL.
    const away = await openBoard();
    await away.page.goto(`${away.portal.origin}/#/applications/${away.submitted}`);
    await away.page.locator('#mark-status').waitFor();
    const releaseStatus = await hold(away.page, '**/api/applications/*/status');
    await away.page.getByLabel('Mark as').selectOption('interview');
    await away.page.getByRole('button', { name: 'Mark status' }).click();
    await away.page.evaluate(`location.hash = '#/applications/${away.ready}'`);
    await expect.poll(() => away.page.locator('#detail-heading').textContent()).toMatch(/^Globex/);
    releaseStatus();
    await expect.poll(async () => (await tracked(away, away.submitted)).status).toBe('interview');
    await away.page.evaluate('new Promise((resolve) => setTimeout(resolve, 200))');
    expect(await away.page.locator('#action-status').textContent()).toBe(''); // not announced on another application
    expect(await away.page.locator('#detail-heading').textContent()).toMatch(/^Globex/);
    expect(await away.page.locator('#detail').getByText('Initech').count()).toBe(0); // (the hidden board may still hold its card)

    // Back to the board: the card moves to its new column once the list is reloaded.
    const back = await openBoard();
    await back.page.goto(`${back.portal.origin}/#/applications/${back.submitted}`);
    await back.page.locator('#mark-status').waitFor();
    const releaseBack = await hold(back.page, '**/api/applications/*/status');
    await back.page.getByLabel('Mark as').selectOption('interview');
    await back.page.getByRole('button', { name: 'Mark status' }).click();
    await back.page.evaluate("location.hash = '#/'");
    await column(back.page, 'submitted').locator('.card').waitFor();
    releaseBack();
    await expect.poll(() => column(back.page, 'interview').locator('.company').allTextContents()).toEqual(['Initech']);
    expect(await column(back.page, 'submitted').locator('.card').count()).toBe(0);
  });

  it('ignores a failed detail load once the user has moved on', async () => {
    const board = await openBoard();
    await board.page.locator('.card').first().waitFor();
    const release = await hold(board.page, `**/api/applications/${'e'.repeat(64)}`);
    await board.page.evaluate(`location.hash = '#/applications/${'e'.repeat(64)}'`);
    await board.page.evaluate("location.hash = '#/'");
    release();
    await board.page.waitForResponse((response) => response.url().endsWith('e'.repeat(64)));
    await board.page.evaluate('new Promise((resolve) => setTimeout(resolve, 100))');
    expect(await board.page.locator('#error').isVisible()).toBe(false);
  });

  it('keeps the filters on Enter and the route on the skip link', async () => {
    const { page } = await openBoard();
    await page.locator('.card').first().waitFor();
    await page.evaluate("window.name = 'still-here'");
    await page.getByLabel('Search').fill('globex');
    await page.keyboard.press('Enter');
    expect(await page.evaluate('window.name')).toBe('still-here'); // no reload
    await expect.poll(() => page.locator('#summary').textContent()).toBe('1 of 5 tracked applications shown');

    await page.getByRole('button', { name: 'Table' }).click();
    await page.waitForURL(/#\/table$/);
    await page.keyboard.press('Tab'); // from the page start the first stop is the skip link
    await page.locator('#skip').focus();
    await page.keyboard.press('Enter');
    expect(page.url()).toMatch(/#\/table$/);
    expect(await focusedId(page)).toBe('main');
  });
});

/** Whether every test in the suite ran (not filtered with -t, .only or .skip). */
const ranAll = (suite: Readonly<RunnerTask>): boolean =>
  suite.mode === 'run' && (suite.type !== 'suite' || suite.tasks.every(ranAll));

afterAll(() => {
  // Every function in the page's DOM code ran in some test above (v8 Node coverage cannot see browser code).
  // Only meaningful when the whole file ran: a filtered run skips the check rather than blame it.
  if (!file || !ranAll(file)) return;
  const missed = [...functions.values()].filter(({ ran }) => !ran).map(({ name }) => name);
  expect(functions.size).toBeGreaterThan(20);
  expect(missed).toEqual([]);
});
