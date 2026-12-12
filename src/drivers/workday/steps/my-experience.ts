import { access, constants, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Locator } from 'playwright';
import { attempt, normalize, readText, settles, skipped, timeoutOf, verified, type FillContext } from '../../../fill/primitives/core.ts';
import { fillFile, fillMultiselect, fillText } from '../../../fill/primitives/index.ts';
import { matchOption } from '../../../fill/match/option.ts';
import type { Profile } from '../../../profile/index.ts';
import type { FieldStatus } from '../../../types.ts';
import { byId, common, fieldContainer, locate, locateAll, within, type Root, type Selector } from '../selectors.ts';
import { fillCheck, fillDate, fillDropdown } from '../widgets.ts';
import type { StepContext, StepFill, WorkdayStep } from './types.ts';

type Experience = Profile['experience'][number];
type Education = Profile['education'][number];

/** This step's own controls. Workday's ids are unverified (scope Q3): live QA confirms them. */
const selectors = {
  resumeInput: byId('file-upload-input-ref'),
  resumeShown: byId('file-upload-successful'),
  experienceSection: byId('workExperienceSection'),
  educationSection: byId('educationSection'),
  websiteSection: byId('websiteSection'),
  skillsSection: byId('skillsSection'),
  skillsInput: byId('skillsPrompt'),
  remove: byId('panel-set-delete-button'),
  removePill: byId('delete-pill'),
} as const satisfies Record<string, Selector>;

const marker = byId('applyFlowMyExpPage');

/** How long the parser may take to start after the upload shows. */
const startMs = 2_000;
/** How long the entries must stay unchanged before the parse counts as finished. */
const quietMs = 1_000;
/** How long the parser may run when the caller set no timeout: longer than one action's. */
const parseMs = 30_000;

const same = (text: string): string => normalize(text).toLowerCase();
/** The page's choice is the profile's value the way the option pickers read it. */
const picks = (wanted: string, shown: string): boolean => matchOption(wanted, [shown]).kind === 'option';

export interface Plan {
  /** For each wanted entry, the page entry that will hold it; none means a new entry is added. */
  assign: (number | undefined)[];
  /** Page entries to delete, last first so the others keep their positions. */
  remove: number[];
}

/**
 * Decides what to keep, delete and add so the page holds exactly the wanted entries.
 * An entry with the same identity as a wanted one holds it; a second one with that identity is a
 * duplicate the parser made and goes. Entries that match nothing are stale parsed ones and go too:
 * reusing one would keep whatever fields the profile does not overwrite. Wanted entries without a
 * home get a fresh entry.
 */
export function plan(
  found: readonly string[], wanted: readonly string[], equal: (page: string, wanted: string) => boolean = (a, b) => a === b,
): Plan {
  const assign: (number | undefined)[] = wanted.map(() => undefined);
  const taken = new Set<number>();
  wanted.forEach((identity, at) => {
    const home = found.findIndex((other, position) => equal(other, identity) && !taken.has(position));
    if (home >= 0) {
      assign[at] = home;
      taken.add(home);
    }
  });
  const remove = found.flatMap((_, position) => taken.has(position) ? [] : [position]).reverse();
  return { assign, remove };
}

interface Repeater<E> {
  key: string;
  section: Selector;
  /** Start of each entry's `data-automation-id`. */
  prefix: string;
  entries: readonly E[];
  /** What tells an entry on the page apart, and the same for one from the profile. */
  onPage(ctx: FillContext, panel: Locator): Promise<string>;
  wanted(entry: E): string;
  /** Whether a page identity holds a wanted one; exact by default. */
  equal?(page: string, wanted: string): boolean;
  fillPanel(ctx: FillContext, root: Root, panel: Locator, entry: E, index: number): Promise<FieldStatus[]>;
}

