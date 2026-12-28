/** Answers of the search report's read, for the tests of its text and of its page. */
import type {SearchReportRead} from '@/services/reportingService';

export type ReportRun = SearchReportRead['searches'][number];
export type ReportSource = SearchReportRead['identified'][number];

/** A search of Embase made outside prumo, with every field a person can fill. */
export const reportRun = (over: Partial<ReportRun> = {}): ReportRun => ({
  id: 's1',
  source: 'embase',
  source_label: null,
  kind: 'database',
  platform: 'Ovid',
  searched_on: '2026-03-01',
  query_text: 'exp asthma/',
  query_origin: 'pasted',
  reading: null,
  skipped: [],
  register_run: null,
  found: 812,
  imported: 800,
  refused: 0,
  not_found: 0,
  unreadable: 0,
  not_imported_reason: null,
  unfinished: false,
  limits_state: 'note',
  limits: null,
  limits_note: 'English only',
  protocol_version: null,
  ...over,
});

/** A query run on PubMed from prumo. */
export const pubmedRun = (over: Partial<ReportRun> = {}): ReportRun =>
  reportRun({
    source: 'pubmed',
    platform: null,
    query_text: 'asthma[tiab]',
    query_origin: 'run_here',
    limits_state: 'in_query',
    limits_note: null,
    ...over,
  });

/** A run on ClinicalTrials.gov. */
export const registerRun = (over: Partial<ReportRun> = {}): ReportRun =>
  pubmedRun({
    source: 'clinicaltrials',
    kind: 'register',
    query_text: 'asthma AND steroids',
    register_run: {
      concepts: ['Population', 'Drug'],
      left_out: ['steroid*'],
      api_version: '2.0.3',
      data_timestamp: '2026-02-27T09:00:05',
    },
    limits_state: 'not_sent',
    ...over,
  });

export const reportRead = (over: Partial<SearchReportRead> = {}): SearchReportRead => ({
  title: 'Steroids for asthma',
  identified: [],
  identified_total: 0,
  searches: [],
  strategy: null,
  strategy_unreadable: false,
  databases: [],
  other_methods: null,
  unpublished_studies: null,
  ai_use: [],
  ...over,
});

/** A project with one of everything, and with texts of people that are hard to write in Markdown. */
export const FULL_REPORT: SearchReportRead = reportRead({
  title: 'Steroids_for *asthma*',
  identified: [
    {source: 'pubmed', count: 512, kind: 'database', unsearched_count: 12, first_unsearched_import: '2026-01-10T10:00:00Z', last_unsearched_import: '2026-01-12T10:00:00Z'},
    {source: 'embase', count: 300, kind: 'database', unsearched_count: 0},
    {source: 'clinicaltrials', count: 25, kind: 'register', unsearched_count: 0},
    {source: 'ris', count: 40, kind: null, unsearched_count: 40},
  ],
  identified_total: 877,
  searches: [
    pubmedRun({
      id: 'p', found: 502, imported: 501, unreadable: 1, reading: '"asthma"[Title/Abstract]', skipped: ['the'], protocol_version: 2,
      query_text: '(asthma[tiab]\nOR ````wheez*````[tiab])',
    }),
    registerRun({id: 'r', found: 25, imported: 25}),
    reportRun({id: 'e1', imported: 812}),
    reportRun({
      id: 'o', source: 'other', source_label: 'Base | #1', platform: null, found: 9, imported: 0, query_text: null,
      query_origin: 'not_recorded', limits_state: 'not_recorded', limits_note: null, not_imported_reason: 'The site has <b>no</b> export',
    }),
    reportRun({id: 'e2', searched_on: '2026-06-01', found: 0, imported: 0, query_origin: 'as_copied'}),
  ],
  strategy: {
    known_articles: 3,
    reused: [{kind: 'filter', note: 'Trial terms\nof the handbook', reference: 'Cochrane & others, 6.5'}],
    reused_from: 'protocol',
    peer_review: {name: 'A*B_[x](y)', reviewed_on: '2026-02-20', ran_in: ['p']},
  },
  databases: ['MEDLINE', 'Embase', 'Embase (Ovid)', 'Scopus'],
  other_methods: '- Reference lists of included studies\n- Experts in `asthma`',
  unpublished_studies: '1. Theses\n2. Conference abstracts',
  ai_use: [{model: 'model-a', question_sent: true, offered: 12, accepted: 5, dismissed: 3, undecided: 4}],
});
