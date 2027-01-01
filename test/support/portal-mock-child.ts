/**
 * What the portal's job runner starts in the SRI-126 concurrency test instead of `bin/apply.ts`: the real CLI (`main`,
 * the real `apply` command, Greenhouse driver and a real headless Chromium) against the loopback mock ATS in
 * `JA_MOCK_ORIGIN`. The portal is given `https://job<id>.mock.test/…`: each run's posting is the mock's job `<id>`, and
 * its run lock is the real one, taken on that host, so the test sees each lock taken and released. Without
 * `--headless` the run holds its (headless) window open at review until it is cancelled. It never reaches a real ATS.
 */
import { PassThrough } from 'node:stream';
import { launchBrowser } from '../../src/browser/launcher.ts';
import { commandRegistry } from '../../src/cli/commands/index.ts';
import { createResumeCommand } from '../../src/cli/commands/resume.ts';
import { createRunCommand } from '../../src/cli/commands/run.ts';
import { main } from '../../src/cli/main.ts';
import { markers } from '../../src/detect/index.ts';
import { loadDriver } from '../../src/drivers/registry.ts';
import type { EngineDeps } from '../../src/engine/run.ts';
import { acquireApplicationLock } from '../../src/state/index.ts';
import type { AtsTarget } from '../../src/types.ts';

const origin = process.env['JA_MOCK_ORIGIN'];
if (!origin) throw new Error('JA_MOCK_ORIGIN is not set');

/** The posting a `https://job<id>.mock.test/` address stands for. */
const posting = (address: string): { host: string; target: AtsTarget } => {
  const host = new URL(address).hostname;
  const jobId = /^job(\d+)\.mock\.test$/.exec(host)![1]!;
  return { host, target: { ats: 'greenhouse', boardToken: 'mockco', jobId, applyUrl: `${origin}/job/${jobId}/greenhouse/hosted.html` } };
};
const given = process.argv.find((arg) => arg.startsWith('https://job'));
// `resume <appId>` runs from the stored state, whose address is the mock's; its lock host is passed in the environment.
const lockHost = given ? posting(given).host : process.env['JA_MOCK_LOCK_HOST']!;

const engine: Partial<EngineDeps> = {
  resolve: async (address) => posting(String(address)).target,
  getJobHints: async () => ({ open: 'unknown', expectedQuestions: [] }),
  // The fixture renders its form after load: detection waits for Greenhouse's own marker.
  detect: async (page) => {
    await page.locator(markers.greenhouse.selectors.join(', ')).first().waitFor({ timeout: 30_000 });
    return { kind: 'detected', ats: 'greenhouse', via: 'page', frame: page.mainFrame() };
  },
  loadDriver: (ats) => loadDriver(ats),
  acquireLock: (_hostname, mode) => acquireApplicationLock(lockHost, mode),
  launch: (options) => launchBrowser({ ...options, headless: true }),
};

const input = new PassThrough();
input.end();
const registry = { ...commandRegistry, apply: createRunCommand('review', engine), resume: createResumeCommand(engine) };
const code = await main(process.argv.slice(2), process.stdout, process.stderr, { registry, io: { input, isTTY: false } });
process.exitCode = code;
