/** Per-test-file access to the shared Chromium and fixture pages. */
import { chromium } from 'playwright';
import type { Browser, BrowserContext, Page, Response } from 'playwright';
import { afterAll, afterEach, inject } from 'vitest';
import type { FixtureServer } from './fixture-server.ts';

export type FreshPage = { page: Page; context: BrowserContext };
export type OpenedFixture = FreshPage & { response: Response };

/**
 * Call once at the top of a test file. Every page lives in a fresh, isolated context that is
 * closed after each test.
 * - `newPage()` returns a blank page, for tests that must attach listeners or `route()` first.
 * - `openFixture(pathname)` opens a fixture page. Pass a per-file `server` to use its route hooks;
 *   otherwise the run-wide fixture server is used.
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

  async function newPage(): Promise<FreshPage> {
    browser ??= chromium.connect(inject('browserWsEndpoint'));
    const context = await (await browser).newContext();
    contexts.push(context);
    return { page: await context.newPage(), context };
  }

  async function openFixture(
    pathname: string,
    options: { server?: FixtureServer } = {},
  ): Promise<OpenedFixture> {
    const { page, context } = await newPage();
    const origin = options.server?.origin ?? inject('fixtureOrigin');
    const response = await page.goto(new URL(pathname, origin).href);
    if (!response) throw new Error(`no response for ${pathname}`);
    return { page, context, response };
  }

  return { newPage, openFixture };
}
