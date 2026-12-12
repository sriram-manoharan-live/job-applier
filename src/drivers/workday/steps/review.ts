import { byId, common } from '../selectors.ts';
import type { WorkdayStep } from './types.ts';

/**
 * Terminal, in dry-run and live alike: the navigator yields `review` at this step's marker and
 * never fills it or clicks its footer button, which reads "Submit" and is the candidate's alone (R15).
 */
const step: WorkdayStep = {
  name: 'review',
  order: 6,
  marker: byId('applyFlowReviewPage'),
  selectors: { submit: common.next },
  terminal: true,
  fill: () => Promise.reject(new Error('The Workday review step is never filled')),
};

export default step;
