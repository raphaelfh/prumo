import {describe, expect, it} from 'vitest';

import {searchRow as row} from '@/test/helpers/searchHarness';
import type {SearchRow} from '@/services/searchService';
import {sourceGroups, type SourceGroup} from './sourceGroups';

type ImportRun = NonNullable<SearchRow['import_run']>;
const importRun = (over: Partial<ImportRun> = {}): ImportRun => ({
  sync_run_id: 'r1',
  status: 'completed',
  error_code: null,
  done: 5,
  total: 5,
  can_retry: false,
  ...over,
});
const FAILED = importRun({status: 'failed', done: 1});
const openFile = {file_name: 'a.ris', imported: 1, refused: 0, complete: false, last_import: '2026-12-01T10:00:00Z'};
const WITHDRAWN = {withdrawn_at: '2026-12-10T12:00:00Z', withdrawn_by_name: 'Bia'};

const keys = (groups: SourceGroup[]) => groups.map((group) => group.key);
const ids = (rows: SearchRow[]) => rows.map((one) => one.id);
const databases = (searches: SearchRow[], names: string[] = [], pubmed = false) =>
  sourceGroups(searches, names, pubmed).databases;

describe('sourceGroups', () => {
  it('MEDLINE and PubMed in the protocol make one row', () => {
    const groups = databases([], ['MEDLINE (via PubMed)', 'PubMed', 'Embase', 'CINAHL', 'cinahl ', ' ']);
    expect(groups.map(({source, label, planned, state}) => ({source, label, planned, state}))).toEqual([
      {source: 'pubmed', label: null, planned: true, state: 'planned'},
      {source: 'embase', label: null, planned: true, state: 'planned'},
      {source: 'other', label: 'CINAHL', planned: true, state: 'planned'},
    ]);
  });

  it('action, planned, done, withdrawn only, in that order', () => {
    const groups = databases(
      [
        row({id: 'gone', source: 'lilacs', ...WITHDRAWN}),
        row({id: 'old', source: 'wos', searched_on: '2026-10-01'}),
        row({id: 'new', source: 'central', searched_on: '2026-12-20'}),
        row({id: 'file', source: 'scopus', searched_on: '2026-09-01', files: [openFile]}),
        row({id: 'failed', source: 'pubmed', searched_on: '2026-11-01', import_run: FAILED}),
      ],
      ['IEEE Xplore', 'Embase', 'Web of Science'],
    );
    expect(keys(groups)).toEqual(['pubmed', 'scopus', 'other:ieee xplore', 'embase', 'central', 'wos', 'lilacs']);
    expect(groups.map((group) => group.state)).toEqual([
      'action', 'action', 'planned', 'planned', 'done', 'done', 'withdrawn',
    ]);
  });

  it("newest by date, then the server's order", () => {
    const [group] = databases([
      row({id: 'a', searched_on: '2026-11-01'}),
      row({id: 'b', searched_on: '2026-12-01'}),
      row({id: 'c', searched_on: '2026-12-01'}),
    ]);
    expect(group.newest?.id).toBe('b');
    expect(ids(group.others)).toEqual(['c', 'a']);
  });

  it('a withdrawn run is in no count and a source with only that is planned again', () => {
    const searches = [row({id: 'gone', searched_on: '2026-12-20', ...WITHDRAWN}), row({id: 'live'})];
    const [both] = databases(searches, ['Embase']);
    expect([both.newest?.id, ids(both.others), ids(both.withdrawn), both.state]).toEqual(['live', [], ['gone'], 'done']);

    const [only] = databases([searches[0]], ['Embase']);
    expect([only.newest, ids(only.withdrawn), only.planned, only.state]).toEqual([null, ['gone'], true, 'planned']);
  });

  it('a withdrawn run that failed asks for nothing', () => {
    const [group] = databases([row({}), row({id: 'gone', import_run: FAILED, ...WITHDRAWN})]);
    expect([group.state, group.earlierUnfinished]).toEqual(['done', false]);
  });

  it('a zero result closes the row', () => {
    const [group] = databases([row({reported_count: 0, imported: 0})], ['Embase']);
    expect([group.state, group.planned]).toEqual(['done', true]);
  });

  it('an Other row closes by its label, case ignored', () => {
    const {databases: found, registers} = sourceGroups(
      [
        row({id: 'x', source: 'other', source_label: ' ieee XPLORE'}),
        row({id: 'reg', source: 'other', source_label: 'ReBEC', kind: 'register'}),
        row({id: 'eric', source: 'other', source_label: 'ERIC'}),
      ],
      ['IEEE Xplore', 'ReBEC', 'CINAHL', 'Embase'],
      false,
    );
    expect(found.map((group) => [group.key, group.newest?.id ?? null])).toEqual([
      ['other:cinahl', null],
      ['embase', null],
      ['other:ieee xplore', 'x'],
      ['other:eric', 'eric'],
    ]);
    // Closed whatever its kind; the row stands where its run says.
    expect(registers.find((group) => group.key === 'other:rebec')).toMatchObject({planned: true, state: 'done'});
  });

  it('an earlier failed run is said, a failed newest one is not said twice', () => {
    const earlier = databases([row({}), row({id: 'old', searched_on: '2026-10-01', import_run: FAILED})]);
    expect([earlier[0].state, earlier[0].earlierUnfinished]).toEqual(['action', true]);
    const newest = databases([row({import_run: FAILED}), row({id: 'old', searched_on: '2026-10-01'})]);
    expect([newest[0].state, newest[0].earlierUnfinished]).toEqual(['action', false]);
  });

  it('a finished run that can be retried is an action', () => {
    expect(databases([row({import_run: importRun({can_retry: true})})])[0].state).toBe('action');
  });

  it.each(['pending', 'running', 'completed'] as const)('an import under way is not an action: %s', (status) => {
    expect(databases([row({import_run: importRun({status, done: 0})})])[0].state).toBe('done');
  });

  it('both registers are always there', () => {
    const {databases: none, registers} = sourceGroups([], [], false);
    expect(none).toEqual([]);
    expect(registers.map(({key, planned, state}) => [key, planned, state])).toEqual([
      ['clinicaltrials', false, 'planned'],
      ['ictrp', false, 'planned'],
    ]);
    const named = sourceGroups([row({id: 'gone', source: 'clinicaltrials', kind: 'register', ...WITHDRAWN})], ['WHO ICTRP'], false);
    expect(named.databases).toEqual([]);
    expect(named.registers.map(({key, planned, state}) => [key, planned, state])).toEqual([
      ['ictrp', true, 'planned'],
      ['clinicaltrials', false, 'planned'],
    ]);
  });

  it('PubMed has a row when it is asked for, planned or not', () => {
    expect(databases([], ['Embase'], true).map(({key, planned}) => [key, planned])).toEqual([
      ['pubmed', false],
      ['embase', true],
    ]);
    expect(keys(databases([], ['Embase', 'PubMed'], true))).toEqual(['embase', 'pubmed']);
    expect(keys(databases([row({source: 'pubmed'})], [], true))).toEqual(['pubmed']);
  });

  it('every row given is in exactly one place', () => {
    const sources = ['pubmed', 'embase', 'ictrp', 'clinicaltrials', 'other'] as const;
    // A fixed seed: a failure can be run again.
    let seed = 7;
    const pick = (n: number) => (seed = (seed * 16807) % 2147483647) % n;
    const searches = Array.from({length: 40}, (_, index) => {
      const source = sources[pick(sources.length)];
      return row({
        id: `s${index}`,
        source,
        source_label: source === 'other' ? ['ERIC', 'eric', 'ReBEC', null][pick(4)] : null,
        kind: source === 'ictrp' || source === 'clinicaltrials' || (source === 'other' && pick(2)) ? 'register' : 'database',
        searched_on: `2026-1${pick(3)}-0${1 + pick(9)}`,
        withdrawn_at: pick(3) ? null : '2026-12-10T12:00:00Z',
      });
    });
    const {databases: found, registers} = sourceGroups(searches, ['ERIC', 'Embase', 'ICTRP'], true);
    const groups = [...found, ...registers];
    const placed = groups.flatMap(({newest, others, withdrawn}) => ids([...(newest ? [newest] : []), ...others, ...withdrawn]));
    expect([...placed].sort()).toEqual(ids(searches).sort());
    expect(new Set(keys(groups)).size).toBe(groups.length);
  });
});
