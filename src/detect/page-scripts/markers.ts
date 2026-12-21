import type { Frame } from 'playwright';

/**
 * Which ATSes' markers one document shows, all checked in one round trip (R7). Detection scans every frame for every
 * ATS; one query per ATS and frame grew too slow for a busy machine once there were twenty of them (R54). Open shadow
 * roots are searched too, as Playwright's CSS engine does. Values are never read.
 */
export interface MarkerQuery { ats: string; selectors: string; embed?: string }

export function matchMarkers(frame: Frame, queries: readonly MarkerQuery[]): Promise<Record<string, 'app' | 'embed'>> {
  return frame.evaluate((list) => {
    // The project has no DOM typings: only what this script touches is declared.
    interface Root { querySelector(selector: string): Node_ | null; querySelectorAll(selector: string): ArrayLike<Node_> }
    interface Node_ extends Root { shadowRoot: Root | null }
    const doc = (globalThis as unknown as { document: Root }).document;
    const roots: Root[] = [doc];
    for (let i = 0; i < roots.length; i += 1) {
      for (const node of Array.from(roots[i]!.querySelectorAll('*'))) if (node.shadowRoot) roots.push(node.shadowRoot);
    }
    const shows = (selectors: string) => roots.some((root) => root.querySelector(selectors) !== null);
    const found: Record<string, 'app' | 'embed'> = {};
    for (const { ats, selectors, embed } of list) {
      if (shows(selectors)) found[ats] = 'app';
      else if (embed && shows(embed)) found[ats] = 'embed';
    }
    return found;
  }, queries);
}
