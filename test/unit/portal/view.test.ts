import { describe, expect, it } from 'vitest';
import {
  allowedMoves, atsOptions, badgesFor, canResume, canWithdraw, filterApplications, formatWhen, groupByStatus, matches, nextFocus,
  NO_FILTERS, parseRoute, pendingItems, roleOptions, routeHref, safeJobUrl, screenshotItems, sourceLabel, statusCounts, statusLabel,
  summaryText, timelineItems, type Summary,
} from '../../../src/portal/public/view.ts';
import { STATUSES, TRANSITIONS } from '../../../src/tracker/index.ts';

const ID = 'a'.repeat(64);
const lifecycle = { statuses: STATUSES, transitions: TRANSITIONS };

const app = (overrides: Partial<Summary>): Summary => ({
  appId: ID, ats: 'greenhouse', company: 'Acme', title: 'Engineer', jobUrl: null, status: 'draft',
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...overrides,
});

const apps = [
  app({ appId: '1'.repeat(64), company: 'Acme', ats: 'greenhouse', status: 'needs-input', updatedAt: '2026-12-02T00:00:00.000Z' }),
  app({ appId: '2'.repeat(64), company: 'Globex', title: null, ats: 'workday', status: 'submitted', updatedAt: '2026-12-05T00:00:00.000Z' }),
  app({ appId: '3'.repeat(64), company: 'Initech', title: 'Platform Lead', ats: 'ashby', status: 'needs-input', updatedAt: '2026-12-04T00:00:00.000Z' }),
  app({ appId: '4'.repeat(64), company: 'Umbrella', ats: 'greenhouse', status: 'rejected', updatedAt: '2026-12-03T00:00:00.000Z' }),
];

