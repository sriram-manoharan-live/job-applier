import type { Page, Response } from 'playwright';
import type { BlockedReason } from '../types.ts';

export async function detectChallenge(
  page: Page,
  response: Response | null = null,
): Promise<BlockedReason | undefined> {
  if (response && response.request().isNavigationRequest() && response.frame() === page.mainFrame()) {
    if (response.status() === 429 || response.headers()['cf-mitigated'] === 'challenge') {
      return 'challenge';
    }
  }
  if (await page.locator('#challenge-form, #challenge-running, [data-interstitial]').count()) {
    return 'challenge';
  }
  if (await page.getByRole('heading', {
    name: /^(?:verify (?:that )?you are human|checking your browser|just a moment\.{0,3}|access denied)[.!]?$/i,
  }).count()) {
    return 'challenge';
  }
  if (await page.locator('iframe[title*="recaptcha" i], iframe[src*="/recaptcha/"], .g-recaptcha').count()) {
    return 'captcha';
  }
  if (await page.locator(
    '[data-login-wall], form:has(input[type="password"]):has(button:not([type]), [type="submit"])',
  ).count()) {
    return 'login-required';
  }
  return undefined;
}
