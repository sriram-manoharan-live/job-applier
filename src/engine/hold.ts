import type { BrowserContext, Page } from 'playwright';

export const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/** Resolves when the candidate closes the browser or its last window, or interrupts the process. */
export function waitForClose(context: BrowserContext): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      for (const signal of signals) process.removeListener(signal, done);
      resolve();
    };
    // Closing the last window does not close the browser everywhere (macOS keeps it running).
    const checkPages = () => { if (!context.pages().length) done(); };
    const watch = (page: Page) => { page.on('close', checkPages); };
    for (const signal of signals) process.on(signal, done);
    context.on('close', done);
    context.on('page', watch);
    context.pages().forEach(watch);
    checkPages();
  });
}
