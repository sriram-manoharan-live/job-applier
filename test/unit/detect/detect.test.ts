import type { Frame, Page } from 'playwright';
import { describe, expect, it } from 'vitest';
import { atsFromUrl, confirmAts, detect, markers, urlMatches } from '../../../src/detect/index.ts';
import { frameMarkers } from '../../../src/detect/markers/index.ts';
import type { Clock } from '../../../src/net/clock.ts';
import type { AtsTarget, DetectableAts as AtsName } from '../../../src/types.ts';

const greenhouseUrl = 'https://job-boards.greenhouse.io/acme/jobs/123';
const careersUrl = 'https://careers.example.test/apply';
const target: AtsTarget = { ats: 'greenhouse', boardToken: 'acme', jobId: '123', applyUrl: greenhouseUrl };

/** Which marker selectors a frame currently matches; may change with the clock. */
type Dom = () => string[];
const app = (ats: AtsName) => markers[ats].selectors[0]!;
const slot = markers.greenhouse.embed![0]!;

function fakeClock(): Clock {
  let time = 0;
  return { now: () => time, sleep: async (ms) => { time += ms; } };
}

interface FrameOptions {
  url?: string;
  dom?: Dom;
  error?: Error;
  detached?: boolean;
  closed?: boolean;
}

function fakeFrame({ url = careersUrl, dom = () => [], error, detached = false, closed = false }: FrameOptions): Frame {
  return {
    url: () => url,
    isDetached: () => detached,
    page: () => ({ isClosed: () => closed }),
    locator: (query: string) => ({
      evaluateAll: (read: (nodes: unknown[], rules: unknown) => unknown, rules: unknown) => {
        if (error) throw error;
        return read(dom().map(item => ({ matches: (css: string) => css.split(', ').includes(item) })), rules);
      },
      count: async () => {
        if (error) throw error;
        return dom().filter((selector) => query.split(', ').includes(selector)).length;
      },
    }),
  } as unknown as Frame;
}

function fakePage(url: string, ...frames: Frame[]): Page {
  return {
    url: () => url, frames: () => frames, mainFrame: () => frames[0], waitForLoadState: async () => {},
    on: () => {}, off: () => {},
  } as unknown as Page;
}

/** A page whose load wait fails. */
function failingLoad(error: Error, ...frames: Frame[]): Page {
  return { ...fakePage(greenhouseUrl, ...frames), waitForLoadState: () => Promise.reject(error) } as unknown as Page;
}

function named(name: string, message: string): Error {
  return Object.assign(new Error(message), { name });
}

const run = (page: Page, expected?: AtsTarget) =>
  detect(page, { expected, timeoutMs: 1000, clock: fakeClock() });

describe('URL rule', () => {
  it('shares the resolver patterns', () => {
    expect(atsFromUrl(greenhouseUrl)).toBe('greenhouse');
    expect(atsFromUrl(careersUrl)).toBeUndefined();
    expect(urlMatches('greenhouse', new URL(greenhouseUrl))).toBe(true);
    expect(urlMatches('ashby', new URL(greenhouseUrl))).toBe(false);
  });
});

