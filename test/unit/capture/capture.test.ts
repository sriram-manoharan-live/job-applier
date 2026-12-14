import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { capture, enterReader, nextNumber, slugOf, type CaptureDeps } from '../../../src/capture/index.ts';
import { ensureHome } from '../../../src/home/layout.ts';
import { parseProfile } from '../../../src/profile/load.ts';
import { ApplicationLockBusy } from '../../../src/state/index.ts';
import { syntheticProfile } from '../profile/fixture.ts';

const dummy = parseProfile(syntheticProfile({ dummy: true }), 'test profile');
const real = parseProfile(syntheticProfile(), 'test profile');
const applyUrl = 'https://boards.greenhouse.io/acme/jobs/1';

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'ja-capture-unit-'));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

function setup(overrides: Partial<CaptureDeps> = {}, answers = [true, false]) {
  const frame = (url: string, html = '<!doctype html>') => ({ url: () => url, content: vi.fn(async () => html) });
  const main = frame(applyUrl);
  const page = {
    url: () => applyUrl,
    mainFrame: () => main,
    frames: () => [main],
    goto: vi.fn(async () => null),
    waitForLoadState: vi.fn(async () => undefined),
    evaluate: vi.fn(async () => 2),
  };
  const context = { pages: () => [page], newPage: vi.fn(async () => page) };
  const close = vi.fn(async () => undefined);
  const release = vi.fn(async () => undefined);
  const report = vi.fn();
  const reader = { next: vi.fn(async () => answers.shift() ?? false), close: vi.fn() };
  const deps = {
    resolve: vi.fn(async () => ({ ats: 'greenhouse', jobId: '1', applyUrl })),
    acquireLock: vi.fn(async () => release),
    launch: vi.fn(async () => ({ context, close })),
    home: () => ensureHome(home),
    waitForClose: vi.fn(() => new Promise<void>(() => undefined)),
    reader: () => reader,
    report,
    ...overrides,
  } as unknown as CaptureDeps;
  const run = ({ url = applyUrl, ...options }: { once?: boolean; report?: boolean; profile?: typeof dummy; url?: string } = {}) =>
    capture(url, { headless: true, once: false, profile: dummy, ...options }, deps);
  return { run, deps, page, main, context, close, release, reader, report, frame };
}

const saved = () => readdir(path.join(home, 'captures', 'boards.greenhouse.io'));

