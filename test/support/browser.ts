/** Per-test-file access to the shared Chromium and fixture pages. */
import { chromium } from 'playwright';
import type { Browser, BrowserContext, BrowserContextOptions, Page, Response } from 'playwright';
import { afterAll, afterEach, inject } from 'vitest';
import type { FixtureServer } from './fixture-server.ts';

export type OpenedFixture = { page: Page; response: Response };

/**
 * Call once at the top of a test file. Every page lives in a fresh, isolated context that is
 * closed after each test. Cleanup is per file, so do not use it with `it.concurrent`. Relative URLs resolve against the file's fixture server: pass the
 * `useFixtureServer()` getter to use its route hooks, otherwise the run-wide server is used.
 * - `newPage()` returns a blank page, for tests that must attach listeners or `route()` first.
 * - `openFixture(pathname)` opens a fixture page.
 */
export function useFixtureBrowser(server?: () => FixtureServer) {
  let browser: Promise<Browser> | undefined;
  const contexts: BrowserContext[] = [];

  afterEach(async () => {
    await Promise.all(contexts.splice(0).map((context) => context.close()));
  });
  afterAll(async () => {
    await (await browser?.catch(() => undefined))?.close();
  });

  async function newPage(options?: BrowserContextOptions): Promise<Page> {
    browser ??= chromium.connect(inject('browserWsEndpoint')).catch((error: unknown) => {
      browser = undefined; // let the next page retry a transient connect failure
      throw error;
    });
    const baseURL = server?.().origin ?? inject('fixtureOrigin');
    const context = await (await browser).newContext({ baseURL, ...options });
    contexts.push(context);
    return context.newPage();
  }

  async function openFixture(pathname: string): Promise<OpenedFixture> {
    const page = await newPage();
    const response = await page.goto(pathname);
    if (!response) throw new Error(`no response for ${pathname}`);
    return { page, response };
  }

  return { newPage, openFixture };
}
