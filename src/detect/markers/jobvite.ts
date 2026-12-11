import type { Marker } from './types.ts';

// Specific `jv-` roots; an arbitrary `jv-` class is not enough.
export const jobvite: Marker = {
  ats: 'jobvite',
  selectors: ['.jv-careersite', '.jv-page-content', 'form.jv-form'],
};