/** Makes the section hold exactly the profile's entries, then fills each from the profile (it wins). */
async function reconcile<E>(context: StepContext, repeater: Repeater<E>): Promise<FieldStatus[]> {
  const { root, fill } = context;
  const { key, entries } = repeater;
  const section = locate(root, repeater.section);
  if (await section.count() === 0) {
    // A tenant may leave a section out; say so when the profile had something for it.
    return entries.length > 0 ? [skipped(fill, key, 'section not found')] : [];
  }
  const panels = section.locator(entriesOf(repeater.prefix));
  const add = section.locator('[data-automation-id="add-button"]').or(section.getByRole('button', { name: /^\s*add( another)?\s*$/i })).first();
  let positions: number[] = [];
  const structure = await attempt(fill, key, async () => {
    const found: string[] = [];
    for (const panel of await panels.all()) found.push(await repeater.onPage(fill, panel));
    const { assign, remove } = plan(found, entries.map(repeater.wanted), repeater.equal);
    let count = found.length;
    for (const at of remove) {
      await fill.guard(within(panels.nth(at), selectors.remove), { kind: 'click' });
      count -= 1;
      if (!await settles(fill, async () => await panels.count() === count)) return verified(fill, key, false, 'entry count differs');
    }
    for (const home of assign) {
      if (home !== undefined) continue;
      await fill.guard(add, { kind: 'click' });
      count += 1;
      // A missing entry shifts nothing: new ones go last, and the final count check reports it.
      await settles(fill, async () => await panels.count() === count);
    }
    const survivors = found.length - remove.length;
    let added = 0;
    positions = assign.map((home) => home === undefined
      ? survivors + added++
      : home - remove.filter((gone) => gone < home).length);
    return verified(fill, key, await settles(fill, async () => await panels.count() === entries.length), 'entry count differs');
  });
  if (structure.status !== 'filled') return [structure];
  const fields = [structure];
  for (const [index, entry] of entries.entries()) {
    fields.push(...await repeater.fillPanel(fill, root, panels.nth(positions[index]!), entry, index));
  }
  return fields;
}

/**
 * A control of an entry. An optional one missing (a tenant's choice) has nothing to fill; a
 * required one missing means the ids are wrong, and the parsed value it holds would stay.
 */
async function control(
  ctx: FillContext, target: Locator, key: string, required: boolean, fill: () => Promise<FieldStatus>,
): Promise<FieldStatus[]> {
  if (await target.count() === 0) return required ? [verified(ctx, key, false, 'field not found')] : [];
  return [await fill()];
}

const text = (ctx: FillContext, panel: Locator, id: string, key: string, value: string, required = false) => {
  const input = within(panel, byId(id));
  return control(ctx, input, key, required, () => fillText(ctx, { key, input, value }));
};

/** An entry's own panel: its id starts with the prefix, and it is not inside another such panel. */
const entriesOf = (prefix: string): string =>
  `[data-automation-id^="${prefix}"]:not([data-automation-id^="${prefix}"] *)`;

/** Workday's dropdown placeholder; it means no value. */
const placeholder = /^select one$/i;

const valueOf = async (ctx: FillContext, panel: Locator, id: string): Promise<string> => {
  const value = await readText(ctx, within(panel, byId(id)));
  return placeholder.test(normalize(value)) ? '' : value;
};

const experience: (entries: readonly Experience[]) => Repeater<Experience> = (entries) => ({
  key: 'experience',
  section: selectors.experienceSection,
  prefix: 'workExperience-',
  entries,
  onPage: async (ctx, panel) => same(`${await valueOf(ctx, panel, 'company')}|${await valueOf(ctx, panel, 'jobTitle')}`),
  wanted: (entry) => same(`${entry.company}|${entry.title}`),
  async fillPanel(ctx, _root, panel, entry, index) {
    const key = (field: string) => `experience[${index}].${field}`;
    // Missing end date with no flag means the job is still held.
    const current = entry.current ?? !entry.end;
    const date = (field: 'start' | 'end', id: string, value: string) => {
      const container = within(panel, fieldContainer(id));
      return control(ctx, container, key(field), true, () => fillDate(ctx, { key: key(field), container, value }));
    };
    const check = within(panel, fieldContainer('currentlyWorkHere'));
    const fields = [
      ...await text(ctx, panel, 'jobTitle', key('title'), entry.title, true),
      ...await text(ctx, panel, 'company', key('company'), entry.company, true),
      ...await text(ctx, panel, 'location', key('location'), entry.location ?? ''),
      // Before the end date: Workday hides it for a current job.
      ...await control(ctx, check, key('current'), false, () => fillCheck(ctx, { key: key('current'), container: check, value: current })),
      ...await date('start', 'startDate', entry.start),
    ];
    if (!current) {
      // A past job without an end date: whatever the parser put there must go.
      const endBox = within(panel, fieldContainer('endDate'));
      fields.push(...entry.end
        ? await date('end', 'endDate', entry.end)
        : await control(ctx, endBox, key('end'), false, () => clearDate(ctx, key('end'), endBox)));
    }
    return [...fields, ...await text(ctx, panel, 'roleDescription', key('description'), entry.description ?? '')];
  },
});

