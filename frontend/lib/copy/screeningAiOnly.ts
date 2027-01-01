/** Copy for AI only: a manager lets the AI decide the rest of a random check alone, watches it, and takes it back. */
export const screeningAiOnly = {
  title: 'AI only',

  // The acceptance, on the page of the result
  warning:
    'AI only is not accepted for a review presented as systematic. We found no guidance that accepts a general AI model as the only screener in such a review.',
  earlier: 'Earlier checks',
  earlierFound: 'Check {{number}}, {{date}}: {{found}}',
  earlierNone: 'Check {{number}}, {{date}}: no result, {{kept}} of {{answered}} kept.',
  accept: 'Let the AI decide',
  excludes: 'The AI will exclude {{records}}, and nobody will read them.',
  excludesOne: 'The AI will exclude 1 article, and nobody will read it.',
  excludesNone: 'The AI will exclude no article.',
  keeps: 'It will keep {{kept}} for full text and leave {{left}} to you.',
  notCovered: '{{n}} articles were not in the check: you answer them.',
  notCoveredOne: '1 article was not in the check: you answer it.',
  oneAnswer: 'From then on one answer is enough for each article.',
  haveOne: '{{n}} articles have one already: it counts, not the AI.',
  haveOneOne: '1 article has one already: it counts, not the AI.',
  toMethods: 'Your name, this result and the date go to Methods. You can take the decisions back in Setup.',
  sure: 'I understand that nobody will read the articles the AI excludes.',
  accepted: '{{name}} let the AI decide on {{date}}.',
  acceptedNoName: 'A manager let the AI decide on {{date}}.',
  stoppedOn: 'It stopped on {{date}}.',

  // How far it is
  started: 'The AI is deciding.',
  deciding: 'The AI is deciding. {{records}} to go.',
  stalled: 'The AI stopped before it was done. {{records}} to go.',
  paused:
    'The criteria or the AI model changed, so the AI stopped. {{records}} to go. Put the earlier ones back to go on.',
  waits: 'The AI waits until the random check ends. {{records}} to go.',
  done: 'The AI excluded {{excluded}} that nobody has read, kept {{kept}} for full text and left {{left}} to you.',
  continue: 'Continue deciding',

  // Over the list
  unread: 'The AI excluded {{n}} articles. Nobody has read them.',
  unreadOne: 'The AI excluded 1 article. Nobody has read it.',
  uncovered: '{{n}} articles are not covered by the check.',
  uncoveredOne: '1 article is not covered by the check.',
  uncoveredAnswer: 'You answer them',
  uncoveredAnswerOne: 'You answer it',
  uncoveredCheck: '{{answer}}, or start a new check.',

  // Who decides
  about: 'Not accepted for a review presented as systematic.',
  stepStays: 'People read there what the AI keeps, so the step stays',
  endsForGood:
    'The AI stops deciding. What it decided stays until you take it back. To let it decide again you need a new check.',

  // Taking it back
  takeBack: "Take back the AI's decisions",
  takeBackTitle: "Take back the AI's decisions?",
  returned: '{{records}} return to you.',
  returnedOne: '1 article returns to you.',
  returnedNone: 'No article returns to you.',
  answered: "{{records}} have a person's answer, which stays.",
  answeredOne: "1 article has a person's answer, which stays.",
  readFurther: "{{records}} keep the AI's decision, because their full text has an answer.",
  readFurtherOne: "1 article keeps the AI's decision, because its full text has an answer.",
  stops: 'The AI stops deciding, and one person decides.',
  // Methods
  mUtc: '{{date}} (UTC)',
  mExcluded: 'At title and abstract, the AI alone excluded {{records}}.',
  mUnread: 'Nobody read the {{records}} the AI excluded.',
  mNoGuidance:
    'When this function was built (December 2026), prumo found no guidance that accepts a general AI model as the only screener in a review presented as systematic.',
  mKept: 'The AI alone kept {{records}} for full text.',
  mLeft: 'It left {{records}} to a person: {{list}}.',
  mLeftRule: '{{n}} with more than half of the criteria unclear or no reading',
  mLeftSeen: '{{n}} whose AI result somebody had seen before',
  mLeftText: '{{n}} whose title or abstract changed after the check',
  mLeftDuplicate: '{{n}} as possible duplicates',
  mLeftWork: '{{n}} with extraction or quality data',
  mChanged: 'A person replaced {{n}} decisions of the AI with the opposite.',
  mChangedOne: 'A person replaced 1 decision of the AI with the opposite.',
  mConfirmed: 'A person confirmed {{n}} decisions of the AI.',
  mConfirmedOne: 'A person confirmed 1 decision of the AI.',
  mTakenBack: '{{n}} decisions of the AI were taken back.',
  mTakenBackOne: '1 decision of the AI was taken back.',
  mEarlierCriteria: '{{n}} decisions of the AI that stand were made with earlier criteria, model or prompt.',
  mEarlierCriteriaOne: '1 decision of the AI that stands was made with earlier criteria, model or prompt.',
  mNotCovered: 'No accepted check covers {{records}} that still wait.',
  mNotCoveredOne: 'No accepted check covers 1 record that still waits.',

  noSecondCheck: 'These articles cannot be checked again with the same criteria and model.',
} as const;
