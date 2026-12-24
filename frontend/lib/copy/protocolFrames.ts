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
    moreElements: 'More details',
} as const;
