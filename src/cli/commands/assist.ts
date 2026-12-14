import { acceptsPrompt, assistChoice, assistedModeFor } from '../../assist/mode.ts';
import { BOARDS } from '../../boards/index.ts';
import { ensureHome, resolveHomeRoot, type HomePaths } from '../../home/layout.ts';
import { Tracker } from '../../tracker/index.ts';
import { createLineAsker } from '../prompt.ts';
import { openUrl } from './portal.ts';
import type { CommandContext, CommandOutcome } from './types.ts';

export interface AssistDeps {
  home?: () => Promise<HomePaths>;
  /** Opens the job page in the candidate's own default browser (never an automated one). */
  open?: (url: string) => Promise<unknown>;
  now?: () => Date;
}

/**
 * R52: after a run stopped on a job board's own apply flow, offers assisted mode. Accepted, the posting is tracked
 * (at review, until the candidate says they applied) and its page is opened in the candidate's own browser, where they
 * apply themselves. Nothing here clicks, types or reads anything on the board.
 */
export async function offerAssistedMode(context: CommandContext, outcome: CommandOutcome, deps: AssistDeps = {}): Promise<CommandOutcome> {
  const offer = assistedModeFor(outcome);
  // Only `apply <url>`: `resolve`, `fill` and the rest report the stop as it is.
  if (!offer || context.command !== 'apply') return outcome;
  const label = BOARDS[offer.board].label;
  const choice = assistChoice({
    assisted: context.options['assisted'] === true, json: context.options['json'] === true, isTTY: context.io.isTTY,
  });
  if (choice === 'no') return outcome;
  if (choice === 'ask') {
    const asker = createLineAsker(context.io);
    const line = await asker.ask(`${label} only takes this application on its own site. Open it in your browser and use the answer panel? [Y/n] `);
    asker.close();
    if (!acceptsPrompt(line)) return outcome;
  }
  const { home = () => ensureHome(resolveHomeRoot()), open = openUrl, now } = deps;
  const tracker = new Tracker(await home(), now ? { now } : {});
  const entry = await tracker.startAssisted(offer, { role: context.role });
  const opened = await open(offer.jobUrl).then(() => true, () => false);
  const id = entry.appId.slice(0, 12);
  return {
    kind: 'review', step: 'assisted', appId: entry.appId, assist: offer, trackedApplication: entry,
    message: [
      opened ? `Opened the ${label} posting in your browser.` : `Could not open a browser: open ${offer.jobUrl} yourself.`,
      `Apply there yourself. The answer panel (apply portal → ${entry.company} → Assisted apply) has your answers with copy buttons.`,
      `When you have sent it: apply mark ${id} applied`,
    ].join('\n'),
  };
}
