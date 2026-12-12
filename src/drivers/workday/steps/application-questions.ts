import { answerFor, fillFields } from '../fields.ts';
import { byId, containerPrefix, locate } from '../selectors.ts';
import type { WorkdayStep } from './types.ts';

const marker = byId('applyFlowPrimaryQuestionsPage');

/**
 * The tenant's own questionnaire: whatever fields the page shows, each answered from the profile by
 * its label (synonyms, then `profile.answers`). Required ones with no answer are asked for, never guessed.
 */
const step: WorkdayStep = {
  name: 'application-questions',
  order: 3,
  marker,
  selectors: {},
  async fill(context) {
    const containers = await locate(context.root, marker).locator(`[data-automation-id^="${containerPrefix}"]`).all();
    return await fillFields(context, containers.map((container) => ({
      container, value: (label) => answerFor(label, context.profile),
    })));
  },
};

export default step;
