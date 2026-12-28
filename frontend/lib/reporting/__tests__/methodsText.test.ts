import {afterEach, describe, expect, it, vi} from 'vitest';

// Import days are the reader's own: pin the zone before the date formatters are made.
vi.hoisted(() => {
  process.env.TZ = 'UTC';
});

import {buildMethodsText, type MethodsFacts} from '@/lib/reporting/methodsText';

const COUNTS = {
  identified: [{source: 'pubmed', count: 10}],
  identified_total: 10,
  duplicates_removed: 2,
  screened: 8,
  not_yet_screened: 0,
  externally_selected: 2,
  externally_selected_groups: [{source: 'Registry', selected_on: '2026-12-01', count: 2}],
};

const FACTS = {
  sources: [{source: 'pubmed', count: 10, first_imported: '2026-11-01T00:00:00Z', last_imported: '2026-11-03T00:00:00Z'}],
  dedup_bases: [{basis: 'doi', count: 1}, {basis: 'matched_at_import', count: 1}],
  duplicates_by_rule: 0,
  duplicates_by_person: 1,
  duplicate_rule_version: null,
  title_abstract: {decided_by_one: 2, decided_by_two: 5, waiting: 1, settled_by_pair: 2, settled_by_other: 1,
    choice_changes: ['2026-12-02T09:00:00Z', '2026-12-02T11:00:00Z', '2026-12-05T09:00:00Z']},
  full_text: {decided_by_one: 1, decided_by_two: 0, waiting: 0, settled_by_pair: 0, settled_by_other: 0,
    choice_changes: []},
  full_text_in_progress: false,
  reports_not_retrieved: 1,
  external_groups: [{source: 'Registry', selected_on: '2026-12-01', count: 2}],
  eligibility_changes_after_screening: null,
  counts: COUNTS,
} as unknown as MethodsFacts;

const NO_AI = 'No AI pre-screening is recorded.';

