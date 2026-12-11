import type { Marker } from './types.ts';

// Employer pages wrap their embed in `.jv-careersite`, so only the form itself is an application.
export const jobvite: Marker = {
  name: 'Jobvite',
  selectors: ['form.jv-form'],
  embed: ['.jv-careersite'],
};
