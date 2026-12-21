import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { chromium } from 'playwright';
import { launchBrowser } from '../../src/browser/launcher.ts';

vi.mock('playwright', () => ({ chromium: { launchPersistentContext: vi.fn() } }));

let home: string;
const context = {
  close: vi.fn<() => Promise<void>>(),
  tracing: { start: vi.fn<() => Promise<void>>(), stop: vi.fn<() => Promise<void>>() },
};

beforeEach(async () => {
  vi.resetAllMocks();
  home = await mkdtemp(path.join(tmpdir(), 'job-applier-launcher-'));
  vi.stubEnv('JOB_APPLIER_HOME', home);
  context.close.mockResolvedValue(undefined);
  vi.mocked(chromium.launchPersistentContext).mockResolvedValue(
    context as unknown as Awaited<ReturnType<typeof chromium.launchPersistentContext>>,
  );
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

it('sends everything but loopback to a dead proxy, with no service workers, when asked to stay on loopback (R32)', async () => {
  const browser = await launchBrowser({ loopbackOnly: true, temporaryProfile: true });
  expect(chromium.launchPersistentContext).toHaveBeenLastCalledWith(expect.stringContaining('job-applier-browser-'), expect.objectContaining({
    proxy: { server: 'http://127.0.0.1:1', bypass: '127.0.0.1' },
    serviceWorkers: 'block',
  }));
  await browser.close();
});

it('defaults to headed, resolves the home and forwards the Chrome channel', async () => {
  const browser = await launchBrowser();
  expect(chromium.launchPersistentContext).toHaveBeenLastCalledWith(path.join(home, 'browser'), {
    headless: false, channel: undefined, recordHar: undefined,
  });
  await browser.close();
  await (await launchBrowser({ channel: 'chrome' })).close();
  expect(chromium.launchPersistentContext).toHaveBeenLastCalledWith(
    path.join(home, 'browser'), expect.objectContaining({ channel: 'chrome' }),
  );
});

it('can leave process signals to the caller', async () => {
  await (await launchBrowser({ handleSignals: false })).close();
  expect(chromium.launchPersistentContext).toHaveBeenLastCalledWith(path.join(home, 'browser'), expect.objectContaining({
    handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false,
  }));
});

it.each([false, true])('closes after trace startup failure (close also fails: %s)', async (closeFails) => {
  context.tracing.start.mockRejectedValue(new Error('trace start failed'));
  if (closeFails) context.close.mockRejectedValue(new Error('close failed'));
  await expect(launchBrowser({ trace: true })).rejects.toThrow('trace start failed');
  expect(context.close).toHaveBeenCalledOnce();
});

it.each([false, true])('preserves a trace stop failure (close also fails: %s)', async (closeFails) => {
  context.tracing.stop.mockRejectedValue(new Error('trace stop failed'));
  if (closeFails) context.close.mockRejectedValue(new Error('close failed'));
  const browser = await launchBrowser({ trace: true });
  await expect(browser.close()).rejects.toThrow('trace stop failed');
  expect(context.close).toHaveBeenCalledOnce();
});

const preferences = async (dir: string) => JSON.parse(await readFile(path.join(dir, 'Default', 'Preferences'), 'utf8')) as Record<string, unknown>;
const autofillOff = {
  autofill: { profile_enabled: false, credit_card_enabled: false },
  credentials_enable_service: false,
  profile: { password_manager_enabled: false },
};

it('switches off browser autofill and the password manager in the saved profile before launch (SRI-124)', async () => {
  const browser = await launchBrowser();
  expect(await preferences(path.join(home, 'browser'))).toEqual(autofillOff);
  await browser.close();
});

it('seeds a temporary profile of its own and removes it on close (SRI-124)', async () => {
  const browser = await launchBrowser({ temporaryProfile: true });
  const dir = vi.mocked(chromium.launchPersistentContext).mock.lastCall![0];
  expect(await preferences(dir)).toEqual(autofillOff);
  await browser.close();
  await expect(stat(dir)).rejects.toThrow();
});

it('removes the temporary profile when the launch fails', async () => {
  vi.mocked(chromium.launchPersistentContext).mockRejectedValue(new Error('no browser'));
  await expect(launchBrowser({ temporaryProfile: true })).rejects.toThrow('no browser');
  const dir = vi.mocked(chromium.launchPersistentContext).mock.lastCall![0];
  await expect(stat(dir)).rejects.toThrow();
});

it('removes the temporary profile when tracing cannot start', async () => {
  context.tracing.start.mockRejectedValue(new Error('trace start failed'));
  await expect(launchBrowser({ trace: true, temporaryProfile: true })).rejects.toThrow('trace start failed');
  const dir = vi.mocked(chromium.launchPersistentContext).mock.lastCall![0];
  await expect(stat(dir)).rejects.toThrow();
});
