/**
 * What the portal's job runner starts in the UI tests instead of `bin/apply.ts`: the real CLI (`main`, the real
 * `resume` and `apply` commands, the real Greenhouse driver and detection, a real Chromium) with only the steps that
 * would reach the internet replaced: the URL resolves to the fixture page in `JA_TEST_APPLY_URL`, and job hints are
 * empty. The host lock is skipped, as in the other engine tests. It never reaches a real ATS.
 */
import { PassThrough } from 'node:stream';
import { launchBrowser } from '../../src/browser/launcher.ts';
import { commandRegistry } from '../../src/cli/commands/index.ts';
import { createResumeCommand } from '../../src/cli/commands/resume.ts';
import { createRunCommand } from '../../src/cli/commands/run.ts';
import { main } from '../../src/cli/main.ts';
import { detect } from '../../src/detect/index.ts';
import { loadDriver } from '../../src/drivers/registry.ts';
import type { EngineDeps } from '../../src/engine/run.ts';
import type { AtsTarget } from '../../src/types.ts';

const applyUrl = process.env['JA_TEST_APPLY_URL'];
if (!applyUrl) throw new Error('JA_TEST_APPLY_URL is not set');

const fixtureTarget = (url: string): AtsTarget => ({ ats: 'greenhouse', boardToken: 'acme', jobId: process.env['JA_TEST_JOB_ID'] ?? '1', applyUrl: url });

const engine: Partial<EngineDeps> = {
  resolve: async () => fixtureTarget(applyUrl),
  getJobHints: async () => ({ open: 'unknown', expectedQuestions: [] }),
  detect,
  loadDriver: (ats) => loadDriver(ats),
  acquireLock: async () => async () => undefined,
  launch: launchBrowser,
};

const input = new PassThrough();
input.end();
const registry = { ...commandRegistry, apply: createRunCommand('review', engine), resume: createResumeCommand(engine) };
const code = await main(process.argv.slice(2), process.stdout, process.stderr, { registry, io: { input, isTTY: false } });
process.exitCode = code;
