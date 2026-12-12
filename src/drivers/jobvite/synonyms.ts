import { defaultTables, mergeSynonyms, type SynonymEntry } from '../../fill/match/index.ts';

/** Wordings Jobvite forms use that the shared table does not already know. */
export const jobviteSynonyms: readonly SynonymEntry[] = [
  { path: 'address.line1', labels: ['Address'] },
  { path: 'voluntary.race', labels: ['Ethnicity'] },
  {
    path: 'workAuthorization.authorizedUS',
    labels: [
      'Are you legally eligible to work in the United States?',
      'Are you eligible to work in the United States?',
    ],
  },
];

export const jobviteTables = mergeSynonyms(defaultTables, jobviteSynonyms);
