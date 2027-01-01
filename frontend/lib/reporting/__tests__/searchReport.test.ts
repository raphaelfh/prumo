import {describe, expect, it, vi} from 'vitest';

// Import days are the reader's own: pin the zone before the date formatters are made.
vi.hoisted(() => {
  process.env.TZ = 'UTC';
});

import {buildSearchReport, type ReportItem} from '@/lib/reporting/searchReport';
import type {SearchReportRead} from '@/services/reportingService';
import {pubmedRun, registerRun, reportRead, reportRun, type ReportSource} from '@/test/helpers/searchReport';

type Entry = Extract<ReportItem, {kind: 'entry'}>;
type Strategy = NonNullable<SearchReportRead['strategy']>;

const lines = (items: ReportItem[]): string[] =>
  items.flatMap((item) => (item.kind === 'line' ? [item.text] : item.kind === 'entry' ? lines(item.items) : []));
const queries = (items: ReportItem[]) =>
  items.flatMap((item): {label: string; text: string}[] =>
    item.kind === 'query' ? [{label: item.label, text: item.text}] : item.kind === 'entry' ? queries(item.items) : [],
  );
const build = (over: Partial<SearchReportRead>) => buildSearchReport(reportRead(over));
const section = (over: Partial<SearchReportRead>, id: string) => build(over).sections.find((one) => one.id === id);
const said = (over: Partial<SearchReportRead>, id: string) => lines(section(over, id)?.items ?? []);
const sources = (over: Partial<SearchReportRead>) =>
  (section(over, 'sources')?.items ?? []).filter((item): item is Entry => item.kind === 'entry');
/** What the report says of one search, without the lines of its source. */
const told = (run: ReturnType<typeof reportRun>) => {
  const search = sources({searches: [run]})[0].items.find((item): item is Entry => item.kind === 'entry');
  return {title: search?.title, summary: search?.summary, lines: lines(search?.items ?? []), queries: queries(search?.items ?? [])};
};
const gaps = (over: Partial<SearchReportRead>) => build(over).gaps.map(({text}) => text);
const strategy = (over: Partial<Strategy> = {}): Strategy => ({
  known_articles: 0,
  reused: [],
  reused_from: 'protocol',
  peer_review: null,
  ...over,
});
const identified = (over: Partial<ReportSource> = {}): ReportSource => ({source: 'embase', count: 812, ...over});
const OTHER_METHODS_GAP = 'Other methods: add what was done, and when.';

