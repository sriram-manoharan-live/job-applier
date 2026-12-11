import type { Frame, Page } from 'playwright';
import { systemClock, type Clock } from '../net/clock.ts';
import type { AtsName, AtsTarget } from '../types.ts';
import { frameMarker, markers, type MarkerStrength } from './markers/index.ts';
import { atsFromUrl } from './url.ts';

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

interface Hit {
  frame: Frame;
  strength: MarkerStrength;
}

const names: Record<AtsName, string> = {
  workday: 'Workday', greenhouse: 'Greenhouse', ashby: 'Ashby', jobvite: 'Jobvite',
};

/** The best hit per ATS: an application beats an embed slot, then a child frame beats the page. */
async function scan(page: Page): Promise<Map<AtsName, Hit>> {
  const main = page.mainFrame();
  const hits = new Map<AtsName, Hit>();
  for (const frame of page.frames()) {
    for (const marker of Object.values(markers)) {
      const strength = await frameMarker(frame, marker);
      if (!strength) continue;
      const held = hits.get(marker.ats);
      const better = !held || (strength === 'app' && (held.strength === 'embed' || held.frame === main));
      if (better) hits.set(marker.ats, { frame, strength });
    }
  }
  return hits;
}

function detected(page: Page, ats: AtsName, { frame }: Hit): DetectResult {
  return frame === page.mainFrame()
    ? { kind: 'detected', ats, via: 'page', frame }
    : { kind: 'detected', ats, via: 'frame', frameUrl: frame.url(), frame };
}

/** Where the ATS rule came from: the page's own URL, or the resolver's target. */
interface UrlRule {
  ats: AtsName;
  host: string;
}

/**
 * The verdict on one scan, once it is final: when waiting longer could not make it better. Only an
 * application counts as detected; an embed slot whose form never loads is not something to fill.
 */
function judge(
  page: Page, rule: UrlRule | undefined, hits: Map<AtsName, Hit>, deadline: boolean,
): DetectResult | undefined {
  const apps = [...hits].filter(([, hit]) => hit.strength === 'app').map(([name]) => name);
  const ats = rule?.ats ?? (apps.length === 1 ? apps[0] : undefined);
  const hit = ats && hits.get(ats);
  if (ats && hit?.strength === 'app') return detected(page, ats, hit);
  // The expected root may still render after another ATS's, so only the deadline settles these.
  if (rule && deadline && apps.length) {
    const shown = apps.map((name) => names[name]).join(' and ');
    return {
      kind: 'mismatch', urlAts: rule.ats, domAts: apps,
      detail: `URL is a ${names[rule.ats]} job (${rule.host}) but the page shows ${shown} markers; ` +
        'stopping instead of guessing. Check the link.',
    };
  }
  if (!rule && apps.length > 1) {
    return {
      kind: 'mismatch', domAts: apps,
      detail: `The page shows markers of more than one ATS (${apps.map((name) => names[name]).join(', ')}); ` +
        'stopping instead of guessing. Open the application URL directly.',
    };
  }
  if (deadline) {
    const claimed = rule ? ` The URL is a ${names[rule.ats]} job, but the job may be closed or the page changed.` : '';
    const slots = [...hits.keys()].filter((name) => !apps.includes(name));
    const slot = slots.length
      ? ` The page has an embedded ${slots.map((name) => names[name]).join(' and ')} slot, but its form never loaded.`
      : '';
    return { kind: 'unsupported', detail: `No supported application system was found on the page.${claimed}${slot}` };
  }
}

function urlRule(page: Page, expected: AtsTarget | undefined): UrlRule | undefined {
  const url = new URL(page.url());
  const ats = atsFromUrl(url.href);
  if (ats) return { ats, host: url.hostname };
  if (expected) return { ats: expected.ats, host: new URL(expected.applyUrl).hostname };
}

async function loaded(page: Page, timeout: number): Promise<void> {
  try {
    await page.waitForLoadState('domcontentloaded', { timeout });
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
    const deadline = clock.now() >= end;
    const result = judge(page, urlRule(page, expected), await scan(page), deadline);
    if (result) return result;
    await clock.sleep(pollMs);
  }
}
