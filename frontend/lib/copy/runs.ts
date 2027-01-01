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
  stageFinalized: 'Published',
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
  stageExplainExtract: 'Answer on your own. You do not see the other reviewers.',
  stageExplainExtractViewer: 'Reviewers answer on their own. You see the answers when they are published.',
  stageExplainExtractAlone: 'Answer the questions, then publish.',
  stageExplainExtractArbiter: 'Reviewers answer on their own. Start consensus when they have finished.',
  stageExplainConsensus: 'A manager or a consensus member settles the differences and publishes the answers.',
  stageExplainConsensusArbiter: 'Settle the differences, then publish.',
  stageExplainFinalized: 'Published answers, read-only. Reopen to change them.',
  stageExplainFinalizedViewer: 'Published answers, read-only.',
  // RunStatus chip + popover chrome
  runStatusLabel: 'Status of this article',
  runStatusChipLabel: 'Status: {{stage}}',
  chipRequired: '{{done}} of {{total}}',
  chipReadyLabel: '{{done}} of {{total}} reviewers finished',
  chipToResolve: '{{count}} to resolve',
  statusRequiredFields: '{{done}} of {{total}} required questions',
  statusViewDivergence: 'View',
  statusYourRole: 'Your role: {{role}}',
  statusRevisionNote: 'The answers of this article were published before, then reopened.',
  // PrimaryAction: what the button does, or why it waits
  finishTooltip: 'Tell the team you are done with this article, and open the next one.',
  finishAndPublish: 'Finish and publish',
  finishAndPublishTooltip: 'Publish your answers for this article, and open the next one.',
  finishedTooltip: 'You finished this article. You can still change your answers. Click to open the next article.',
  finishShort: 'Finish',
  finishedShort: 'Finished',
  finishBlocked: 'Required questions still empty: {{count}}.',
  nextGap: 'Next: {{field}}, in {{place}}',
  approveNothingRecorded: 'Nobody has answered yet, so there is nothing to publish. Use More options to send the article back to its reviewers.',
  approveConflicts: 'Questions with different answers still to settle: {{count}}.',
  nextArticle: 'Next: {{title}}',
  untitledArticle: 'Untitled article',
  nothingLeft: 'Nothing is left for you to do in this list.',
  goToOverview: 'Go to the Overview',
  backToList: 'You are back at the list of articles.',
  // Questions before a step other people feel (lib/runs/runQuestions)
  reopenRevisionTitle: 'Reopen this article?',
  reopenRevisionEffect: 'The article leaves the export until it is published again.',
  reopenRevisionKeep: 'The form starts empty. Each question shows what was published, and you can keep all of it with one click.',
  reopenRevisionDrop: 'What nobody keeps or answers again leaves the article when it is published again.',
  finishTitle: 'Finish this article?',
  finishPublishTitle: 'Publish this article?',
  finishUnkept: '{{count}} published answers are not in your revision:',
  finishUnkeptOne: '1 published answer is not in your revision:',
  finishEmpty: '{{count}} questions have no answer:',
  finishEmptyOne: '1 question has no answer:',
  finishEmptyToo: '{{count}} other questions have no answer:',
  finishEmptyTooOne: '1 other question has no answer:',
  questionAt: '{{field}} ({{place}})',
  andMore: 'and {{count}} more',
  finishRequired: 'You cannot finish without an answer to these required questions. Keep what was published, or answer them again:',
  finishRequiredOne: 'You cannot finish without an answer to this required question. Keep what was published, or answer it again:',
  publishRequired: 'You cannot publish without an answer to these required questions. Keep what was published, or answer them again:',
  publishRequiredOne: 'You cannot publish without an answer to this required question. Keep what was published, or answer it again:',
  publishNothing: 'Answer at least one question before you publish.',
  finishUnkeptEffect: 'What you leave out is no longer part of the article when it is published.',
  finishUnkeptTeamEffect: 'If nobody answers them, they leave the article when it is published.',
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
  everybodyFinished: 'Everybody has finished this article, so you can start consensus now.',
  afterFinishManager: 'When everybody has finished, a manager or a consensus member compares the answers and publishes.',
  // Two people settle the same question
  settledMeanwhileTitle: 'This question was settled meanwhile',
  settledMeanwhileNow: 'Settled as: {{value}}',
  settledMeanwhileReason: 'Rationale: {{reason}}',
  settledMeanwhileYours: 'Your answer: {{value}}',
  settledMeanwhileUseMine: 'Use my answer',
  settledMeanwhileKeep: 'Keep it as settled',
  // A step refused
  stepRoleChanged: 'Your role in this project changed, or you are no longer in it. Ask a manager.',
  // A step refused when the person had already opened another article
  stepFailedElsewhere: 'The last step in the article you left did not go through. Open it again to go on.',
  // Nobody else can answer now, but somebody did
  othersLeftTitle: 'Somebody else worked on this article too',
  othersLeftEffect: 'They can no longer answer here, but their work is kept. Compare it with yours, choose the final answers, then publish.',
  startConsensusTitle: 'Start consensus now?',
  startConsensusReady: 'Finished: {{ready}} of {{total}} reviewers.',
  startConsensusEffect: 'Nobody can change their answers after this, unless you reopen the form.',
  finalizeTitle: 'Publish anyway?',
  finalizeUnused: '{{count}} answers you wrote are not used yet, and are lost when you publish.',
  finalizeUnusedOne: '1 answer you wrote is not used yet, and is lost when you publish.',
  finalizeDropped: '{{count}} published answers are not in this version. They leave the article when you publish.',
  finalizeDroppedOne: '1 published answer is not in this version. It leaves the article when you publish.',
  finalizeShowDropped: 'Show the first one',
  finalizeUnanswered: 'Required questions with no answer: {{count}}.',
  finalizeMissingReviewers: 'Reviewers who answered: {{count}} of {{total}}.',
  finalizeSingleFiller: 'Questions answered by only one person: {{count}}.',
  // Reviewers
  reviewersDiffer: '{{count}} differ',
  reviewersReadyHint: '{{done}}/{{total}} finished',
  reviewersAnswered: '{{count}} of {{required}} reviewers answered',
  // Status popover (role / blind reveal)
  blindSuffix: 'blind',
  reveal: 'Reveal reviewers',
  blindExplainer: 'You do not see the answers of other reviewers.',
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
    'This article keeps the review question of its first AI reading (version {{pinned}}). Articles started now use version {{current}}.',
  // CommandPalette
  commandTitle: 'Command palette',
  commandPlaceholder: 'Type a command or search…',
  searchArticles: 'Search articles…',
  commandEmpty: 'No results',
  commandActions: 'Actions',
  commandGoToArticle: 'Go to article…',
  viewRunStatus: 'Show the status of this article',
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
  glossaryExtract: 'Extraction: answer the questions of the form and check the AI suggestions.',
  glossaryAssessment: 'Assessment: answer the signaling questions and check the AI suggestions.',
  glossaryConsensus: 'Consensus: compare the answers of the reviewers and settle the differences.',
  glossaryFinalize: 'Publish: the agreed answers become final and can be exported.',
  glossaryBlind: 'Blind: you do not see the answers of other reviewers.',
  glossaryDiffer: '"N differ": questions where reviewers disagree and nobody has settled it yet.',

  // Published / read-only state (shared HITLStatusBadges + sub-header banner)
  reopenForRevision: 'Reopen',
  reopening: 'Reopening…',
  // Reopened article: what was published, beside each question
  publishedBefore: 'Published before: {{value}}',
  leftEmptyBy: 'Left empty by {{names}}',
  publishedKeep: 'Keep',
  publishedKeepLabel: 'Keep the published answer: {{question}}',
  publishedKeepAll: 'Keep all published answers ({{count}})',
  // Consensus started: why a reviewer's form is locked
  removedKeepsAnswers: 'This article was removed as a duplicate. The answers here are kept, but the review does not use them.',
  removedGoOn: 'Go on in',
  lockedByConsensusExtraction:
    'Consensus has started, so your answers are locked while they are compared. To change one, ask a manager or a consensus member to reopen the extraction.',
  lockedByConsensusAssessment:
    'Consensus has started, so your answers are locked while they are compared. To change one, ask a manager or a consensus member to reopen the assessment.',
  // A reviewer whose name is not known (yet)
  reviewerUnnamed: 'Reviewer',
} as const;

