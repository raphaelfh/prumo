/**
 * Copy for the random check: how the AI does on records drawn at random, which people answer with the AI
 * match hidden. The percent sign of a result is a bound with its confidence, never a score.
 */
export const screeningCheck = {
  title: 'Random check',

  // How far it is
  short: 'Random check: {{kept}} of 10 kept',
  skipped: '{{kept}} of 10 kept, {{n}} skipped',
  progress: '{{short}}, {{answered}} answered.',
  passedOne: 'The check waits for 1 article you have not answered.',
  passedMany: 'The check waits for {{n}} articles you have not answered.',
  openOne: 'Open it',
  openFirst: 'Open the first',
  waitsForOthers: 'Some articles before these still wait for an outcome.',
  paused: 'The criteria or the AI model changed, so the random check is paused.',
  pausedHow: 'Put the earlier ones back to go on, or give it up and start a new one.',
  tenKept: 'Random check: 10 kept.',
  managerSees: 'A manager can see the result.',
  youSee: 'You can see the result.',
  seeResult: 'See the result',
  tooFew: 'Fewer than 10 articles were kept, so there is no result.',
  close: 'End the check',
  hidden: 'Until it ends the AI match is hidden, everyone reads in random order, and who decides cannot be changed.',
  orderFailed: 'Could not load the random check.',

  // Start
  about: 'Check the AI on random articles',
  what: 'You answer articles drawn at random, without seeing the AI match. Then you see how many of the ones you keep the AI would have dropped. The AI decides nothing by itself: afterwards a manager can let it decide the other articles.',
  howMany:
    'Answer until you keep 10. That is about 200 answers when 5 in 100 articles are kept, about 1,000 when 1 in 100 is.',
  once: 'You get one check of these {{n}} articles with these criteria and this model. If you give it up, they cannot be checked again.',
  start: 'Start the check',

  // Give up
  giveUp: 'Give up the check',
  giveUpTitle: 'Give up this check?',
  giveUpFinal: 'These {{n}} articles cannot be used for another check with the same criteria and model.',
  giveUpFinalUncounted: 'These articles cannot be used for another check with the same criteria and model.',

  // The result
  resultTitle: 'Result of the random check',
  kept: 'You kept {{kept}} of {{answered}}.',
  droppedNone: 'The AI would have dropped none of them.',
  dropped: 'The AI would have dropped {{n}} of them.',
  droppedAll: 'The AI would have dropped all {{n}} of them.',
  bound: 'With 95% confidence, it could drop up to {{percent}}% of the articles you would keep.',
  boundNone: 'With 95% confidence, it could still drop up to {{percent}}% of the articles you would keep.',
  holdsFor:
    'It holds for the criteria and AI model of {{date}}. It compares the AI with your answers, not with the truth.',
  placedOne: '1 answer was on an article that the AI match had placed before.',
  placedMany: '{{n}} answers were on articles that the AI match had placed before.',
  seenOne: '1 answer came after an AI result was seen.',
  seenMany: '{{n}} answers came after an AI result was seen.',
  leftOne: '1 article left the review.',
  leftMany: '{{n}} articles left the review.',
  again:
    'This is check {{number}} of this review. Each new check makes it more likely that one looks good by chance.',
  missed: 'Kept by you, dropped by the AI',
  missedFailed: 'Could not load these articles.',
  noResult: 'There is no result to show.',
  givenUp: 'The last check was given up, so there is no result.',

  // In Methods
  mCheck:
    'Random check {{number}} ({{model}}; prompt version {{version}}), {{dates}} (UTC): {{people}} answered records in an order drawn at random from {{drawn}}, with the AI hidden.',
  mOnePerson: 'one person',
  mTwoPeople: 'two people',
  mOpen: 'It is not finished.',
  mFinished: 'Of {{answered}} answered records, {{kept}} were kept, and the AI would have dropped {{dropped}} of these.',
  mBound: 'With 95% confidence, it could drop up to {{percent}}% of the records people would keep.',
  mGivenUp: 'It was given up after {{answered}} answered records, {{kept}} of them kept, and has no result.',
  mTooFew: 'All were answered and only {{kept}} kept, so it has no result.',
  mChangedOne: '1 of these answers was changed later.',
  mLeftMany: '{{n}} records left the review.',
  mLeftOne: '1 record left the review.',
  mPlacedMany: '{{n}} answers were on records that the AI match had placed before.',
  mPlacedOne: '1 answer was on a record that the AI match had placed before.',
  mChangedMany: '{{n}} of these answers were changed later.',

  // Why it cannot start or end
  whyAiOff: 'Turn on the AI match first.',
  whyNoFullText: 'Add a full-text step first.',
  whyNoCriteria: 'Write at least one criterion first.',
  whyDeciding: 'Wait until the AI has decided the articles of the last check.',
  whyNotRead: 'Wait until the AI has read all articles.',
  whyTooFew: 'Fewer than 10 articles can still be checked with these criteria and this model.',
  whyPaused: 'The check is paused. Put the earlier criteria and model back first.',
  whyWaiting: 'Some articles of this check still wait for an outcome.',
  whyEnded: 'This check has already ended.',
  whyNoResult: 'This check has no result yet.',
  whyCriteriaChanged:
    'The criteria or the AI model changed since this check. Put the earlier ones back, or start a new check.',
  whyFewLeft: 'Fewer than 10 articles of this check are left. You answer them.',
  whyStopped: 'The AI no longer decides by this check.',
} as const;
