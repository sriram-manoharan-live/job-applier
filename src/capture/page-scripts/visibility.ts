import type { Page } from 'playwright';

export function tabVisibility(page: Page): Promise<number> {
  return page.evaluate(() => {
    const { document } = globalThis as unknown as { document: { visibilityState: string; hasFocus(): boolean } };
    return document.hasFocus() ? 2 : Number(document.visibilityState === 'visible');
  });
}
