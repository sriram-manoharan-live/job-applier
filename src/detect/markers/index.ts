import type { Frame, Page } from 'playwright';
import { readMarkers } from '../page-scripts/markers.ts';
import type { DetectableAts } from '../../types.ts';
import { adp } from './adp.ts';
import { ashby } from './ashby.ts';
import { taleoSpec, fusionSpec } from '../../drivers/oracle/spec.ts';
import { specMarker } from '../../drivers/kit/spec.ts';
import { dayforce } from './dayforce.ts';
import { greenhouse } from './greenhouse.ts';
import { icims } from './icims.ts';
import { jobvite } from './jobvite.ts';
import { lever } from './lever.ts';
import { paylocity } from './paylocity.ts';
import { smartrecruiters } from './smartrecruiters.ts';
import type { Marker } from './types.ts';
import { ukg } from './ukg.ts';
import { workday } from './workday.ts';

export const markers: Record<DetectableAts, Marker> = { workday, greenhouse, ashby, jobvite, lever, smartrecruiters, icims, ukg, adp, paylocity, dayforce,
  taleo: specMarker(taleoSpec), fusion: specMarker(fusionSpec),
};

// Playwright's errors for a frame that navigated away or was removed mid-query.
const frameGone = /Execution context was destroyed|Frame was detached|frame got detached/i;

async function whileAttached<T>(frame: Frame, query: () => Promise<T>): Promise<T | undefined> {
  try {
    return await query();
  } catch (error) {
    // A frame that went away mid-check has no marker. A closed page is a real failure.
    if (!frame.page().isClosed() && (frame.isDetached() || frameGone.test(String(error)))) return;
    throw error;
  }
}

/** Playwright's `count()` has no timeout, so a stalled frame counts as showing nothing. */
export async function within<T>(query: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const stalled = new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), ms); });
  try {
    return await Promise.race([query, stalled]);
  } finally {
    clearTimeout(timer);
  }
}

const rules = Object.values(markers);

export function frameMarkers(frame: Frame) {
  return whileAttached(frame, () => frame.evaluate(readMarkers, rules));
}

/**
 * What each driver's `confirm()` delegates to: the ATS's application in any frame (an empty embed
 * slot does not count). It checks once, without waiting for client-rendered apps, so it is only
 * meaningful after `detect()` has reported the ATS.
 */
export function confirmAts(page: Page, ats: DetectableAts, timeoutMs = 1_000): Promise<boolean> {
  return confirmSelectors(page, markers[ats].selectors, timeoutMs);
}

/** Whether any frame shows one of `selectors` now: a spec driver's `confirm()` (R48). */
export async function confirmSelectors(page: Page, selectors: readonly string[], timeoutMs = 1_000): Promise<boolean> {
  const found = await Promise.all(page.frames().map(frame =>
    within(whileAttached(frame, () => frame.locator(selectors.join(', ')).count()), timeoutMs)));
  return found.some(Boolean);
}