describe('one search', () => {
  it('a search made outside prumo, with every fact', () => {
    expect(told(reportRun())).toEqual({
      title: 'Mar 1, 2026',
      summary: '812 found',
      lines: ['Platform: Ovid', 'Found: 812', 'Imported: 800', 'Pasted by the team', 'Limits: English only'],
      queries: [{label: 'Query', text: 'exp asthma/'}],
    });
  });

  it('a search made outside prumo, with none', () => {
    const run = reportRun({
      platform: null, found: null, query_text: null, query_origin: 'not_recorded', limits_state: 'not_recorded', limits_note: null,
    });
    expect(told(run)).toMatchObject({
      summary: 'Found: not recorded',
      lines: ['Platform: not recorded', 'Found: not recorded', 'Imported: 800', 'The query was not kept', 'Limits: not recorded'],
      queries: [],
    });
  });

  it('a pasted query run on PubMed names its platform, and its limits are part of it', () => {
    const run = told(pubmedRun({reading: '"asthma"[Title/Abstract]', skipped: ['the', 'of'], protocol_version: 3}));
    expect(run.lines).toEqual([
      'Platform: PubMed (NCBI), searched from prumo',
      'Found: 812',
      'Imported: 800',
      'Run in prumo',
      'PubMed skipped: the; of',
      'Limits: any limits are part of the query; none was recorded separately.',
      'It ran the query of protocol version 3.',
    ]);
    expect(run.queries).toEqual([
      {label: 'Query', text: 'asthma[tiab]'},
      {label: 'PubMed read it as', text: '"asthma"[Title/Abstract]'},
    ]);
    expect(run.lines.join()).not.toContain('not recorded');
  });

  it('a register run says its concepts, its data and that no limit was sent', () => {
    const run = told(registerRun());
    expect(run.lines).toEqual([
      'Platform: ClinicalTrials.gov, searched through its API from prumo',
      'Found: 812',
      'Imported: 800',
      'Run in prumo',
      'Concepts: Population, Drug',
      'Not sent: steroid*',
      'Data of Feb 27, 2026, API 2.0.3. The register added synonyms.',
      'Limits: none was sent to ClinicalTrials.gov.',
    ]);
    expect(run.lines.join()).not.toContain('not recorded');
  });

  it('a register run never says that it ran the query of the protocol: it sent its own', () => {
    const {lines: all} = told(registerRun({protocol_version: 3}));
    expect(all.at(-1)).toBe('Its concepts were taken from the strategy of protocol version 3.');
    expect(all.join()).not.toContain('It ran the query');
  });

  it.each([
    [null, 'Found: not recorded', 'Found: not recorded'],
    [0, 'Found: 0', '0 found'],
    [1, 'Found: 1', '1 found'],
    [12345, 'Found: 12,345', '12,345 found'],
  ])('found %s', (found, line, summary) => {
    const run = told(reportRun({found}));
    expect(run.lines).toContain(line);
    expect(run.summary).toBe(summary);
  });

  it.each([
    ['as_copied', 'As copied from prumo'],
    ['changed', "Changed from prumo's text"],
  ] as const)('the origin %s', (query_origin, line) => {
    expect(told(reportRun({query_origin})).lines).toContain(line);
  });

  it('the limits that were listed, each with its reason', () => {
    const run = pubmedRun({
      limits_state: 'listed',
      limits: {dates: {from_date: '2010-01-01', to_date: null, reason: 'New drug'}, humans: {reason: 'People only'}},
    });
    expect(told(run).lines.slice(-3)).toEqual([
      'Limits, each with its reason:',
      'Publication dates: From 2010-01-01. Reason: New drug',
      'Humans. Reason: People only',
    ]);
  });

  it.each([
    ['none', 'Limits: none'],
    ['unreadable', 'Limits: saved by a newer version of prumo, so they cannot be read now.'],
  ] as const)('limits %s', (limits_state, line) => {
    expect(told(pubmedRun({limits_state})).lines).toContain(line);
  });

  it('one unreadable record has its line, and the import is complete', () => {
    const run = told(pubmedRun({unreadable: 1}));
    expect(run.lines).toContain('1 record came back from PubMed but could not be read');
    expect(run.lines).not.toContain('The import is not complete.');
  });

  it('what did not come in, each only when there is some', () => {
    const items = sources({searches: [pubmedRun({repeated: 1, refused: 2, not_found: 1, unfinished: true})]})[0].items;
    const all = lines(items);
    expect(all).toContain('1 of them is a further copy in the same file. Reporting counts the record once.');
    expect(all).toContain('2 records were refused');
    expect(all).toContain('PubMed did not return 1 record');
    expect(all.join()).not.toContain('could not be read');
    const search = items.find((item): item is Entry => item.kind === 'entry');
    expect(search?.items).toContainEqual({kind: 'line', text: 'The import is not complete.', attention: true});
  });

  it('a reason stands in the place of the number imported', () => {
    const run = told(reportRun({imported: 0, not_imported_reason: 'No export'}));
    expect(run.lines).toContain('Not imported: No export');
    expect(run.lines.join()).not.toContain('Imported:');
  });
});

