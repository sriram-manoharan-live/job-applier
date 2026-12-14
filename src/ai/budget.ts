import { constants } from 'node:fs';
import path from 'node:path';
import { costOf, type Price } from '../draft/cost.ts';
import type { HomePaths } from '../home/layout.ts';
import type { LlmUsage } from '../llm/provider.ts';
import { openPrivateFile } from '../state/files.ts';

export const usageLogPath = (home: HomePaths): string => path.join(home.root, 'llm-usage.jsonl');

export type UsageKind = 'setup' | 'live';

export interface BudgetOptions {
  home: HomePaths;
  kind: UsageKind;
  model: string;
  price: Price;
  /** In US dollars; reached, no further call is made. */
  capUsd: number;
  /** Only the API bills per token: a Claude Code plan has no spend to cap. */
  billed: boolean;
  now: () => Date;
}

/** A spending limit for one setup or one application (R56), and its running total. */
export interface Budget {
  readonly usage: LlmUsage;
  readonly usd: number;
  readonly capUsd: number;
  /** Whether another call may be made. */
  readonly open: boolean;
  /** Adds one call's usage and logs it locally. */
  add(usage: LlmUsage): Promise<void>;
}

/**
 * Every call's usage is added and logged to `llm-usage.jsonl` (0600): the kind of work, the model, token counts and
 * the cost. Never an application ID, a question, an answer or a name.
 */
export function createBudget({ home, kind, model, price, capUsd, billed, now }: BudgetOptions): Budget {
  const usage: LlmUsage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  let usd = 0;
  return {
    usage,
    capUsd,
    get usd() { return usd; },
    get open() { return !billed || usd < capUsd; },
    async add(call: LlmUsage) {
      for (const part of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) usage[part] += call[part];
      const cost = billed ? costOf(call, price) : 0;
      usd += cost;
      const file = await openPrivateFile(usageLogPath(home), constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT);
      try {
        await file.appendFile(`${JSON.stringify({ at: now().toISOString(), kind, model, ...call, usd: Number(cost.toFixed(6)) })}\n`);
      } finally {
        await file.close();
      }
    },
  };
}
