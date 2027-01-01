import type { Frame, Page } from 'playwright';
import type { DetectableAts } from '../../types.ts';
import { adp } from './adp.ts';
import { ashby } from './ashby.ts';
import { dayforce } from './dayforce.ts';
import { greenhouse } from './greenhouse.ts';
import { icims } from './icims.ts';
import { jobvite } from './jobvite.ts';
import { specMarker } from '../../drivers/kit/spec.ts';
import { bamboohr, rippling, recruitee, teamtailor } from '../../drivers/guest/specs.ts';
import { lever } from './lever.ts';
import { workable } from './workable.ts';
import { paylocity } from './paylocity.ts';
import { smartrecruiters } from './smartrecruiters.ts';
import { applicantpro, bullhorn, ceipal, clearcompany, comeet, freshteam, manatal, paycom, paycor, zohorecruit } from './smb.ts';
import { successfactors } from './successfactors.ts';
import type { Marker } from './types.ts';
import { ukg } from './ukg.ts';
import { workday } from './workday.ts';

export const markers: Record<DetectableAts, Marker> = {
  workday, greenhouse, ashby, jobvite, lever, smartrecruiters, icims, ukg, adp, paylocity, dayforce,
  bamboohr: specMarker(bamboohr),
  rippling: specMarker(rippling),
  recruitee: specMarker(recruitee),
  teamtailor: specMarker(teamtailor),
  workable, successfactors,
  zohorecruit, manatal, comeet, freshteam, paycom, paycor, clearcompany, applicantpro, bullhorn, ceipal,
};

// Playwright's errors for a frame that navigated away or was removed mid-query.
const frameGone = /Execution context was destroyed|Frame was detached|frame got detached/i;

async function present(frame: Frame, selectors: readonly string[]): Promise<boolean> {
  try {
    return (await frame.locator(selectors.join(', ')).count()) > 0;
  } catch (error) {
    // A frame that went away mid-check has no marker. A closed page is a real failure.
    if (!frame.page().isClosed() && (frame.isDetached() || frameGone.test(String(error)))) return false;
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

/** One browser round trip per frame, including open shadow roots. */
export async function frameMarkers(frame: Frame, names: readonly DetectableAts[]) {
  const rules = names.map(ats => ({
    ats, form: markers[ats].selectors.join(', '), slot: markers[ats].embed?.join(', '),
  }));
  const query = rules.flatMap(({ form, slot }) => slot ? [form, slot] : [form]).join(', ');
  try {
    return await frame.locator(query).evaluateAll((nodes, rules) => rules.map(({ ats, form, slot }) => ({
      ats, strength: nodes.some(node => node.matches(form)) ? 'app'
        : slot && nodes.some(node => node.matches(slot)) ? 'embed' : undefined,
    })), rules);
  } catch (error) {
    if (!frame.page().isClosed() && (frame.isDetached() || frameGone.test(String(error)))) return [];
    throw error;
  }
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
