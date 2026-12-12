import { EventEmitter } from 'node:events';
import type { BrowserContext, Page } from 'playwright';
import { afterEach, expect, it, vi } from 'vitest';
import { waitForClose } from '../../../src/engine/hold.ts';

afterEach(() => { vi.restoreAllMocks(); });

function fakeContext(closed = false) {
  const page = Object.assign(new EventEmitter(), { isClosed: () => closed });
  const context = new EventEmitter();
  const wait = () => waitForClose(context as unknown as BrowserContext, page as unknown as Page);
  return { context, page, wait };
}

async function settled(promise: Promise<void>): Promise<boolean> {
  let done = false;
  void promise.then(() => { done = true; });
  await new Promise((resolve) => setImmediate(resolve));
  return done;
}

it('resolves when the browser closes', async () => {
  const { context, wait } = fakeContext();
  const waiting = wait();
  expect(await settled(waiting)).toBe(false);
  context.emit('close');
  expect(await settled(waiting)).toBe(true);
});

it('resolves when the reviewed page closes, whatever else is open', async () => {
  const { context, page, wait } = fakeContext();
  const waiting = wait();
  context.emit('page', new EventEmitter());
  expect(await settled(waiting)).toBe(false);
  page.emit('close', page);
  expect(await settled(waiting)).toBe(true);
});

it('keeps waiting while a replacement tab is open in capture mode', async () => {
  const { context, page } = fakeContext();
  const tabs = Object.assign(context, { pages: () => [page] });
  const waiting = waitForClose(tabs as unknown as BrowserContext);
  const replacement = new EventEmitter();
  context.emit('page', replacement);
  page.emit('close', page);
  expect(await settled(waiting)).toBe(false);
  replacement.emit('close', replacement);
  expect(await settled(waiting)).toBe(true);
});

it('resolves at once when the page is already closed', async () => {
  expect(await settled(fakeContext(true).wait())).toBe(true);
});

it('resolves on an interrupt and removes its signal handlers', async () => {
  // Capture the handlers instead of signalling the test runner.
  const on = vi.spyOn(process, 'on').mockReturnValue(process);
  const remove = vi.spyOn(process, 'removeListener');
  const waiting = fakeContext().wait();
  expect(on.mock.calls.map(([signal]) => signal)).toEqual(['SIGINT', 'SIGTERM', 'SIGHUP']);
  (on.mock.calls[0]![1] as () => void)();
  expect(await settled(waiting)).toBe(true);
  expect(remove).toHaveBeenCalledTimes(3);
});