describe('buildMethodsText', () => {
  it('states sources with import dates, deduplication, reviewers and retrieval', () => {
    const text = buildMethodsText(FACTS, NO_AI, null);
    expect(text).toContain('PubMed (n = 10, imported Nov 1, 2026 to Nov 3, 2026)');
    expect(text).toContain('Records identified: 10');
    expect(text).toContain('Records screened: 8');
    expect(text).toContain('2 duplicates were removed (DOI: 1, matched at import: 1)');
    expect(text.split('\n')).toContain(
      'At title and abstract, one person decided 2 records and two people, without seeing each other\'s answers, decided 5. ' +
        '1 record still waits. ' +
        'Differences were settled by the two people themselves in 2 records and by another team member in 1. ' +
        'Who decides at title and abstract was changed on Dec 2, 2026; Dec 5, 2026 (UTC).',
    );
    expect(text.split('\n')).toContain('At full text, one person decided 1 record.');
    expect(text).toContain('1 report could not be retrieved');
    expect(text).toContain('2 reports were selected outside prumo (Registry, 2 reports, selected Dec 1, 2026)');
    expect(text).toContain(`AI use: ${NO_AI}`);
  });

  // A half-done deploy: the new page reads the old server's response.
  it('leaves the phase sentences out when the response has no phase facts', () => {
    const old = {...FACTS, title_abstract: undefined, full_text: undefined} as unknown as MethodsFacts;
    const text = buildMethodsText(old, NO_AI, null);
    expect(text).toContain('Records screened: 8');
    expect(text).not.toContain('At title and abstract');
    expect(text).not.toContain('undefined');
  });

  it.each([[{first_imported: null, last_imported: null}], [{}]])('names a source without import dates %o', (dates) => {
    const undated = {...FACTS, sources: [{source: 'pubmed', count: 1, ...dates}]} as unknown as MethodsFacts;
    expect(buildMethodsText(undated, NO_AI, null)).toMatch(/PubMed \(n = 1\)/);
  });

  const sourcesSentence = (...sources: Record<string, unknown>[]) =>
    buildMethodsText({...FACTS, sources} as unknown as MethodsFacts, NO_AI, null).split('\n')[0];

  const EMBASE = {
    source: 'embase',
    count: 812,
    first_imported: '2026-03-02T00:00:00Z',
    last_imported: '2026-03-02T09:00:00Z',
  };

  it('puts the day of the search before the import day', () => {
    expect(sourcesSentence({...EMBASE, first_searched_on: '2026-03-01', last_searched_on: '2026-03-01'})).toBe(
      'Sources and import dates: Embase (n = 812, searched Mar 1, 2026, imported Mar 2, 2026).',
    );
  });

  it('gives a range when the search dates differ, and the name of an "other" source', () => {
    const source = {...EMBASE, source: 'other', label: 'PsycINFO', first_searched_on: '2026-02-20',
      last_searched_on: '2026-03-01', last_imported: '2026-03-05T00:00:00Z'};
    expect(sourcesSentence(source)).toBe(
      'Sources and import dates: PsycINFO (n = 812, first search with records Feb 20, 2026, last search with records Mar 1, 2026, imported Mar 2, 2026 to Mar 5, 2026).',
    );
  });

  it('without search dates reads exactly as before', () => {
    expect(sourcesSentence({...EMBASE, first_searched_on: null, last_searched_on: null})).toBe(
      'Sources and import dates: Embase (n = 812, imported Mar 2, 2026).',
    );
  });

  it('keeps the search date of a source without import dates', () => {
    const source = {...EMBASE, first_imported: null, last_imported: null, first_searched_on: '2026-03-01',
      last_searched_on: '2026-03-01'};
    expect(sourcesSentence(source)).toBe('Sources and import dates: Embase (n = 812, searched Mar 1, 2026).');
    expect(sourcesSentence({...source, last_searched_on: '2026-03-04'})).toBe(
      'Sources and import dates: Embase (n = 812, first search with records Mar 1, 2026, last search with records Mar 4, 2026).',
    );
  });

  const BOTH = {
    source: 'pubmed', count: 10, first_searched_on: '2026-11-01', last_searched_on: '2026-11-01',
    first_imported: '2026-11-01T00:00:00Z', last_imported: '2026-11-03T00:00:00Z', unsearched_count: 3,
    first_unsearched_import: '2026-11-03T00:00:00Z', last_unsearched_import: '2026-11-03T08:00:00Z',
  };

  it('a source with both says how many records have no search', () => {
    expect(sourcesSentence(BOTH)).toBe(
      'Sources and import dates: PubMed (n = 10, searched Nov 1, 2026, imported Nov 1, 2026 to Nov 3, 2026; ' +
        '3 of them with no search recorded, imported Nov 3, 2026).',
    );
    expect(sourcesSentence({...BOTH, first_unsearched_import: '2026-11-02T00:00:00Z'})).toContain(
      '; 3 of them with no search recorded, imported Nov 2, 2026 to Nov 3, 2026).',
    );
    expect(sourcesSentence({...BOTH, last_imported: BOTH.first_imported})).toContain(
      'imported Nov 1, 2026; 3 of them with no search recorded, imported Nov 3, 2026).',
    );
  });

  it('a count without dates ends the clause after "recorded"', () => {
    const undated = {...BOTH, unsearched_count: 1, first_unsearched_import: null, last_unsearched_import: null};
    expect(sourcesSentence(undated)).toContain('to Nov 3, 2026; 1 of them with no search recorded).');
    expect(sourcesSentence({...undated, first_imported: null, last_imported: null})).toBe(
      'Sources and import dates: PubMed (n = 10, searched Nov 1, 2026; 1 of them with no search recorded).',
    );
  });

  it('a source with no search at all reads as before', () => {
    expect(sourcesSentence({...BOTH, unsearched_count: 10, first_searched_on: null, last_searched_on: null})).toBe(
      'Sources and import dates: PubMed (n = 10, imported Nov 1, 2026 to Nov 3, 2026).',
    );
  });

  it.each([['an older server sends no such figure', undefined], ['a search found them all', 0]])('%s', (_name, n) => {
    expect(sourcesSentence({...BOTH, unsearched_count: n})).toBe(
      'Sources and import dates: PubMed (n = 10, searched Nov 1, 2026, imported Nov 1, 2026 to Nov 3, 2026).',
    );
  });

  it('uses the singular forms', () => {
    const one = {
      ...FACTS,
      sources: [{source: 'ris', count: 1, first_imported: '2026-11-01T00:00:00Z', last_imported: '2026-11-01T09:00:00Z'}],
      dedup_bases: [{basis: 'pmid', count: 1}],
      title_abstract: {decided_by_one: 0, decided_by_two: 1, waiting: 2, settled_by_pair: 1, settled_by_other: 0,
        choice_changes: []},
      full_text: {decided_by_one: 0, decided_by_two: 0, waiting: 3, settled_by_pair: 0, settled_by_other: 2,
        choice_changes: ['2026-12-02T09:00:00Z']},
      counts: {...COUNTS, duplicates_removed: 1, externally_selected: 1,
        externally_selected_groups: [{source: 'Registry', selected_on: null, count: 1}]},
      external_groups: [{source: 'Registry', selected_on: null, count: 1}],
    } as unknown as MethodsFacts;
    const text = buildMethodsText(one, NO_AI, null);
    expect(text).toContain('RIS (n = 1, imported Nov 1, 2026)');
    expect(text).toContain('1 duplicate was removed (PMID: 1)');
    expect(text).toContain(
      'At title and abstract, two people, without seeing each other\'s answers, decided 1 record. 2 records still wait. ' +
        'Differences were settled by the two people themselves in 1 record.',
    );
    expect(text).toContain(
      'At full text, 3 records still wait. Differences were settled by another team member in 2 records. ' +
        'Who decides at full text was changed on Dec 2, 2026 (UTC).',
    );
    expect(text).toContain('1 report was selected outside prumo (Registry, 1 report)');
  });

  it('tells removals by rule from removals by a person, with the rule version', () => {
    const removed = (over: Partial<MethodsFacts>) =>
      buildMethodsText({...FACTS, ...over, counts: {...FACTS.counts, duplicates_removed: 44}}, NO_AI, null);
    expect(removed({duplicates_by_rule: 41, duplicates_by_person: 3, duplicate_rule_version: 1})).toContain(
      '41 duplicate records were removed automatically by matching rules (version 1) and 3 by a person.',
    );
    expect(removed({duplicates_by_rule: 1, duplicates_by_person: 0, duplicate_rule_version: 2})).toContain(
      '1 duplicate record was removed automatically by matching rules (version 2) and 0 by a person.',
    );
  });

  it('says nothing of rules when none removed a record', () => {
    expect(buildMethodsText(FACTS, NO_AI, null)).not.toContain('matching rules');
  });

  it('states what people removed also when no rule removed anything', () => {
    const text = (n: number) => buildMethodsText({...FACTS, duplicates_by_person: n}, NO_AI, null);
    expect(text(1)).toContain('1 duplicate record was removed by a person.');
    expect(text(3)).toContain('3 duplicate records were removed by a person.');
    expect(text(0)).not.toContain('by a person');
  });

  it('states the records decided again after a merge, apart from settled differences', () => {
    const text = (n: number | undefined) =>
      buildMethodsText(
        {...FACTS, full_text: {...FACTS.full_text, settled_after_merge: n}} as MethodsFacts, NO_AI, null,
      ).split('\n').find((line) => line.startsWith('At full text'));
    expect(text(2)).toBe(
      'At full text, one person decided 1 record. 2 records whose copies had different answers were decided again.',
    );
    expect(text(1)).toContain('1 record whose copies had different answers was decided again.');
    expect(text(0)).not.toContain('copies');
    expect(text(undefined)).not.toContain('copies'); // an older server
  });

  it('says only how many duplicates were removed when an older server sends no more', () => {
    const {duplicates_by_rule, duplicates_by_person, duplicate_rule_version, ...older} = FACTS;
    const line = buildMethodsText(older as MethodsFacts, NO_AI, null)
      .split('\n')
      .find((each) => each.startsWith('Deduplication'));
    expect(line).toBe('Deduplication: 2 duplicates were removed (DOI: 1, matched at import: 1).');
  });

  it('says nothing of a phase whose figures are all zero', () => {
    const none = {decided_by_one: 0, decided_by_two: 0, waiting: 0, settled_by_pair: 0, settled_by_other: 0,
      settled_after_merge: 0, choice_changes: []};
    const text = buildMethodsText({...FACTS, title_abstract: none, full_text: none}, NO_AI, null);
    expect(text).not.toMatch(/title and abstract|full text,|decided|wait|Differences|Who decides/);
  });

  it('prints "not recorded" for every fact with no stored row', () => {
    const empty = {...FACTS, sources: [], dedup_bases: [], reports_not_retrieved: null,
      external_groups: []} as unknown as MethodsFacts;
    const text = buildMethodsText(empty, NO_AI, null);
    expect(text).toContain('Sources and import dates: not recorded.');
    expect(text).toContain('Deduplication: not recorded.');
    expect(text).toContain('Full-text retrieval: not recorded.');
    expect(text).not.toContain('External selection');
  });

  it('reports no duplicates, and flags full-text screening still in progress', () => {
    const f = {...FACTS, dedup_bases: [], full_text_in_progress: true, reports_not_retrieved: 0,
      counts: {...COUNTS, duplicates_removed: 0}} as unknown as MethodsFacts;
    const text = buildMethodsText(f, NO_AI, null);
    expect(text).toContain('Deduplication: no duplicates were removed.');
    expect(text).toContain('Full-text retrieval: every report sought was retrieved.');
    expect(text).toContain('Full-text screening was still in progress');
  });

  it('keeps the AI statement paragraphs as given', () => {
    const text = buildMethodsText(FACTS, 'First paragraph.\n\nSecond paragraph.', null);
    expect(text).toContain('AI use: First paragraph.\n\nSecond paragraph.');
  });

  const aiLines = (search_term_suggestions: MethodsFacts['search_term_suggestions'], ai = NO_AI) =>
    buildMethodsText({...FACTS, search_term_suggestions}, ai, null).split('\n').filter((l) => /\bAI\b/.test(l));
  const asked = (model: string, offered: number, accepted: number, question_sent = true) => ({
    model, question_sent, offered, accepted, dismissed: 0, undecided: offered - accepted,
  });

  it('has one AI line with the pre-screening and the terms', () => {
    expect(aiLines([asked('GPT-5', 12, 7), asked('Claude', 4, 0)])).toEqual([
      `AI use: ${NO_AI} For the search, AI offered terms (GPT-5): 7 of 12 were accepted. ` +
        'For the search, AI offered terms (Claude): 0 of 4 were accepted.',
    ]);
  });

  it('names a model once, asked with the question and without it', () => {
    expect(aiLines([asked('GPT-5', 0, 0, false), asked('GPT-5', 12, 7), asked('Claude', 4, 1)])).toEqual([
      `AI use: ${NO_AI} For the search, AI offered terms (GPT-5): 7 of 12 were accepted. ` +
        'For the search, AI offered terms (Claude): 1 of 4 was accepted.',
    ]);
  });

  it('says that no term was offered', () => {
    expect(aiLines([asked('GPT-5', 0, 0)])).toEqual([
      `AI use: ${NO_AI} AI was asked for search terms (GPT-5); no term was offered.`,
    ]);
  });

  it.each([[[]], [undefined]])('says nothing of terms when there was no run: %o', (none) => {
    expect(aiLines(none)).toEqual([`AI use: ${NO_AI}`]);
  });

  it('points to the search report only when every search holds its query', () => {
    const pointer = 'The search strategies are in the search report (supplement).';
    const searches_without_records = [
      {source: 'lilacs', label: null, searched_on: '2026-12-20', reported_count: 0, reason: null},
    ];
    const lines = (every_search_has_query: boolean | undefined) =>
      buildMethodsText({...FACTS, searches_without_records, every_search_has_query} as MethodsFacts, NO_AI, null).split('\n');
    expect(lines(true)[1]).toMatch(/^Also searched/);
    expect(lines(true)[2]).toBe(pointer);
    expect(lines(true)[3]).toBe('Records identified: 10.');
    expect(lines(false)).not.toContain(pointer);
    expect(lines(undefined)).not.toContain(pointer);
  });

  it('counts what waits as one number: nothing tells a held record from a disagreement', () => {
    const text = buildMethodsText(FACTS, NO_AI, null);
    expect(text).not.toMatch(/pending|held|in conflict|\d+ conflicts?|\d+ disagreements?/i);
  });
});

