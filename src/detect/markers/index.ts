import type { Frame, Page } from 'playwright';
import type { DetectableAts } from '../../types.ts';
import { adp } from './adp.ts';
import { ashby } from './ashby.ts';
import { dayforce } from './dayforce.ts';
import { greenhouse } from './greenhouse.ts';
import { icims } from './icims.ts';
import { jobvite } from './jobvite.ts';
import { lever } from './lever.ts';
import { paylocity } from './paylocity.ts';
import { smartrecruiters } from './smartrecruiters.ts';
import { applicantpro, bullhorn, ceipal, clearcompany, comeet, freshteam, manatal, paycom, paycor, zohorecruit } from './smb.ts';
import type { Marker } from './types.ts';
import { matchMarkers, type MarkerQuery } from '../page-scripts/markers.ts';
import { ukg } from './ukg.ts';
import { workday } from './workday.ts';

export const markers: Record<DetectableAts, Marker> = { workday, greenhouse, ashby, jobvite, lever, smartrecruiters, icims, ukg, adp, paylocity, dayforce,
  zohorecruit, manatal, comeet, freshteam, paycom, paycor, clearcompany, applicantpro, bullhorn, ceipal,
};

// Playwright's errors for a frame that navigated away or was removed mid-query.
const frameGone = /Execution context was destroyed|Frame was detached|frame got detached/i;

/** `query`'s answer, or `none` when the frame went away mid-check: it has no marker. A closed page is a real failure. */
async function unlessGone<T>(frame: Frame, query: Promise<T>, none: T): Promise<T> {
  try {
    return await query;
  } catch (error) {
    if (!frame.page().isClosed() && (frame.isDetached() || frameGone.test(String(error)))) return none;
    throw error;
  }
}

const present = (frame: Frame, selectors: readonly string[]): Promise<boolean> =>
  unlessGone(frame, frame.locator(selectors.join(', ')).count().then((count) => count > 0), false);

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

/** Every ATS's markers in one frame, in one round trip: its application ('app'), or only its embed slot ('embed'). */
export function frameMarkers(frame: Frame, names: readonly DetectableAts[]): Promise<Partial<Record<DetectableAts, 'app' | 'embed'>>> {
  const queries: MarkerQuery[] = names.map((ats) => ({
    ats, selectors: markers[ats].selectors.join(', '), ...(markers[ats].embed && { embed: markers[ats].embed!.join(', ') }),
  }));
  return unlessGone(frame, matchMarkers(frame, queries), {});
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
  const found = await Promise.all(page.frames().map((frame) => within(present(frame, selectors), timeoutMs)));
  return found.includes(true);
}
