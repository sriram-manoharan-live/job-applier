/**
 * Integration-project global setup: one fixture server and one Chromium for the whole run.
 * Test files connect over the websocket (see browser.ts), so Chromium is launched once even though
 * Vitest isolates modules per file. Headless unless HEADED=1 outside CI.
 */
import { chromium } from 'playwright';
import type { TestProject } from 'vitest/node';
import { startFixtureServer } from './fixture-server.ts';

declare module 'vitest' {
  interface ProvidedContext {
    browserWsEndpoint: string;
    fixtureOrigin: string;
    fixtureAltOrigin: string;
  }
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const server = await startFixtureServer();
  const headless = !(process.env.HEADED === '1' && !process.env.CI);
  const browser = await chromium.launchServer({ headless }).catch(async (error: unknown) => {
    await server.close();
    throw new Error('Chromium failed to launch; run `npx playwright install chromium`', { cause: error });
  });
  project.provide('browserWsEndpoint', browser.wsEndpoint());
  project.provide('fixtureOrigin', server.origin);
  project.provide('fixtureAltOrigin', server.altOrigin);
  return async () => {
    await browser.close();
    await server.close();
  };
}
