import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { signals } from '../../engine/hold.ts';
import { ensureHome, resolveHomeRoot, type HomePaths } from '../../home/layout.ts';
import { consoleSink, createLogger, stringLeaves } from '../../log/index.ts';
import { startPortal } from '../../portal/index.ts';
import { missingSections } from '../../profile/index.ts';
import type { CommandHandler } from './types.ts';

type Exec = (file: string, args: string[]) => Promise<unknown>;

export interface PortalCommandDeps {
  home?: () => Promise<HomePaths>;
  start?: typeof startPortal;
  open?: (url: string) => Promise<unknown>;
  /** Settles when the portal should stop. */
  stopped?: () => Promise<void>;
}

/** Opens the address in the default browser. The URL is one argument: no shell ever sees it. */
export function openUrl(url: string, platform: NodeJS.Platform = process.platform, exec: Exec = promisify(execFile)) {
  if (platform === 'darwin') return exec('open', [url]);
  if (platform === 'linux') return exec('xdg-open', [url]);
  return Promise.reject(new Error(`cannot open a browser on ${platform}`));
}

/** Settles on the first interrupt. */
export function untilSignal(): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      for (const signal of signals) process.removeListener(signal, done);
      resolve();
    };
    for (const signal of signals) process.on(signal, done);
  });
}

/** `apply portal [--no-open]`: the local portal, until interrupted. */
export function createPortalCommand(deps: PortalCommandDeps = {}): CommandHandler {
  const {
    home = () => ensureHome(resolveHomeRoot()), start = startPortal, open = openUrl, stopped = untilSignal,
  } = deps;
  return async (context) => {
    const out = context.io.output;
    const portal = await start({
      home: await home(),
      profileSource: context.profileSource,
      mode: context.mode,
      headless: context.options['headless'] === true,
      logger: createLogger({ sink: consoleSink(out), sensitiveValues: stringLeaves(context.profile) }),
    });
    out.write(`Portal running at ${portal.url}\nThe link works once. Press Ctrl-C to stop.\n`);
    // First run: say where to start, instead of failing before the portal is up.
    const state = context.profileState;
    if (state?.kind === 'no-role') out.write('No role profile yet: create your first role on the Profile page.\n');
    if (state?.kind === 'incomplete') {
      out.write(`Your profile is not finished (missing: ${missingSections(state.missing).join(', ')}): the Profile page shows what to fill in. Apply waits until then.\n`);
    }
    if (context.options['no-open'] !== true) {
      await open(portal.url).catch(() => out.write('Could not open a browser: open the address above.\n'));
    }
    return { kind: 'review', step: 'portal', hold: stopped().then(() => portal.close()) };
  };
}

export const portalCommand = createPortalCommand();
