/**
 * The start box of an empty protocol. English only.
 */
export const protocolStart = {
    title: 'What do you want to find out?',
    hint: 'Write a question or an idea. You can change everything after.',
    label: 'Your question or idea',
    examplesLabel: 'Or start from an example',
    exampleHeartFailure: 'In adults with heart failure, do machine-learning models predict 30-day readmission better than the LACE index?',
    exampleMammography: 'What is the diagnostic accuracy of AI-assisted mammography compared with a radiologist reading alone?',
    fillMyself: 'Fill it in myself',
    textKept: 'Someone started this protocol while you were writing. Your text is kept.',
    textPut: 'Put it in the review question',
    textCopy: 'Copy it',
    textCopied: 'Text copied',
    textCopyFailed: 'Could not copy the text',
    textDismiss: 'Dismiss',
    limit: 'The review question holds 4,000 characters. You have {{n}}.',
} as const;
