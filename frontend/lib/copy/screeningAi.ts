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
  whyCriteria: 'Your criteria changed.',
  whyCriteriaRead: 'Your criteria changed. {{n}} records were read with the earlier ones.',
  whyCriteriaReadOne: 'Your criteria changed. 1 record was read with the earlier ones.',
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
  lineEnds: 'A line set by hand ends when your criteria change.',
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

  // A record
  said: '{{record}}. AI match {{match}}.',
  aboveLine: 'Above the line',
  belowLine: 'Below the line',
  stateNotRead: 'The AI has not read this record.',
  stateNoAbstract: 'Not scored: no abstract',
  stateFailed: 'Not scored: the AI gave no usable answer',
  stateCriteria: 'Read with earlier criteria',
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
  mOutdated: '{{records}} were read only with earlier criteria, model or text.',
  mOutdatedOne: '1 record was read only with earlier criteria, model or text.',
  mNoAbstract: '{{records}} were not scored, as they had no abstract.',
  mNoAbstractOne: '1 record was not scored, as it had no abstract.',
  mFailed: '{{records}} were not scored, as the AI gave no usable answer.',
  mFailedOne: '1 record was not scored, as the AI gave no usable answer.',
  mBefore: 'On decided records, {{answers}} came before the person saw the AI result.',
  mAfter: 'On decided records, {{answers}} came after the person saw the AI result.',
  mChangedAfter: '{{n}} of them changed an earlier answer.',
  mChangedAfterOne: '1 of them changed an earlier answer.',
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