describe('sources', () => {
  it.each([
    ['0 results', {found: 0, imported: 0}],
    ['a reason', {found: 5, imported: 0, not_imported_reason: 'No export'}],
    ['a failed import', {found: 5, imported: 0, unfinished: true}],
  ])('40 records without a search and one logged search with %s: its date stands', (_name, over) => {
    const [pubmed] = sources({
      identified: [identified({
        source: 'pubmed', count: 40, unsearched_count: 40,
        first_unsearched_import: '2026-11-03T10:00:00Z', last_unsearched_import: '2026-11-03T12:00:00Z',
      })],
      searches: [pubmedRun(over)],
    });
    expect(lines(pubmed.items).slice(0, 3)).toEqual([
      '40 records identified.',
      'Searched Mar 1, 2026.',
      '40 of these records have no search recorded, imported Nov 3, 2026.',
    ]);
    expect(lines(pubmed.items)).not.toContain('No search recorded.');
    expect(pubmed.summary).toBe('40 identified · last searched Mar 1, 2026');
  });

  it('without a search, and that only then: no search recorded', () => {
    const [file] = sources({identified: [identified({source: 'ris', count: 1})]});
    expect(lines(file.items)).toEqual(['1 record identified.', 'No search recorded.']);
    expect(file.summary).toBe('1 identified · no search recorded');
  });

  it('records without a search: over two days, one, and with no date', () => {
    const say = (over: Partial<ReportSource>) =>
      lines(sources({identified: [identified(over)], searches: [reportRun()]})[0].items)[2];
    expect(say({
      unsearched_count: 3, first_unsearched_import: '2026-11-03T10:00:00Z', last_unsearched_import: '2026-11-05T10:00:00Z',
    })).toBe('3 of these records have no search recorded, imported Nov 3, 2026 to Nov 5, 2026.');
    expect(say({unsearched_count: 1})).toBe('1 of these records has no search recorded.');
    expect(say({unsearched_count: 3, first_unsearched_import: null, last_unsearched_import: null})).toBe(
      '3 of these records have no search recorded.',
    );
  });

  it('a later update with 0 results is the last date', () => {
    const [embase] = sources({
      identified: [identified()],
      searches: [reportRun(), reportRun({id: 's2', searched_on: '2026-06-01', found: 0, imported: 0})],
    });
    expect(lines(embase.items)[1]).toBe('Last searched Jun 1, 2026 (2 searches, first Mar 1, 2026).');
    expect(embase.items.filter((item) => item.kind === 'entry').map(({title}) => title)).toEqual(['Mar 1, 2026', 'Jun 1, 2026']);
  });

  it('two searches of one day', () => {
    const [embase] = sources({searches: [reportRun(), reportRun({id: 's2'})]});
    expect(lines(embase.items).slice(0, 2)).toEqual(['0 records identified.', 'Searched Mar 1, 2026 (2 searches).']);
  });

  it('an other name in another case is the same source', () => {
    const all = sources({
      identified: [identified({source: 'other', label: 'CINAHL'}), identified({source: 'zotero', count: 2})],
      searches: [reportRun({source: 'other', source_label: ' cinahl'}), pubmedRun({id: 's2'})],
    });
    expect(all.map(({title}) => title)).toEqual(['CINAHL', 'Zotero, source not recorded', 'PubMed']);
    expect(lines(all[0].items)).toContain('Searched Mar 1, 2026.');
  });

  it('a study register is told as one, from its search or from the count', () => {
    const line = 'This source is a study register.';
    expect(lines(sources({searches: [registerRun()]})[0].items)).toContain(line);
    expect(lines(sources({identified: [identified({source: 'ictrp', kind: 'register'})]})[0].items)).toContain(line);
    // Its only search was withdrawn, so nothing sends its kind.
    expect(lines(sources({identified: [identified({source: 'clinicaltrials', kind: null})]})[0].items)).toContain(line);
    const named = {source: 'other', source_label: 'EU CTR', kind: 'register'} as const;
    expect(lines(sources({searches: [reportRun(named)]})[0].items)).toContain(line);
    expect(said({identified: [identified()], searches: [reportRun()]}, 'sources')).not.toContain(line);
  });

  it('ends with the total, and never with a sum or a difference', () => {
    const over = {
      identified: [identified({count: 700}), identified({source: 'pubmed', count: 90})],
      identified_total: 790,
      searches: [reportRun({found: 812, imported: 803}), pubmedRun({id: 's2', found: 100, imported: 95})],
    };
    const all = said(over, 'sources');
    expect(all.at(-1)).toBe('Records identified: 790.');
    const numbers = [...all, ...gaps(over), build(over).note].join(' ').match(/\d+/g) ?? [];
    expect(new Set(numbers)).toEqual(new Set(['700', '90', '790', '812', '803', '100', '95', '1', '2026']));
  });
});

