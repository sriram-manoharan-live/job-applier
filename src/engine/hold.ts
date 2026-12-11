import type { BrowserContext, Page } from 'playwright';

export const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/** Resolves when the candidate closes the reviewed page or the browser, or interrupts the process. */
export function waitForClose(context: BrowserContext, page: Page): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      for (const signal of signals) process.removeListener(signal, done);
      resolve();
    };
    // Other tabs do not count: without the reviewed page there is no review session left.
    for (const signal of signals) process.on(signal, done);
    context.on('close', done);
    page.on('close', done);
    if (page.isClosed()) done();
  });
}
