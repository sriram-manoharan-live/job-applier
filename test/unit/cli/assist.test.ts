/* eslint-disable @typescript-eslint/no-explicit-any -- parsed CLI JSON is asserted on loosely */
import { rm } from 'node:fs/promises';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commandRegistry } from '../../../src/cli/commands/index.ts';
import { createRunCommand } from '../../../src/cli/commands/run.ts';
import { createMarkCommand } from '../../../src/cli/commands/tracker.ts';
import type { CommandOutcome } from '../../../src/cli/commands/types.ts';
import { main } from '../../../src/cli/main.ts';
import { resolveUrl } from '../../../src/engine/run.ts';
import { Tracker } from '../../../src/tracker/index.ts';
import { seedRole, type RoleSeed } from '../ai/fixture.ts';

// [R52] `apply <board url>`: assisted mode is offered, the posting opens in the candidate's own browser, and the
// tracker records it; `apply mark <id> applied` records that they sent it. The engine is stubbed: no browser.
const engine = vi.hoisted(() => ({ run: vi.fn<(...args: any[]) => Promise<CommandOutcome>>() }));
vi.mock('../../../src/engine/run.ts', async (original) => ({ ...await original<object>(), run: engine.run }));

const NOW = new Date('2026-12-14T09:00:00.000Z');
const INDEED = 'https://www.indeed.com/viewjob?jk=abc';
const blocked = (reason = 'in-board-apply'): CommandOutcome => ({
  kind: 'blocked', step: 'resolve', blocked: { reason: reason as never, detail: 'Indeed only takes this application inside the board.' },
  message: 'Indeed only takes this application inside the board.',
  assist: { board: 'indeed', jobUrl: INDEED, title: 'Widget Specialist', company: 'Contoso Robotics' },
});

let seed: RoleSeed;
let opened: string[];
let openFails: boolean;
beforeEach(async () => {
  seed = await seedRole();
  opened = [];
  openFails = false;
  engine.run.mockReset();
  engine.run.mockResolvedValue(blocked());
});
afterEach(async () => {
  await rm(seed.home.root, { recursive: true, force: true });
});

async function apply(argv: string[], options: { typed?: string; json?: boolean } = {}) {
  const out = { write: vi.fn() };
  const err = { write: vi.fn() };
  const input = new PassThrough();
  if (options.typed !== undefined) input.end(options.typed);
  const open = async (url: string) => {
    if (openFails) throw new Error('no browser');
    opened.push(url);
  };
  const code = await main([...argv, ...(options.json === false ? [] : ['--json'])], out, err, {
    start: async () => undefined,
    source: async () => seed.source,
    io: { input, isTTY: options.typed !== undefined },
    registry: {
      ...commandRegistry,
      apply: createRunCommand('review', { home: async () => seed.home }, {}, {}, { home: async () => seed.home, open, now: () => NOW }),
      review: createRunCommand('review', { home: async () => seed.home }, {}, {}, { home: async () => seed.home, open, now: () => NOW }),
      mark: createMarkCommand({ home: async () => seed.home, now: () => NOW }),
    },
  });
  const printed = out.write.mock.calls.map(([text]) => String(text)).join('');
  return { code, result: printed ? JSON.parse(printed.trim().split('\n').at(-1)!) : undefined, stderr: err.write.mock.calls.map(([text]) => String(text)).join('') };
}

describe('[R52] assisted mode from the CLI', () => {
  it('--assisted opens the posting in the browser, tracks it at review, and says how to finish', async () => {
    const { code, result, stderr } = await apply([INDEED, '--assisted']);
    expect(code).toBe(0);
    expect(opened).toEqual([INDEED]);
    expect(result).toMatchObject({
      status: 'review', step: 'assisted', exitCode: 0,
      assist: { board: 'indeed', jobUrl: INDEED, title: 'Widget Specialist', company: 'Contoso Robotics' },
    });
    const entry = await new Tracker(seed.home).get(result.appId);
    expect(entry).toMatchObject({ ats: 'indeed', company: 'Contoso Robotics', title: 'Widget Specialist', status: 'at-review', role: 'lead' });
    expect(stderr).toContain('Opened the Indeed posting in your browser.');
    expect(stderr).toContain(`apply mark ${result.appId.slice(0, 12)} applied`);
  });

  it('asks on a terminal, and does nothing to the board or the tracker when the candidate says no', async () => {
    const no = await apply([INDEED], { typed: 'n\n', json: false });
    expect(no.code).toBe(20);
    expect(no.stderr).toContain('Open it in your browser and use the answer panel? [Y/n]');
    expect(opened).toEqual([]);
    expect(await new Tracker(seed.home).list()).toEqual([]);
    const yes = await apply([INDEED], { typed: '\n', json: false });
    expect(yes.code).toBe(0);
    expect(opened).toEqual([INDEED]);
  });

  it('reports the offer to scripts and --json without opening anything', async () => {
    const { code, result } = await apply([INDEED]);
    expect(code).toBe(20);
    expect(result).toMatchObject({ status: 'blocked', blocked: { reason: 'in-board-apply' }, assist: { board: 'indeed' } });
    expect(opened).toEqual([]);
  });

  it('still tracks the posting when no browser can be opened, and says where to go', async () => {
    openFails = true;
    const { code, stderr } = await apply([INDEED, '--assisted']);
    expect(code).toBe(0);
    expect(stderr).toContain(`Could not open a browser: open ${INDEED} yourself.`);
  });

  it('leaves other stops and other commands alone', async () => {
    engine.run.mockResolvedValue({ kind: 'blocked', step: 'resolve', blocked: { reason: 'needs-employer-link', detail: 'x' } });
    expect((await apply([INDEED, '--assisted'])).code).toBe(20);
    engine.run.mockResolvedValue(blocked());
    expect((await apply(['review', INDEED], { typed: 'y\n', json: false })).code).toBe(20);
    expect(opened).toEqual([]);
    expect((await apply(['review', INDEED, '--assisted'])).stderr).toContain('--assisted is only valid with apply <url>');
  });

  it('`apply mark <id> applied` records the candidate\'s own submission', async () => {
    const { result } = await apply([INDEED, '--assisted']);
    const marked = await apply(['mark', result.appId.slice(0, 12), 'applied']);
    expect(marked.code).toBe(0);
    expect(marked.result.trackedApplication).toMatchObject({ status: 'submitted' });
    expect(marked.result.trackedApplication.events.at(-1)).toMatchObject({ type: 'applied', ref: 'indeed', status: 'submitted' });
  });
});

describe('[R52] the engine passes the board on', () => {
  it('adds the assisted offer, with the job link without tracking, to a board stop', async () => {
    const resolve = async () => ({ kind: 'blocked' as const, reason: 'in-board-apply' as const, detail: 'In the board.', board: 'indeed' as const, job: { title: 'Engineer' } });
    expect(await resolveUrl(`${INDEED}&from=serp`, { resolve })).toEqual({
      kind: 'blocked', step: 'resolve', blocked: { reason: 'in-board-apply', detail: 'In the board.' }, message: 'In the board.',
      assist: { board: 'indeed', jobUrl: INDEED, title: 'Engineer' },
    });
    const other = async () => ({ kind: 'blocked' as const, reason: 'login-required' as const, detail: 'Sign in.' });
    expect(await resolveUrl(INDEED, { resolve: other })).not.toHaveProperty('assist');
  });
});
