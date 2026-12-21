import type { Page, Response } from 'playwright';
import type { BlockedReason } from '../types.ts';
import { hasVisibleRecaptcha } from './page-scripts/recaptcha.ts';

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
    name: /^(?:verify (?:that )?you are human|checking your browser|performing security verification|just a moment\.{0,3}|access denied)[.!]?$/i,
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