const BEGAN = '2026-11-20T10:00:00Z';
const EARLY = '2026-11-01T00:00:00Z';
const LATE = '2026-12-04T09:00:00Z';
const P = 'Changes to eligibility (criteria and PICOTS) after screening began: ';
const recordingBegan = (day: string) =>
  `Recording of changes began during ${day} (UTC); changes made before then were not recorded.`;

function changes(count: number, dates: string[], recorded_from: string | null, began = BEGAN) {
  const facts = {...FACTS, eligibility_changes_after_screening: {count, dates, recorded_from}};
  return buildMethodsText(facts, NO_AI, began);
}

const line = (...args: Parameters<typeof changes>) =>
  changes(...args)
    .split('\n')
    .find((l) => l.startsWith('Changes to eligibility'));

const STATES: [string, number, string[], string | null, string][] = [
  ['none', 0, [], EARLY, 'none.'],
  ['one', 1, ['2026-12-05T09:00:00Z'], EARLY, '1 change, on Dec 5, 2026 (UTC).'],
  ['several, a shared day named once', 3,
    ['2026-12-05T09:00:00Z', '2026-12-05T11:00:00Z', '2026-12-09T09:00:00Z'], EARLY,
    '3 changes, on Dec 5, 2026; Dec 9, 2026 (UTC).'],
  ['history starts late, none', 0, [], LATE, `none recorded. ${recordingBegan('Dec 4, 2026')}`],
  ['history starts late, one', 1, ['2026-12-05T09:00:00Z'], LATE,
    `1 change, on Dec 5, 2026 (UTC). ${recordingBegan('Dec 4, 2026')}`],
  ['history starts late, several', 2, ['2026-12-05T09:00:00Z', '2026-12-09T09:00:00Z'], LATE,
    `2 changes, on Dec 5, 2026; Dec 9, 2026 (UTC). ${recordingBegan('Dec 4, 2026')}`],
  ['history starts later on the day screening began', 0, [], '2026-11-20T15:00:00Z',
    `none recorded. ${recordingBegan('Nov 20, 2026')}`],
  ['no history', 0, [], null, 'not recorded.'],
];

