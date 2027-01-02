/**
 * UI copy for the Project Settings → Review consensus section. English only.
 */
export const consensus = {
    // Tab + section
    tabConsensus: 'Review consensus',
    runsBannerTitle: 'These settings only affect articles started from now on.',
    runsBannerBody:
        'Articles already in progress keep the settings they started with. Changes here apply the next time an article is opened for extraction or assessment.',

    // Project default card
    projectDefaultTitle: 'Project default',
    projectDefaultDesc:
        'Used for every form and quality tool that has no setting of its own.',
    currentDefaultLabel: 'Current',
    currentSystemDefault: 'System default: every reviewer must agree',
    saveProjectDefault: 'Save project default',
    resetProjectDefault: 'Reset to system default',

    loadErrorTitle: 'Could not load these settings',
    loadErrorBody: 'Nothing was changed. Check your connection and try again.',

    // Templates list
    templatesTitle: 'One form or quality tool',
    templatesDesc:
        'Give a form or a quality tool a setting of its own, in place of the project default.',
    templatesEmpty: 'No form or quality tool is in use yet. Add one in Form setup or Tool setup.',
    templatesLoading: 'Loading forms and quality tools…',
    templatesInheritsBadge: 'Uses the project default',
    templatesOverriddenBadge: 'Own setting',
    templatesRemoveOverride: 'Use the project default',

    // Form fields
    ruleLabel: 'Consensus rule',
    ruleHint:
        'How the final answer is chosen once enough reviewers have answered.',
    ruleUnanimous: 'Unanimous — every reviewer must agree',
    ruleMajority: 'Majority — the answer most reviewers gave wins',
    ruleArbitrator: 'Arbitrator — one chosen person settles the differences',
    arbitratorLabel: 'Arbitrator',
    arbitratorHint:
        'The project member who chooses the final answer when reviewers disagree.',
    arbitratorPlaceholder: 'Select an arbitrator…',

    // Manager review visibility (per-kind blind toggle)
    managerVisibilityLabel: 'Show the answers of other reviewers to managers',
    managerVisibilityHint:
        'When off, managers see only their own answers until they turn this on. Reviewers never see the answers of each other.',
    managerVisibilitySaved: 'Reviewer visibility updated.',
    managerVisibilityError: 'Could not update reviewer visibility.',
    arbitratorRequired:
        'An arbitrator is required when the rule is "Arbitrator".',
    arbitratorNoEligibleMembers:
        'No eligible arbitrator yet. Assign the Consensus or Manager role to a team member first.',

    // Common actions
    save: 'Save',
    saving: 'Saving…',
    cancel: 'Cancel',

    // Notifications
    saveSuccessProject: 'Project default saved',
    saveSuccessTemplate: 'Setting saved',
    saveError: 'Could not save these settings',
    resetSuccessProject: 'Back to the system default',
    resetSuccessTemplate: 'Back to the project default',
    resetError: 'Could not reset these settings',

    // --- Runtime divergence resolution (consensus compare table) ---
    // Resolve-mode comparison table (spec 2026-07-03)
    filterDropped: 'Published before, not in this version',
    filterAttention: 'Needs attention',
    filterSingle: 'Answered by one person',
    filterAll: 'All',
    filterResolved: 'Resolved',
    statusConflict: 'Conflict',
    statusAgreed: 'Agreed',
    consensusColumnLabel: 'Consensus',
    putBack: 'Put it back',
    putBackAria: 'Put it back: {{question}}',
    putBackRationale: 'Kept from the version published before.',
    overrideAction: 'Write another answer',
    overrideValueLabel: 'Another answer',
    adoptValueAria: 'Use this answer: {{value}}, from {{reviewer}}',
    overrideDispositionRecorded: 'This will be the agreed answer.',
    badgeRequiredGap: 'Required · no answer',
    badgeSingleFiller: 'Only one reviewer',
    nothingToReconcile: 'Nothing is left to settle. Choose “Publish” at the top.',
    // In place of an empty table, for somebody who sees no answer yet
    waitForPublished: 'The answers of this article are being compared. You can read them here once they are published.',
    // Nothing any reviewer recorded and nothing resolved — approve-finalize has
    // nothing to publish. Resolve mode is arbitrator-only, and every arbitrator
    // has a Reopen action in the More menu (extraction and QA alike).
    panelResolved: 'Resolved',
    panelUseThisValue: 'Use this answer',
    panelRationaleLabel: 'Rationale (optional)',
    panelRationalePlaceholder:
        'Why use an answer that no reviewer gave?',
    answerNotSaved: 'Your answer was not saved.',
    answerMaybeSaved: 'No reply came. Your answer may have been saved.',
    answerNotSavedRetry: 'Try again.',
    // What was written for a question whose place in the table is gone
    unsavedTitle: 'Written here and not saved',
    unsavedCopy: 'Copy the text',
    unsavedDiscard: 'Discard',
    // A reviewer's answer that was refused, in the locked table
    answerRefused: 'Not saved: {{value}}',

    // Per-cell AI trace (spec 2026-07-04 D1/D4)
    traceTitle: 'AI used by {{name}}',
    traceManualChip: 'Manual',
    traceManualChipTooltip: 'The reviewer answered without an AI suggestion: this question has none.',

    // Per-field AI trace (spec 2026-07-09 D1) — endorsement-neutral: "the AI
    // proposed something for this field", never "this value is AI-derived".
    fieldTraceAria: 'AI suggestions for this question',

    // Resolved-state summary
    resolvedFromReviewer: 'from {{reviewer}}',
    resolvedCustom: 'another answer',
    resolvedRationale: 'Rationale: {{text}}',
    change: 'Change',
} as const;

