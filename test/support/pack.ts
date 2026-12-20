/** Shared helpers for the payroll-suite driver tests (R49): a dry-run context, a drive loop and field statuses. */
import type { Page } from 'playwright';
import { vi } from 'vitest';
import { createActionGuard } from '../../src/browser/guard.ts';
import { ProfileSchema } from '../../src/profile/index.ts';
import type { AccountServices, AtsDriver, AtsTarget, FieldStatus, RunContext, RunMode, StepResult } from '../../src/types.ts';
import { syntheticProfile } from '../unit/profile/fixture.ts';

/** The dummy candidate with an address: the payroll suites all ask for one. */
export const packProfile = (overrides: Record<string, unknown> = {}): Record<string, unknown> => syntheticProfile({
  dummy: true,
  phoneType: 'Mobile',
  address: { line1: '1 Example Way', city: 'Springfield', state: 'Ohio', postalCode: '45501', country: 'United States' },
  ...overrides,
});

export interface PackContext extends RunContext {
  warnings: ReturnType<typeof vi.fn>;
}

export function packContext(page: Page, driver: AtsDriver, options: {
  target?: Partial<AtsTarget>; profile?: Record<string, unknown>; mode?: RunMode; account?: AccountServices;
} = {}): PackContext {
  const warnings = vi.fn();
  const mode = options.mode ?? 'dry-run';
  return {
    page, mode, appId: 'app', warnings,
    guard: createActionGuard({ mode, logger: { warn: warnings }, dangerousActions: driver.dangerousActions }),
    target: { ats: driver.ats, jobId: '1', applyUrl: page.url(), ...options.target },
    profile: ProfileSchema.parse(options.profile ?? packProfile()),
    ...(options.account && { account: options.account }),
  };
}

export async function drive(driver: AtsDriver, ctx: RunContext): Promise<StepResult[]> {
  const results: StepResult[] = [];
  for await (const result of driver.steps(ctx)) results.push(result);
  return results;
}

/** Each field by its label (or key): its status, and why when it was not filled. */
export const statuses = (results: readonly StepResult[]): Record<string, string> =>
  Object.fromEntries(results.flatMap((result) => result.kind === 'filled' ? result.fields : [])
    .map(({ label, key, status, reason }: FieldStatus) => [label ?? key, reason ? `${status}: ${reason}` : status]));

/** The buttons the page saw clicked, by id, test-id or automation id. */
export const clicks = (page: Page): Promise<string[]> => page.evaluate('window.__fixture.clicks') as Promise<string[]>;

/** Fast walker and account timing for fixtures. */
export const fast = { walk: { timeoutMs: 4_000, idleMs: 150, fillTimeoutMs: 2_000 }, account: { actionMs: 2_000, answerMs: 3_000, quietMs: 300 } };
