/** "Try another question": drafting again from another review question. English only. */
export const protocolAgain = {
    failedQuestionChanged: 'The review question was changed meanwhile, so nothing was replaced.',
    failedScreeningBegun: 'Screening has begun, so nothing was replaced.',
    failedDraftedAgain: 'The protocol was drafted again meanwhile, so nothing was replaced.',
    failedQuestionLimit: "You have used today's question suggestions.",
    limit: "You have used today's question suggestions. The next is free {{time}}.",
    runningSuggest: 'The AI is looking for other questions. Nothing in the protocol changes.',
    runningRedraw: 'The AI is drafting again from another question. It replaces only text that an earlier draft from an idea wrote.',
    kept: 'Kept because you changed it. Check it against the new question.',
    nothingReplaced: 'The AI gave back nothing it could use, so nothing was changed.',
} as const;
