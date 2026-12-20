import type { Page } from 'playwright';

/**
 * A reCAPTCHA or hCaptcha (R18, R49: Lever uses hCaptcha) stops the run only when a person could see and use it. Sites such as Ashby load the
 * invisible kind on an ordinary form: a badge, an `size=invisible` anchor frame and an idle challenge
 * frame parked off-screen, or the class on the button it is bound to. None of those is a challenge; a visible
 * checkbox or popup still is.
 */
export async function hasVisibleRecaptcha(page: Page): Promise<boolean> {
  return await page.locator('iframe[title*="recaptcha" i], iframe[src*="/recaptcha/"], .g-recaptcha, ' +
    'iframe[src*="hcaptcha.com"], iframe[title*="hcaptcha" i], .h-captcha')
    .evaluateAll((nodes) => {
      // The project has no DOM typings: only what this check touches is declared.
      interface Box { left: number; top: number; right: number; bottom: number; width: number; height: number }
      interface Node_ {
        closest(selector: string): unknown;
        matches(selector: string): boolean;
        getAttribute(name: string): string | null;
        getBoundingClientRect(): Box;
        parentElement: Node_ | null;
      }
      const dom = globalThis as unknown as {
        getComputedStyle(node: Node_): { display: string; visibility: string; opacity: string };
        scrollX: number; scrollY: number; innerWidth: number; innerHeight: number;
        document: { documentElement: { scrollWidth: number; scrollHeight: number } };
      };
      return (nodes as unknown as Node_[]).some((node) => {
        if (node.closest('.grecaptcha-badge, [data-size="invisible"]')) return false;
        // reCAPTCHA says `size=invisible` in the frame's query; hCaptcha says `frame=checkbox-invisible` in its hash.
        // A button with the class is invisible reCAPTCHA bound to it (ADP's Continue): it shows nothing until pressed.
        if (node.matches('button, [role="button"], input[type="submit"]')) return false;
        if (/[?&#]size=invisible\b|[?&#]frame=checkbox-invisible\b/.test(node.getAttribute('src') ?? '')) return false;
        for (let el: Node_ | null = node; el; el = el.parentElement) {
          const style = dom.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
        }
        const box = node.getBoundingClientRect();
        if (box.width < 1 || box.height < 1) return false;
        const { scrollWidth, scrollHeight } = dom.document.documentElement;
        // Google parks the idle challenge frame at top:-10000px; a frame wholly outside the page is unseen.
        return box.right + dom.scrollX > 0 && box.bottom + dom.scrollY > 0 &&
          box.left + dom.scrollX < Math.max(scrollWidth, dom.innerWidth) &&
          box.top + dom.scrollY < Math.max(scrollHeight, dom.innerHeight);
      });
    });
}
