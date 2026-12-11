import type { Frame, Page } from 'playwright';
import { systemClock, type Clock } from '../net/clock.ts';
import { parseAtsUrl } from '../resolve/ats-url.ts';
import type { AtsName, AtsTarget } from '../types.ts';
import { frameMarker, markers } from './markers/index.ts';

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
  /** The frame holding each ATS's application; a child frame beats the page. */
  apps: Map<AtsName, Frame>;
  /** ATSes seen only as an embed slot. */
  slots: AtsName[];
}

const atsNames = Object.keys(markers) as AtsName[];
const label = (list: AtsName[], separator = ' and ') => list.map((ats) => markers[ats].name).join(separator);

async function scan(page: Page): Promise<Scan> {
  const main = page.mainFrame();
  const found = await Promise.all(page.frames().flatMap((frame) =>
    atsNames.map(async (ats) => ({ frame, ats, strength: await frameMarker(frame, markers[ats]) }))));
  const apps = new Map<AtsName, Frame>();
  for (const { frame, ats, strength } of found) {
    if (strength === 'app' && (!apps.has(ats) || apps.get(ats) === main)) apps.set(ats, frame);
  }
  const slots = atsNames.filter((ats) => !apps.has(ats) && found.some((hit) => hit.ats === ats && hit.strength));
  return { apps, slots };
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
function judge(page: Page, rule: AtsTarget | undefined, { apps, slots }: Scan, deadline: boolean): DetectResult | undefined {
  const shown = [...apps.keys()];
  const ats = rule?.ats ?? (shown.length === 1 ? shown[0] : undefined);
  const frame = ats && apps.get(ats);
  if (ats && frame) return detected(page, ats, frame);
  // The expected root may still render after another ATS's, so only the deadline settles these.
  if (rule && deadline && shown.length) {
    return {
      kind: 'mismatch', urlAts: rule.ats, domAts: shown,
      detail: `The link points to a ${label([rule.ats])} job (${new URL(rule.applyUrl).hostname}) but the page shows ${label(shown)} markers; ` +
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
  const { expected, timeoutMs = 10_000, pollMs = 250, clock = systemClock } = options;
  const end = clock.now() + timeoutMs;
  await loaded(page, timeoutMs);
  for (;;) {
    const found = await scan(page);
    // Checked after the scan, so a scan that ends past the deadline gives the final verdict.
    const deadline = clock.now() >= end;
    // The URL rule: the page's own URL, else the resolver's target.
    const result = judge(page, parseAtsUrl(page.url()) ?? expected, found, deadline);
    if (result) return result;
    await clock.sleep(Math.min(pollMs, end - clock.now()));
  }
}
