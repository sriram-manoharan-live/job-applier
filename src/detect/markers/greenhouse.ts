import type { Marker } from './types.ts';

export const greenhouse: Marker = {
  name: 'Greenhouse',
  selectors: ['form#application-form.application--form', 'form#application_form'],
  embed: ['#grnhse_app', 'iframe#grnhse_iframe'],
};
