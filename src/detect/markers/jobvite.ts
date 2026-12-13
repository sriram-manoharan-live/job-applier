import type { Marker } from './types.ts';

// Employer pages wrap their embed in `.jv-careersite`, so only the form itself is an application. The form has no class of its own; `form.jv-form` is the empty
// "paste your resume" box, so the form is the one holding questions.
export const jobvite: Marker = {
  name: 'Jobvite',
  selectors: ['form:has(.jv-form-field)'],
  embed: ['.jv-careersite', 'iframe.jv-careersite-iframe'],
};
