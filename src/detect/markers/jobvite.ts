import type { Marker } from './types.ts';

// Specific `jv-` roots; an arbitrary `jv-` class is not enough.
export const jobvite: Marker = {
  name: 'Jobvite',
  selectors: ['.jv-careersite', '.jv-page-content', 'form.jv-form'],
};
