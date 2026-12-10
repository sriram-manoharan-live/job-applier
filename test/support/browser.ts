/** Per-test-file access to the shared Chromium and fixture pages. */
import { chromium } from 'playwright';
import type { Browser, BrowserContext, Page, Response } from 'playwright';
import { afterAll, afterEach, inject } from 'vitest';
import type { FixtureServer } from './fixture-server.ts';

export type OpenedFixture = { page: Page; context: BrowserContext; response: Response };

/**
 * Call once at the top of a test file. Returns `openFixture`, which opens `pathname` in a fresh,
 * isolated context (closed after each test). Pass a per-file `server` to use its route hooks;
 * otherwise the run-wide fixture server is used.
 */
export function useFixtureBrowser() {
  let browser: Promise<Browser> | undefined;
  const contexts: BrowserContext[] = [];

  afterEach(async () => {
    await Promise.all(contexts.splice(0).map((context) => context.close()));
  });
  afterAll(async () => {
    await (await browser)?.close();
  });

  return async function openFixture(
    pathname: string,
    options: { server?: FixtureServer } = {},
  ): Promise<OpenedFixture> {
    browser ??= chromium.connect(inject('browserWsEndpoint'));
    const context = await (await browser).newContext();
    contexts.push(context);
    const page = await context.newPage();
    const origin = options.server?.origin ?? inject('fixtureOrigin');
    const response = await page.goto(new URL(pathname, origin).href);
    if (!response) throw new Error(`no response for ${pathname}`);
    return { page, context, response };
  };
}
