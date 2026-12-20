/**
 * A driver from a spec (R48): `defineDriver(spec, hooks)` is an ordinary `AtsDriver`, so the engine,
 * the registry and the guard treat it like any other. Without a `steps` hook it walks the pages with
 * the shared walker (R47) and fills each one conservatively (`conservative.ts`), using the spec's
 * field map, button rules, review markers and account-wall markers.
 */
import type { Page } from 'playwright';
import { confirmSelectors } from '../../detect/markers/index.ts';
import { walkApplication } from '../../engine/walker/dom.ts';
import type { Profile } from '../../profile/schema.ts';
import { publicUrl } from '../../resolve/ats-url.ts';
import type { ActionMatcher, AtsDriver, AtsName, RunContext, StepResult } from '../../types.ts';
import { conservativeFill, type KitFillOptions, type WidgetHook } from './conservative.ts';
import { defineSpec, specTarget, type AtsSpec } from './spec.ts';

export interface DriverHooks {
  /** The ATS's own page code, in place of the conservative walk. */
  steps?: (ctx: RunContext) => AsyncIterable<StepResult>;
  /** In place of "a frame shows one of the spec's markers". */
  confirm?: (page: Page) => Promise<boolean>;
  /** In place of the spec's URL rules. */
  matches?: (url: URL) => boolean;
  /** Custom widgets the conservative fill hands to code. */
  widgets?: readonly WidgetHook[];
  /** A driver's own plan for some fields (see `KitFillOptions.override`). */
  override?: (ctx: RunContext) => KitFillOptions['override'];
  submitApplication?: AtsDriver['submitApplication'];
  /** The ATS's page-step controls that post their form natively (see `AtsDriver.formNavigation`). */
  formNavigation?: AtsDriver['formNavigation'];
  verificationEmail?: AtsDriver['verificationEmail'];
  /** Walker timing, for slow portals and fast tests. */
  walk?: { timeoutMs?: number; idleMs?: number; fillTimeoutMs?: number };
}

export type KitDriver = AtsDriver & { readonly spec: AtsSpec };

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A spec's final button names, as guard matchers: never clicked, in any mode (R15). */
export const finalMatchers = (spec: AtsSpec): ActionMatcher[] =>
  (spec.buttons.final ?? []).map((name) => ({ class: 'submit', name: new RegExp(`^\\s*${escape(name)}\\s*$`, 'i') }));

/** Whether a URL is one of the spec's postings. */
export function specMatches(spec: AtsSpec, url: URL | string): boolean {
  const parsed = publicUrl(url);
  return !!parsed && specTarget(spec, parsed.hostname, parsed.pathname.replace(/\/$/, '')) !== undefined;
}

/** The conservative walk: every page filled by the kit, through the walker. */
export function kitSteps(ctx: RunContext, spec: AtsSpec, hooks: Pick<DriverHooks, 'widgets' | 'override' | 'walk'> = {}): AsyncIterable<StepResult> {
  const { fillTimeoutMs, ...timing } = hooks.walk ?? {};
  const options = {
    fields: spec.fields, labelFrom: spec.questions, accountWall: spec.accountWall, widgets: hooks.widgets, override: hooks.override?.(ctx),
    candidateOnly: spec.candidateOnly,
    ...(fillTimeoutMs !== undefined && { timeoutMs: fillTimeoutMs }),
  };
  return walkApplication(ctx, (page) => conservativeFill(ctx.frame ?? ctx.page, ctx.guard, ctx.profile as Profile, page.key, options), {
    label: spec.name, buttons: { advance: spec.buttons.advance, final: spec.buttons.final }, review: spec.pages?.review, ...timing,
  });
}

export function defineDriver(spec: AtsSpec, hooks: DriverHooks = {}): KitDriver {
  defineSpec(spec);
  return {
    ats: spec.ats as AtsName,
    spec,
    matches: hooks.matches ?? ((url) => specMatches(spec, url)),
    confirm: hooks.confirm ?? ((page) => confirmSelectors(page, spec.markers.selectors)),
    steps: hooks.steps ?? ((ctx) => kitSteps(ctx, spec, hooks)),
    dangerousActions: [...spec.buttons.dangerous, ...finalMatchers(spec)],
    verificationSenders: spec.verificationSenders,
    ...(hooks.formNavigation && { formNavigation: hooks.formNavigation }),
    ...(hooks.submitApplication && { submitApplication: hooks.submitApplication }),
    ...(hooks.verificationEmail && { verificationEmail: hooks.verificationEmail }),
  };
}