describe('detect verdicts', () => {
  it('[R49] recognizes Teamtailor on a custom domain resolved as generic', async () => {
    const main = fakeFrame({ dom: () => [app('teamtailor')] });
    expect(await run(fakePage(careersUrl, main), { ats: 'generic', jobId: '42', applyUrl: careersUrl }))
      .toMatchObject({ kind: 'detected', ats: 'teamtailor', via: 'page' });
  });

  it('[R49] retains the embed diagnostic if the slot disappears before the last scan', async () => {
    let first = true;
    const frame = fakeFrame({ dom: () => {
      const seen = first ? [slot] : [];
      first = false;
      return seen;
    } });
    expect(await run(fakePage(careersUrl, frame))).toMatchObject({
      kind: 'unsupported', detail: expect.stringContaining('embedded Greenhouse slot'),
    });
  });

  it('[R49] checks form and embed together with form precedence', async () => {
    const frame = fakeFrame({ dom: () => [slot, app('greenhouse')] });
    expect(await frameMarkers(frame, ['greenhouse'])).toEqual([{ ats: 'greenhouse', strength: 'app' }]);
  });

  it('falls back to the resolved target when the page URL matches no rule', async () => {
    const page = fakePage(careersUrl, fakeFrame({ dom: () => [app('ashby')] }));

    expect(await run(page, target)).toEqual({
      kind: 'mismatch', urlAts: 'greenhouse', domAts: ['ashby'],
      detail: expect.stringContaining('Greenhouse job (job-boards.greenhouse.io)'),
    });
  });

  it('waits for the expected root when another ATS renders first', async () => {
    let scans = 0;
    const main = fakeFrame({ dom: () => (++scans > 1 ? [app('ashby'), app('greenhouse')] : [app('ashby')]) });

    expect(await run(fakePage(greenhouseUrl, main))).toEqual({ kind: 'detected', ats: 'greenhouse', via: 'page', frame: main });
  });

  it('prefers the application in a frame over one in the page', async () => {
    const frameUrl = 'https://boards.example.test/embed';
    const frame = fakeFrame({ url: frameUrl, dom: () => [app('greenhouse')] });
    const page = fakePage(careersUrl, fakeFrame({ dom: () => [app('greenhouse')] }), frame, fakeFrame({ dom: () => [slot] }));

    expect(await run(page)).toEqual({ kind: 'detected', ats: 'greenhouse', via: 'frame', frameUrl, frame });
  });

  it('waits for an embed slot to load, and does not fill an empty one', async () => {
    const clock = fakeClock();
    const page = fakePage(careersUrl, fakeFrame({ dom: () => [slot] }));

    expect(await detect(page, { timeoutMs: 1000, clock })).toEqual({
      kind: 'unsupported', detail: expect.stringContaining('embedded Greenhouse slot, but its form never loaded'),
    });
    expect(clock.now()).toBe(1000);
    expect(await confirmAts(page, 'greenhouse')).toBe(false);
  });

  it('ignores a leftover embed slot when another ATS application is on the page', async () => {
    const jobvite = fakeFrame({ dom: () => [app('jobvite')] });
    const page = fakePage(careersUrl, fakeFrame({ dom: () => [slot] }), jobvite);

    expect(await run(page)).toMatchObject({ kind: 'detected', ats: 'jobvite', via: 'frame', frame: jobvite });
  });

  it('refuses to choose between two ATSes when no URL rule applies', async () => {
    const page = fakePage(careersUrl, fakeFrame({}), fakeFrame({ dom: () => [app('ashby'), app('jobvite')] }));

    expect(await run(page)).toEqual({
      kind: 'mismatch', domAts: ['ashby', 'jobvite'], detail: expect.stringContaining('Ashby, Jobvite'),
    });
  });

  it.each([
    ['detached', { error: new Error('boom'), detached: true }],
    ['navigating', { error: new Error('Execution context was destroyed, most likely because of a navigation') }],
  ])('[R54] reads a %s frame as showing nothing, and still finds the application beside it', async (_label, options) => {
    const main = fakeFrame({ dom: () => [app('greenhouse')] });

    expect(await run(fakePage(careersUrl, main, fakeFrame(options)))).toMatchObject({ kind: 'detected', ats: 'greenhouse' });
  });

  it.each([
    ['an unrelated error', { error: new Error('boom') }],
    ['a closed page', { error: new Error('Target closed'), detached: true, closed: true }],
  ])('[R54] does not hide %s while scanning', async (_label, options) => {
    await expect(run(fakePage(careersUrl, fakeFrame(options)))).rejects.toThrow(options.error);
  });

  it('is unsupported once the deadline passes with no marker', async () => {
    expect(await run(fakePage(careersUrl, fakeFrame({})))).toMatchObject({ kind: 'unsupported' });
  });

  it('still scans once when the page is slow to load', async () => {
    const page = failingLoad(named('TimeoutError', 'Timeout 1000ms exceeded'),
      fakeFrame({ dom: () => [app('greenhouse')] }));

    expect(await run(page)).toMatchObject({ kind: 'detected', ats: 'greenhouse' });
  });

  it('rethrows a load failure that is not a timeout', async () => {
    const page = failingLoad(new Error('Target closed'), fakeFrame({}));

    await expect(run(page)).rejects.toThrow('Target closed');
  });

  it('never gives Playwright a zero (unbounded) load timeout', async () => {
    let timeout: number | undefined;
    const page = {
      ...fakePage(greenhouseUrl, fakeFrame({ dom: () => [app('greenhouse')] })),
      waitForLoadState: async (_state: string, options: { timeout: number }) => { timeout = options.timeout; },
    } as unknown as Page;

    expect(await detect(page, { timeoutMs: 0, clock: fakeClock() })).toMatchObject({ kind: 'detected' });
    expect(timeout).toBe(1);
  });

  it.each([
    // The first scan takes 1200ms: it ends past the deadline, so its verdict is final.
    ['a scan that ends past the deadline', 1200, 1200],
    // Scans end at 400, 650 and 900; the last sleep is capped at 100ms to land on the deadline.
    ['the last sleep before the deadline', 400, 1000],
  ])('stops on time after %s', async (_label, firstScanMs, endsAt) => {
    const clock = fakeClock();
    let slow = true;
    const dom = () => { if (slow) { slow = false; void clock.sleep(firstScanMs); } return []; };

    expect(await detect(fakePage(careersUrl, fakeFrame({ dom })), { timeoutMs: 1000, pollMs: 250, clock }))
      .toMatchObject({ kind: 'unsupported' });
    expect(clock.now()).toBe(endsAt);
  });

  it('fills the page that is itself the job, not another job in a frame', async () => {
    const main = fakeFrame({ dom: () => [app('greenhouse')] });
    const other = fakeFrame({ url: 'https://boards.example.test/embed', dom: () => [app('greenhouse')] });

    expect(await run(fakePage(greenhouseUrl, main, other))).toEqual({ kind: 'detected', ats: 'greenhouse', via: 'page', frame: main });
  });

  it('takes a lone frame on an ATS page only once the page has had time to render', async () => {
    const clock = fakeClock();
    const frame = fakeFrame({ url: 'https://boards.example.test/embed', dom: () => [app('greenhouse')] });

    expect(await detect(fakePage(greenhouseUrl, fakeFrame({}), frame), { timeoutMs: 1000, clock }))
      .toMatchObject({ kind: 'detected', via: 'frame', frame });
    expect(clock.now()).toBe(1000);
  });

  it.each([careersUrl, greenhouseUrl])('refuses to choose between two application frames on %s', async (url) => {
    const frame = () => fakeFrame({ dom: () => [app('greenhouse')] });

    expect(await run(fakePage(url, fakeFrame({}), frame(), frame()))).toMatchObject({
      kind: 'mismatch', domAts: ['greenhouse'], detail: expect.stringContaining('More than one frame'),
    });
  });

  it('discards a scan the page navigated during', async () => {
    let url = careersUrl;
    let scans = 0;
    const main = fakeFrame({ dom: () => { if (++scans === 1) url = greenhouseUrl; return [app('ashby')]; } });
    const page = { ...fakePage(careersUrl, main), url: () => url } as unknown as Page;

    expect(await run(page)).toMatchObject({ kind: 'mismatch', urlAts: 'greenhouse' });
  });

  it('is unsupported when every scan up to the deadline is stale', async () => {
    const gone = fakeFrame({ dom: () => [app('ashby')], detached: true });

    expect(await run(fakePage(careersUrl, fakeFrame({}), gone))).toEqual({
      kind: 'unsupported', detail: expect.stringContaining('kept navigating'),
    });
  });

  it('does not wait forever on a frame whose query never settles', async () => {
    const never = () => new Promise(() => {});
    const stuck = { ...fakeFrame({}), locator: () => ({ count: never, evaluateAll: never }) } as unknown as Frame;
    const main = fakeFrame({ dom: () => [app('greenhouse')] });

    const started = Date.now();
    const page = fakePage(greenhouseUrl, stuck, main);

    expect(await detect(page, { timeoutMs: 10, pollMs: 10 })).toMatchObject({ kind: 'detected' });
    expect(await confirmAts(page, 'greenhouse', 10)).toBe(true);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('fills an application on a page whose URL names no ATS', async () => {
    const main = fakeFrame({ dom: () => [app('ashby')] });

    expect(await run(fakePage(careersUrl, main))).toEqual({ kind: 'detected', ats: 'ashby', via: 'page', frame: main });
  });

  it.each([
    ['https://job-boards.greenhouse.io/acme/jobs/456', greenhouseUrl, undefined],
    ['https://job-boards.greenhouse.io/other/jobs/123', careersUrl, target],
  ])('does not fill another job in the frame %s', async (frameUrl, pageUrl, expected) => {
    const frame = fakeFrame({ url: frameUrl, dom: () => [app('greenhouse')] });

    expect(await run(fakePage(pageUrl, fakeFrame({}), frame), expected)).toEqual({
      kind: 'mismatch', urlAts: 'greenhouse', domAts: ['greenhouse'],
      detail: expect.stringContaining('a different Greenhouse job'),
    });
  });

  it('does not let an iframe hide a mismatch on the job page itself', async () => {
    const main = fakeFrame({ dom: () => [app('ashby')] });
    const frame = fakeFrame({ dom: () => [app('greenhouse')] });

    expect(await run(fakePage(greenhouseUrl, main, frame))).toMatchObject({ kind: 'mismatch', domAts: ['ashby'] });
  });

  it.each(['main', 'child'])('rescans when the %s frame navigates mid-scan, even to the same URL', async (which) => {
    let listener: ((frame: Frame) => void) | undefined;
    let scans = 0;
    // Only the first scan sees the application, then the frame reloads without it.
    const dom = () => { if (++scans > 1) return []; listener?.(shows); return [app('ashby')]; };
    const shows: Frame = fakeFrame({ dom });
    const frames = which === 'main' ? [shows] : [fakeFrame({}), shows];
    const page = {
      ...fakePage(careersUrl, ...frames),
      on: (_event: string, added: (frame: Frame) => void) => { listener = added; },
    } as unknown as Page;

    expect(await run(page)).toMatchObject({ kind: 'unsupported' });
  });

  it('defaults to the system clock', async () => {
    const page = fakePage(greenhouseUrl, fakeFrame({ dom: () => [app('greenhouse')] }));

    expect(await detect(page)).toMatchObject({ kind: 'detected' });
  });
});

describe('frame failures', () => {
  it.each([
    ['a detached frame', { error: new Error('boom'), detached: true }],
    ['a navigating frame', { error: new Error('Execution context was destroyed, most likely because of a navigation') }],
    ['a removed frame', { error: new Error('Frame was detached') }],
  ])('skips %s', async (_label, options) => {
    const page = fakePage(careersUrl, fakeFrame({}), fakeFrame(options));

    expect(await confirmAts(page, 'ashby')).toBe(false);
    expect(await frameMarkers(fakeFrame(options), ['ashby'])).toEqual([]);
  });

  it.each([
    ['an unrelated error', { error: new Error('boom') }],
    ['an error that only mentions navigation', { error: new Error('selector failed during navigation step') }],
    ['a closed page', { error: new Error('Target closed'), detached: true, closed: true }],
  ])('rethrows %s', async (_label, options) => {
    await expect(confirmAts(fakePage(careersUrl, fakeFrame(options)), 'ashby')).rejects.toThrow(options.error);
    await expect(frameMarkers(fakeFrame(options), ['ashby'])).rejects.toThrow(options.error);
  });
});
