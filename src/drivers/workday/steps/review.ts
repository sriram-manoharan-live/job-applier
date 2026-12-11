import { byId } from '../selectors.ts';
import { notImplemented } from './types.ts';

// Terminal: the navigator stops at this step's marker and yields `review`; the step's own summary is SRI-55.
export default { ...notImplemented('review', 6, byId('applyFlowReviewPage')), terminal: true };