describe('buildMethodsText: eligibility changes after screening began', () => {
  it.each(STATES)('%s', (_name, count, dates, from, tail) => {
    expect(line(count, dates, from)).toBe(P + tail);
  });

  it('counts a history that starts at the very moment screening began as complete', () => {
    expect(line(0, [], BEGAN)).toBe(`${P}none.`);
  });

  it('compares moments, not text', () => {
    expect(line(0, [], '2026-11-20T10:00:00.000000+00:00')).toBe(`${P}none.`);
  });

  it('says nothing before screening begins', () => {
    const text = buildMethodsText(FACTS, NO_AI, null);
    expect(text).not.toContain('Changes to eligibility');
  });

  it('comes after the reviewers and before retrieval', () => {
    const lines = changes(0, [], EARLY).split('\n');
    const at = lines.findIndex((l) => l.startsWith(P));
    expect(lines[at - 1]).toMatch(/^At full text/);
    expect(lines[at + 1]).toMatch(/^Full-text retrieval/);
  });

  it.each(STATES)('%s: never dates the start of screening, nor speaks of decisions or people', (_n, count, dates, from) => {
    const sentence = line(count, dates, from);
    expect(sentence).toBeDefined();
    // The day recording began may be the day screening began; no other part may name it.
    expect(sentence?.replace(/Recording of changes began during [^;]+;/, '')).not.toContain('Nov 20, 2026');
    expect(sentence).not.toMatch(/decision|reviewer|record(s)? screened|by /i);
  });

  it('searches without records get their own sentence', () => {
    const without = [
      {source: 'ictrp', label: null, searched_on: '2026-12-24', reported_count: 37, reason: 'no format prumo reads'},
      {source: 'lilacs', label: null, searched_on: '2026-12-20', reported_count: 0, reason: null},
      {source: 'other', label: 'PsycINFO', searched_on: '2026-12-02', reported_count: null, reason: 'no export'},
      {source: 'embase', label: null, searched_on: '2026-12-03', reported_count: 1, reason: 'print only'},
    ];
    const facts = {...FACTS, searches_without_records: without} as unknown as MethodsFacts;
    expect(buildMethodsText(facts, NO_AI, null).split('\n')[1]).toBe(
      'Also searched, with no record imported: ICTRP (37 results, searched Dec 24, 2026; not imported: no format prumo reads); ' +
        'LILACS (0 results, searched Dec 20, 2026); ' +
        'PsycINFO (number of results not recorded, searched Dec 2, 2026; not imported: no export); ' +
        'Embase (1 result, searched Dec 3, 2026; not imported: print only).',
    );
  });

  it.each([[{searches_without_records: []}], [{}]])('adds nothing for %o', (without) => {
    const facts = {...FACTS, ...without} as unknown as MethodsFacts;
    expect(buildMethodsText(facts, NO_AI, null)).toBe(
      [
        'Sources and import dates: PubMed (n = 10, imported Nov 1, 2026 to Nov 3, 2026).',
        ...buildMethodsText(FACTS, NO_AI, null).split('\n').slice(1),
      ].join('\n'),
    );
    expect(buildMethodsText(facts, NO_AI, null).split('\n')[1]).toBe('Records identified: 10.');
  });
});

