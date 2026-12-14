import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BOARDS, BOARD_NAMES, type BoardName } from '../../../src/boards/index.ts';
import { DEFAULT_ATS_SENDER_DOMAINS, type MonitorConfig } from '../../../src/config/index.ts';
import { ensureHome, type HomePaths } from '../../../src/home/layout.ts';
import { BOARD_RULES, classifyBoardMail } from '../../../src/monitor/classify.ts';
import { ATS_SENDER_DOMAINS, companyDomains, matchApplication } from '../../../src/monitor/match.ts';
import { MonitorStore } from '../../../src/monitor/store.ts';
import { syncMail, type SyncDeps } from '../../../src/monitor/sync.ts';
import { normalizeSubject, plainText } from '../../../src/monitor/text.ts';
import { ApplicationStore } from '../../../src/state/index.ts';
import { Tracker } from '../../../src/tracker/index.ts';
import { fakeMailbox, mail, type FakeMailbox } from '../../support/fake-mailbox.ts';

// [R52] Each job board's application mail: deterministic rules over sanitized fixture emails, and the monitor
// updating applications made on a board in assisted mode.

interface Fixture { board: BoardName; sender: string; subject: string; text: string; class: string; rule: string }
const FIXTURES = JSON.parse(await readFile(new URL('../../fixtures/boards/mail.json', import.meta.url), 'utf8')) as Fixture[];

describe('[R52] board mail rules', () => {
  it.each(FIXTURES.map((fixture) => [`${fixture.board}: ${fixture.subject}`, fixture] as const))('%s', (_name, fixture) => {
    expect(classifyBoardMail(fixture.board, normalizeSubject(fixture.subject), plainText(fixture.text)))
      .toEqual({ class: fixture.class, rule: fixture.rule, ambiguous: false });
  });

  it('covers confirmation, viewed, interview and rejection mail for every board, and every board rule has an example', () => {
    // R53 boards have no mail rules (no mail domains) and fall back to the generic rules.
    for (const board of BOARD_NAMES.filter((name) => BOARDS[name].mailDomains.length > 0)) {
      expect(new Set(FIXTURES.filter((fixture) => fixture.board === board).map((fixture) => fixture.class)), board)
        .toEqual(new Set(['confirmed', 'viewed', 'interview', 'rejected']));
    }
    const ids = Object.values(BOARD_RULES).flat().map((rule) => rule.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(FIXTURES.map((fixture) => fixture.rule), id).toContain(id);
  });

  it('ignores conditional phrases and falls back to the generic rules, or other', () => {
    expect(classifyBoardMail('linkedin', 'Jobs you may like', 'If your application was viewed by a recruiter, you will hear back.'))
      .toEqual({ class: 'other', ambiguous: false });
    expect(classifyBoardMail('indeed', 'Thank you for applying to Example', ''))
      .toEqual({ class: 'confirmed', rule: 'confirmed.thanks-for-applying', ambiguous: false });
    expect(classifyBoardMail('dice', '', 'Your application was viewed by Example Systems.'))
      .toEqual({ class: 'viewed', rule: 'dice.viewed', ambiguous: false });
  });
});

describe('[R52] matching board mail', () => {
  const candidate = (company: string, title: string) => ({
    appId: company.toLowerCase(), ats: 'linkedin', company, title, jobUrl: 'https://www.linkedin.com/jobs/view/1', status: 'submitted' as const,
  });
  const settings = { atsSenderDomains: DEFAULT_ATS_SENDER_DOMAINS, companyDomains: {} };

  it('counts the board as the sender, never as the employer', () => {
    expect(ATS_SENDER_DOMAINS['linkedin']).toEqual(['linkedin.com']);
    expect(ATS_SENDER_DOMAINS['indeed']).toContain('indeedemail.com');
    expect(companyDomains(candidate('Example Co', 'Engineer'), settings)).toEqual([]);
    const sent = { sender: 'jobs-noreply@linkedin.com', authenticatedSender: 'jobs-noreply@linkedin.com', subject: 'Your application was sent to Example Co' };
    expect(matchApplication(sent, [candidate('Example Co', 'Engineer'), candidate('Other Inc', 'Engineer')], settings))
      .toEqual({ kind: 'matched', appId: 'example co', named: true, verified: false });
  });
});

describe('[R52] syncing board mail', () => {
  const now = () => new Date('2026-12-14T12:00:00.000Z');
  const settings: MonitorConfig = { atsSenderDomains: [...DEFAULT_ATS_SENDER_DOMAINS], intervalMinutes: 10, companyDomains: {} };
  let home: HomePaths;
  let tracker: Tracker;
  let store: MonitorStore;
  let box: FakeMailbox;
  const deps = (): SyncDeps => ({ provider: box, tracker, store, settings, now });

  beforeEach(async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'ja-board-mail-'));
    vi.stubEnv('HOME', root);
    home = await ensureHome(path.join(root, '.job-applier'));
    const clock = () => new Date('2026-12-14T09:00:00.000Z');
    tracker = new Tracker(home, { now: clock, applications: new ApplicationStore(home, { now: clock }) });
    store = new MonitorStore(home, { now });
    box = fakeMailbox();
  });
  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(path.dirname(home.root), { recursive: true, force: true });
  });

  it('confirms, notes a view, and holds a rejection for the candidate on an application made on LinkedIn', async () => {
    const { appId } = await tracker.startAssisted({ board: 'linkedin', jobUrl: 'https://www.linkedin.com/jobs/view/7', company: 'Example Co', title: 'Engineer' });
    const other = await tracker.startAssisted({ board: 'dice', jobUrl: 'https://www.dice.com/job-detail/1', company: 'Other Inc' });
    await tracker.mark(appId, 'applied');
    box.deliver(
      mail('jobs-noreply@linkedin.com', 'Your application was sent to Example Co', '', '2026-12-14T10:00:00.000Z'),
      mail('jobs-noreply@linkedin.com', 'Your application was viewed by Example Co', '', '2026-12-14T10:30:00.000Z'),
      mail('jobs-noreply@linkedin.com', 'Your application to Engineer at Example Co', 'Unfortunately, we will not be moving forward.', '2026-12-14T11:00:00.000Z'),
    );
    const report = await syncMail(deps());
    // Only the boards with a sent application are searched: the Dice entry is still at review.
    expect(box.queries[0]!.senderDomains).toContain('linkedin.com');
    expect(box.queries[0]!.senderDomains).not.toContain('dice.com');
    expect(report.applied.map(({ class: kind, outcome }) => [kind, outcome])).toEqual([['confirmed', 'moved'], ['viewed', 'same']]);
    expect(report.inboxed).toBe(1);
    expect((await store.inbox())[0]).toMatchObject({ class: 'rejected', reason: 'unverified-sender', candidates: [appId] });
    const entry = await tracker.get(appId);
    expect(entry.status).toBe('confirmed');
    expect(entry.events.map((event) => event.note ?? event.type)).toEqual(['assisted', 'applied', 'confirmed by linkedin.sent', 'viewed by linkedin.viewed']);
    expect((await tracker.get(other.appId)).status).toBe('at-review');
  });
});
