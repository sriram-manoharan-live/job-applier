import type { Frame, Page } from 'playwright';
import { systemClock, type Clock } from '../net/clock.ts';
import { parseAtsUrl } from '../resolve/ats-url.ts';
import type { AtsTarget, DetectableAts as AtsName, KnownTarget } from '../types.ts';
import { frameMarkers, markers, within } from './markers/index.ts';

export { confirmAts, markers } from './markers/index.ts';
export { atsFromUrl, urlMatches } from './url.ts';

/**
 * `frame` is the live frame holding the application, for the driver to fill; it is not JSON, so
 * the result printer must leave it out.
 */
export type DetectResult =
  | { kind: 'detected'; ats: AtsName; via: 'page'; frame: Frame }
  | { kind: 'detected'; ats: AtsName; via: 'frame'; frameUrl: string; frame: Frame }
  | { kind: 'mismatch'; urlAts?: AtsName; domAts: AtsName[]; detail: string }
  | { kind: 'unsupported'; detail: string };

export interface DetectOptions {
  /** The resolver's target; its ATS is the URL rule when the page's own URL matches none. */
  expected?: AtsTarget;
  /** How long to wait for a client-rendered marker. */
  timeoutMs?: number;
  pollMs?: number;
  clock?: Clock;
}

interface Scan {
  /** The frames holding each ATS's application. */
  apps: Map<AtsName, Frame[]>;
  /** ATSes seen only as an embed slot. */
  slots: AtsName[];
  /** A child frame whose own URL contradicts what it shows, or names another job than the rule's. */
  conflict?: { urlAts: AtsName; domAts: AtsName };
}

const atsNames = Object.keys(markers) as AtsName[];
const label = (list: AtsName[], separator = ' and ') => list.map((ats) => markers[ats].name).join(separator);

/** Whether a frame's parsed URL names a job other than the expected one. */
const otherJob = (own: AtsTarget, rule: AtsTarget | undefined) => rule?.ats === own.ats &&
  (['jobId', 'boardToken', 'tenant'] as const).some((key) => own[key] && rule[key] && own[key] !== rule[key]);

async function scan(page: Page, rule: AtsTarget | undefined, budgetMs: number): Promise<Scan> {
  const main = page.mainFrame();
  // One round trip per frame for every ATS (R54: twenty ATSes); a frame that stalls shows nothing.
  const found = (await Promise.all(page.frames().map(async (frame) => {
    const shown = await within(frameMarkers(frame, atsNames), budgetMs) ?? {};
    return atsNames.map((ats) => ({ frame, ats, strength: shown[ats] }));
  }))).flat();
  const apps = new Map<AtsName, Frame[]>();
  let conflict: Scan['conflict'];
  for (const { frame, ats, strength } of found) {
    if (strength !== 'app') continue;
    // The page's own URL is judged as the URL rule; a child frame's URL is judged here.
    const own = frame === main ? undefined : parseAtsUrl(frame.url());
    if (own && (own.ats !== ats || otherJob(own, rule))) conflict = { urlAts: own.ats, domAts: ats };
    else apps.set(ats, [...(apps.get(ats) ?? []), frame]);
  }
  const slots = atsNames.filter((ats) => !apps.has(ats) && found.some((hit) => hit.ats === ats && hit.strength === 'embed'));
  return { apps, slots, conflict };
}

function detected(page: Page, ats: AtsName, frame: Frame): DetectResult {
  return frame === page.mainFrame()
    ? { kind: 'detected', ats, via: 'page', frame }
    : { kind: 'detected', ats, via: 'frame', frameUrl: frame.url(), frame };
}

/**
 * The verdict on one scan, once it is final: when waiting longer could not make it better. Only an
 * application counts as detected; an embed slot whose form never loads is not something to fill.
 */
