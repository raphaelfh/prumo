/**
 * Copy for the AI match at title and abstract: Setup, the home, a record, and what Methods says of it.
 * Only `place` may hold a percent sign: it places the record among the ones read, and never says how
 * good the match is.
 */
export const screeningAi = {
  title: 'AI match',
  means: 'How well the text fits your criteria, 0 to 100. Not a probability.',

  // Who decides
  tick: 'AI also reads every record',
  tickAbout:
    'You still read every record. The AI does not replace a second person. Say in your report that you used it.',
  noCriteria: 'Write at least one criterion first.',

  // One person, AI first
  first: 'One person, AI first',
  firstAbout:
    'The AI reads each record first. You then read it and answer every one. This counts as one person, not two. Seeing the AI first can sway you, even when it is wrong. Say in your report that you used it.',
  firstReads: 'The AI already reads these records. This starts no new reading.',
  firstMore: 'About one person, AI first',

  // The offer
  offer: 'The AI will read {{records}} with {{model}}, {{key}}.',
  offerLater: 'The AI will read new records with {{model}}, {{key}}.',
  onYourKey: 'on your key',
  onProjectKey: "on the project's key",
  priceLevel: 'Price level of this model: {{level}}.',
  noAbstract: '{{n}} records have no abstract and are not read.',
  noAbstractOne: '1 record has no abstract and is not read.',
  offerLimit: 'It may read up to {{n}} records in all, new imports included.',
  costMore: 'More about the cost',
  cost: 'About {{in}} tokens in and {{out}} out. Your provider sets the price.',
  million: '{{n}} million',
  offerLoading: 'Checking what the AI would read…',
  aiSettings: 'AI settings',

  // The reading
  readOf: 'AI has read {{n}} of {{total}}.',
  notLoaded: 'Could not load the AI match',
  stopped: 'The AI has stopped reading.',
  whyNoProgress: 'The AI has stopped reading: nothing new for 10 minutes.',
  // The criteria, the question, the study designs, or what prumo itself asks.
  whyCriteria: 'What the AI is asked has changed.',
  whyCriteriaRead: 'What the AI is asked has changed. {{n}} records were read before.',
  whyCriteriaReadOne: 'What the AI is asked has changed. 1 record was read before.',
  whyLimit: 'The AI has stopped reading: it read as many records as you agreed to.',
  whyKeyLost: 'The AI has stopped reading: the key or the model no longer works.',
  whyNotManager: 'The AI has stopped reading: who let it read no longer manages the project.',
  notRead: '{{n}} records not read.',
  notReadOne: '1 record not read.',
  continue: 'Continue',
  readThem: 'Read them',

  // The line
  line: 'Line',
  lineKept:
    '{{above}} of the {{kept}} records you kept so far are above this line. Records you have not read may differ.',
  lineNone: 'No line yet. It appears after you keep 10 records.',
  lineByHand: 'Set by hand. Not yet compared with your own answers.',
  lineRule: 'It labels records and excludes none. At most 5 in 100 of the records you kept fall below the suggested line.',
  lineEnds: 'A line set by hand ends when what the AI is asked changes.',
  lineMoved: 'Line moved from {{from}} to {{to}} after your last answers.',
  lineStart: 'Set one by hand',
  lineSet: 'Set line at {{n}}',
  lineBack: 'Back to {{n}}',
  lineRemove: 'Remove the line',
  whenBoth: 'The AI match shows when both of you have answered.',

  // The home row
  homeLine: 'Line at {{n}}.',
  homeStopped: 'Stopped. {{n}} of {{total}} read.',
  homeBoth: 'Shows when both of you have answered.',

  // The order by match
  order: 'Records come by AI match.',
  orderCut: '{{above}} above the line, {{below}} below, {{without}} not scored.',
  orderScored: '{{n}} scored, {{without}} not scored.',
  orderLoading: 'Loading the order by AI match…',
  orderFailed: 'Could not load the order by AI match. Records come in the usual order.',
  sortByMatch: 'Sort by AI match',
  group: '{{name}}, {{n}}',
  groupScored: 'Scored',
  groupNotScored: 'Not scored',

  // A record
  said: '{{record}}. AI match {{match}}.',
  saidNow: 'AI match {{match}}.',
  afterAnswer: 'AI match after you answer',
  showNow: 'Show now',
  showNowMarks: 'Show now marks your answer: AI seen before answering.',
  loading: 'Loading the AI match…',
  willBeMarked: 'Your answer will be marked: AI seen before answering.',
  seenBefore: 'AI seen before answering.',
  suggests: 'AI suggests: {{answer}}',
  unsure: 'AI is unsure',
  answerNow: 'You can answer now.',
  inTitle: 'In the title.',
  inAbstract: 'In the abstract.',
  aboveLine: 'Above the line',
  belowLine: 'Below the line',
  stateNotRead: 'The AI has not read this record.',
  stateNoAbstract: 'Not scored: no abstract',
  stateFailed: 'Not scored: the AI gave no usable answer',
  stateCriteria: 'Protocol or AI changed since',
  stateText: 'Read with an earlier text',
  unfitNothing: 'The AI found no reason to exclude.',
  unfitUnclear: '{{criteria}}: unclear.',
  unfitAgainst: 'The AI found a criterion that speaks against it: {{criteria}}.',
  unfitAgainstMany: 'The AI found criteria that speak against it: {{criteria}}.',
  verdictMet: 'Met',
  verdictNotMet: 'Not met',
  verdictUnclear: 'Unclear',
  verdictNotMentioned: 'Not mentioned',
  speaksAgainst: 'speaks against',
  place: 'Higher than {{percent}}% of the {{n}} records read by the AI.',
  ownWords: "AI's own words",

  // Methods
  mUse: 'AI use',
  mRead: 'At title and abstract, AI ({{models}}; prompt version {{versions}}) compared records with the criteria, {{dates}} (UTC).',
  mOn: 'on {{date}}',
  mBetween: 'from {{from}} to {{to}}',
  mCurrent: '{{records}} have a reading with the present criteria and text.',
  mCurrentOne: '1 record has a reading with the present criteria and text.',
  mOutdated: '{{records}} were read only before the protocol, the AI or their text changed.',
  mOutdatedOne: '1 record was read only before the protocol, the AI or its text changed.',
  mNoAbstract: '{{records}} were not scored, as they had no abstract.',
  mNoAbstractOne: '1 record was not scored, as it had no abstract.',
  mFailed: '{{records}} were not scored, as the AI gave no usable answer.',
  mFailedOne: '1 record was not scored, as the AI gave no usable answer.',
  mBefore: 'On decided records, {{answers}} came before the person saw the AI result.',
  mAfter: 'On decided records, {{answers}} came after the person saw the AI result.',
  mChangedAfter: '{{n}} of them changed an earlier answer.',
  mChangedAfterOne: '1 of them changed an earlier answer.',
  mFirstShown: 'With one person, AI first, {{answers}} came after the person saw what the AI found in the record.',
  mFirstPlaced:
    'With one person, AI first, {{answers}} came from the list in order of AI match, before the person saw what the AI found in the record.',
  mFirstNeither: 'With one person, AI first, {{answers}} came without any AI result of the record.',
  mFollowed: '{{answers}} agreed with the suggestion of the AI, a Maybe counted as Include.',
  mNotFollowed: '{{answers}} went against the suggestion of the AI, a Maybe counted as Include.',
  mRulings: '{{records}} were settled by somebody who had seen the AI result.',
  mRulingsOne: '1 record was settled by somebody who had seen the AI result.',
  mSecondLook: 'The AI found nothing against {{records}} that had been excluded: {{list}}.',
  mSecondLookKept: '{{n}} stayed excluded after a second look',
  mSecondLookChanged: '{{n}} changed after a second look',
  mSecondLookWaiting: '{{n}} not looked at again',
  mAgreement:
    'Of {{records}} decided before anybody saw the AI result, its findings fitted the decision in {{fitted}} and did not fit in {{not}}.',
  mLost: '{{records}} were left out of this comparison, as a quote of the AI was not in the text.',
  mLostOne: '1 record was left out of this comparison, as a quote of the AI was not in the text.',
  mFullText:
    'At full text, {{answers}} came from a person who had seen the AI result of that record at title and abstract.',
  mLineSuggested: 'The line between more and less relevant records is at {{n}}, suggested from the records kept.',
  mLineByHand: 'The line between more and less relevant records is at {{n}}, set by hand.',
  mLineAbove: '{{above}} of {{kept}} kept records are above it.',
  mLineExcludes: 'It excluded no record.',
  mMoves: 'The line was moved by hand: {{list}} (UTC).',
  mMoveTo: 'to {{n}} on {{date}}',
  mMoveBack: 'back to the suggested one on {{date}}',
  mEarlier: 'An earlier AI pre-screen read {{records}} on {{date}} ({{model}}).',
} as const;
