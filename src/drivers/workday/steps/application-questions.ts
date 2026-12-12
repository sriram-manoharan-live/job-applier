import { answerFor, fillPage } from '../fields.ts';
import { byId } from '../selectors.ts';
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
    return await fillPage(context, marker, ({ container }) => ({
      container, value: (label) => answerFor(label, context.profile),
    }));
  },
};

export default step;
