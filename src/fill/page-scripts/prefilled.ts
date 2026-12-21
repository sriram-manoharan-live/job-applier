import type { ElementHandle, Frame } from 'playwright';

/** A filled control's value in one round trip, or null once it has left the page. Never logged. */
export async function connectedValue(handle: ElementHandle): Promise<string | null> {
  return handle.evaluate((element) => {
    const control = element as unknown as { isConnected: boolean; value?: unknown };
    return control.isConnected && typeof control.value === 'string' ? control.value : null;
  });
}

interface Control {
  tagName: string;
  type?: string;
  value: string;
  disabled?: boolean;
  readOnly?: boolean;
  id: string;
  name?: string;
  placeholder?: string;
  labels?: ArrayLike<{ textContent: string | null }> | null;
  getAttribute(name: string): string | null;
  getClientRects(): ArrayLike<unknown>;
}

/**
 * The labels of the text controls in `frame` that hold a value the tool did not put there (`filled`:
 * the controls it filled). Never a value: only the label, else the accessible name, placeholder, name or id.
 */
export async function prefilledLabels(frame: Frame, filled: ElementHandle[]): Promise<string[]> {
  return frame.evaluate((ours) => {
    const { document } = globalThis as unknown as { document: { querySelectorAll(selector: string): ArrayLike<Control> } };
    const textTypes = new Set(['', 'text', 'email', 'tel', 'url', 'search', 'number']);
    const labels: string[] = [];
    for (const control of Array.from(document.querySelectorAll('input, textarea'))) {
      if (ours.includes(control as never)) continue;
      if (control.tagName === 'INPUT' && !textTypes.has((control.getAttribute('type') ?? '').toLowerCase())) continue;
      if (!control.value.trim() || control.disabled || control.readOnly || control.getClientRects().length === 0) continue;
      const label = control.labels?.[0]?.textContent ?? control.getAttribute('aria-label') ?? control.placeholder
        ?? control.name ?? control.id;
      const text = (label || control.name || control.id || control.tagName.toLowerCase()).replace(/\s+/g, ' ').trim();
      labels.push(text);
    }
    return labels;
  }, filled);
}
