/** Copy for Reporting: counts, flow diagram, methods text and audit log (roadmap spec 5.10). */
export const reporting = {
  tabCounts: 'Counts',
  tabDiagram: 'Diagram',

  // Flow diagram
  diagramTitle: 'PRISMA 2020 flow diagram',
  diagramDesc: 'Flow of records and reports through identification, screening and inclusion.',
  diagramTextAlternative: 'Text alternative to the flow diagram',
  diagramLoading: 'Loading the flow diagram',
  diagramError: 'Could not load the flow diagram',
  diagramBrokenTitle: 'The diagram cannot be drawn',
  diagramBrokenBody:
    'These counts do not add up, so no figure is shown: {{names}}. The Counts view lists the numbers.',

  boxIdentification: 'Identification',
  boxRemoved: 'Removed before screening',
  boxScreened: 'Records screened',
  boxExcluded: 'Records excluded',
  boxSought: 'Reports sought for retrieval',
  boxNotRetrieved: 'Reports not retrieved',
  boxAssessed: 'Reports assessed for eligibility',
  boxReportsExcluded: 'Reports excluded',
  boxIncluded: 'Studies included',
  boxExternal: 'Selected outside prumo',

  lineSource: '{{source}}: {{n}}',
  lineTotal: 'Total: {{n}}',
  lineDuplicates: 'Duplicates: {{n}}',
  lineOther: 'Other reasons: {{n}}',
  lineNotFound: 'Not found: {{n}}',
  lineScreened: 'Screened: {{n}}',
  lineDecided: 'With an outcome: {{n}}',
  lineMaybe: 'Maybe (not assessed): {{n}}',
  lineRecords: 'Records: {{n}}',
  lineReports: 'Reports: {{n}}',
  lineReasonCount: '{{reason}}: {{n}}',
  lineStudies: 'Studies: {{n}}',
  lineStudiesUnverified: 'Studies: Not verified',
  lineBeforeSelection: 'Screened before selection: Not recorded',
  lineInProgress: 'Full-text screening is in progress',
} as const;