describe('planned databases', () => {
  const other = (source_label: string) => reportRun({source: 'other', source_label});

  it.each([
    ['every name covered', ['Cochrane Library', 'cinahl '], [reportRun({source: 'central'}), other('CINAHL')]],
    ['no name', ['  '], []],
  ])('no section: %s', (_name, databases, searches) => {
    expect(section({databases, searches}, 'planned')).toBeUndefined();
  });

  it('missing names, once each, as written', () => {
    expect(said({databases: ['Scopus', ' LILACS ', 'scopus'], searches: [reportRun()]}, 'planned')).toEqual([
      'With no search recorded: Scopus; LILACS.',
    ]);
  });

  it('a name that holds that of a searched source is to check, else missing', () => {
    const databases = ['Embase (Ovid)'];
    expect(said({databases, searches: [reportRun()]}, 'planned')).toEqual([
      'Embase (Ovid): a search of Embase is recorded. Check that it is this one.',
    ]);
    expect(said({databases, searches: [pubmedRun()]}, 'planned')).toEqual(['With no search recorded: Embase (Ovid).']);
    // The withdrawn never reach the browser: a source that had only those has no search here.
    expect(said({databases: ['Embase'], searches: []}, 'planned')).toEqual(['With no search recorded: Embase.']);
  });

  it('a name and the label of an other source that hold one another', () => {
    expect(said({databases: ['APA PsycInfo'], searches: [other('PsycINFO')]}, 'planned')).toEqual([
      'APA PsycInfo: a search of PsycINFO is recorded. Check that it is this one.',
    ]);
    expect(said({databases: ['Embase'], searches: [other('Embase (Ovid)')]}, 'planned')).toEqual([
      'Embase: a search of Embase (Ovid) is recorded. Check that it is this one.',
    ]);
    expect(said({databases: ['Web of ERIC'], searches: [other('Web')]}, 'planned')).toEqual(['With no search recorded: Web of ERIC.']);
  });
});

describe('strategy', () => {
  it('without one, or with nothing kept', () => {
    const nothing = [
      'Known articles: none recorded in prumo.',
      'Published strategies and filters: none recorded.',
      'Peer review: none recorded.',
    ];
    expect(said({}, 'strategy')).toEqual(nothing);
    expect(said({strategy: strategy()}, 'strategy')).toEqual(nothing);
  });

  it.each([
    [1, '1 known article was listed to test the search. Result: not recorded; add it to your copy.'],
    [3, '3 known articles were listed to test the search. Result: not recorded; add it to your copy.'],
  ])('%s known articles', (known_articles, line) => {
    expect(said({strategy: strategy({known_articles})}, 'strategy')[0]).toBe(line);
  });

  it('reused strategies and filters, and whose they are', () => {
    const reused: Strategy['reused'] = [{kind: 'filter', note: 'The trial terms', reference: 'Cochrane Handbook'}];
    expect(said({strategy: strategy({reused})}, 'strategy').slice(1, 4)).toEqual([
      'Published strategies and filters. From the strategy saved in the protocol.',
      'Filter: The trial terms',
      'Reference: Cochrane Handbook',
    ]);
    expect(said({strategy: strategy({reused, reused_from: 'working'})}, 'strategy')).toContain(
      'Published strategies and filters. From the working strategy.',
    );
  });

  it.each([
    [['s1'], 'The reviewed query was run on Mar 1, 2026.'],
    [['s1', 's2'], 'The reviewed query was run on Mar 1, 2026; Jun 1, 2026.'],
    [[], 'No PubMed search in this report ran exactly the reviewed query.'],
  ])('a peer review run in %j', (ran_in, line) => {
    const over = {
      searches: [pubmedRun(), pubmedRun({id: 's2', searched_on: '2026-06-01'})],
      strategy: strategy({peer_review: {name: 'Ana Reis', reviewed_on: '2026-02-20', ran_in}}),
    };
    expect(said(over, 'strategy').slice(-2)).toEqual([
      'Peer reviewed by Ana Reis on Feb 20, 2026. The review covers the PubMed query only.',
      line,
    ]);
  });

  it('one that cannot be read says only that', () => {
    expect(said({strategy_unreadable: true}, 'strategy')).toEqual([
      'The strategy was saved by a newer version of prumo and cannot be read now.',
    ]);
  });
});

