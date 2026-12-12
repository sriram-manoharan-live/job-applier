import { describe, expect, it } from 'vitest';
import type { Locator } from 'playwright';
import { fingerprintOf } from '../../../src/drivers/ashby/form.ts';
import { selectors } from '../../../src/drivers/ashby/selectors.ts';

// The page script runs in Node here, on a stand-in element: v8 cannot measure it in the browser.
describe('an Ashby question\'s fingerprint', () => {
  it('holds values, checked states, pressed buttons and the shown place', async () => {
    const control = (fields: object) => ({ textContent: null, getAttribute: () => null, ...fields });
    const found: Record<string, object[]> = {
      'input:not([type="file"]), textarea, select': [control({ type: 'text', value: 'a' }), control({ type: 'checkbox', checked: true })],
      '[aria-pressed]': [control({ getAttribute: (name: string) => name === 'aria-pressed' ? 'true' : null })],
      [selectors.locationValue]: [control({ textContent: 'Springfield' })],
    };
    const element = { querySelectorAll: (selector: string) => found[selector] ?? [] };
    const node = {
      evaluate: async (fn: (item: unknown, argument: unknown) => unknown, argument: unknown) => fn(element, argument),
    } as unknown as Locator;
    expect(await fingerprintOf(node)).toBe('[["a",true],["true"],["Springfield"]]');
  });
});
