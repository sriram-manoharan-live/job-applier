/**
 * Assisted mode (R52): when a posting can only be applied to inside a job board, the tool does not touch the board.
 * It opens the job page in the candidate's own browser, shows the answer panel in the portal, and tracks the
 * application once the candidate says they applied. This module only decides; it imports no browser automation.
 */
import { boardOf, type AssistOffer } from '../boards/index.ts';
import type { BlockedReason } from '../types.ts';

/** The stops that assisted mode can help with: the board's own apply flow, its sign-in wall, a bot check, or a page with no employer link (LinkedIn Easy Apply). */
const ASSISTABLE: ReadonlySet<BlockedReason> = new Set(['in-board-apply', 'login-required', 'challenge', 'needs-employer-link']);

export interface BlockedOutcome {
  kind: string;
  blocked?: { reason: BlockedReason };
  assist?: AssistOffer;
}

/** The board posting a stopped run could be applied to in assisted mode, if any. */
export function assistedModeFor(outcome: BlockedOutcome): AssistOffer | undefined {
  const { assist, blocked } = outcome;
  if (outcome.kind !== 'blocked' || !assist || !blocked || !ASSISTABLE.has(blocked.reason)) return undefined;
  // Only ever a page on the board itself, over the web.
  return boardOf(assist.jobUrl) === assist.board && assist.jobUrl.startsWith('https://') ? assist : undefined;
}

export type AssistChoice = 'yes' | 'no' | 'ask';

/**
 * Whether to start assisted mode: `--assisted` says yes, a terminal is asked, and anything else (a script, `--json`)
 * gets the stop with the offer in the result, so it can ask the candidate itself.
 */
export function assistChoice(options: { assisted?: boolean; json?: boolean; isTTY: boolean }): AssistChoice {
  if (options.assisted) return 'yes';
  return options.isTTY && !options.json ? 'ask' : 'no';
}

/** A terminal answer to "Open it in your browser? [Y/n]": Enter or yes; anything else (and closed input) is no. */
export const acceptsPrompt = (line: string | undefined): boolean =>
  line !== undefined && /^\s*(?:y(?:es)?)?\s*$/i.test(line);
