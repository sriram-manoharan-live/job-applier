import { describe, expect, it } from 'vitest';
import { freshErrors, identifyPage, isFinalPage, pageChanged, slug, type PageSnapshot } from '../../../src/engine/walker/identify.ts';
import { waitForChange } from '../../../src/engine/walker/transition.ts';

const snapshot = (overrides: Partial<PageSnapshot> = {}): PageSnapshot => ({
  url: 'https://jobs.example/apply', heading: 'Contact details', indicator: { text: '' }, markers: [], review: false,
  fields: ['name'], buttons: [{ name: 'Next', index: 0 }], busy: false, errors: [], signedOut: false, ...overrides,
});

describe('[R47] page identification', () => {
  it('names a page by its heading, with the step number in front', () => {
    expect(identifyPage(snapshot())).toEqual({ key: 'contact-details' });
    expect(identifyPage(snapshot({ indicator: { text: 'Step 2 of 4', current: 2, total: 4 } }))).toEqual({
      key: '2-contact-details',
    });
  });

  it('falls back to the page marker, the hash route, the path, then "page"', () => {
    expect(identifyPage(snapshot({ heading: '', markers: ['applyFlowMyInfoPage'] })).key).toBe('applyflowmyinfopage');
    expect(identifyPage(snapshot({ heading: '', url: 'https://x.example/app#/questions' })).key).toBe('page-questions');
    expect(identifyPage(snapshot({ heading: '', url: 'https://x.example/careers/apply.html' })).key).toBe('apply');
    expect(identifyPage(snapshot({ heading: '', url: 'not a url' })).key).toBe('page');
    expect(identifyPage(snapshot({ heading: '', url: 'https://x.example/' })).key).toBe('page');
  });

  it('makes names safe for files and state', () => {
    expect(slug('  Étape 3 — Questions & Réponses!  ')).toBe('etape-3-questions-reponses');
    expect(slug('x'.repeat(59) + ' tail')).toBe('x'.repeat(59));
  });

  it('knows the last page by a review summary, by "step N of N" or by a send-only button set', () => {
    expect(isFinalPage(snapshot({ review: true }))).toBe(true);
    expect(isFinalPage(snapshot({ indicator: { text: 'Step 4 of 4', current: 4, total: 4 } }))).toBe(true);
    expect(isFinalPage(snapshot({ buttons: [{ name: 'Back', index: 0 }, { name: 'Submit application', index: 1 }] }))).toBe(true);
  });

  it('never takes a page that can still go forward for the last one, whatever its buttons say', () => {
    expect(isFinalPage(snapshot())).toBe(false);
    expect(isFinalPage(snapshot({ buttons: [{ name: 'Submit', index: 0 }, { name: 'Next', index: 1 }] }))).toBe(false);
    expect(isFinalPage(snapshot({ buttons: [{ name: 'Apply', index: 0 }, { name: 'Continue to partner site', index: 1 }] }))).toBe(false);
    expect(isFinalPage(snapshot({ buttons: [{ name: 'Submit', index: 0, disabled: true }] }))).toBe(false);
    expect(isFinalPage(snapshot({ buttons: [{ name: 'Next', index: 0, disabled: true }, { name: 'Send verification code', index: 1 }] }))).toBe(false);
    expect(isFinalPage(snapshot({ indicator: { text: 'Step 1 of 1', current: 1, total: 1 } }))).toBe(false);
    expect(isFinalPage(snapshot({ indicator: { text: 'Step 2 of 4', current: 2, total: 4 } }))).toBe(false);
  });
});

describe('[R47] telling a page change', () => {
  it('sees a new address, hash, step, heading, marker or review summary', () => {
    const before = snapshot();
    expect(pageChanged(before, snapshot())).toBe(false);
    expect(pageChanged(before, snapshot({ url: 'https://jobs.example/apply#/2' }))).toBe(true);
    expect(pageChanged(before, snapshot({ indicator: { text: 'Step 2 of 4' } }))).toBe(true);
    expect(pageChanged(before, snapshot({ heading: 'Experience' }))).toBe(true);
    expect(pageChanged(before, snapshot({ markers: ['applyFlowMyExpPage'] }))).toBe(true);
    expect(pageChanged(before, snapshot({ review: true }))).toBe(true);
  });

  it("sees the old page's fields detach, but not a page that only gains fields", () => {
    expect(pageChanged(snapshot({ fields: ['a', 'b'] }), snapshot({ fields: ['c'] }))).toBe(true);
    expect(pageChanged(snapshot({ fields: ['a'] }), snapshot({ fields: ['a', 'follow-up'] }))).toBe(false);
    expect(pageChanged(snapshot({ fields: [] }), snapshot({ fields: ['c'] }))).toBe(false);
  });

  it('keeps only the errors not marked stale', () => {
    expect(freshErrors(snapshot({ errors: [
      { key: 'a', message: 'Old', stale: true }, { key: 'b', message: 'New', stale: false },
    ] }))).toEqual([{ key: 'b', message: 'New' }]);
  });
});