function judge(
  page: Page, url: string, expected: KnownTarget | undefined, { apps, slots, conflict }: Scan, deadline: boolean,
): DetectResult | undefined {
  // The URL rule: the page's own URL, else the resolver's target.
  const own = parseAtsUrl(url);
  const rule = own ?? expected;
  const shown = [...apps.keys()];
  const ats = rule?.ats ?? (shown.length === 1 ? shown[0] : undefined);
  const frames = (ats && apps.get(ats)) ?? [];
  const main = page.mainFrame();
  const onMain = shown.filter((name) => apps.get(name)!.includes(main));
  // A job page showing only another ATS's application is a mismatch, whatever its iframes hold.
  const contradicted = own !== undefined && onMain.length > 0 && !onMain.includes(own.ats);
  if (ats && frames.length && !contradicted) {
    const onJobPage = own?.ats === ats;
    // A page that is itself the job is filled in place; other frames may hold other jobs.
    if (onJobPage && frames.includes(main)) return detected(page, ats, main);
    // Such a page may still be rendering, so only the deadline settles for a frame on it.
    if (onJobPage && !deadline) return;
    // Elsewhere an embed beats the page.
    const children = frames.filter((frame) => frame !== main);
    if (children.length <= 1) return detected(page, ats, children[0] ?? main);
    if (!deadline) return;
    return {
      kind: 'mismatch', urlAts: rule?.ats, domAts: [ats],
      detail: `More than one frame shows a ${label([ats])} application; ` +
        'stopping instead of guessing. Open the application URL directly.',
    };
  }
  // The expected root may still render after another ATS's, so only the deadline settles these.
  if (rule && deadline && shown.length) {
    return {
      kind: 'mismatch', urlAts: rule.ats, domAts: contradicted ? onMain : shown,
      detail: `The link points to a ${label([rule.ats])} job (${new URL(rule.applyUrl).hostname}) but the page shows ${label(contradicted ? onMain : shown)} markers; ` +
        'stopping instead of guessing. Check the link.',
    };
  }
  if (!rule && shown.length > 1) {
    return {
      kind: 'mismatch', domAts: shown,
      detail: `The page shows markers of more than one ATS (${label(shown, ', ')}); ` +
        'stopping instead of guessing. Open the application URL directly.',
    };
  }
  if (deadline && conflict) {
    return {
      kind: 'mismatch', urlAts: conflict.urlAts, domAts: [conflict.domAts],
      detail: `An embedded frame points to ${conflict.urlAts === conflict.domAts ? 'a different' : 'a'} ` +
        `${label([conflict.urlAts])} job but shows ${label([conflict.domAts])} markers; ` +
        'stopping instead of guessing. Check the link.',
    };
  }
  if (deadline) {
    const claimed = rule ? ` The link points to a ${label([rule.ats])} job, but the job may be closed or the page changed.` : '';
    const slot = slots.length ? ` The page has an embedded ${label(slots)} slot, but its form never loaded.` : '';
    return { kind: 'unsupported', detail: `No supported application system was found on the page.${claimed}${slot}` };
  }
}

async function loaded(page: Page, timeout: number): Promise<void> {
  try {
    // Playwright reads a zero timeout as "wait forever".
    await page.waitForLoadState('domcontentloaded', { timeout: Math.max(1, timeout) });
  } catch (error) {
    // A slow page still gets one scan, so the verdict stays within the caller's timeout.
    if ((error as Error).name !== 'TimeoutError') throw error;
  }
}

/**
 * Confirms the ATS from DOM markers in every frame (R7), polling because the ATS apps render after
 * load. Never navigates or clicks.
 */
export async function detect(page: Page, options: DetectOptions = {}): Promise<DetectResult> {
  const { timeoutMs = 10_000, pollMs = 250, clock = systemClock } = options;
  // A generic target names no ATS: only the page can.
  const expected = options.expected?.ats === 'generic' ? undefined : options.expected as KnownTarget | undefined;
  const end = clock.now() + timeoutMs;
  await loaded(page, timeoutMs);
  // Embed slots seen on this URL so far: the last scan before the deadline is short, and with many ATSes to check a
  // slot it saw before can miss it then. A slot never makes a verdict, it only explains one.
  let slots = { url: '', seen: new Set<AtsName>() };
  for (;;) {
    const url = page.url();
    // The URL rule: the page's own URL, else the resolver's target.
    const rule = parseAtsUrl(url) ?? expected;
    const navigated = new Set<Frame>();
    const onNavigated = (frame: Frame) => { navigated.add(frame); };
    page.on('framenavigated', onNavigated);
    let found: Scan;
    try {
      // At least one poll interval, so a scan at the deadline can still answer.
      found = await scan(page, rule, Math.max(pollMs, end - clock.now()));
    } finally {
      page.off('framenavigated', onNavigated);
    }
    // Checked after the scan, so a scan that ends past the deadline gives the final verdict.
    const deadline = clock.now() >= end;
    // A navigation mid-scan would pair one document's markers with another's URL.
    const used = [page.mainFrame(), ...[...found.apps.values()].flat()];
    const stale = page.url() !== url || used.some((frame) => navigated.has(frame) || frame.isDetached());
    if (!stale) {
      if (slots.url !== url) slots = { url, seen: new Set() };
      for (const ats of found.slots) slots.seen.add(ats);
      const result = judge(page, url, expected, { ...found, slots: [...slots.seen].filter((ats) => !found.apps.has(ats)) }, deadline);
      if (result) return result;
    } else if (deadline) {
      return { kind: 'unsupported', detail: 'The page kept navigating, so no application system could be confirmed.' };
    }
    await clock.sleep(Math.max(0, Math.min(pollMs, end - clock.now())));
  }
}
