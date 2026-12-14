import type { Frame, Page } from 'playwright';

/** Outlines the field the label names (R56: an AI answer not reviewed yet), for the screenshot that follows. */
export async function outlineField(where: Page | Frame, label: string): Promise<void> {
  await where.getByLabel(label, { exact: true }).first().evaluate((element) => {
    const shown = element as unknown as { style: { outline: string; outlineOffset: string } };
    shown.style.outline = '3px solid #f59e0b';
    shown.style.outlineOffset = '2px';
  }, undefined, { timeout: 1_000 });
}