describe('the key terms the AI suggested', () => {
  const PLACE = /^At full text, /;
  const lines = (term_suggestions?: MethodsFacts['term_suggestions']) =>
    buildMethodsText({...FACTS, term_suggestions}, NO_AI, null).split('\n');
  const said = (suggested: number, used: number) =>
    lines({suggested, used}).filter((line) => !lines().includes(line));

  it.each([
    [12, 5, 'The AI suggested 12 key terms to underline in the text; 5 were used.'],
    [1, 1, 'The AI suggested 1 key term to underline in the text; 1 was used.'],
    [2, 0, 'The AI suggested 2 key terms to underline in the text; 0 were used.'],
    [1200, 1, 'The AI suggested 1,200 key terms to underline in the text; 1 was used.'],
  ])('%i suggested and %i used is one sentence before full text', (suggested, used, text) => {
    expect(said(suggested, used)).toEqual([text]);
    const all = lines({suggested, used});
    expect(all[all.indexOf(text) + 1]).toMatch(PLACE);
  });

  it('is left out when held back, and with a server that has no such field', () => {
    expect(lines(null)).toEqual(lines());
    expect(lines().join()).not.toContain('key term');
  });
});

describe('the order of the records', () => {
  type Sorting = NonNullable<MethodsFacts['sorting']>;
  const RANDOM = 'Records were listed in random order.';
  const METHOD =
    'Records were first listed in random order. After a person had kept (Include or Maybe) 5 and excluded 5, ' +
    "and again after every 25 answers, prumo sorted the rest of that person's list, likely relevant first, with " +
    "a word-based classifier (naive Bayes, version 1) that learned only from that person's own answers. " +
    // Else the text would claim it of a person who turned sorting off.
    'Each person could turn this sorting off.';

  /** The lines the field adds to the text. */
  function added(sorting: Sorting | null): string[] {
    const without = buildMethodsText(FACTS, NO_AI, null).split('\n');
    const lines = buildMethodsText({...FACTS, sorting}, NO_AI, null).split('\n');
    expect(lines.filter((line) => without.includes(line))).toEqual(without);
    return lines.filter((line) => !without.includes(line));
  }
  const counted = (answers: number, sorted_answers = 0, unrecorded = 0, versions = [1]) =>
    added({answers, sorted_answers, unrecorded, versions: sorted_answers > 0 ? versions : []});

  it('says random when no answer came from a sorted list', () => {
    expect(counted(40)).toEqual([RANDOM]);
  });

  it('stands after the paragraph of title and abstract', () => {
    const sorting = {answers: 1, sorted_answers: 0, unrecorded: 0, versions: []};
    const lines = buildMethodsText({...FACTS, sorting}, NO_AI, null).split('\n');
    const place = lines.indexOf(RANDOM);
    expect(lines[place - 1]).toMatch(/^At title and abstract, /);
    expect(lines[place + 1]).toMatch(/^At full text, /);
  });

  it('gives the method and the figures when some did', () => {
    expect(counted(1664, 1240)).toEqual([
      `${METHOD} 1,240 of 1,664 answers were on records that a sorted list brought. Sorting excluded no record.`,
    ]);
  });

  it('uses the singular forms', () => {
    expect(counted(30, 1)[0]).toContain(' 1 of 30 answers was on a record that a sorted list brought. ');
    expect(counted(1, 1)[0]).toContain(' 1 of 1 answer was on a record that a sorted list brought. ');
  });

  it('names every version', () => {
    expect(counted(30, 9, 0, [1, 2])[0]).toContain('(naive Bayes, versions 1 and 2)');
    expect(counted(30, 9, 0, [1, 2, 3])[0]).toContain('(naive Bayes, versions 1, 2 and 3)');
  });

  it('says for how many answers the order was not recorded', () => {
    expect(counted(40, 0, 2)).toEqual([`${RANDOM} For 2 answers the order was not recorded.`]);
    expect(counted(40, 0, 1)).toEqual([`${RANDOM} For 1 answer the order was not recorded.`]);
    expect(counted(40, 9, 2)[0]).toMatch(/ Sorting excluded no record\. For 2 answers the order was not recorded\.$/);
    expect(counted(1200, 0, 1200)).toEqual(['For 1,200 answers the order was not recorded.']);
  });

  it('gives the method alone while two people decide and records wait', () => {
    const [line, ...rest] = added({answers: null, sorted_answers: null, unrecorded: null, versions: null});
    expect(rest).toEqual([]);
    expect(line).toBe(
      'Records were first listed in random order. After a person had kept (Include or Maybe) 5 and excluded 5, ' +
        "and again after every 25 answers, that person's list could be sorted, likely relevant first, with a " +
        "word-based classifier (naive Bayes) that learned only from that person's own answers. " +
        'Sorting excluded no record.',
    );
  });

  it('says nothing without an answer, before anybody chose who decides, or from an older server', () => {
    expect(counted(0)).toEqual([]);
    expect(added(null)).toEqual([]);
    expect(buildMethodsText(FACTS, NO_AI, null)).not.toContain('order');
  });

  it('does not call it AI, or deny that it is', () => {
    const texts = [...counted(40, 9, 2), ...counted(40), ...added({answers: null, sorted_answers: null, unrecorded: null, versions: null})];
    expect(texts).toHaveLength(3);
    for (const line of texts) expect(line).not.toMatch(/\bAI\b|artificial/i);
  });
});

