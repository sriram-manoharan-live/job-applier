import type { Page, Response } from 'playwright';
import type { BlockedReason } from '../types.ts';

/**
 * A reCAPTCHA stops the run only when a person could see and use it. Sites such as Ashby load the
 * invisible kind on an ordinary form: a badge, an `size=invisible` anchor frame and an idle challenge
 * frame parked off-screen. None of those is a challenge; a visible checkbox or popup still is.
 */
async function hasVisibleRecaptcha(page: Page): Promise<boolean> {
  return await page.locator('iframe[title*="recaptcha" i], iframe[src*="/recaptcha/"], .g-recaptcha')
    .evaluateAll((nodes) => {
      // The project has no DOM typings: only what this check touches is declared.
      interface Box { left: number; top: number; right: number; bottom: number; width: number; height: number }
      interface Node_ {
        closest(selector: string): unknown;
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
        if (/[?&]size=invisible\b/.test(node.getAttribute('src') ?? '')) return false;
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

export async function detectChallenge(
  page: Page,
  response: Response | null = null,
): Promise<BlockedReason | undefined> {
  if (response && response.request().isNavigationRequest() && response.frame() === page.mainFrame()) {
    if (response.status() === 429 || response.headers()['cf-mitigated'] === 'challenge') {
      return 'challenge';
    }
  }
  if (await page.locator('#challenge-form, #challenge-running').count()) {
    return 'challenge';
  }
  if (await hasVisibleRecaptcha(page)) return 'captcha';
  if (await page.locator('[data-interstitial]').count() || await page.getByRole('heading', {
    name: /^(?:verify (?:that )?you are human|checking your browser|just a moment\.{0,3}|access denied)[.!]?$/i,
  }).count()) {
    return 'challenge';
  }
  const loginMarkers = '[data-login-wall]:visible, [role="dialog"]:visible ' +
    'form:not(:has([autocomplete="new-password"])) input[type="password"][autocomplete="current-password"]:visible';
  if (await page.locator(loginMarkers).count() ||
      await page.locator('form:visible:has(input[type="password"]:visible)').getByRole('button', {
        name: /^(?:log[\s-]*in|sign[\s-]*in)$/i,
      }).count()) {
    return 'login-required';
  }
  return undefined;
}
