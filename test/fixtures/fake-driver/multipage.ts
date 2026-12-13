/**
 * A test-only driver for the generic multi-page fixture (../multipage/spa.html): it fills each page
 * by field id from the profile and walks the pages with the shared walker (R47). The real generic
 * driver for unrecognised portals is SRI-80's; this one only gives the walker something to drive.
 */
import { pageFill, walkApplication } from '../../../src/engine/walker/dom.ts';
import type { PageFill } from '../../../src/engine/walker/walker.ts';
import { fillSelect, fillText, type FillContext } from '../../../src/fill/primitives/index.ts';
import { skipped } from '../../../src/fill/primitives/core.ts';
import type { Profile } from '../../../src/profile/index.ts';
import type { AtsDriver, FieldStatus, PendingQuestion, RunContext, StepResult } from '../../../src/types.ts';

/** What each field id is filled with; `undefined` means the profile has nothing for it. */
function valueFor(id: string, profile: Profile): string | undefined {
  const answer = (key: string) => {
    const value = profile.answers[key];
    return typeof value === 'string' ? value : undefined;
  };
  switch (id) {
    case 'fullName': return `${profile.person.firstName} ${profile.person.lastName}`;
    case 'email': return profile.contact.email;
    case 'sponsorship': return profile.workAuthorization?.requiresSponsorship ? 'Yes' : 'No';
    case 'visaType': return answer('current visa type');
    default: return undefined;
  }
}

async function* fillPage(ctx: RunContext, step: string): AsyncIterable<StepResult> {
  const root = ctx.frame ?? ctx.page;
  const profile = ctx.profile as Profile;
  const fill: FillContext = { guard: ctx.guard, step, timeoutMs: 2_000 };
  const fields: FieldStatus[] = [];
  const pending: PendingQuestion[] = [];
  // The repeater: one employer from the profile. An entry already there is reused, never added again (R13).
  const add = root.locator('#add');
  if (await add.isVisible()) {
    if (await root.locator('#entries input').count() === 0) await ctx.guard(add, { kind: 'click' });
    const company = profile.experience[0]?.company;
    const input = root.locator('#employer-1');
    fields.push(company ? await fillText(fill, { key: 'employer-1', input, value: company }) : skipped(fill, 'employer-1', 'no answer'));
  }
  for (const control of await root.locator('#page :is(input, select, textarea):visible').all()) {
    const id = (await control.getAttribute('id'))!;
    if (id.startsWith('employer-')) continue;
    const label = (await root.locator(`label[for="${id}"]`).innerText()).replace(/\s*\*$/, '');
    const required = (await root.locator(`label[for="${id}"]`).innerText()).endsWith('*');
    const value = valueFor(id, profile);
    if (value === undefined) {
      if (required) pending.push({ key: label, label, type: 'text', required: true });
      else fields.push({ ...skipped(fill, id, 'no answer'), label });
      continue;
    }
    const tag = await control.evaluate((node) => node.tagName);
    const status = tag === 'SELECT'
      ? await fillSelect(fill, { key: id, select: control, value })
      : await fillText(fill, { key: id, input: control, value });
    fields.push({ ...status, label });
  }
  if (pending.length > 0) yield { kind: 'needs-input', step, questions: pending };
  else yield { kind: 'filled', step, fields };
}

export function multipageDriver(timeoutMs = 3_000): AtsDriver & { fills: string[] } {
  const fills: string[] = [];
  const steps = (ctx: RunContext) => walkApplication(ctx, (page): Promise<PageFill> => {
    fills.push(page.key);
    return pageFill(fillPage(ctx, page.key));
  }, { label: 'Fixture', timeoutMs, idleMs: 300 });
  return {
    ats: 'greenhouse',
    matches: () => true,
    confirm: async () => true,
    steps,
    dangerousActions: [{ class: 'submit', role: 'button', name: /^(submit application|absenden)$/i }],
    verificationSenders: [],
    fills,
  };
}
