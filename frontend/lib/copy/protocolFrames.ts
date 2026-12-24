/** The review frames on the protocol page: confirming a type and what follows from it. */
export const protocolFrames = {
    unconfirmed: 'Nobody has confirmed this yet',
    confirm: 'Confirm',
    confirmed: 'Review type confirmed',
    typeChanged: 'Somebody changed the review type meanwhile. This is the one saved now.',
    typeOnSave: 'The elements and what is left follow the new type once you save.',
    toRegister: '{{n}} to register',
    versionTypeConfirmed: 'The review type was confirmed: {{type}}. No text changed.',
    copiedScoping: 'Copied. PROSPERO does not accept scoping reviews: OSF does.',

    // Has it been reviewed already?
    existingTitle: 'Has it been reviewed already?',
    existingTerms: 'Search terms',
    existingNoTerms: 'Fill in the condition or the keywords, and links to search with them appear here.',
    linkPubmed: 'PubMed reviews',
    linkEdReviews: 'ED-Reviews (beta)',
    linkOsf: 'OSF, for {{terms}}',
    linkProspero: 'PROSPERO (copies the terms)',
    linkCochrane: 'Cochrane Library (copies the terms)',
    opensNewTab: 'opens in a new tab',
    addCheck: "Add today's check",
    addCheckTooLong: 'No room: the field holds 4,000 characters. Shorten it first.',
    // Written into "Similar reviews"; the person fills in the last two.
    checkWhen: '{{date}}. Terms: {{terms}}',
    checkWhere: 'Where I looked: ',
    checkFound: 'What I found: ',
} as const;
