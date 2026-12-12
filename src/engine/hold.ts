import type { BrowserContext, Page } from 'playwright';

export const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;

/** Resolves on browser close, interruption, or closure of the reviewed page (all pages for capture). */
export function waitForClose(context: BrowserContext, page?: Page): Promise<void> {
  return new Promise((resolve) => {
    const watched = new Set<Page>();
    const done = () => {
      for (const signal of signals) process.removeListener(signal, done);
      context.off('close', done);
      context.off('page', watch);
      for (const tab of watched) tab.off('close', onTabClose);
      resolve();
    };
    const onTabClose = (tab: Page) => {
      tab.off('close', onTabClose);
      watched.delete(tab);
      if (watched.size === 0) done();
    };
    const watch = (tab: Page) => {
      watched.add(tab);
      tab.on('close', onTabClose);
    };
    for (const signal of signals) process.on(signal, done);
    context.on('close', done);
    if (!page) context.on('page', watch);
    for (const tab of page ? [page] : context.pages()) {
      if (!tab.isClosed()) watch(tab);
    }
    if (watched.size === 0) done();
  });
}