describe('portal view model', () => {
  it('groups into one column per status, in lifecycle order, newest first, keeping empty columns', () => {
    const columns = groupByStatus(apps, STATUSES);
    expect(columns.map(({ status }) => status)).toEqual([...STATUSES]);
    const needs = columns.find(({ status }) => status === 'needs-input')!;
    expect(needs.label).toBe('Needs input');
    expect(needs.applications.map(({ company }) => company)).toEqual(['Initech', 'Acme']);
    expect(columns.find(({ status }) => status === 'offer')!.applications).toEqual([]);
    // Every application lands in exactly one column.
    expect(columns.flatMap(({ applications }) => applications)).toHaveLength(apps.length);
  });

  it('counts per status, ignoring statuses it does not know', () => {
    const counts = statusCounts([...apps, app({ status: 'mystery' })], STATUSES);
    expect(counts).toMatchObject({ 'needs-input': 2, submitted: 1, rejected: 1, draft: 0 });
    expect(Object.keys(counts)).toEqual([...STATUSES]);
  });

  it('filters by status, ATS and text, alone and together, newest first', () => {
    const names = (filters = NO_FILTERS) => filterApplications(apps, filters).map(({ company }) => company);
    expect(names()).toEqual(['Globex', 'Initech', 'Umbrella', 'Acme']);
    expect(names({ ...NO_FILTERS, statuses: ['needs-input', 'rejected'] })).toEqual(['Initech', 'Umbrella', 'Acme']);
    expect(names({ ...NO_FILTERS, ats: 'greenhouse' })).toEqual(['Umbrella', 'Acme']);
    expect(names({ ...NO_FILTERS, text: '  platform ' })).toEqual(['Initech']);
    expect(names({ ...NO_FILTERS, text: 'WORKDAY' })).toEqual(['Globex']);
    expect(names({ ...NO_FILTERS, text: 'glob' })).toEqual(['Globex']); // an untitled one still matches its company
    expect(names({ ...NO_FILTERS, statuses: ['needs-input'], ats: 'greenhouse', text: 'acme' })).toEqual(['Acme']);
    expect(names({ ...NO_FILTERS, statuses: ['needs-input'], ats: 'workday', text: '' })).toEqual([]);
    expect(matches(apps[0]!, { ...NO_FILTERS, text: 'nothing like it' })).toBe(false);
  });

  it('filters by role and lists the roles present [R55]', () => {
    const roled = [app({ company: 'A', role: 'lead' }), app({ company: 'B', role: 'ic' }), app({ company: 'C', role: null }), app({ company: 'D', role: 'lead' })];
    expect(filterApplications(roled, { ...NO_FILTERS, role: 'lead' }).map(({ company }) => company)).toEqual(['A', 'D']);
    expect(filterApplications(roled, { ...NO_FILTERS, text: 'IC' }).map(({ company }) => company)).toEqual(['B']);
    expect(roleOptions(roled)).toEqual(['ic', 'lead']);
    expect(roleOptions([])).toEqual([]);
  });

  it('lists the ATS names present, sorted and once each', () => {
    expect(atsOptions(apps)).toEqual(['ashby', 'greenhouse', 'workday']);
  });

  it('badges what needs the candidate', () => {
    expect(badgesFor({ status: 'needs-input' })).toEqual([{ kind: 'needs-input', label: 'Needs input' }]);
    expect(badgesFor({ status: 'blocked' })).toEqual([{ kind: 'blocked', label: 'Blocked' }]);
    expect(badgesFor({ status: 'submitted' })).toEqual([]);
  });

  it('badges how an application was run: Dry run or Real, nothing when unknown [SRI-127]', () => {
    expect(badgesFor({ status: 'at-review', mode: 'dry-run' })).toEqual([{ kind: 'dry-run', label: 'Dry run' }]);
    expect(badgesFor({ status: 'at-review', mode: 'live' })).toEqual([{ kind: 'real', label: 'Real' }]);
    expect(badgesFor({ status: 'blocked', mode: 'live' })).toEqual([{ kind: 'real', label: 'Real' }, { kind: 'blocked', label: 'Blocked' }]);
    expect(badgesFor({ status: 'at-review', mode: null })).toEqual([]);
  });

  it('offers only the moves the lifecycle allows, with withdraw on its own', () => {
    expect(allowedMoves('submitted', lifecycle)).toEqual(['confirmed', 'assessment', 'interview', 'offer', 'rejected']);
    expect(allowedMoves('draft', lifecycle)).toEqual(['needs-input', 'blocked', 'at-review', 'submitted']);
    // A cancelled or interrupted run is recorded by the run, never moved to by hand (SRI-126); it can move on from there.
    expect(allowedMoves('cancelled', lifecycle)).toEqual(['draft', 'needs-input', 'blocked', 'at-review', 'submitted']);
    expect(allowedMoves('rejected', lifecycle)).toEqual([]);
    expect(allowedMoves('toString', lifecycle)).toEqual([]);
    expect(canWithdraw('interview', lifecycle)).toBe(true);
    expect(canWithdraw('withdrawn', lifecycle)).toBe(false);
    expect(canWithdraw('constructor', lifecycle)).toBe(false);
  });

  it('offers resume only for unfinished progress on an application still being filled in', () => {
    const open = { finished: false };
    expect(['draft', 'needs-input', 'blocked', 'at-review', 'cancelled', 'interrupted'].map((status) => canResume(status, open)))
      .toEqual([true, true, true, true, true, true]);
    expect(['submitted', 'rejected', 'withdrawn', 'applied-elsewhere'].map((status) => canResume(status, open))).toEqual([false, false, false, false]);
    expect(canResume('draft', { finished: true })).toBe(false);
    expect(canResume('draft', null)).toBe(false);
  });

  it('labels statuses and sources, passing unknown ones through', () => {
    expect(STATUSES.map(statusLabel)).not.toContain(undefined);
    expect(statusLabel('applied-elsewhere')).toBe('Applied elsewhere');
    expect(statusLabel('hasOwnProperty')).toBe('hasOwnProperty');
    expect(['cli', 'portal', 'mail', 'import', 'other'].map(sourceLabel)).toEqual(['CLI', 'Portal', 'Mail', 'Import', 'other']);
  });

  it('builds the timeline newest first, with sources, statuses and notes', () => {
    const items = timelineItems([
      { type: 'created', at: '2026-12-01T10:00:00.000Z', source: 'cli', status: 'draft' },
      { type: 'imported', at: '2026-12-01T10:00:00.000Z', source: 'import', status: 'draft' },
      { type: 'status', at: '2026-12-03T09:30:00.000Z', source: 'portal', status: 'submitted', note: 'sent by hand' },
      { type: 'mail', at: '2026-12-02T08:00:00.000Z', source: 'mail', status: 'confirmed', ref: 'msg-1' },
    ]);
    expect(items.map(({ source }) => source)).toEqual(['Portal', 'Mail', 'Import', 'CLI']);
    expect(items[0]).toEqual({
      at: '2026-12-03T09:30:00.000Z', when: '2026-12-03 09:30', source: 'Portal', status: 'Submitted', text: 'status: sent by hand',
    });
    expect(items[1]!.text).toBe('mail');
  });

  it('points screenshots at the API, with readable alt text', () => {
    expect(screenshotItems(ID, [{ n: 1, step: 'start' }, { n: 12, step: 'review_page-2' }])).toEqual([
      { n: 1, src: `/api/applications/${ID}/screenshots/1`, alt: 'Step 1: start' },
      { n: 12, src: `/api/applications/${ID}/screenshots/12`, alt: 'Step 12: review page 2' },
    ]);
  });

  it('describes pending questions', () => {
    expect(pendingItems([
      { key: 'years', label: 'Years of experience', type: 'text', required: true },
      { key: 'relocate', label: 'Relocate?', type: 'select', options: ['Yes', 'No'], required: false },
      { key: 'empty', label: 'Pick', type: 'select', options: [], required: false },
    ])).toEqual([
      { key: 'years', label: 'Years of experience', detail: 'required · text' },
      { key: 'relocate', label: 'Relocate?', detail: 'optional · select · options: Yes, No' },
      { key: 'empty', label: 'Pick', detail: 'optional · select' },
    ]);
  });

  it('links to a job page only over http(s)', () => {
    expect(safeJobUrl('https://boards.jobhost.test/acme/jobs/42')).toBe('https://boards.jobhost.test/acme/jobs/42');
    expect(safeJobUrl('http://jobs.test/x')).toBe('http://jobs.test/x');
    for (const bad of ['javascript:alert(1)', 'data:text/html,hi', '/relative', 'not a url', '', null, undefined]) {
      expect(safeJobUrl(bad), String(bad)).toBeNull();
    }
  });

  it('formats times in UTC, passing unparseable ones through', () => {
    expect(formatWhen('2026-12-13T07:15:56.811Z')).toBe('2026-12-13 07:15');
    expect(formatWhen('soon')).toBe('soon');
  });

  it('parses and builds routes, refusing anything but a full application id', () => {
    expect(parseRoute('')).toEqual({ view: 'board' });
    expect(parseRoute('#/')).toEqual({ view: 'board' });
    expect(parseRoute('#/table')).toEqual({ view: 'table' });
    expect(parseRoute(`#/applications/${ID}`)).toEqual({ view: 'detail', appId: ID });
    for (const bad of ['#/applications/abc', `#/applications/${ID}/x`, `#/applications/${'A'.repeat(64)}`, '#/applications/..%2f']) {
      expect(parseRoute(bad), bad).toEqual({ view: 'board' });
    }
    expect(routeHref({ view: 'board' })).toBe('#/');
    expect(routeHref({ view: 'table' })).toBe('#/table');
    expect(routeHref({ view: 'detail', appId: ID })).toBe(`#/applications/${ID}`);
  });

  it('moves focus with the arrow keys, skipping empty columns and stopping at the edges', () => {
    const sizes = [2, 0, 3, 1];
    expect(nextFocus(sizes, { column: 0, row: 0 }, 'ArrowDown')).toEqual({ column: 0, row: 1 });
    expect(nextFocus(sizes, { column: 0, row: 1 }, 'ArrowDown')).toBeUndefined();
    expect(nextFocus(sizes, { column: 0, row: 1 }, 'ArrowUp')).toEqual({ column: 0, row: 0 });
    expect(nextFocus(sizes, { column: 0, row: 0 }, 'ArrowUp')).toBeUndefined();
    expect(nextFocus(sizes, { column: 0, row: 1 }, 'ArrowRight')).toEqual({ column: 2, row: 1 });
    expect(nextFocus(sizes, { column: 2, row: 2 }, 'ArrowRight')).toEqual({ column: 3, row: 0 });
    expect(nextFocus(sizes, { column: 3, row: 0 }, 'ArrowRight')).toBeUndefined();
    expect(nextFocus(sizes, { column: 2, row: 0 }, 'ArrowLeft')).toEqual({ column: 0, row: 0 });
    expect(nextFocus(sizes, { column: 0, row: 0 }, 'ArrowLeft')).toBeUndefined();
    expect(nextFocus(sizes, { column: 0, row: 0 }, 'Enter')).toBeUndefined();
    expect(nextFocus(sizes, { column: 9, row: 0 }, 'ArrowDown')).toBeUndefined();
  });

  it('summarises how many are shown', () => {
    expect(summaryText(1, 1)).toBe('1 tracked application');
    expect(summaryText(4, 4)).toBe('4 tracked applications');
    expect(summaryText(2, 4)).toBe('2 of 4 tracked applications shown');
    expect(summaryText(0, 1)).toBe('0 of 1 tracked application shown');
  });
});

