import { classifyButton, movesOn, type Button, type ButtonRules } from './buttons.ts';

/** A validation message the page shows, keyed by the field it belongs to (or `validation`). */
export interface ValidationError {
  key: string;
  message: string;
}

/** What the page shows, read in one go by `page-scripts/snapshot.ts`. Plain data: no values. */
export interface PageSnapshot {
  url: string;
  /** The first visible heading of the form. */
  heading: string;
  /** The step indicator's text and numbers ("Step 2 of 4", aria-current="step"). */
  indicator: { text: string; current?: number; total?: number };
  /** Page-level markers: `data-automation-id="…Page"`, `data-page`. */
  markers: string[];
  /** A review summary is showing. */
  review: boolean;
  /** Ids or names of the visible fields. Never their values. */
  fields: string[];
  buttons: Button[];
  /** A spinner or aria-busy region is up: the page is still changing. */
  busy: boolean;
  /** Errors a new read has not seen marked as stale yet. */
  errors: (ValidationError & { stale: boolean })[];
  /** The site says the session ended, or shows a sign-in form in place of the application. */
  signedOut: boolean;
}

export interface PageIdentity {
  /** Stable name of the page: what its screenshot and state step are called. */
  key: string;
}

/** Lower-case words joined by dashes, at most 60 characters: a name safe for files and state. */
export function slug(text: string): string {
  return text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z\d]+/g, '-')
    .replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
}

function route(url: string): string {
  const parsed = URL.parse(url);
  if (!parsed) return '';
  const hash = parsed.hash.replace(/^#\/?/, '');
  if (hash) return `page-${hash}`;
  return parsed.pathname.split('/').filter(Boolean).at(-1)?.replace(/\.html?$/, '') ?? '';
}

/**
 * Names the page from, in order: its heading, its page marker, its hash route, its path. The step
 * indicator's number goes in front, so two pages with one heading ("Application") stay apart.
 */
export function identifyPage(snapshot: PageSnapshot): PageIdentity {
  const name = [snapshot.heading, snapshot.markers[0] ?? '', route(snapshot.url)].map(slug).find(Boolean) ?? 'page';
  const { current } = snapshot.indicator;
  return { key: current === undefined ? name : `${current}-${name}`.slice(0, 60) };
}

/**
 * The last page before sending, from its markers: a review summary, "step N of N", or a button set
 * that can only send (or go back). Never from a button's words alone: a page that can still go
 * forward is not the last one, whatever else it shows.
 */
export function isFinalPage(snapshot: PageSnapshot, rules?: ButtonRules): boolean {
  if (snapshot.review) return true;
  const { current, total } = snapshot.indicator;
  if (current !== undefined && total !== undefined && total > 1 && current >= total) return true;
  // A Next that is there but disabled means the page is not done, whatever else it offers.
  if (snapshot.buttons.some((button) => button.disabled && movesOn(button, rules))) return false;
  const classes = snapshot.buttons.filter((button) => !button.disabled).map((button) => classifyButton(button.name, rules));
  return classes.includes('final') && !classes.some((kind) => kind === 'advance' || kind === 'ambiguous');
}

/** Whether the page moved on from `before`: its address, step, heading or marker changed, or its fields all went. */
export function pageChanged(before: PageSnapshot, after: PageSnapshot): boolean {
  if (before.url !== after.url || before.indicator.text !== after.indicator.text ||
      before.heading !== after.heading || before.markers.join() !== after.markers.join() ||
      before.review !== after.review) return true;
  return before.fields.length > 0 && before.fields.every((field) => !after.fields.includes(field));
}

/** Errors the page shows that it did not show before the click. */
export const freshErrors = (snapshot: PageSnapshot): ValidationError[] =>
  plainErrors(snapshot.errors.filter((error) => !error.stale));

/** The errors without their read-time `stale` mark. */
export const plainErrors = (errors: readonly ValidationError[]): ValidationError[] =>
  errors.map(({ key, message }) => ({ key, message }));
