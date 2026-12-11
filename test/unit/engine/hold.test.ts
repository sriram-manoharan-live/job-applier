import { EventEmitter } from 'node:events';
import type { BrowserContext } from 'playwright';
import { afterEach, expect, it, vi } from 'vitest';
import { waitForClose } from '../../../src/engine/hold.ts';

afterEach(() => { vi.restoreAllMocks(); });

function fakeContext(pageCount: number) {
  const pages = Array.from({ length: pageCount }, () => new EventEmitter());
  const context = Object.assign(new EventEmitter(), { pages: () => pages });
  return { context, pages, wait: () => waitForClose(context as unknown as BrowserContext) };
}

async function settled(promise: Promise<void>): Promise<boolean> {
  let done = false;
  void promise.then(() => { done = true; });
  await new Promise((resolve) => setImmediate(resolve));
  return done;
}

it('resolves when the browser closes', async () => {
  const { context, wait } = fakeContext(1);
  const waiting = wait();
  expect(await settled(waiting)).toBe(false);
  context.emit('close');
  expect(await settled(waiting)).toBe(true);
});

it('resolves only when the last window closes, including windows opened later', async () => {
  const { context, pages, wait } = fakeContext(1);
  const waiting = wait();
  const popup = new EventEmitter();
  pages.push(popup);
  context.emit('page', popup);
  pages.splice(0, 1)[0]!.emit('close');
  expect(await settled(waiting)).toBe(false);
  pages.splice(0, 1);
  popup.emit('close');
  expect(await settled(waiting)).toBe(true);
});

it('resolves at once when no window is left', async () => {
  expect(await settled(fakeContext(0).wait())).toBe(true);
});

it('resolves on an interrupt and removes its signal handlers', async () => {
  // Capture the handlers instead of signalling the test runner.
  const on = vi.spyOn(process, 'on').mockReturnValue(process);
  const remove = vi.spyOn(process, 'removeListener');
  const waiting = fakeContext(1).wait();
  expect(on.mock.calls.map(([signal]) => signal)).toEqual(['SIGINT', 'SIGTERM', 'SIGHUP']);
  (on.mock.calls[0]![1] as () => void)();
  expect(await settled(waiting)).toBe(true);
  expect(remove).toHaveBeenCalledTimes(3);
});