describe('[R52] answer panel view model', () => {
  it('shows the panel for job board applications, not for ATS ones or imported history', async () => {
    const { hasAnswerPanel } = await import('../../../src/portal/public/view.ts');
    expect(hasAnswerPanel({ ats: 'indeed', status: 'at-review' })).toBe(true);
    expect(hasAnswerPanel({ ats: 'wellfound', status: 'submitted' })).toBe(true);
    expect(hasAnswerPanel({ ats: 'linkedin', status: 'applied-elsewhere' })).toBe(false);
    expect(hasAnswerPanel({ ats: 'greenhouse', status: 'at-review' })).toBe(false);
  });

  it('groups fields in the order a board asks them, leaving empty groups out', async () => {
    const { assistGroups } = await import('../../../src/portal/public/view.ts');
    const field = (id: string, group: string) => ({ id, group, label: id, value: 'v', source: 'profile' });
    expect(assistGroups([field('a', 'answers'), field('e', 'contact'), field('x', 'mystery'), field('w', 'work')]).map(({ group, label, fields }) => [group, label, fields.map(({ id }) => id)]))
      .toEqual([['contact', 'Contact', ['e']], ['work', 'Work and eligibility', ['w']], ['answers', 'Saved answers', ['a']], ['other', 'Other', ['x']]]);
    expect(assistGroups([])).toEqual([]);
  });
});
