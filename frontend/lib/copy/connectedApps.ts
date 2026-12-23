/**
 * UI copy for Integrations → Connected apps: apps the user approved through
 * the OAuth consent page, with their access and a revoke. The `claude` keys are
 * the protocol's "Connect my Claude" dialog, which reads the same connections.
 * English only.
 */
export const connectedApps = {
    groupTitle: 'Connected apps',
    groupHint: 'Apps you allowed to use prumo for you. Revoking one ends its access right away.',
    listLoading: 'Loading connected apps…',
    listEmpty: 'No apps connected',
    listLoadError: "Couldn't load your connected apps.",
    retry: 'Retry',
    badgeRead: 'Read',
    badgeEdits: 'Edits',
    badgeAiRuns: 'AI runs',
    badgeRevoked: 'Revoked',
    badgeExpired: 'Expired',
    lastUsed: 'Last used {{when}}',
    neverUsed: 'Never used',
    revokeLabel: 'Revoke access',
    revokeTitle: 'Revoke this app?',
    revokeBody: '{{name}} loses access to your prumo account right away. To use it again, connect it again from the app.',
    revokeConfirm: 'Revoke',
    revokeCancel: 'Cancel',
    revokeFailed: "Couldn't revoke this app. Try again.",
    revoked: 'App revoked',
    claudeTitle: 'Connect my Claude',
    claudeDescription: 'Use your own Claude account to read this protocol and help you write it.',
    claudeStepAdd: 'Add prumo in Claude',
    claudeStepAddBody: 'Claude opens in a new tab with the name and address filled in. Choose Continue or Add, then Connect.',
    claudeOpen: 'Open Claude',
    claudeOtherWays: 'Other ways to add it',
    claudeByHand:
        'Or add it yourself: in Claude, open Customize, then Connectors, choose Add, then Add custom connector, and paste this address.',
    claudeAddress: 'prumo address',
    claudeCopyAddress: 'Copy address',
    claudeTeam: 'On a Team or Enterprise plan, an owner adds prumo first; then you choose Connect in your connectors.',
    claudeTeamLink: "Open the owner's page",
    claudePhone: 'On a phone: do this once on a computer. The Claude app has it the next time you sign in there.',
    claudeStepAllow: 'Sign in to prumo and tick "Edit project setup"',
    claudeStepAllowBody: 'prumo asks what Claude may do. The box starts empty. Without it, Claude can read but not write.',
    claudeStepBack: 'Come back to this page',
    claudeStepBackBody: 'It checks the connection by itself.',
    claudeStatusHeading: 'Connection',
    claudeCheck: 'Check the connection',
    claudeChecking: 'Checking…',
    claudeCheckFailed: 'Could not check the connection.',
    claudeNone: 'None yet.',
    claudeEdit: '{{name}} can read and edit.',
    claudeRead: '{{name}} can only read.',
    claudeSince: 'Connected {{from}}. Access ends {{to}}.',
    claudeReadFix:
        'To let it edit: open your connectors in Claude, select prumo, choose Disconnect, then Connect, and tick "Edit project setup".',
    claudeReadFixLink: 'Open my connectors',
    claudeRequestsHeading: 'Try a first request',
    claudeCopyRequest: 'Copy request: {{label}}',
    claudeAskMissingLabel: 'See what is missing',
    claudeAskMissing:
        'Use prumo. Read the protocol of my project "{{name}}" (project id {{id}}) and tell me in plain words what is still missing. Do not change anything.',
    claudeAskDraftLabel: 'Write the question and criteria',
    claudeAskDraft:
        'Use prumo. Help me write the review question and the eligibility criteria of my project "{{name}}" (project id {{id}}). Ask me one thing at a time, show me the full text, and save it after I say yes.',
    claudeWrites:
        'What Claude writes is saved at once as a new version. In Versions it reads "Written by an AI agent", with the name of the connection, and you can restore an earlier version.',
    claudeOther: 'Another app? See',
    claudeOtherLink: 'Settings, Integrations',
    claudeOtherScope: 'Only sign-in connections are checked here.',
} as const;
