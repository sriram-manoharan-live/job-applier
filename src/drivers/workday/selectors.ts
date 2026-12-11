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

/** The first element with the automation id, else the first one with the role and name. */
export function locate(root: Root, { automationId, role, name }: Selector): Locator {
  const found = root.locator(`[data-automation-id="${automationId}"]`);
  return (role ? found.or(root.getByRole(role, name ? { name } : {})) : found).first();
}

/** Every element with the automation id (the error messages of a page). */
export const locateAll = (root: Root, { automationId }: Selector): Locator =>
  root.locator(`[data-automation-id="${automationId}"]`);

/** Shared by every step: the footer button, the shared popups and the error markers. */
export const common = {
  next: { automationId: 'bottom-navigation-next-button', role: 'button', name: /save and continue|next|submit/i },
  popupSearch: byId('searchBox'),
  popupOptions: byId('promptOptions'),
  dropdownList: byId('dropdownList'),
  errorMessage: byId('errorMessage'),
  selectedItem: byId('selectedItem'),
} as const satisfies Record<string, Selector>;

/** Every field sits in a `formField-<id>` container next to its label and error. */
export const fieldContainer = (id: string): Selector => byId(`formField-${id}`);
export const containerPrefix = 'formField-';