/** School and degree; the degree is after the last separator. */
const split = (identity: string): [string, string] => {
  const at = identity.lastIndexOf('|');
  return [identity.slice(0, at), identity.slice(at + 1)];
};

const yearOf = (date: string | undefined): string => /\d{4}/.exec(date ?? '')?.[0] ?? '';

const education: (entries: readonly Education[]) => Repeater<Education> = (entries) => ({
  key: 'education',
  section: selectors.educationSection,
  prefix: 'education-',
  entries,
  onPage: async (ctx, panel) => same(`${await valueOf(ctx, panel, 'school')}|${await valueOf(ctx, panel, 'degree')}`),
  wanted: (entry) => same(`${entry.school}|${entry.degree ?? ''}`),
  // The degree dropdown picks its option loosely; a degree it picked must still match next pass.
  equal(page, wanted) {
    const [shownSchool, shownDegree] = split(page);
    const [school, degree] = split(wanted);
    return shownSchool === school && (shownDegree === degree || (degree !== '' && picks(degree, shownDegree)));
  },
  async fillPanel(ctx, root, panel, entry, index) {
    const key = (field: string) => `education[${index}].${field}`;
    const degree = entry.degree
      ? [await fillDropdown(ctx, root, { key: key('degree'), button: within(panel, byId('degree')), value: entry.degree })]
      : [];
    return [
      ...await text(ctx, panel, 'school', key('school'), entry.school, true),
      ...degree,
      ...await text(ctx, panel, 'fieldOfStudy', key('field'), entry.field ?? ''),
      ...await text(ctx, panel, 'gpa', key('gpa'), entry.gpa ?? ''),
      ...await text(ctx, panel, 'firstYearAttended', key('start'), yearOf(entry.start)),
      ...await text(ctx, panel, 'lastYearAttended', key('end'), yearOf(entry.end)),
    ];
  },
});

const website: (entries: readonly string[]) => Repeater<string> = (entries) => ({
  key: 'websites',
  section: selectors.websiteSection,
  prefix: 'websites-',
  entries,
  onPage: async (ctx, panel) => same(await valueOf(ctx, panel, 'url')).replace(/\/$/, ''),
  wanted: (url) => same(url).replace(/\/$/, ''),
  fillPanel: (ctx, _root, panel, url, index) => text(ctx, panel, 'url', `websites[${index}].url`, url, true),
});

/** The resume file, if it is a readable file: the loader's `resumePath`, else `resume` as given. */
async function resumeFile(profile: Profile & { resumePath?: string }): Promise<string | undefined> {
  const file = profile.resumePath ?? (profile.resume && path.resolve(profile.resume));
  if (!file) return undefined;
  const usable = await access(file, constants.R_OK).then(async () => (await stat(file)).isFile(), () => false);
  return usable ? file : undefined;
}

/**
 * The resume parser did not stop in time. Filling on would race it, and Next would leave with
 * whatever it adds later, so the run stops here with the page as it is.
 */
export class ResumeParseTimeout extends Error {
  constructor() {
    super('Workday resume parse did not finish: stopped before filling My Experience');
    this.name = 'ResumeParseTimeout';
  }
}

/** Empties a split date: a past job without an end date must not keep the one the parser read. */
const clearDate = (ctx: FillContext, key: string, container: Locator): Promise<FieldStatus> =>
  attempt(ctx, key, async () => {
    const parts = [within(container, byId('dateSectionMonth-input')), within(container, byId('dateSectionYear-input'))];
    for (const part of parts) await part.fill('', timeoutOf(ctx));
    await parts[1]!.blur(timeoutOf(ctx));
    return verified(ctx, key, await settles(ctx, async () => (await parts[0]!.inputValue(timeoutOf(ctx))) === '' && (await parts[1]!.inputValue(timeoutOf(ctx))) === ''));
  });

/**
 * After the upload, Workday's parser fills entries in by itself. Wait for it to start (the step
 * turns busy or entries appear; it may show a moment after the upload does), then to stop (no
 * longer busy and the number of entries held still), so nothing is filled that it can overwrite.
 * False when it did not stop in time.
 */
/** The page or anything inside it may be the busy one. */
const parserBusy = async (root: Root): Promise<boolean> => {
  const id = `[data-automation-id="${marker.automationId}"]`;
  return await root.locator(`${id}[aria-busy="true"], ${id} [aria-busy="true"]`).count() > 0;
};

