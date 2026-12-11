import type { Frame, Page } from 'playwright';
import { systemClock, type Clock } from '../net/clock.ts';
import type { AtsName, AtsTarget } from '../types.ts';
import { frameMarker, markers, type MarkerStrength } from './markers/index.ts';
import { atsFromUrl } from './url.ts';

export { confirmAts, markers } from './markers/index.ts';
export { atsFromUrl, urlMatches } from './url.ts';

export type DetectResult =
  | { kind: 'detected'; ats: AtsName; via: 'page' }
  | { kind: 'detected'; ats: AtsName; via: 'frame'; frameUrl: string }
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
    ? { kind: 'detected', ats, via: 'page' }
    : { kind: 'detected', ats, via: 'frame', frameUrl: frame.url() };
}

/** The verdict on one scan, once it is final: when waiting longer could not make it better. */
function judge(
  page: Page, urlAts: AtsName | undefined, hits: Map<AtsName, Hit>, deadline: boolean,
): DetectResult | undefined {
  const found = [...hits.keys()];
  const ats = urlAts ?? (found.length === 1 ? found[0] : undefined);
  const hit = ats && hits.get(ats);
  if (ats && hit && (hit.strength === 'app' || deadline)) return detected(page, ats, hit);
  // The expected root may still render after another ATS's, so only the deadline settles these.
  if (urlAts && deadline && found.length) {
    const shown = found.map((name) => names[name]).join(' and ');
    return {
      kind: 'mismatch', urlAts, domAts: found,
      detail: `URL is a ${names[urlAts]} job (${new URL(page.url()).hostname}) but the page shows ${shown} markers; ` +
        'stopping instead of guessing. Check the link.',
    };
  }
  if (!urlAts && found.length > 1) {
    return {
      kind: 'mismatch', domAts: found,
      detail: `The page shows markers of more than one ATS (${found.map((name) => names[name]).join(', ')}); ` +
        'stopping instead of guessing. Open the application URL directly.',
    };
  }
  if (deadline) {
    const claimed = urlAts ? ` The URL is a ${names[urlAts]} job, but the job may be closed or the page changed.` : '';
    return { kind: 'unsupported', detail: `No supported application system was found on the page.${claimed}` };
  }
}

/**
 * Confirms the ATS from DOM markers in every frame (R7), polling because the ATS apps render after
 * load. Never navigates or clicks.
 */
export async function detect(page: Page, options: DetectOptions = {}): Promise<DetectResult> {
  const { expected, timeoutMs = 10_000, pollMs = 250, clock = systemClock } = options;
  const end = clock.now() + timeoutMs;
  await page.waitForLoadState('domcontentloaded');
  for (;;) {
    const deadline = clock.now() >= end;
    const urlAts = atsFromUrl(page.url()) ?? expected?.ats;
    const result = judge(page, urlAts, await scan(page), deadline);
    if (result) return result;
    await clock.sleep(pollMs);
  }
}
