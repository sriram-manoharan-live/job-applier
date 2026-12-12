import { access } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Locator } from 'playwright';
import { attempt, normalize, readText, settles, skipped, verified, type FillContext } from '../../../fill/primitives/core.ts';
import { fillFile, fillMultiselect, fillText } from '../../../fill/primitives/index.ts';
import type { Profile } from '../../../profile/index.ts';
import type { FieldStatus } from '../../../types.ts';
import { byId, common, fieldContainer, locate, within, type Root, type Selector } from '../selectors.ts';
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

/** How long the entries must stay unchanged before the parse counts as finished. */
const quietMs = 300;

const same = (text: string): string => normalize(text).toLowerCase();

export interface Plan {
  /** For each wanted entry, the page entry that will hold it; none means a new entry is added. */
  assign: (number | undefined)[];
  /** Page entries to delete, last first so the others keep their positions. */
  remove: number[];
}

/**
 * Decides what to keep, overwrite, delete and add so the page holds exactly the wanted entries.
 * An entry with the same identity as a wanted one holds it; a second one with that identity is a
 * duplicate the parser made and goes. Entries that match nothing are stale parsed ones: they are
 * overwritten for wanted entries that have no home, and deleted when there are none left.
 */
export function plan(found: readonly string[], wanted: readonly string[]): Plan {
  const assign: (number | undefined)[] = wanted.map(() => undefined);
  const taken = new Set<number>();
  wanted.forEach((identity, at) => {
    const home = found.findIndex((other, position) => other === identity && !taken.has(position));
    if (home >= 0) {
      assign[at] = home;
      taken.add(home);
    }
  });
  const spare = found.flatMap((identity, position) => wanted.includes(identity) ? [] : [position]);
  for (const [at, home] of assign.entries()) {
    if (home === undefined && spare.length > 0) {
      assign[at] = spare.shift();
      taken.add(assign[at] as number);
    }
  }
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
  fillPanel(ctx: FillContext, root: Root, panel: Locator, entry: E, index: number): Promise<FieldStatus[]>;
}

