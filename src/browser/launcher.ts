import { chmod, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium, type BrowserContext } from 'playwright';
import { ensureHome, resolveHomeRoot } from '../home/layout.ts';
import { assertSecureModes } from '../home/modes.ts';
import { LOOPBACK_ONLY_PROXY } from './mock-ats.ts';
import { disableAutofill } from './prefs.ts';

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

const ignore = () => undefined;

export async function launchBrowser(options: BrowserOptions = {}) {
  const home = await ensureHome(options.home ?? resolveHomeRoot());
  await assertSecureModes(home.root);
  const debug = options.trace || options.har
    ? await mkdtemp(path.join(home.debug, 'browser-'))
    : undefined;
  const harPath = debug && options.har ? path.join(debug, 'network.har') : undefined;
  const tracePath = debug && options.trace ? path.join(debug, 'trace.zip') : undefined;
  // A disposable profile is ours, not Playwright's, so it can be seeded like the saved one; removed on close.
  const temporary = options.temporaryProfile ? await mkdtemp(path.join(tmpdir(), 'job-applier-browser-')) : undefined;
  // Removing a temporary directory is best effort: it is under the OS temp dir either way.
  const removeTemporary = () => temporary ? rm(temporary, { recursive: true, force: true }).catch(ignore) : Promise.resolve();
  let context: BrowserContext;
  try {
    const userDataDir = temporary ?? home.browser;
    // SRI-124: fields are filled from the profile only, never by the browser's own autofill.
    await disableAutofill(userDataDir);
    context = await chromium.launchPersistentContext(userDataDir, {
      headless: options.headless ?? false,
      channel: options.channel,
      recordHar: harPath ? { path: harPath } : undefined,
      ...(options.loopbackOnly && { proxy: { ...LOOPBACK_ONLY_PROXY }, serviceWorkers: 'block' as const }),
      ...(options.handleSignals === false && { handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false }),
    });
  } catch (error) {
    await removeTemporary();
    throw error;
  }

  try {
    if (tracePath) await context.tracing.start({ screenshots: true, snapshots: true });
  } catch (error) {
    await context.close().catch(ignore);
    await removeTemporary();
    throw error;
  }

  let closing: Promise<void> | undefined;
  return {
    context,
    close: () => closing ??= closeBrowser(context, tracePath, harPath).finally(removeTemporary),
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