describe('capture', () => {
  it('refuses a profile that is not the dummy one before anything runs', async () => {
    const { run, deps } = setup();
    expect(await run({ profile: real })).toMatchObject({ kind: 'error', message: expect.stringContaining('dummy') });
    expect(deps.resolve).not.toHaveBeenCalled();
    expect(deps.acquireLock).not.toHaveBeenCalled();
    expect(deps.launch).not.toHaveBeenCalled();
  });

  it('captures on each Enter and releases the browser and lock', async () => {
    const t = setup({}, [true, true, false]);
    expect(await t.run()).toMatchObject({ kind: 'review', message: expect.stringContaining('PII scan: no hits.') });
    expect((await saved()).sort()).toEqual(['01-1.html', '02-1.html']);
    expect(t.reader.close).toHaveBeenCalledOnce();
    expect(t.close).toHaveBeenCalledOnce();
    expect(t.release).toHaveBeenCalledOnce();
    expect(t.deps.acquireLock).toHaveBeenCalledWith('boards.greenhouse.io', 'dry-run');
  });

  it('follows the active tab and returns to the application even with a newer tab open', async () => {
    const t = setup({}, [true, true, true, false]);
    const tab = { ...t.page, url: () => 'https://data.invalid/help', evaluate: vi.fn(async () => 1) };
    t.context.pages = vi.fn().mockReturnValueOnce([t.page]).mockReturnValue([tab, t.page]);
    t.page.evaluate.mockResolvedValueOnce(0).mockResolvedValueOnce(1).mockResolvedValueOnce(2);
    tab.evaluate.mockResolvedValueOnce(2).mockResolvedValueOnce(1).mockRejectedValueOnce(new Error('closed'));
    expect(await t.run()).toMatchObject({ kind: 'review' });
    expect((await saved()).sort()).toEqual(['01-help.html', '02-1.html', '03-1.html']);
  });

  it('cancels tab selection when the browser closes', async () => {
    let end!: () => void;
    const t = setup({ waitForClose: () => new Promise<void>((resolve) => { end = resolve; }) });
    t.context.pages = vi.fn().mockReturnValueOnce([t.page]).mockReturnValue([t.page, { ...t.page }]);
    t.page.evaluate.mockImplementation(() => {
      end();
      return new Promise<number>(() => undefined);
    });
    expect(await t.run({ once: true })).toMatchObject({ kind: 'error', message: expect.stringContaining('interrupted') });
    expect(t.main.content).not.toHaveBeenCalled();
  });

  it('says so when finished without capturing, opening a page if the browser has none', async () => {
    const t = setup({}, [false]);
    t.context.pages = () => [];
    expect(await t.run()).toMatchObject({ kind: 'review', message: 'Nothing was captured.' });
    expect(t.context.newPage).toHaveBeenCalledOnce();
  });

  it('saves frames, skipping blank and unreadable ones', async () => {
    const t = setup();
    const broken = t.frame('https://data.invalid/gone');
    broken.content.mockRejectedValue(new Error('detached'));
    const populated = t.frame('about:blank', '<form><input value="fixture text"></form>');
    t.page.frames = () => [t.main, t.frame('about:blank'), t.frame(''), broken, t.frame('https://data.invalid/f'), populated];
    await t.run({ once: true });
    expect((await saved()).sort()).toEqual(['01-1.frame-1.html', '01-1.frame-2.html', '01-1.html']);
    expect(t.report).toHaveBeenCalledWith('Skipped a frame that could not be read.');
  });

  it('keeps the loop going when one capture fails, but fails a --once run', async () => {
    const t = setup({}, [true, true, false]);
    t.main.content.mockRejectedValueOnce(new Error('navigating'));
    expect(await t.run()).toMatchObject({ kind: 'review' });
    expect(await saved()).toEqual(['01-1.html']);
    expect(t.report).toHaveBeenCalledWith('Capture failed. Press Enter to try again.');

    const once = setup();
    once.main.content.mockRejectedValue('not an error');
    expect(await once.run({ once: true })).toMatchObject({ kind: 'error', message: 'unexpected capture error' });
    expect(once.close).toHaveBeenCalledOnce();
  });

  it('fails when every interactive attempt failed', async () => {
    const t = setup();
    t.main.content.mockRejectedValue(new Error('write unavailable'));
    expect(await t.run()).toMatchObject({ kind: 'error', message: 'No snapshots were saved. Capture attempts failed.' });
  });

  it('ends when the window closes or the run is interrupted', async () => {
    let end!: () => void;
    const closing = () => new Promise<void>((resolve) => { end = resolve; });
    const waiting = setup({ waitForClose: closing });
    waiting.reader.next.mockImplementation(async () => { end(); return new Promise<boolean>(() => undefined); });
    expect(await waiting.run()).toMatchObject({ kind: 'error', message: expect.stringContaining('interrupted') });
    expect(waiting.reader.close).toHaveBeenCalledOnce();

    for (const once of [true, false]) {
      const early = setup({ waitForClose: async () => undefined });
      early.page.goto.mockImplementation(() => new Promise<null>(() => undefined));
      expect(await early.run({ once })).toMatchObject({ kind: 'error' });
      expect(early.main.content).not.toHaveBeenCalled();
    }
  });

  it('cancels a pending DOM read when the browser closes', async () => {
    let end!: () => void;
    const t = setup({ waitForClose: () => new Promise<void>((resolve) => { end = resolve; }) });
    t.main.content.mockImplementation(() => {
      end();
      return new Promise<string>(() => undefined);
    });
    expect(await t.run({ once: true })).toMatchObject({ kind: 'error', message: expect.stringContaining('interrupted') });
    expect(t.report).not.toHaveBeenCalled();
    expect(t.release).toHaveBeenCalledOnce();
  });

  it('finishes reporting a capture when the browser closes during local writes', async () => {
    let end!: () => void;
    const t = setup({ waitForClose: () => new Promise<void>((resolve) => { end = resolve; }) });
    t.page.frames = () => [t.main, t.frame('https://data.invalid/frame')];
    t.report.mockImplementationOnce(() => end());
    expect(await t.run()).toMatchObject({ kind: 'review', message: expect.stringContaining('Captured 2 file(s)') });
    expect((await saved()).sort()).toEqual(['01-1.frame-1.html', '01-1.html']);
    expect(t.reader.next).toHaveBeenCalledOnce();
    expect(t.release).toHaveBeenCalledOnce();
  });

  it('reports saved files and PII hits when a later --once frame write fails', async () => {
    const t = setup();
    const planted = ['fixture', 'quill.io'].join('@');
    t.main.content.mockResolvedValue(planted);
    t.page.frames = () => [t.main, t.frame('https://data.invalid/frame')];
    t.report.mockImplementationOnce(() => {
      mkdirSync(path.join(home, 'captures', 'boards.greenhouse.io', '01-1.frame-1.html'));
    });

    const outcome = await t.run({ once: true });
    expect(outcome.kind).toBe('error');
    expect(outcome.message).toContain('Captured 1 file(s)');
    expect(outcome.message).toMatch(/boards\.greenhouse\.io\/01-1\.html:\d+ {2}email/);
    expect(outcome.message).not.toContain(planted);
    expect(t.release).toHaveBeenCalledOnce();
  });

  it('reports large PII scans without exceeding the argument limit', async () => {
    const t = setup();
    const planted = ['fixture', 'quill.io'].join('@');
    t.main.content.mockResolvedValue(`<pre>${`${planted}\n`.repeat(140_000)}</pre>`);
    const outcome = await t.run({ once: true });
    expect(outcome.kind).toBe('review');
    expect(outcome.message).toMatch(/01-1\.html:140003 {2}email/);
    expect(outcome.message).not.toContain(planted);
  });

  it('passes resolver outcomes through without opening a browser', async () => {
    for (const [resolve, kind] of [
      [async () => ({ kind: 'blocked', reason: 'login-required', detail: 'Sign in.' }), 'blocked'],
      [async () => ({ kind: 'unsupported' }), 'unsupported'],
      [async () => { throw new Error('offline'); }, 'error'],
    ] as const) {
      const t = setup({ resolve: resolve as unknown as CaptureDeps['resolve'] });
      // Only a page that is not public stays unsupported: a public one may be an unknown portal (R48).
      expect(await t.run({ url: 'http://localhost:8080/apply' })).toMatchObject({ kind, step: 'resolve' });
      expect(t.deps.launch).not.toHaveBeenCalled();
    }
  });

  it('[R48] saves no report when the window closes while it is read', async () => {
    // The page loads, then the window closes while detection is still looking.
    const t = setup({ waitForClose: vi.fn(() => new Promise<void>((done) => setTimeout(done, 50))), detect: vi.fn(() => new Promise(() => undefined)) as unknown as CaptureDeps['detect'] });
    expect(await t.run({ report: true })).toMatchObject({ kind: 'error', message: expect.stringContaining('closed') });
  });

  it('[R48] captures a public page no resolver knows, as an unknown portal', async () => {
    const t = setup({ resolve: (async () => ({ kind: 'unsupported' })) as unknown as CaptureDeps['resolve'] });
    expect(await t.run({ url: 'https://careers.example.com/apply/42#top', once: true })).toMatchObject({ kind: 'review', step: 'capture' });
    expect(t.page.goto).toHaveBeenCalledWith('https://careers.example.com/apply/42');
  });

  it('reports a busy host and rethrows other lock failures', async () => {
    const busy = setup({ acquireLock: async () => { throw new ApplicationLockBusy('busy'); } });
    expect(await busy.run()).toMatchObject({ kind: 'error', message: expect.stringContaining('Another run') });
    expect(busy.deps.launch).not.toHaveBeenCalled();
    const broken = setup({ acquireLock: async () => { throw new Error('disk'); } });
    await expect(broken.run()).rejects.toThrow('disk');
  });

  it('releases the lock when launch or navigation fails', async () => {
    const launch = setup({ launch: async () => { throw new Error('no chrome'); } });
    expect(await launch.run()).toMatchObject({ kind: 'error', message: 'no chrome' });
    expect(launch.release).toHaveBeenCalledOnce();
    const goto = setup();
    goto.page.goto.mockRejectedValue(new Error('refused'));
    expect(await goto.run()).toMatchObject({ kind: 'error', message: 'refused' });
    expect(goto.release).toHaveBeenCalledOnce();
  });

  it('adds a cleanup failure to the result, still releasing the lock', async () => {
    const t = setup();
    t.close.mockRejectedValue(new Error('stuck'));
    expect(await t.run()).toMatchObject({ kind: 'review', message: expect.stringContaining('Cleanup failed: stuck') });
    expect(t.release).toHaveBeenCalledOnce();
  });

  it('reads stdin and writes under the application home by default', async () => {
    const input = new PassThrough();
    input.end('\n');
    vi.stubEnv('JOB_APPLIER_HOME', home);
    const stdin = vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as unknown as typeof process.stdin);
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      const t = setup();
      delete (t.deps as Partial<CaptureDeps>).home;
      delete (t.deps as Partial<CaptureDeps>).reader;
      expect(await t.run()).toMatchObject({ kind: 'review' });
      expect(await saved()).toEqual(['01-1.html']);
    } finally {
      write.mockRestore();
      stdin.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('captures the opened page when it never goes idle and the tab list is empty', async () => {
    const t = setup();
    t.page.waitForLoadState.mockRejectedValue(new Error('busy'));
    t.context.pages = vi.fn().mockReturnValueOnce([t.page]).mockReturnValue([]);
    expect(await t.run({ once: true })).toMatchObject({ kind: 'review' });
    expect(await saved()).toEqual(['01-1.html']);
  });

  it('writes progress to stderr by default', async () => {
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      const t = setup();
      delete (t.deps as Partial<CaptureDeps>).report;
      await t.run({ once: true });
      expect(write).toHaveBeenCalledWith('Saved boards.greenhouse.io/01-1.html\n');
    } finally {
      write.mockRestore();
    }
  });

  it('omits PII from URL-derived filenames in progress written to stderr', async () => {
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const phone = ['415', '867', '5309'].join('-');
    try {
      const t = setup();
      delete (t.deps as Partial<CaptureDeps>).report;
      t.page.url = () => `${applyUrl}/${phone}`;
      const outcome = await t.run({ once: true });
      expect(outcome.message).not.toContain(phone);
      expect(write).toHaveBeenCalledWith('Saved boards.greenhouse.io/01-page.html\n');
      expect(write.mock.calls.flat().join('')).not.toContain(phone);
    } finally {
      write.mockRestore();
    }
  });
});

describe('capture helpers', () => {
  it('names files from the last path segment', () => {
    expect(slugOf('https://data.invalid/Jobs/Apply_Now.html?x=1')).toBe('apply-now');
    expect(slugOf('https://data.invalid/')).toBe('page');
    expect(slugOf('not a url')).toBe('page');
  });

  it('numbers after the highest existing capture', () => {
    expect(nextNumber([])).toBe(1);
    expect(nextNumber(['02-a.html', '11-b.html', 'notes.txt'])).toBe(12);
  });

  it('reads Enter presses until q or end of input', async () => {
    const input = new PassThrough();
    const output = { write: vi.fn() };
    const reader = enterReader(input, output);
    input.write('\n\n Q \n');
    expect([await reader.next(), await reader.next(), await reader.next()]).toEqual([true, true, false]);
    input.end();
    expect(await reader.next()).toBe(false);
    reader.close();
    expect(output.write).toHaveBeenCalledWith(expect.stringContaining('Press Enter'));
  });
});
