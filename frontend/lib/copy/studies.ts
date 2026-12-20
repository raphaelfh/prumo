/** Copy for related publications: one study, several reports (roadmap spec §5.8). */
export const studies = {
  loadingLabel: 'Loading related publications',
  loadErrorTitle: 'Could not load related publications',
  loadErrorMessage: 'The related publications could not be loaded. Try again.',
  emptyTitle: 'Not linked to a study',
  emptyBody:
    'Reports of one study (an abstract, a protocol, a secondary analysis) can be linked here. Linked reports are not duplicates: each keeps its own screening and extraction.',
  reportsHeading: 'Reports of this study',
  thisReport: 'This report',
  rolePrimary: 'Primary',
  roleSecondary: 'Secondary',
  linkedBy: 'Linked by {{name}} on {{date}}',
  reversedBy: 'Reversed by {{name}} on {{date}}',
  historyHeading: 'History',
  historyEmpty: 'No links were reversed.',
  unknownUser: 'A project member',
  untitled: 'Untitled report',
} as const;
