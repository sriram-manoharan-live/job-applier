import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadDriver, loadDrivers } from '../../../src/drivers/registry.ts';
import { StepMarkerMissing, StepNotImplemented } from '../../../src/drivers/workday/errors.ts';
import { markStale, withErrors } from '../../../src/drivers/workday/navigator.ts';
import { chooseOption } from '../../../src/drivers/workday/fields.ts';
import { loadSteps } from '../../../src/drivers/workday/steps/index.ts';
import { notImplemented, type StepContext } from '../../../src/drivers/workday/steps/types.ts';

const root = fileURLToPath(new URL('../../..', import.meta.url));
// R14: account, My Information, My Experience, Application Questions, Voluntary Disclosures, Self Identify, Review.
// `start` is the "Start Your Application" chooser that current tenants show first (SRI-96).
const r14 = [
  'start', 'account', 'my-information', 'my-experience', 'application-questions', 'voluntary-disclosures', 'self-identify', 'review',
];
const exists = (file: string) => access(path.join(root, file)).then(() => true, () => false);

describe('the Workday step registry', () => {
  it('has a step file and a fixture slot for every R14 step, in flow order', async () => {
    expect((await loadSteps()).map((step) => step.name)).toEqual(r14);
    for (const step of r14) {
      expect(await exists(`src/drivers/workday/steps/${step}.ts`), step).toBe(true);
      expect(await exists(`test/fixtures/workday/steps/${step}.html`), step).toBe(true);
    }
  });

  it('gives every step its own marker and keeps the selectors in its own map', async () => {
    const steps = await loadSteps();
    expect(new Set(steps.map((step) => step.marker.automationId)).size).toBe(steps.length);
    const mine = steps.find((step) => step.name === 'my-information')!;
    expect(mine.selectors['phoneNumber']).toEqual({ automationId: 'phone-number' });
  });

  it('is found by the driver registry without a central list', async () => {
    expect((await loadDrivers()).get('workday')).toMatchObject({ ats: 'workday' });
    await expect(loadDriver('workday')).resolves.toMatchObject({ verificationSenders: [] });
  });

  it('fails loudly for each step nobody has written yet, naming it', async () => {
    const context = {} as StepContext;
    // Every step is written now; the placeholder still fails loudly for a step a later ticket adds.
    const written = new Set(r14);
    for (const step of (await loadSteps()).filter((s) => !written.has(s.name))) {
      await expect(step.fill(context)).rejects.toThrow(`Workday step not implemented: ${step.name}`);
    }
    expect(new StepNotImplemented('x')).toMatchObject({ name: 'StepNotImplemented', step: 'x' });
    expect(new StepMarkerMissing('x', '')).toMatchObject({ message: 'Workday step marker missing: x', step: 'x' });
    await expect(notImplemented('n', 9, { automationId: 'n' }).fill(context)).rejects.toBeInstanceOf(StepNotImplemented);
  });
});

describe('the review step', () => {
  it('is terminal and never filled', async () => {
    const review = (await loadSteps()).find((step) => step.name === 'review')!;
    expect(review).toMatchObject({ terminal: true, selectors: { submit: { automationId: 'bottom-navigation-next-button' } } });
    await expect(review.fill({} as StepContext)).rejects.toThrow('The Workday review step is never filled');
  });
});

describe('choosing among Workday’s long option texts', () => {
  const veteran = ['I am not a protected veteran', 'I identify as one or more of the classifications of protected veteran', "I don't wish to answer"];
  const disability = [
    'Yes, I have a disability, or have had one in the past',
    'No, I do not have a disability and have not had one in the past', 'I do not want to answer',
  ];

  it.each([
    ['No', veteran, 'I am not a protected veteran'],
    ['Yes', veteran, 'I identify as one or more of the classifications of protected veteran'],
    ['Decline', veteran, 'Decline'],
    ['Yes', disability, disability[0]],
    ['No', disability, disability[1]],
    ['Decline', ['Male', 'Female', 'Not Declared'], 'Not Declared'],
    ['Asian', ['Asian (Not Hispanic or Latino)', 'White (Not Hispanic or Latino)'], 'Asian (Not Hispanic or Latino)'],
    ['Decline', ['Male', 'Female', 'Not Declared', 'Decline to say'], 'Decline to say'],
  ])('turns %s into the option that says it', (value, options, expected) => {
    expect(chooseOption(value, options)).toBe(expected);
  });

  it('leaves a value alone that nothing fits or that fits two options', () => {
    expect(chooseOption('Sometimes', disability)).toBe('Sometimes');
    expect(chooseOption('Yes', ['Yes, one', 'Yes, two'])).toBe('Yes');
    expect(chooseOption('Decline', ['Not Declared', 'Declined by me', 'Prefer not to say'])).toBe('Decline');
    expect(chooseOption('Decline', ['Not Declared', 'Do not wish to say'])).toBe('Decline');
  });
});

