import { chmod, mkdtemp } from 'node:fs/promises';
import path from 'node:path';
import { chromium, type BrowserContext } from 'playwright';
import { ensureHome, resolveHomeRoot } from '../home/layout.ts';
import { assertSecureModes } from '../home/modes.ts';
import { LOOPBACK_ONLY_PROXY } from './mock-ats.ts';

export interface BrowserOptions {
  home?: string;
  headless?: boolean;
  channel?: 'chrome';
  trace?: boolean;
  har?: boolean;
  /** Use a disposable browser profile instead of the application's saved session. */
  temporaryProfile?: boolean;
  /** False leaves SIGINT, SIGTERM and SIGHUP to the caller instead of Playwright exiting the process. */
  handleSignals?: boolean;
  /** R32: reach loopback only; everything else goes to a proxy that does not exist. */
  loopbackOnly?: boolean;
}

export async function launchBrowser(options: BrowserOptions = {}) {
  const home = await ensureHome(options.home ?? resolveHomeRoot());
  await assertSecureModes(home.root);
  const debug = options.trace || options.har
    ? await mkdtemp(path.join(home.debug, 'browser-'))
    : undefined;
  const harPath = debug && options.har ? path.join(debug, 'network.har') : undefined;
  const tracePath = debug && options.trace ? path.join(debug, 'trace.zip') : undefined;
  const context = await chromium.launchPersistentContext(options.temporaryProfile ? '' : home.browser, {
    headless: options.headless ?? false,
    channel: options.channel,
    recordHar: harPath ? { path: harPath } : undefined,
    ...(options.loopbackOnly && { proxy: { ...LOOPBACK_ONLY_PROXY }, serviceWorkers: 'block' as const }),
    ...(options.handleSignals === false && { handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false }),
  });

  try {
    if (tracePath) await context.tracing.start({ screenshots: true, snapshots: true });
  } catch (error) {
    await context.close().catch(() => undefined);
    throw error;
  }

  let closing: Promise<void> | undefined;
  return {
    context,
    close: () => closing ??= closeBrowser(context, tracePath, harPath),
  };
}

async function closeBrowser(context: BrowserContext, tracePath?: string, harPath?: string) {
  try {
    if (tracePath) {
      await context.tracing.stop({ path: tracePath });
      await chmod(tracePath, 0o600);
    }
  } catch (error) {
    await Promise.allSettled([closeContext(context, harPath)]);
    throw error;
  }
  await closeContext(context, harPath);
}

async function closeContext(context: BrowserContext, harPath?: string) {
  await context.close();
  if (harPath) await chmod(harPath, 0o600);
}
