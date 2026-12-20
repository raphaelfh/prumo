/** Copy for reports chosen outside prumo: the selection action and its preview (roadmap spec §5.6). */
export const external = {
  markAction: 'Mark as externally selected',
  dialogTitle: 'Mark as externally selected',
  dialogDescription:
    'Record that these reports were chosen outside prumo. They become the Externally selected scope in Extraction and Quality.',
  sourceLabel: 'Source',
  dateLabel: 'Selection date',
  noteLabel: 'Note',
  checking: 'Checking the selected reports...',
  previewErrorTitle: 'Could not check these reports',
  nothingNew: 'Nothing new to select: every report is already selected or cannot be selected.',
  willSelect: '{{n}} reports will be selected',
  willSelectOne: '1 report will be selected',
  alreadySelected: '{{n}} already selected',
  refused: '{{n}} removed duplicates cannot be selected',
  refusedOne: '1 removed duplicate cannot be selected',
  overlapWarning:
    '{{n}} were excluded in screening. They stay out of the external scope until you remove their selection.',
  enteringList: 'Reports that will enter the external scope',
  overlapList: 'Reports kept out because screening excluded them',
  untitled: 'Untitled report',
  confirm: 'Select reports',
  confirming: 'Selecting...',
  selected: '{{n}} reports selected as outside prumo',
  selectedOne: '1 report selected as outside prumo',
  notFound: 'A selected report is no longer in this project. Reload and try again.',
  writeError: 'Could not select these reports',
} as const;
