/**
 * A driver from a spec (R48): `defineDriver(spec, hooks)` is an ordinary `AtsDriver`, so the engine,
 * the registry and the guard treat it like any other. Without a `steps` hook it walks the pages with
 * the shared walker (R47) and fills each one conservatively (`conservative.ts`), using the spec's
 * field map, button rules, review markers and account-wall markers.
 */
import type { Frame, Page } from 'playwright';
import { GuardStop, type ActionGuard } from '../../browser/guard.ts';
import { confirmSelectors } from '../../detect/markers/index.ts';
import { walkApplication } from '../../engine/walker/dom.ts';
import type { PageFill } from '../../engine/walker/walker.ts';
import { settles } from '../../fill/primitives/core.ts';
import type { Profile } from '../../profile/schema.ts';
import { publicUrl } from '../../resolve/ats-url.ts';
import type { ActionMatcher, AtsDriver, AtsName, AtsTarget, RunContext, StepResult } from '../../types.ts';
import { accountShowing, accountStep, type AccountResult, type AccountTiming } from './account.ts';
import { conservativeFill, type KitFillOptions, type WidgetHook } from './conservative.ts';
import { defineSpec, specTarget, type AccountSpec, type AtsSpec } from './spec.ts';

export interface DriverHooks {
  /** The ATS's own page code, in place of the conservative walk. */
  steps?: (ctx: RunContext) => AsyncIterable<StepResult>;
  /** In place of "a frame shows one of the spec's markers". */
  confirm?: (page: Page) => Promise<boolean>;
  /** In place of the spec's URL rules. */
  matches?: (url: URL) => boolean;
  /** Upload before filling when resume parsing can overwrite the candidate's details. */
  resumeFirst?: boolean;
  /** Custom widgets the conservative fill hands to code. */
  widgets?: readonly WidgetHook[];
  /** A driver's own plan for some fields (see `KitFillOptions.override`). */
  override?: (ctx: RunContext) => KitFillOptions['override'];
  /**
   * Runs before each page fills, after the account step: a driver's own outcome for the page (a consent dialog it
   * must ask the candidate about), or undefined to fill it as usual.
   */
  beforeFill?: (ctx: RunContext, page: string) => Promise<PageFill | undefined>;
  submitApplication?: AtsDriver['submitApplication'];
  /** The ATS's page-step controls that post their form natively (see `AtsDriver.formNavigation`). */
  formNavigation?: AtsDriver['formNavigation'];
  verificationEmail?: AtsDriver['verificationEmail'];
  /** Walker timing, for slow portals and fast tests. */
  walk?: { timeoutMs?: number; idleMs?: number; fillTimeoutMs?: number };
  /** Account step timing (`account.ts`). */
  account?: AccountTiming;
}

export type KitDriver = AtsDriver & { readonly spec: AtsSpec };

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A spec's final button names, as guard matchers: never clicked, in any mode (R15). */
export const finalMatchers = (spec: AtsSpec): ActionMatcher[] =>
  (spec.buttons.final ?? []).map((name) => ({ class: 'submit', name: new RegExp(`^\\s*${escape(name)}\\s*$`, 'i') }));

/** The review page's own Submit (or Submit Application), on show: what a kit driver's submitter clicks (R17). */
export const submitButton = (root: Page | Frame) =>
  root.getByRole('button', { name: /^\s*submit(?: application)?\s*$/i }).filter({ visible: true });

/** Whether a URL is one of the spec's postings. */
export function specMatches(spec: AtsSpec, url: URL | string): boolean {
  const parsed = publicUrl(url);
  return !!parsed && specTarget(spec, parsed.hostname, parsed.pathname.replace(/\/$/, ''), parsed.searchParams) !== undefined;
}

/** The account controls the guard must know (R15): signing in, creating the account, confirming its code. */
export const accountMatchers = (account: AccountSpec | undefined): ActionMatcher[] => !account ? [] : [
  { class: 'create-account', selector: account.create },
  ...(account.signIn ? [{ class: 'sign-in' as const, selector: account.signIn }] : []),
  ...(account.verify ? [{ class: 'create-account' as const, selector: account.verify }] : []),
];

/** Clicks the first of `selectors` showing, through the guard; false when none shows or the guard refuses it. */
async function clickShowing(root: Page | Frame, guard: ActionGuard, selectors: readonly string[]): Promise<boolean> {
  for (const selector of selectors) {
    const control = root.locator(selector).first();
    if (!await control.isVisible()) continue;
    try {
      await guard(control, { kind: 'click' });
      return true;
    } catch (error) {
      if (error instanceof GuardStop) return false;
      throw error;
    }
  }
  return false;
}

/** Closes every banner of `selectors` on show (a cookie banner refused, a notice dismissed). */
async function dismiss(root: Page | Frame, guard: ActionGuard, selectors: readonly string[] = []): Promise<void> {
  for (const selector of selectors) await clickShowing(root, guard, [selector]);
}

