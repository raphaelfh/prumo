/**
 * Words shared by the Extraction and Quality lists and dashboards: an item is
 * an article, whichever tool reads it. What only one of them says is in
 * `extraction.ts` and `qa.ts`.
 */
export const hitl = {
  // Status of an article: the stage, and before consensus only the reader's own work.
  statusLegend: 'What the statuses mean',
  statusOpen: 'Not finished yet',
  statusOpenHint: 'The team is not done with this article. You can read its answers once it is published.',
  statusTodo: 'To do',
  statusTodoHint: 'You have not answered anything in this article yet.',
  statusInProgress: 'In progress',
  statusInProgressHint: 'You have started. The number is the share of the required questions you have answered.',
  statusFinished: 'You finished',
  statusFinishedHint: 'You have finished your part. The line below it says what comes next, and who does it.',
  nextPublish: 'Next: you publish it',
  nextConsensus: 'Next: you start consensus',
  nextManager: 'Next: a manager or a consensus member compares',
  yourUnansweredOne: '1 required question without your answer',
  yourUnansweredMany: '{{n}} required questions without your answer',
  unansweredOne: '1 required question without an answer',
  unansweredMany: '{{n}} required questions without an answer',
  statusReady: 'Ready to compare',
  statusReadyHint: 'Everybody has finished. Open the article and start consensus to compare the answers.',
  statusConsensus: 'In consensus',
  statusConsensusHint: 'The answers are being compared, and the final ones are being chosen.',
  statusPublished: 'Published',
  statusPublishedHint: 'The final answers are ready to use and to export.',

  // Dashboard. The first tile names the set it counts.
  dashboardIncluded: 'Included articles',
  dashboardAll: 'All articles in the project',
  dashboardExternal: 'Articles selected elsewhere',
  dashboardLeft: 'Still to do',
  dashboardLeftHint: 'Not in consensus yet',
  dashboardShare: '{{n}}% of the articles',
  dashboardWhere: 'Where the articles are',
  dashboardOwnNote: 'For articles that are not in consensus yet, this shows only your own work.',
  dashboardReadyNote: 'For articles that are not in consensus yet, this shows your own work, and which articles everybody has finished.',

  // Nothing to show, and why
  loading: 'Loading',
  noArticlesTitle: 'No articles here yet',
  noArticlesDesc: 'Add articles to the project. They then appear in this list.',
  noArticlesAction: 'Go to Articles',
  tryAgainBody: 'Check your connection and try again.',
  articlesError: 'The articles could not be loaded. Check your connection and try again.',
  progressError: 'The progress could not be loaded. Check your connection and try again.',
  roleErrorTitle: 'Could not check your role',
  roleErrorBody: 'We could not read what you may do in this project. Check your connection and try again.',
} as const;
