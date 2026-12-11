import type { Marker } from './types.ts';

export const ashby: Marker = {
  ats: 'ashby',
  selectors: [
    '#root [class*="ashby-job-posting-"]',
    '#root [class*="ashby-application-form-"]',
  ],
};
