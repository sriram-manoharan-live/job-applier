/**
 * The driver kit (R48): an ATS described as data. A spec names where the ATS lives (URL rules),
 * how its pages show it (DOM markers, embed slots), which labels or automation ids map to which
 * profile values, its button rules, its verification senders and its account-wall markers. Custom
 * widgets stay code: they are hooks next to the spec (`define.ts`).
 *
 * This module imports types and zod only, so detection and the URL resolver can read specs
 * without loading a driver.
 */
import { z } from 'zod';
import type { ActionMatcher, DetectableAts, KnownTarget } from '../../types.ts';
import type { Marker } from '../../detect/markers/types.ts';

export interface AtsSpec {
  /** The driver's directory name. */
  readonly ats: DetectableAts | (string & {});
  /** The ATS's name as people write it. */
  readonly name: string;
  /** URL rules: a host the ATS serves postings on, and a path naming the posting. None: never chosen by URL. */
  readonly urls?: {
    readonly hosts: readonly string[];
    /** Tested against the path without a trailing slash; its groups go to `target`. */
    readonly path: RegExp;
    readonly target: (host: string, groups: readonly string[]) => KnownTarget;
  };
  /** Present only once the ATS's own UI is on the page; `embed` is a host page's slot for its frame. */
  readonly markers: { readonly selectors: readonly string[]; readonly embed?: readonly string[] };
  /** Field map: a page label (any case and spacing) or a `data-automation-id` to a profile path. */
  readonly fields?: {
    readonly labels?: Readonly<Record<string, string>>;
    readonly automationIds?: Readonly<Record<string, string>>;
  };
  /** Where a question's text is when its control has no label of its own: `label` inside the nearest `container`. */
  readonly questions?: { readonly container: string; readonly label: string };
  /** Page markers: selectors that show the review page (nothing more to fill, nothing to click). */
  readonly pages?: { readonly review?: readonly string[] };
  /**
   * Button rules: extra whole names that go forward or send, beside the walker's own tables. A
   * final name is never clicked; dangerous controls feed the action guard (R15).
   */
  readonly buttons: {
    readonly advance?: readonly string[];
    readonly final?: readonly string[];
    readonly dangerous: readonly ActionMatcher[];
  };
  /** Email allowlist (R22). */
  readonly verificationSenders: readonly string[];
  /** Selectors that show an account wall (sign in or create an account first): the run stops there. */
  readonly accountWall?: readonly string[];
}

const nonEmpty = z.string().trim().min(1);
const selector = nonEmpty.max(500);
const profilePath = z.string().regex(/^[a-zA-Z][a-zA-Z0-9]*(\.[a-zA-Z0-9]+)*$/, 'a dotted profile path such as contact.email');
const host = z.string().regex(/^(?=.{1,253}$)([a-z0-9-]+\.)+[a-z]{2,}$/, 'a lower-case DNS name');
const regex = z.instanceof(RegExp);
const actionClass = z.enum(['submit', 'create-account', 'sign-in', 'send-verification', 'sign-up']);
const matcher = z.object({
  class: actionClass,
  selector: selector.optional(),
  role: nonEmpty.optional(),
  name: z.union([nonEmpty, regex]).optional(),
}).refine((value) => value.selector !== undefined || value.role !== undefined || value.name !== undefined,
  'a dangerous action needs a selector, a role or a name');

const specSchema = z.object({
  ats: z.string().regex(/^[a-z][a-z0-9-]{1,30}$/, 'lower-case letters, digits and dashes'),
  name: nonEmpty,
  urls: z.object({
    hosts: z.array(host).min(1),
    path: regex,
    target: z.custom<NonNullable<AtsSpec['urls']>['target']>((value) => typeof value === 'function', 'a function'),
  }).optional(),
  markers: z.object({ selectors: z.array(selector).min(1), embed: z.array(selector).optional() }),
  fields: z.object({
    labels: z.record(nonEmpty, profilePath).optional(),
    automationIds: z.record(nonEmpty, profilePath).optional(),
  }).optional(),
  questions: z.object({ container: selector, label: selector }).optional(),
  pages: z.object({ review: z.array(selector).optional() }).optional(),
  buttons: z.object({
    advance: z.array(nonEmpty).optional(),
    final: z.array(nonEmpty).optional(),
    // Every driver says how its application is sent, so the guard can refuse it.
    dangerous: z.array(matcher).refine((list) => list.some((entry) => entry.class === 'submit'),
      'at least one submit control'),
  }),
  verificationSenders: z.array(z.email()),
  accountWall: z.array(selector).optional(),
}).superRefine((spec, ctx) => {
  const both = (spec.buttons.advance ?? []).filter((name) =>
    (spec.buttons.final ?? []).some((other) => other.toLowerCase() === name.toLowerCase()));
  for (const name of both) ctx.addIssue({ code: 'custom', path: ['buttons'], message: `"${name}" is both advance and final` });
});

export type SpecCheck = { ok: true; spec: AtsSpec } | { ok: false; errors: string[] };

/** Checks a spec, naming every problem by its path ("buttons.dangerous: at least one submit control"). */
export function validateSpec(value: unknown): SpecCheck {
  const parsed = specSchema.safeParse(value);
  if (parsed.success) return { ok: true, spec: value as AtsSpec };
  return { ok: false, errors: parsed.error.issues.map((issue) => `${issue.path.join('.') || 'spec'}: ${issue.message}`) };
}

/** A spec, checked when its module loads: a broken spec fails at once, naming what is wrong. */
export function defineSpec<S extends AtsSpec>(spec: S): S {
  const check = validateSpec(spec);
  if (!check.ok) throw new Error(`Invalid ATS spec ${String((spec as { ats?: unknown }).ats)}: ${check.errors.join('; ')}`);
  return spec;
}

/** The detector's marker for a spec. */
export const specMarker = ({ name, markers }: AtsSpec): Marker =>
  ({ name, selectors: markers.selectors, ...(markers.embed && { embed: markers.embed }) });

/** The posting a URL names under a spec's rules; `path` is the URL path without a trailing slash. */
export function specTarget(spec: AtsSpec, hostname: string, path: string): KnownTarget | undefined {
  if (!spec.urls?.hosts.includes(hostname)) return undefined;
  const match = spec.urls.path.exec(path);
  return match ? spec.urls.target(hostname, match.slice(1)) : undefined;
}

/** Lower case, single spaces, no punctuation: how a field map's labels are compared. */
export const labelKey = (label: string): string => label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/** The profile path a spec maps a field to, by automation id first, then by label. */
export function specField(spec: Pick<AtsSpec, 'fields'>, field: { label?: string; automationId?: string }): string | undefined {
  const byId = field.automationId ? spec.fields?.automationIds?.[field.automationId] : undefined;
  if (byId) return byId;
  if (!field.label) return undefined;
  const key = labelKey(field.label);
  return Object.entries(spec.fields?.labels ?? {}).find(([label]) => labelKey(label) === key)?.[1];
}
