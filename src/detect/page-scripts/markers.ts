import type { Frame } from 'playwright';
import type { Marker } from '../markers/types.ts';

// One round trip per frame, regardless of the number of ATSes. Include open shadow roots.
export function readMarkers(frame: Frame, rules: Marker[]) {
  return frame.evaluate((rules): Array<'app' | 'embed' | null> => {
    interface Root {
      querySelectorAll(selector: string): ArrayLike<{ shadowRoot: Root | null }>;
      querySelector(selector: string): unknown;
    }
    const roots = [(globalThis as unknown as { document: Root }).document];
    for (const root of roots) {
      for (const node of Array.from(root.querySelectorAll('*'))) {
        if (node.shadowRoot) roots.push(node.shadowRoot);
      }
    }
    const matches = (selectors: readonly string[]) => roots.some(root => root.querySelector(selectors.join(', ')));
    return rules.map(rule => matches(rule.selectors) ? 'app' : rule.embed && matches(rule.embed) ? 'embed' : null);
  }, rules);
}
