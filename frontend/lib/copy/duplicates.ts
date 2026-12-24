/** Copy for duplicate review (screening workspace S2). */
export const duplicates = {
  tabDuplicates: 'Duplicates',

  // Pair list
  panelToggle: 'Pair details',
  loadError: 'Could not load duplicates',
  viewOpen: 'Open',
  viewExact: 'Exact',
  viewPossible: 'Possible',
  viewResolved: 'Resolved',
  colTitle: 'Title',
  colMatch: 'Match',
  colSources: 'Sources',
  colYear: 'Year',
  matchPmid: 'PMID',
  matchDoiTitle: 'DOI + title',
  matchTitle: 'Same title',
  matchDoiOnly: 'Same DOI, different title',
  matchSimilarTitle: 'Similar title',
  noOpenPairs: 'No open pairs',
  noResolvedPairs: 'No resolved pairs',
  merged: 'Merged',
  markedDistinct: 'Marked not duplicates',

  // The project's duplicate check
  checking: 'Checking {{n}} records for duplicates.',
  checkingOne: 'Checking 1 record for duplicates.',
  checkFailed: 'The duplicate check did not finish.',
  checkRetry: 'Retry',

  // Compare panel
  fieldTitle: 'Title',
  fieldAuthors: 'Authors',
  fieldYear: 'Year',
  fieldJournal: 'Journal',
  fieldDoi: 'DOI',
  fieldPmid: 'PMID',
  fieldSource: 'Source',
  fieldPdf: 'PDF',
  fieldScreening: 'Screening work',
  decisionsCount: '{{n}} decisions',
  decisionsCountOne: '1 decision',
  yes: 'Yes',
  no: 'No',
  differs: 'Differs',
  keep: 'Keep',
  keepSide: 'Keep record {{n}}: "{{title}}"',
  merge: 'Merge, keep selected',
  notDuplicates: 'Not duplicates',
  skip: 'Skip',
  undo: 'Undo',
  setAsideWarning:
    "{{removed}}'s title/abstract decisions ({{n}}) are set aside; {{kept}} will need screening",
  resolvedMerged: 'Merged by {{name}} · {{date}}',
  resolvedByRule: 'Removed by rule · {{date}}',
  resolvedDistinct: 'Marked not duplicates by {{name}} · {{date}}',

  // Failures
  errHasReviewWork: 'This record already has full-text or extraction work, so keep it instead.',
  bothHaveReviewWork: 'Both records have review work: mark them Not duplicates or leave the pair open.',
  errKeptIsRemoved: 'The record you chose to keep was already removed as a duplicate.',
  errForbidden: 'Only project managers can do this',
  errGeneric: 'Something went wrong. Try again.',

  // "Enroll anyway?" prompt on the enroll buttons
  enrollAnywayTitle: 'Enroll anyway?',
  enrollAnywayBody: '{{n}} possible duplicates not reviewed.',
  enrollAnywayBodyOne: '1 possible duplicate not reviewed.',
  enrollAnywayConfirm: 'Enroll anyway',
  reviewDuplicates: 'Review duplicates',
} as const;
