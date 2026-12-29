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
  excludesOne: 'The AI will exclude 1 record, and nobody will read it.',
  excludesNone: 'The AI will exclude no record.',
  keeps: 'It will keep {{kept}} for full text and leave {{left}} to you.',
  notCovered: '{{n}} records were not in the check: you answer them.',
  notCoveredOne: '1 record was not in the check: you answer it.',
  oneAnswer: 'From then on one answer is enough for each record.',
  haveOne: '{{n}} records have one already: it counts, not the AI.',
  haveOneOne: '1 record has one already: it counts, not the AI.',
  toMethods: 'Your name, this result and the date go to Methods. You can take the decisions back in Setup.',
  sure: 'I understand that nobody will read the records the AI excludes.',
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
  unread: 'The AI excluded {{n}} records. Nobody has read them.',
  unreadOne: 'The AI excluded 1 record. Nobody has read it.',
  uncovered: '{{n}} records are not covered by the check.',
  uncoveredOne: '1 record is not covered by the check.',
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
  returnedOne: '1 record returns to you.',
  returnedNone: 'No record returns to you.',
  answered: "{{records}} have a person's answer, which stays.",
  answeredOne: "1 record has a person's answer, which stays.",
  readFurther: "{{records}} keep the AI's decision, because their full text has an answer.",
  readFurtherOne: "1 record keeps the AI's decision, because its full text has an answer.",
  stops: 'The AI stops deciding, and one person decides.',
  noSecondCheck: 'These records cannot be checked again with the same criteria and model.',
} as const;
