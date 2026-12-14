import type { Marker } from './types.ts';

// `data-automation-id` alone is used well beyond Workday, so only its page roots count.
export const workday: Marker = {
  name: 'Workday',
  selectors: [
    '[data-automation-id="jobPostingPage"]',
    '[data-automation-id="jobPostingHeader"]',
    '[data-automation-id="applyFlowPage"]',
    '[data-automation-id="applyAdventurePage"]',
    '[data-automation-id="adventureButton"]',
  ],
};
