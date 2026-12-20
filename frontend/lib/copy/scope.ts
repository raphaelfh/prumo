/** Copy for the review scope shared by Extraction, Quality, export and AI batches (roadmap spec §5.4). */
export const scope = {
  groupAria: 'Articles in scope',
  included: 'Included reports',
  all: 'All articles',
  reportCount: '{{n}} reports',
  reportCountOne: '1 report',
  exportableCount: '{{m}} with exportable results',
  loading: 'Loading the review scope',
  errorTitle: 'Could not load the review scope',
  errorBody: 'Which reports are included could not be read.',
  forbiddenBody: 'You do not have access to this project.',
  showAll: 'Show all articles',
  unconfiguredNote: 'Screening is not set up, so every article is shown.',
  unconfiguredLink: 'Set up screening',
  emptyTitle: 'No reports are included yet',
  emptyBody: 'Reports appear here once screening includes them.',
  emptyAwaiting: '{{n}} awaiting full text.',
} as const;
