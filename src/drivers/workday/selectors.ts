import type { Frame, Locator, Page } from 'playwright';

/** Where the application lives: the page, or the frame holding it. */
export type Root = Page | Frame;

/**
 * A Workday control: its `data-automation-id`, with an ARIA role and name as the fallback for when
 * Workday renames the id (scope Q3). Each step keeps its own map of these.
 */
export interface Selector {
  automationId: string;
  role?: Parameters<Page['getByRole']>[0];
  name?: RegExp;
}

export const byId = (automationId: string): Selector => ({ automationId });

/**
 * The first element with the automation id. Only when the page has none, the first one with the
 * role and name: the fallback must never win over the id because it comes earlier in the page.
 */
export function locate(root: Root, { automationId, role, name }: Selector): Locator {
  const id = `[data-automation-id="${automationId}"]`;
  const found = root.locator(id);
  if (!role) return found.first();
  const fallback = root.locator(`html:not(:has(${id}))`).getByRole(role, name ? { name } : {});
  return found.or(fallback).first();
}

/** The first element with the automation id inside a field's container. */
export const within = (container: Locator, { automationId }: Selector): Locator =>
  container.locator(`[data-automation-id="${automationId}"]`).first();

/** Every element with the automation id (the error messages of a page). */
export const locateAll = (root: Root, { automationId }: Selector): Locator =>
  root.locator(`[data-automation-id="${automationId}"]`);

/** Shared by every step: the footer button, the shared popups and the error markers. */
export const common = {
  next: { automationId: 'bottom-navigation-next-button', role: 'button', name: /^\s*(save and continue|next)\s*$/i },
  popupSearch: byId('searchBox'),
  popupOptions: byId('promptOptions'),
  dropdownList: byId('dropdownList'),
  errorMessage: byId('errorMessage'),
  selectedItem: byId('selectedItem'),
} as const satisfies Record<string, Selector>;

/** Every field sits in a `formField-<id>` container next to its label and error. */
export const containerPrefix = 'formField-';
export const fieldContainer = (id: string): Selector => byId(containerPrefix + id);
