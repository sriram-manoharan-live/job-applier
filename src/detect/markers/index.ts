import type { Frame, Page } from 'playwright';
import type { AtsName } from '../../types.ts';
import { ashby } from './ashby.ts';
import { greenhouse } from './greenhouse.ts';
import { jobvite } from './jobvite.ts';
import type { Marker } from './types.ts';
import { workday } from './workday.ts';

export const markers: Record<AtsName, Marker> = { workday, greenhouse, ashby, jobvite };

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

export async function frameMarker(frame: Frame, marker: Marker): Promise<'app' | 'embed' | undefined> {
  if (await present(frame, marker.selectors)) return 'app';
  if (marker.embed && (await present(frame, marker.embed))) return 'embed';
}

/**
 * What each driver's `confirm()` delegates to: the ATS's application in any frame (an empty embed
 * slot does not count). It checks once, without waiting for client-rendered apps, so it is only
 * meaningful after `detect()` has reported the ATS.
 */
export async function confirmAts(page: Page, ats: AtsName): Promise<boolean> {
  for (const frame of page.frames()) {
    if (await present(frame, markers[ats].selectors)) return true;
  }
  return false;
}