describe('import days in the reader\'s time zone', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  /** 01:30 UTC on Dec 25 is still the evening of Dec 24 in Sao Paulo. */
  async function inSaoPaulo(first: string, last: string): Promise<string> {
    vi.stubEnv('TZ', 'America/Sao_Paulo');
    vi.resetModules();
    const {buildMethodsText: build} = await import('@/lib/reporting/methodsText');
    const source = {source: 'embase', count: 3, first_searched_on: '2026-12-24', last_searched_on: '2026-12-24',
      first_imported: first, last_imported: last};
    return build({...FACTS, sources: [source]} as unknown as MethodsFacts, NO_AI, null).split('\n')[0];
  }

  it('dates the import and keeps the searched day as written', async () => {
    expect(await inSaoPaulo('2026-12-25T01:30:00Z', '2026-12-25T01:30:00Z')).toContain(
      'searched Dec 24, 2026, imported Dec 24, 2026)',
    );
  });

  it('compares the two import days there too', async () => {
    // Two UTC days, one day there.
    expect(await inSaoPaulo('2026-12-24T23:00:00Z', '2026-12-25T01:30:00Z')).toContain('imported Dec 24, 2026)');
    // One UTC day, two days there.
    expect(await inSaoPaulo('2026-12-25T01:30:00Z', '2026-12-25T12:00:00Z')).toContain(
      'imported Dec 24, 2026 to Dec 25, 2026)',
    );
  });
});