async function parsed(context: FillContext, root: Root, entries: Locator, before: number): Promise<boolean> {
  const ctx = { ...context, timeoutMs: context.timeoutMs ?? parseMs };
  const busy = () => parserBusy(root);
  // A parser that finds nothing may never show it ran: then this simply runs out.
  await settles({ ...ctx, timeoutMs: startMs }, async () => await busy() || await entries.count() !== before);
  if (!await settles(ctx, async () => !await busy())) return false;
  let last = await entries.count();
  // Each check takes the whole quiet window, so allow one more than the timeout fits.
  return settles({ ...ctx, timeoutMs: timeoutOf(ctx).timeout + quietMs }, async () => {
    await sleep(quietMs);
    const now = await entries.count();
    const held = now === last && !await busy();
    last = now;
    return held;
  });
}

async function uploadResume({ root, fill, profile }: StepContext): Promise<FieldStatus[]> {
  const input = locate(root, selectors.resumeInput);
  const file = await resumeFile(profile);
  if (await input.count() === 0) return file ? [skipped(fill, 'resume', 'upload field not found')] : [];
  if (!file) return [skipped(fill, 'resume', 'no resume file')];
  const entries = locate(root, marker).locator(`${entriesOf('workExperience-')}, ${entriesOf('education-')}`);
  const before = await entries.count();
  const status = await fillFile(fill, { key: 'resume', input, file, confirmation: locate(root, selectors.resumeShown) });
  // An unconfirmed upload still set the file, so the parser may still run.
  const uploaded = status.status === 'filled' || status.reason === 'upload not confirmed';
  // An upload shown from an earlier pass may still be parsing: wait for that one too.
  if ((uploaded || await parserBusy(root)) && !await parsed(fill, root, entries, before)) throw new ResumeParseTimeout();
  return [status];
}

/** A chosen skill's name: the chip's text without its remove control. */
async function label(ctx: FillContext, chip: Locator): Promise<string> {
  let text = await chip.textContent(timeoutOf(ctx)) as string;
  for (const control of await chip.locator('button, [role="button"]').allTextContents()) {
    // Remove controls follow the label, so strip from the end: the label may contain the same text.
    const at = text.lastIndexOf(control);
    text = text.slice(0, at) + text.slice(at + control.length);
  }
  return same(text);
}

/** Each skill is its own field: the ones the option list has are filled, the rest are reported skipped. */
async function fillSkills({ root, fill, profile }: StepContext): Promise<FieldStatus[]> {
  const section = locate(root, selectors.skillsSection);
  if (await section.count() === 0) return profile.skills.length > 0 ? [skipped(fill, 'skills', 'section not found')] : [];
  const chips = section.locator(`[data-automation-id="${common.selectedItem.automationId}"]`);
  const stale = async (): Promise<number[]> => {
    const found: number[] = [];
    for (const [at, chip] of (await chips.all()).entries()) {
      const shown = await label(fill, chip);
      // As loose as the multiselect: a skill it picked is not stale.
      if (!profile.skills.some((skill) => picks(skill, shown))) found.push(at);
    }
    return found.reverse();
  };
  // What the parser added and the profile does not list goes: the profile wins. Reported only
  // when there was something to remove.
  const cleanup = await attempt(fill, 'skills', async () => {
    const removing = await stale();
    if (removing.length === 0) return skipped(fill, 'skills', 'no stale skills');
    for (const at of removing) await fill.guard(within(chips.nth(at), selectors.removePill), { kind: 'click' });
    return verified(fill, 'skills', await settles(fill, async () => (await stale()).length === 0), 'stale skills remain');
  });
  const fields: FieldStatus[] = cleanup.status === 'skipped' ? [] : [cleanup];
  for (const [index, skill] of profile.skills.entries()) {
    fields.push(await fillMultiselect(fill, {
      key: `skills[${index}]`,
      input: within(section, selectors.skillsInput),
      // Workday renders the prompt's popup outside the section.
      listbox: locateAll(root, common.popupOptions).filter({ visible: true }).first(),
      chips,
      values: [skill],
    }));
  }
  return fields;
}

const step: WorkdayStep = {
  name: 'my-experience',
  order: 2,
  marker,
  selectors,
  async fill(context): Promise<StepFill> {
    const { profile } = context;
    const links = [profile.links?.linkedin, profile.links?.github, profile.links?.website]
      .filter((url): url is string => Boolean(url));
    return {
      fields: [
        ...await uploadResume(context),
        ...await reconcile(context, experience(profile.experience)),
        ...await reconcile(context, education(profile.education)),
        ...await reconcile(context, website(links)),
        ...await fillSkills(context),
      ],
    };
  },
};

export default step;
