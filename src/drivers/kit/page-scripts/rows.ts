import type { Locator } from 'playwright';

/** The value each row of a select list stands for: its `title`, else its text. */
export function rowTitles(rows: Locator): Promise<string[]> {
  return rows.evaluateAll((nodes) => nodes
    .map((node) => (node.getAttribute('title') ?? node.textContent ?? '').trim())
    .filter(Boolean));
}

/** Marks every node `locator` finds with `attribute`, so a later read can tell new ones apart. */
export async function markAll(locator: Locator, attribute: string): Promise<void> {
  await locator.evaluateAll((nodes, name) => {
    for (const node of nodes) node.setAttribute(name, '');
  }, attribute);
}