describe('loading steps from a directory', () => {
  let directory: string;
  beforeEach(async () => { directory = await mkdtemp(path.join(tmpdir(), 'ja-wd-steps-')); });
  afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

  const step = (name: string, order = 1, marker = name) => `export default { name: '${name}', order: ${order},
    marker: { automationId: '${marker}' }, selectors: {}, fill: async () => ({ fields: [] }) };\n`;

  it('sorts by order and ignores index, types, directories and other files', async () => {
    await writeFile(path.join(directory, 'b.ts'), step('b', 2));
    await writeFile(path.join(directory, 'a.ts'), step('a', 1));
    await writeFile(path.join(directory, 'index.ts'), 'throw new Error("not a step");\n');
    await writeFile(path.join(directory, 'types.ts'), 'throw new Error("not a step");\n');
    await writeFile(path.join(directory, 'notes.md'), '');
    await mkdir(path.join(directory, 'nested.ts'));
    expect((await loadSteps(directory)).map((s) => s.name)).toEqual(['a', 'b']);
  });

  it.each([
    ['a wrong name', "export default { name: 'z', order: 1, marker: { automationId: 'a' }, selectors: {}, fill: () => 1 };\n"],
    ['no default export', 'export const a = 1;\n'],
    ['a null export', 'export default null;\n'],
    ['a missing marker', "export default { name: 'a', order: 1, selectors: {}, fill: () => 1 };\n"],
    ['no selectors', "export default { name: 'a', order: 1, marker: { automationId: 'a' }, fill: () => 1 };\n"],
    ['null selectors', "export default { name: 'a', order: 1, marker: { automationId: 'a' }, selectors: null, fill: () => 1 };\n"],
    ['a fractional order', "export default { name: 'a', order: 1.5, marker: { automationId: 'a' }, selectors: {}, fill: () => 1 };\n"],
  ])('rejects a step with %s', async (_why, contents) => {
    await writeFile(path.join(directory, 'a.ts'), contents);
    await expect(loadSteps(directory)).rejects.toThrow('Invalid Workday step: a');
  });

  it('rejects two steps sharing an order or a marker', async () => {
    await writeFile(path.join(directory, 'a.ts'), step('a', 1, 'one'));
    await writeFile(path.join(directory, 'b.ts'), step('b', 1, 'two'));
    await expect(loadSteps(directory)).rejects.toThrow('steps a and b share an order or marker');
    // Another directory: a module re-written at the same path may be served from the import cache.
    const other = await mkdtemp(path.join(tmpdir(), 'workday-steps-'));
    try {
      await writeFile(path.join(other, 'a.ts'), step('a', 1, 'one'));
      await writeFile(path.join(other, 'b.ts'), step('b', 2, 'one'));
      await expect(loadSteps(other)).rejects.toThrow('steps a and b share an order or marker');
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });
});

describe('markStale', () => {
  it('marks every error node it is given', () => {
    const marked: string[] = [];
    const node = { setAttribute: (name: string, value: string) => { marked.push(`${name}=${value}`); } };
    markStale([node, node], 'data-sf-stale');
    expect(marked).toEqual(['data-sf-stale=', 'data-sf-stale=']);
  });
});

describe('withErrors', () => {
  const field = (key: string, status: 'filled' | 'skipped' = 'filled') => ({ key, step: 's', status, label: key });

  it('keeps every message the page showed for one field', () => {
    expect(withErrors([field('a')], [{ key: 'a', message: 'Too short' }, { key: 'a', message: 'Not a number' }], 's'))
      .toEqual([{ key: 'a', step: 's', status: 'mismatch', reason: 'validation error', label: 'Too short; Not a number' }]);
  });

  it('marks the fields the page complained about and adds the ones it could not place', () => {
    expect(withErrors([field('a'), field('b')], [
      { key: 'b', message: 'B is required' }, { key: 'validation', message: 'Something else' },
    ], 's')).toEqual([
      field('a'),
      { key: 'b', step: 's', status: 'mismatch', reason: 'validation error', label: 'B is required' },
      { key: 'validation', step: 's', status: 'mismatch', reason: 'validation error', label: 'Something else' },
    ]);
  });
});
