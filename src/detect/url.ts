import { parseAtsUrl } from '../resolve/ats-url.ts';
import type { AtsName } from '../types.ts';

/** The URL rule. The patterns themselves live in the resolver, so there is one set of them. */
export function atsFromUrl(url: string | URL): AtsName | undefined {
  return parseAtsUrl(url)?.ats;
}

/** What each driver's `matches()` delegates to. */
export function urlMatches(ats: AtsName, url: URL): boolean {
  return atsFromUrl(url) === ats;
}