/** Makes the section hold exactly the profile's entries, then fills each from the profile (it wins). */
async function reconcile<E>(context: StepContext, repeater: Repeater<E>): Promise<FieldStatus[]> {
  const { root, fill } = context;
  const { key, entries } = repeater;
  const section = locate(root, repeater.section);
  if (await section.count() === 0) return [];
  const panels = section.locator(`[data-automation-id^="${repeater.prefix}"]`);
  const add = section.locator('[data-automation-id="add-button"]').or(section.getByRole('button', { name: /^\s*add( another)?\s*$/i })).first();
  let positions: number[] = [];
  const structure = await attempt(fill, key, async () => {
    const found: string[] = [];
    for (const panel of await panels.all()) found.push(await repeater.onPage(fill, panel));
    const { assign, remove } = plan(found, entries.map(repeater.wanted));
    let count = found.length;
    for (const at of remove) {
      await fill.guard(within(panels.nth(at), selectors.remove), { kind: 'click' });
      count -= 1;
      await settles(fill, async () => await panels.count() === count);
    }
    for (const home of assign) {
      if (home !== undefined) continue;
      await fill.guard(add, { kind: 'click' });
      count += 1;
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

/** A text control of an entry; an entry form without it (a tenant's choice) simply has none to fill. */
async function text(ctx: FillContext, panel: Locator, id: string, key: string, value: string): Promise<FieldStatus[]> {
  const input = within(panel, byId(id));
  return await input.count() === 0 ? [] : [await fillText(ctx, { key, input, value })];
}

const valueOf = (ctx: FillContext, panel: Locator, id: string): Promise<string> =>
  readText(ctx, within(panel, byId(id)));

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
    const fields = [
      ...await text(ctx, panel, 'jobTitle', key('title'), entry.title),
      ...await text(ctx, panel, 'company', key('company'), entry.company),
      ...await text(ctx, panel, 'location', key('location'), entry.location ?? ''),
      // Before the end date: Workday hides it for a current job.
      await fillCheck(ctx, { key: key('current'), container: within(panel, fieldContainer('currentlyWorkHere')), value: current }),
      await fillDate(ctx, { key: key('start'), container: within(panel, fieldContainer('startDate')), value: entry.start }),
    ];
    if (!current && entry.end) {
      fields.push(await fillDate(ctx, { key: key('end'), container: within(panel, fieldContainer('endDate')), value: entry.end }));
    }
    return [...fields, ...await text(ctx, panel, 'roleDescription', key('description'), entry.description ?? '')];
  },
});

const yearOf = (date: string | undefined): string => /\d{4}/.exec(date ?? '')?.[0] ?? '';

const education: (entries: readonly Education[]) => Repeater<Education> = (entries) => ({
  key: 'education',
  section: selectors.educationSection,
  prefix: 'education-',
  entries,
  onPage: async (ctx, panel) => same(`${await valueOf(ctx, panel, 'school')}|${await valueOf(ctx, panel, 'degree')}`),
  wanted: (entry) => same(`${entry.school}|${entry.degree ?? ''}`),
  async fillPanel(ctx, root, panel, entry, index) {
    const key = (field: string) => `education[${index}].${field}`;
    const degree = entry.degree
      ? [await fillDropdown(ctx, root, { key: key('degree'), button: within(panel, byId('degree')), value: entry.degree })]
      : [];
    return [
      ...await text(ctx, panel, 'school', key('school'), entry.school),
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
  fillPanel: (ctx, _root, panel, url, index) => text(ctx, panel, 'url', `websites[${index}].url`, url),
});

/** The resume file, if it exists: the loader's `resumePath`, else `resume` as given. */
async function resumeFile(profile: Profile & { resumePath?: string }): Promise<string | undefined> {
  const file = profile.resumePath ?? (profile.resume && path.resolve(profile.resume));
  return file && await access(file).then(() => file, () => undefined);
}

/**
 * After the upload, Workday's parser fills entries in by itself. Wait for it to stop (the step is
 * no longer busy and the number of entries has held still), so nothing is filled that it can overwrite.
 */
async function parsed(ctx: FillContext, root: Root, entries: Locator): Promise<void> {
  const page = locate(root, marker);
  await settles(ctx, async () => await page.getAttribute('aria-busy') !== 'true');
  let last = -1;
  await settles(ctx, async () => {
    const now = await entries.count();
    const held = now === last;
    last = now;
    await sleep(quietMs);
    return held;
  });
}

async function uploadResume({ root, fill, profile }: StepContext): Promise<FieldStatus[]> {
  const input = locate(root, selectors.resumeInput);
  if (await input.count() === 0) return [];
  const file = await resumeFile(profile);
  if (!file) return [skipped(fill, 'resume', 'no resume file')];
  const status = await fillFile(fill, { key: 'resume', input, file, confirmation: locate(root, selectors.resumeShown) });
  if (status.status === 'filled') {
    await parsed(fill, root, locate(root, marker).locator('[data-automation-id^="workExperience-"], [data-automation-id^="education-"]'));
  }
  return [status];
}

/** Each skill is its own field: the ones the option list has are filled, the rest are reported skipped. */
async function fillSkills({ root, fill, profile }: StepContext): Promise<FieldStatus[]> {
  const section = locate(root, selectors.skillsSection);
  if (await section.count() === 0) return [];
  const chips = section.locator(`[data-automation-id="${common.selectedItem.automationId}"]`);
  const wanted = profile.skills.map(same);
  // What the parser added and the profile does not list goes: the profile wins.
  for (let at = await chips.count() - 1; at >= 0; at--) {
    const chip = chips.nth(at);
    if (wanted.includes(same(await chip.locator('span').first().innerText()))) continue;
    await fill.guard(within(chip, selectors.removePill), { kind: 'click' });
  }
  const fields: FieldStatus[] = [];
  for (const [index, skill] of profile.skills.entries()) {
    fields.push(await fillMultiselect(fill, {
      key: `skills[${index}]`,
      input: within(section, selectors.skillsInput),
      listbox: within(section, common.popupOptions),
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
