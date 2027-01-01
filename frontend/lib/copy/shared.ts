/**
 * UI copy for shared components (comparison, AI suggestions). English only.
 */
export const shared = {
    // EntitySelectorComparison
    available: 'available',
    user: 'user',
    reviewer: 'reviewer',
    reviewers: 'reviewers',
    // ConsensusIndicator
    // ComparisonCell
    // AISuggestionActions
    suggestionAccepted: 'Suggestion accepted',
    acceptSuggestion: 'Accept suggestion',
    suggestionRejected: 'Suggestion rejected',
    rejectSuggestion: 'Reject suggestion',
    // Comparison empty states
    required: 'Required',
    summary: 'Summary:',
    consensus: 'consensus',
    fieldLabel: 'Field',
    youLabel: 'You',
    // RunReviewerComparison (shared extraction + QA side-by-side compare)
    comparePublished: 'Published',
    compareNoPeers: 'No other reviewers to compare yet.',
    compareNoPeersDesc:
        'Other reviewers’ values appear here once they record decisions (and, for managers, once reviewer visibility is on).',
    compareRejected: 'Rejected',
    compareNoValue: '—',
    // List toolbar
    listSortBy: 'Sort by {{label}}',
    listToggleSortDirection: 'Toggle sort direction',
    listFilter: 'Filter',
} as const;