describe('other methods and AI', () => {
  const UNKNOWN = 'prumo does not record whether this was done. Add what was done, and when.';

  it('the two texts of the protocol, line by line, each under the name of its field', () => {
    expect(said({other_methods: 'Reference lists\n\n- Experts', unpublished_studies: 'Theses'}, 'other')).toEqual([
      'Written in the protocol:', 'Other sources:', 'Reference lists', '- Experts', 'Unpublished studies:', 'Theses', UNKNOWN,
    ]);
    expect(said({other_methods: ' ', unpublished_studies: 'No'}, 'other')).toEqual([
      'Written in the protocol:', 'Unpublished studies:', 'No', UNKNOWN,
    ]);
    expect(said({}, 'other')).toEqual(['Nothing recorded in the protocol.', UNKNOWN]);
  });

  const use = {model: 'model-a', question_sent: true, offered: 5, accepted: 2, dismissed: 1, undecided: 2};

  it('the terms of each model', () => {
    const ai_use = [use, {...use, question_sent: false, offered: 1, accepted: 0, dismissed: 0, undecided: 1}];
    expect(said({ai_use}, 'ai')).toEqual([
      'model-a: 5 terms were offered, 2 accepted, 1 dismissed, 2 not decided. The review question was sent.',
      'model-a: 1 term was offered, 0 accepted, 0 dismissed, 1 not decided. The review question was not sent.',
      'Accepted terms may have been edited or removed later; the queries above are what was searched.',
    ]);
  });

  it('a model that offered none, and no use at all', () => {
    expect(said({ai_use: [{...use, offered: 0, accepted: 0, dismissed: 0, undecided: 0}]}, 'ai')).toEqual([
      'AI was asked for search terms (model-a); no term was offered. The review question was sent.',
    ]);
    expect(said({}, 'ai')).toEqual(['No AI-suggested search terms are recorded.']);
  });
});

describe('gaps', () => {
  it('one line for each kind, with its number and its place', () => {
    const missing = {platform: null, found: null, query_text: null, query_origin: 'not_recorded', limits_state: 'not_recorded'} as const;
    const report = build({
      identified: [identified({unsearched_count: 3}), identified({source: 'ris', count: 40})],
      searches: [
        reportRun({...missing, unfinished: true}),
        reportRun({id: 's2', platform: null, unfinished: true}),
      ],
      databases: ['Scopus', 'Embase (Ovid)'],
      strategy: strategy({known_articles: 2}),
    });
    expect(report.gaps).toEqual([
      {text: 'Imports that are not complete: 2.', to: 'sources'},
      {text: 'Records with no search recorded: 43.', to: 'sources'},
      {text: 'Not recorded for searches made outside prumo: platform (2), number found (1), query (1), limits (1).', to: 'sources'},
      {text: 'Planned databases with no search recorded, or to check: 2.', to: 'sources'},
      {text: 'Result of the check with known articles (2 listed): not recorded; add it to your copy.', to: 'search'},
      {text: OTHER_METHODS_GAP, to: 'search'},
    ]);
  });

  it('an article added by hand comes from no search, so it is not asked for', () => {
    const by_hand = identified({source: 'manual', count: 5, unsearched_count: 5});
    expect(gaps({identified: [by_hand]})).toEqual([OTHER_METHODS_GAP]);
    expect(gaps({identified: [by_hand, identified({source: 'ris', count: 2})]})).toContain('Records with no search recorded: 2.');
  });

  it('a search run in prumo leaves none', () => {
    const searches = [pubmedRun(), registerRun({id: 's2'})];
    expect(gaps({identified: [identified({source: 'pubmed', unsearched_count: 0})], searches})).toEqual([OTHER_METHODS_GAP]);
  });
});

it('the sections stand in their order, and an older server may leave optional fields out', () => {
  const report = build({identified: [{source: 'pubmed', count: 4}], searches: [pubmedRun()], databases: ['Scopus']});
  expect(report.sections.map(({id}) => id)).toEqual(['sources', 'planned', 'strategy', 'other', 'ai']);
  expect(report.closing).toBe('Deduplication: see the Methods text and the PRISMA flow diagram.');
  expect(JSON.stringify(report)).not.toMatch(/undefined|NaN|Invalid|\{\{/);
});

it('a summary never tells what the section lacks', () => {
  const report = build({
    databases: ['Scopus', 'Embase (Ovid)'],
    searches: [reportRun()],
    strategy: strategy({known_articles: 3, peer_review: {name: 'Ana', reviewed_on: '2026-02-20', ran_in: []}}),
    other_methods: 'Experts',
    ai_use: [{model: 'model-a', question_sent: true, offered: 5, accepted: 2, dismissed: 1, undecided: 2}],
  });
  expect(report.sections.map(({summary}) => summary)).toEqual([
    'Records identified: 0',
    'With no search recorded: 1 · to check: 1',
    'Known articles: 3 · peer reviewed',
    'Written in the protocol',
    'model-a',
  ]);
  expect(build({}).sections.map(({summary}) => summary)).toEqual([
    'Records identified: 0',
    'Known articles: none recorded · no peer review recorded',
    'Nothing recorded in the protocol',
    'None recorded',
  ]);
});