/** A consent banner refused and the application opened from its posting page, before the walk. */
async function open(root: Page | Frame, guard: ActionGuard, spec: AtsSpec, timeoutMs: number): Promise<void> {
  await dismiss(root, guard, spec.dismiss);
  if (spec.start && await clickShowing(root, guard, spec.start)) {
    // The posting page gives way to the application; a start control still there means it did not open.
    await settles({ guard, step: 'start', timeoutMs }, async () => {
      for (const selector of spec.start!) if (await root.locator(selector).first().isVisible()) return false;
      return true;
    });
  }
}

const asPage = (result: AccountResult): PageFill => 'blocked' in result
  ? { kind: 'stop', steps: [{ step: 'account', fields: result.fields }], result: { kind: 'blocked', reason: 'account-required', detail: result.blocked } }
  : { kind: 'filled', steps: [{ step: 'account', fields: result.fields }], advanced: true };

/**
 * The conservative walk: the account step first when it shows (R20), then every page filled by the kit,
 * through the walker. A wall met mid-flow goes to the same account step.
 */
export async function* kitSteps(ctx: RunContext, spec: AtsSpec, hooks: Pick<DriverHooks, 'resumeFirst' | 'widgets' | 'override' | 'walk' | 'account' | 'beforeFill'> = {}): AsyncIterable<StepResult> {
  const { fillTimeoutMs, ...timing } = hooks.walk ?? {};
  const root = ctx.frame ?? ctx.page;
  const { account } = spec;
  // A portal that renders late (R54: Paycom's posting, Zoho Recruit's form after a skeleton): the walk waits for the
  // page to show what it is made of, before opening the application and after, so it never reads an empty page. It
  // goes on when nothing shows in time.
  const shows = (selectors: readonly string[]) => settles({ guard: ctx.guard, step: 'start', timeoutMs: timing.timeoutMs ?? 15_000 },
    () => root.locator(selectors.join(', ')).first().isVisible());
  const accountMarkers = account?.markers ?? [];
  if (spec.ready) await shows([...(spec.start ?? []), ...spec.ready, ...accountMarkers]);
  await open(root, ctx.guard, spec, hooks.account?.actionMs ?? 5_000);
  if (spec.ready) await shows([...spec.ready, ...accountMarkers]);
  if (account && await accountShowing(ctx.page, account, root)) {
    const result = await accountStep(ctx, account, hooks.account);
    yield { kind: 'filled', step: 'account', fields: result.fields };
    if ('blocked' in result) {
      yield { kind: 'blocked', reason: 'account-required', detail: result.blocked };
      return;
    }
    // Past the account the application may start on a posting page again (a sign-in returns there).
    await open(root, ctx.guard, spec, hooks.account?.actionMs ?? 5_000);
  }
  const options = {
    resumeFirst: !!hooks.resumeFirst,
    fields: spec.fields, labelFrom: spec.questions, accountWall: spec.accountWall, widgets: hooks.widgets, override: hooks.override?.(ctx),
    candidateOnly: spec.candidateOnly,
    ...(account && { account: async () => asPage(await accountStep(ctx, account, hooks.account)) }),
    ...(fillTimeoutMs !== undefined && { timeoutMs: fillTimeoutMs }),
  };
  // A notice can come up while a page fills (Paylocity's, after a resume upload): it is closed before Next.
  const fill = async (key: string): Promise<PageFill> => {
    const own = await hooks.beforeFill?.(ctx, key);
    if (own) return own;
    const filled = await conservativeFill(root, ctx.guard, ctx.profile as Profile, key, options);
    await dismiss(root, ctx.guard, spec.dismiss);
    return filled;
  };
  yield* walkApplication(ctx, (page) => fill(page.key), {
    label: spec.name, buttons: { advance: spec.buttons.advance, final: spec.buttons.final }, review: spec.pages?.review, ...timing,
  });
}

/** Whether the page is the spec's own account wall: its sign-in host, or its account step on its own host or the target's. */
export async function specAccountWall(spec: AtsSpec, page: Page, target: AtsTarget): Promise<boolean> {
  if (!spec.account) return false;
  const host = new URL(page.url()).hostname;
  if (spec.account.hosts?.includes(host)) return true;
  const own = host === new URL(target.applyUrl).hostname || !!(spec.urls?.hosts?.includes(host) || spec.urls?.hostPattern?.test(host));
  return own && await accountShowing(page, spec.account);
}

export function defineDriver(spec: AtsSpec, hooks: DriverHooks = {}): KitDriver {
  defineSpec(spec);
  return {
    ats: spec.ats as AtsName,
    spec,
    matches: hooks.matches ?? ((url) => specMatches(spec, url)),
    confirm: hooks.confirm ?? ((page) => confirmSelectors(page, spec.markers.selectors)),
    steps: hooks.steps ?? ((ctx) => kitSteps(ctx, spec, hooks)),
    dangerousActions: [...spec.buttons.dangerous, ...finalMatchers(spec), ...accountMatchers(spec.account)],
    verificationSenders: spec.verificationSenders,
    ...(spec.account && { accountWall: (page: Page, target: AtsTarget) => specAccountWall(spec, page, target) }),
    ...(hooks.formNavigation && { formNavigation: hooks.formNavigation }),
    ...(hooks.submitApplication && { submitApplication: hooks.submitApplication }),
    ...(hooks.verificationEmail && { verificationEmail: hooks.verificationEmail }),
  };
}