describe('[R47] waiting for the page to answer Next', () => {
  /** A fake page that shows each snapshot in turn (the last one stays), on a fake clock. */
  function page(...shown: (PageSnapshot | Error)[]) {
    let time = 0;
    let at = 0;
    return {
      read: async () => {
        const next = shown[Math.min(at++, shown.length - 1)]!;
        if (next instanceof Error) throw next;
        return next;
      },
      options: { timeoutMs: 1_000, pollMs: 100, now: () => time, wait: async (ms: number) => { time += ms; } },
      reads: () => at,
    };
  }

  it('answers changed once the spinner is gone and the page moved', async () => {
    const after = snapshot({ heading: 'Experience' });
    const fake = page(snapshot({ busy: true, heading: 'Experience' }), new Error('navigating'), after);
    expect(await waitForChange(fake.read, snapshot(), fake.options)).toEqual({ kind: 'changed', after });
    expect(fake.reads()).toBe(3);
  });

  it('answers with fresh errors once two reads in a row show them', async () => {
    const fake = page(snapshot(), snapshot({ errors: [{ key: 'email', message: 'Required', stale: false }] }));
    expect(await waitForChange(fake.read, snapshot(), fake.options)).toEqual({
      kind: 'errors', errors: [{ key: 'email', message: 'Required' }],
    });
    expect(fake.reads()).toBe(3);
  });

  it('takes an alert shown just before the page changes as no error', async () => {
    const after = snapshot({ heading: 'Experience' });
    const fake = page(snapshot({ errors: [{ key: 'validation', message: 'Progress saved', stale: false }] }), after);
    expect(await waitForChange(fake.read, snapshot(), fake.options)).toEqual({ kind: 'changed', after });
  });

  it('takes errors the page settled on at the deadline, stale or not', async () => {
    const fake = page(snapshot({ errors: [{ key: 'email', message: 'Required', stale: true }] }));
    expect(await waitForChange(fake.read, snapshot(), fake.options)).toEqual({
      kind: 'errors', errors: [{ key: 'email', message: 'Required' }],
    });
    expect(fake.reads()).toBe(11);
  });

  it('answers same when nothing changed, and when the page could not be read at all', async () => {
    const still = page(snapshot());
    expect(await waitForChange(still.read, snapshot(), still.options)).toEqual({ kind: 'same' });
    const broken = page(new Error('gone'));
    expect(await waitForChange(broken.read, snapshot(), broken.options)).toEqual({ kind: 'same' });
  });

  it('gives a change of address alone the grace window for the content to follow', async () => {
    const moved = snapshot({ url: 'https://jobs.example/apply#/2' });
    const after = snapshot({ url: 'https://jobs.example/apply#/2', heading: 'Experience' });
    const lagging = page(moved, moved, after);
    expect(await waitForChange(lagging.read, snapshot(), { ...lagging.options, addressOnlyGraceMs: 500 })).toEqual({ kind: 'changed', after });
    expect(lagging.reads()).toBe(3);
  });

  it('takes an address change that the content never follows as a change once the grace is over', async () => {
    const moved = snapshot({ url: 'https://jobs.example/apply#/2' });
    const still = page(moved);
    expect(await waitForChange(still.read, snapshot(), { ...still.options, addressOnlyGraceMs: 300 })).toEqual({ kind: 'changed', after: moved });
    const short = page(moved);
    expect(await waitForChange(short.read, snapshot(), { ...short.options, timeoutMs: 200, addressOnlyGraceMs: 5_000 })).toEqual({ kind: 'changed', after: moved });
  });

  it('restarts the grace when the address change is undone', async () => {
    const moved = snapshot({ url: 'https://jobs.example/apply#/2' });
    const fake = page(moved, snapshot(), moved);
    expect(await waitForChange(fake.read, snapshot(), { ...fake.options, addressOnlyGraceMs: 150 })).toEqual({ kind: 'changed', after: moved });
  });

  it('waits in real time by default', async () => {
    const after = snapshot({ heading: 'Next page' });
    let reads = 0;
    const read = async () => (++reads > 1 ? after : snapshot());
    expect(await waitForChange(read, snapshot(), { timeoutMs: 500, pollMs: 10 })).toEqual({ kind: 'changed', after });
  });
});

describe('[R48] the last page under a driver spec\'s button names', () => {
  it('is the one whose only way on is the spec\'s final button', () => {
    const page = snapshot({ buttons: [{ name: 'Lodge it', index: 0 }] });
    expect(isFinalPage(page)).toBe(false);
    expect(isFinalPage(page, { final: ['Lodge it'] })).toBe(true);
    expect(isFinalPage(snapshot({ buttons: [{ name: 'Lodge it', index: 0 }, { name: 'Onward', index: 1, disabled: true }] }),
      { final: ['Lodge it'], advance: ['Onward'] })).toBe(false);
  });
});
