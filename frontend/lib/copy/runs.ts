/**
 * UI copy for the shared runs/header library. English only.
 * These strings are consumed by the RunHeader slot components and are
 * namespace-agnostic — they must not reference the extraction namespace
 * so that QA and other consumers can adopt the same header library.
 */
export const runs = {
  // Stage vocabulary (RunStatus chip + status-popover timeline).
  revision: 'Revision',
  stageExtract: 'Extraction',
  stageAssessment: 'Assessment',
  stageConsensus: 'Consensus',
  stageFinalized: 'Finalized',
  stagePending: 'Pending',
  stageCancelled: 'Cancelled',
  // Timeline per-node STATE, appended to each node's accessible name so the
  // state a sighted user reads from the icon is also announced to assistive tech.
  stageStateDone: 'completed',
  stageStateCurrent: 'current step',
  stageStateUpcoming: 'upcoming',
  stageStateLocked: 'locked',
  stageStateCancelled: 'cancelled',
  // Status-popover timeline explainers — two voices (reviewer vs arbitrator).
  stageExplainExtract: 'Fill in your answers independently; other reviewers stay hidden.',
  stageExplainExtractAlone: 'Answer the questions, then publish.',
  stageExplainExtractArbiter: 'Reviewers work independently; start consensus when they are ready.',
  stageExplainConsensus: 'The manager reconciles differences and approves.',
  stageExplainConsensusArbiter: 'Resolve divergences, then approve and publish.',
  stageExplainFinalized: 'Published values, read-only — reopen to edit.',
  stageExplainFinalizedViewer: 'Published values, read-only.',
  // RunStatus chip + popover chrome
  runStatusLabel: 'Run status',
  runStatusChipLabel: 'Run status: {{stage}}',
  chipRequired: '{{done}} of {{total}}',
  chipReadyLabel: '{{done}} of {{total}} reviewers ready',
  chipToResolve: '{{count}} to resolve',
  statusRequiredFields: '{{done}} of {{total}} required fields',
  statusViewDivergence: 'View',
  statusYouReviewAs: 'You review as {{role}}',
  statusRevisionNote: 'This run is a revision of a published version.',
  // PrimaryAction: what the button does, or why it waits
  finishTooltip: 'Tell the team you are done with this article, and open the next one.',
  finishAndPublish: 'Finish and publish',
  finishAndPublishTooltip: 'Publish your answers for this article, and open the next one.',
  finishedTooltip: 'You finished this article. You can still change your answers. Click to open the next article.',
  finishBlocked: 'Required fields still empty: {{count}}.',
  nextGap: 'Next: {{field}}, in {{place}}',
  approveNothingRecorded: 'Nobody has answered yet, so there is nothing to publish. Use More options to reopen the form.',
  approveConflicts: 'Questions with different answers still to settle: {{count}}.',
  nextArticle: 'Next: {{title}}',
  untitledArticle: 'Untitled article',
  backToList: 'You are back at the list of articles.',
  // Questions before a step other people feel (lib/runs/runQuestions)
  reopenRevisionTitle: 'Reopen this article?',
  reopenRevisionEffect: 'The article leaves the export until it is published again.',
  reopenRevisionKeep: 'The form starts empty. Each question shows what was published, and you can keep all of it with one click.',
  reopenRevisionDrop: 'What you do not keep or answer again leaves the article when you publish it again.',
  reopenRevisionConfirm: 'Reopen',
  finishTitle: 'Finish this article?',
  finishPublishTitle: 'Publish this article?',
  finishUnkept: '{{count}} published answers are not in your revision.',
  finishUnkeptOne: '1 published answer is not in your revision.',
  finishEmpty: '{{count}} questions have no answer.',
  finishEmptyOne: '1 question has no answer.',
  finishEmptyToo: '{{count}} other questions have no answer.',
  finishEmptyTooOne: '1 other question has no answer.',
  finishUnkeptEffect: 'What you leave out is no longer part of the article when it is published.',
  finishEffect: 'You can still come back and answer until the answers are compared.',
  finishPublishEffect: 'You can reopen the article later to change your answers.',
  finishKeep: 'Keep them and finish',
  finishWithout: 'Finish without them',
  finishAnyway: 'Finish anyway',
  publishKeep: 'Keep them and publish',
  publishWithout: 'Publish without them',
  publishAnyway: 'Publish anyway',
  showFirstEmpty: 'Show the first empty question',
  goBack: 'Go back',
  // What comes after finishing, and who does it
  afterFinishYou: 'When everybody has finished, open this article again and start consensus.',
  afterFinishManager: 'When everybody has finished, a manager compares the answers and publishes.',
  // Publishing alone, but somebody who left had answered
  answersDifferTitle: 'Somebody else answered this article too',
  answersDifferEffect: 'Some of their answers are different from yours. Choose the final answers, then publish.',
  answersDifferConfirm: 'Choose the final answers',
  startConsensusTitle: 'Start consensus now?',
  startConsensusReady: 'Finished: {{ready}} of {{total}} reviewers.',
  startConsensusEffect: 'Nobody can change their answers after this, unless you reopen the form.',
  finalizeTitle: 'Publish anyway?',
  finalizeDropped: '{{count}} published answers are not in this version. They leave the article when you publish.',
  finalizeDroppedOne: '1 published answer is not in this version. It leaves the article when you publish.',
  finalizeShowDropped: 'Show the first one',
  finalizeConfirm: 'Publish',
  finalizeUnanswered: 'Required questions with no answer: {{count}}.',
  finalizeMissingReviewers: 'Reviewers who answered: {{count}} of {{total}}.',
  finalizeSingleFiller: 'Questions answered by only one person: {{count}}.',
  // Transition label
  finalize: 'Finalize',
  // Reviewers
  reviewersDiffer: '{{count}} differ',
  reviewersReadyHint: '{{done}}/{{total}} ready',
  reviewersOfExpected: '{{count}} of {{required}} reviewers',
  // Status popover (role / blind reveal)
  blindSuffix: 'blind',
  revealedSuffix: 'revealed',
  reveal: 'Reveal reviewers',
  blindExplainer: "You're blind to reviewers' values for this kind.",
  // PanelToggle
  togglePanel: 'Toggle source panel',
  // On a phone, instead of the toggle
  viewSwitch: 'Form or article',
  viewForm: 'Form',
  viewArticle: 'Article',
  // SaveSlot
  saved: 'Saved',
  saving: 'Saving…',
  saveFailed: 'Not saved',
  saveRetry: 'Try again',
  saveFailedElsewhere: 'Your last change on the article you left was not saved.',
  // Menu
  more: 'More options',
  // AIActions (single menu button)
  extractWithAI: 'Extract with AI',
  extractingWithAI: 'Extracting with AI…',
  aiActionsLabel: 'AI actions',
  reviewPendingSuggestions: 'Review {{n}} pending suggestions',
  // Navigation
  articlePrevious: 'Previous article',
  articleNext: 'Next article',
  worklistPositionLabel: 'Article {{n}} of {{m}}',
  worklistChoose: 'Go to article, {{n}} of {{m}}',
  worklistCounter: '{{n}} of {{m}}',
  aiPendingSuggestions: '{{n}} AI suggestions pending',
  compareToggleLabel: 'Compare',
  // Review question drift (header chip)
  reviewQuestionChanged: 'Review question changed',
  reviewQuestionChangedTooltip:
    'This run keeps the review question from its first AI call (revision {{pinned}}). New runs use revision {{current}}.',
  // CommandPalette
  commandTitle: 'Command palette',
  commandPlaceholder: 'Type a command or search…',
  searchArticles: 'Search articles…',
  commandEmpty: 'No results',
  commandActions: 'Actions',
  commandGoToArticle: 'Go to article…',
  viewRunStatus: 'View run status',
  // SidebarToggle (left, mirrors PanelToggle)
  sidebarToggle: 'Toggle navigation',
  // Phone focus-mode hamburger — opens the project navigation drawer.
  // Help dialog ("More options")
  helpButton: 'Help and shortcuts',
  helpTitle: 'Help',
  shortcutsHeading: 'Keyboard shortcuts',
  glossaryHeading: 'Workflow',
  shortcutPalette: 'Command palette',
  shortcutNextPrev: 'Previous / next article',
  shortcutJumpNext: 'Next question with no answer',
  shortcutAiFoundNothing: 'Next question the AI found nothing for',
  shortcutTogglePdf: 'Toggle source panel',
  shortcutSectionNav: 'Collapse / expand sections',
  shortcutSidebar: 'Toggle navigation',
  // SectionNavLayout — the form's section rail toggle
  sectionNavShow: 'Expand sections',
  sectionNavHide: 'Collapse sections',
  shortcutEsc: 'Close dialogs',
  glossaryExtract: 'Extraction — fill the form and review AI suggestions.',
  glossaryAssessment: 'Assessment — answer the signaling questions and review AI suggestions.',
  glossaryConsensus: 'Consensus — reconcile diverging reviewer values.',
  glossaryFinalize: 'Finalize — lock and publish the agreed values.',
  glossaryBlind: 'Blind — you cannot see other reviewers’ values.',
  glossaryDiffer: '"N differ" — fields where reviewers disagree, still unresolved.',

  // Published / read-only state (shared HITLStatusBadges + sub-header banner)
  published: 'Published',
  publishedReadOnlyNotice: 'Published values — read-only. Reopen to edit.',
  publishedReadOnlyNoticeViewer: 'Published values — read-only.',
  reopenForRevision: 'Reopen for revision',
  reopening: 'Reopening…',
  revisionDerivedFrom: 'Derived from a previous version',
  // Reopened article: what was published, beside each question
  publishedBefore: 'Published before: {{value}}',
  publishedKeep: 'Keep',
  publishedKeepLabel: 'Keep the published answer: {{question}}',
  publishedKeepAll: 'Keep all published values ({{count}})',
  // Consensus started: why a reviewer's form is locked
  lockedByConsensusExtraction:
    'Consensus has started, so your answers are locked while they are compared. To change one, ask a manager to reopen the extraction.',
  lockedByConsensusAssessment:
    'Consensus has started, so your answers are locked while they are compared. To change one, ask a manager to reopen the assessment.',
  // A reviewer whose name is not known (yet)
  reviewerUnnamed: 'Reviewer',
} as const;

