import type { Locator } from 'playwright';

/**
 * The text of the label a control belongs to, whitespace squashed ('' when it has none). Read in the
 * page because a control the page styles away has no accessible name, but its label is what a person reads.
 */
export async function labelText(control: Locator, timeout?: number): Promise<string> {
  const text = await control.evaluate(
    (el) => (el as unknown as { labels?: { textContent: string | null }[] }).labels?.[0]?.textContent ?? '',
    undefined,
    { timeout },
  );
  return text.replace(/\s+/g, ' ').trim();
}
