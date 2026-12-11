/** Per-test-file fixture server with its own route hooks. */
import { afterAll, afterEach, beforeAll } from 'vitest';
import { startFixtureServer } from './fixture-server.ts';
import type { FixtureServer } from './fixture-server.ts';

/**
 * Call once at the top of a test file (or `describe`). Starts a private fixture server before the
 * tests, resets it after each test and closes it at the end. Read the returned getter inside tests.
 * `reset()` drops every hook, including ones registered in `beforeAll`, so register hooks per test.
 */
export function useFixtureServer(): () => FixtureServer {
  let server: FixtureServer | undefined;
  beforeAll(async () => {
    server = await startFixtureServer();
  });
  afterEach(() => server?.reset());
  afterAll(() => server?.close());
  return () => {
    if (!server) throw new Error('useFixtureServer: the server is only available inside tests');
    return server;
  };
}
