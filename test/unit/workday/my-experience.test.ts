import { describe, expect, it } from 'vitest';
import myExperience, { plan } from '../../../src/drivers/workday/steps/my-experience.ts';

describe('plan: what to keep, overwrite, delete and add', () => {
  it('keeps entries that match and does nothing else', () => {
    expect(plan(['a', 'b'], ['b', 'a'])).toEqual({ assign: [1, 0], remove: [] });
  });

  it('deletes a duplicate the parser made, keeping the first', () => {
    expect(plan(['a', 'a', 'b'], ['a', 'b'])).toEqual({ assign: [0, 2], remove: [1] });
  });

  it('overwrites stale entries for wanted entries that have no home, then adds the rest', () => {
    expect(plan(['stale'], ['a', 'b'])).toEqual({ assign: [0, undefined], remove: [] });
  });

  it('deletes stale entries nobody needs, last first', () => {
    expect(plan(['x', 'a', 'y'], ['a'])).toEqual({ assign: [1], remove: [2, 0] });
  });

  it('empties the page when nothing is wanted, and adds everything to an empty page', () => {
    expect(plan(['a', 'b'], [])).toEqual({ assign: [], remove: [1, 0] });
    expect(plan([], ['a', 'b'])).toEqual({ assign: [undefined, undefined], remove: [] });
  });

  it('gives a wanted identity listed twice one entry each', () => {
    expect(plan(['a', 'a'], ['a', 'a'])).toEqual({ assign: [0, 1], remove: [] });
  });
});

describe('the My Experience step', () => {
  it('is the second step, found by its own marker', () => {
    expect(myExperience).toMatchObject({ name: 'my-experience', order: 2, marker: { automationId: 'applyFlowMyExpPage' } });
    expect(myExperience.selectors['skillsInput']).toEqual({ automationId: 'skillsPrompt' });
  });
});
