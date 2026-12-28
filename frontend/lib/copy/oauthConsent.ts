/**
 * UI copy for the OAuth consent page (`/oauth/consent`): an app asks to
 * connect to the user's prumo account. English only.
 */
export const oauthConsent = {
    pageTitle: 'Connect an app to prumo',
    loading: 'Loading the request…',
    clientLabel: 'App',
    returnsTo: 'Returns you to',
    accessAll: 'Access to every prumo project you belong to; your project role still applies.',
    readItem: 'Read your projects',
    readHint:
        "It can also send a problem report to prumo's developers; it is told to show you the text and ask first.",
    editLabel: 'Edit project setup',
    editHint:
        'Works only in projects you manage. Changes to the protocol and project details apply at once; each protocol change is saved as a version you can restore; the project name and description are not versioned. Changes to extraction forms stay a draft until a manager publishes them in prumo.',
    aiRunLabel: 'Start AI extraction runs',
    aiRunHint:
        "Your own AI key pays for these runs, or else the project's shared key does. Reviewers of those articles see the AI suggestions. Works only in projects whose manager allowed agent runs. This connection lasts 30 days.",
    allow: 'Allow',
    deny: 'Deny',
    submitting: 'Sending your answer…',
    returning: 'Returning to the app…',
    expiredTitle: 'Request expired',
    expiredBody: 'This request expired. Start again from Claude.',
    decidedTitle: 'Request already answered',
    decidedBody: 'This request was already answered. You can close this tab.',
    loadError: "Couldn't load this request.",
    submitError: "Couldn't send your answer.",
    rateLimited: 'Too many attempts. Wait a minute and try again.',
    retry: 'Retry',
    framedBody: "For your safety, this page can't be used inside another site. Open it in its own tab.",
} as const;
