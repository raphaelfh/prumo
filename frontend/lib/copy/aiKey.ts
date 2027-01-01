/**
 * What the app says when the AI has no key, and how to add one: one wording for every place that
 * uses the AI. The reader may never have heard of a key. English only.
 */
export const aiKey = {
  // --- Where the AI cannot run ---
  missing: 'The AI needs a key from an AI company, such as OpenAI or Anthropic, which charges for use.',
  whoAnyone: 'Add a key of your own, or ask a manager to add one for the whole project.',
  whoManager: 'Add a key for yourself, or one for everybody in the project.',
  whoHere: 'Add one below for everybody in the project, or add one for yourself only.',
  add: 'Add an AI key',
  addForProject: 'Add one for the project',
  addMine: 'Add one for myself',
  dialogTitle: 'The AI cannot run yet',
  goOn: 'Go on without AI',
  // On a message that leaves by itself; it opens the explanation above
  whatToDo: 'What can I do?',

  // --- Settings: the keys and the form ---
  mineTitle: 'Your AI keys',
  projectTitle: "The project's AI keys",
  what: 'A key is a long code that lets prumo use the AI of a company, such as OpenAI, on an account there. The company charges that account for what the AI does. A ChatGPT or Claude subscription does not include a key.',
  whoUsesMine: 'prumo stores your key encrypted. Only the AI runs that you start use it.',
  whoUsesProject: 'prumo stores the key encrypted. Everybody in the project who has no key of their own runs the AI on it.',
  company: 'AI company',
  companyPlaceholder: 'Choose a company',
  projectUses: 'This project uses {{company}}. Not sure? Keep it.',
  projectUsesAnother: 'This project uses {{company}}. A key from {{chosen}} helps only after one of its models is chosen.',
  startsWith: 'Not sure? Keep {{company}}: a new project uses it.',
  getLabel: 'No key yet?',
  get: 'Get a key from {{company}}',
  getHow: 'This opens a page of {{company}} in a new tab. Sign in or create an account, create a key and copy it. {{company}} may ask for a way to pay first.',
  key: 'Key',
  keyPlaceholder: 'Paste the key here',
  save: 'Save key',
  checking: 'Checking the key…',
  refused: '{{company}} did not accept this key, so it was not saved. Copy the whole key and try again.',
  refusedKept: '{{company}} did not accept this key, and prumo could not remove it. Remove it from the list, then try again.',
  notSaved: 'The key was not saved: {{reason}}',
  works: 'The {{company}} key is saved, and {{company}} accepted it.',
  unchecked: 'The {{company}} key is saved, but prumo could not check it now.',
} as const;
