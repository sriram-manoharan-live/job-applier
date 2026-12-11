import type { Marker } from './types.ts';

export const ashby: Marker = {
  name: 'Ashby',
  selectors: [
    '#root [class*="ashby-job-posting-"]',
    '#root [class*="ashby-application-form-"]',
  ],
};
